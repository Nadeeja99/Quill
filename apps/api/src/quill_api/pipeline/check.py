"""The /check pipeline: cache lookup, rules + LLM in parallel, validation, merge, cache."""

import asyncio
import hashlib
import logging
import time
from contextlib import suppress
from dataclasses import dataclass

from pydantic import ValidationError

from quill_api.log import log_metrics
from quill_api.pipeline.merge import merge_suggestions
from quill_api.pipeline.offsets import utf16_len
from quill_api.pipeline.validate import ValidationStats, validate_llm_suggestions
from quill_api.prompts.check import (
    MAX_OUTPUT_TOKENS,
    PROMPT_VERSION,
    SYSTEM_PROMPT,
    LLMCheckOutput,
    build_user_prompt,
)
from quill_api.schemas import CheckResponse, Suggestion
from quill_api.services.cache import Cache
from quill_api.services.languagetool import DEFAULT_LANGUAGE, LanguageToolClient
from quill_api.services.llm.base import LLMError, LLMProvider

logger = logging.getLogger("quill_api.check")

# Bump when validation or merge logic changes in a way that alters results: it is part
# of the cache key, so old entries stop matching.
PIPELINE_VERSION = "2"


def cache_key(text: str, language: str, variant: tuple[str, ...]) -> str:
    """sha256 over the text, the language and everything else that shapes the result.

    Each part is length-prefixed, so ("ab", "c") and ("a", "bc") hash differently. The
    key holds no user text, only the digest.
    """
    digest = hashlib.sha256()
    for part in (PIPELINE_VERSION, PROMPT_VERSION, *variant, language, text):
        data = part.encode("utf-8", "surrogatepass")
        digest.update(len(data).to_bytes(8, "big"))
        digest.update(data)
    return f"quill:check:{digest.hexdigest()}"


@dataclass(frozen=True)
class _LLMPass:
    suggestions: list[Suggestion]
    stats: ValidationStats
    latency_ms: float


class CheckPipeline:
    def __init__(
        self,
        languagetool: LanguageToolClient,
        *,
        cache: Cache | None = None,
        cache_ttl_seconds: int = 86_400,
        llm: LLMProvider | None = None,
        llm_model: str | None = None,
        llm_timeout_seconds: float = 8.0,
        rules_variant: str = "",
    ) -> None:
        """`cache=None` switches caching off. The LLM pass runs only when both `llm` and
        `llm_model` are given. `rules_variant` identifies the rules configuration (the
        disabled-rule list) for the cache key."""
        self._languagetool = languagetool
        self._cache = cache
        self._cache_ttl_seconds = cache_ttl_seconds
        self._llm = llm if llm_model else None
        self._llm_model = llm_model
        self._llm_timeout_seconds = llm_timeout_seconds
        self._variant = (rules_variant, f"{llm.name}:{llm_model}" if self._llm and llm else "")

    @property
    def llm_enabled(self) -> bool:
        return self._llm is not None

    async def run(self, text: str, language: str | None) -> list[Suggestion]:
        """Suggestions for `text`, sorted by position, without overlaps.

        Raises LanguageToolError when the rules engine is down. An LLM failure is not an
        error: the result is rules-only, and it is not cached.
        """
        if not text.strip():
            return []
        language = language or DEFAULT_LANGUAGE
        started = time.perf_counter()
        metrics: dict[str, int | float | bool] = {"text_utf16_len": utf16_len(text)}

        key = cache_key(text, language, self._variant) if self._cache else None
        if self._cache and key:
            cached = await self._read_cache(key)
            if cached is not None:
                metrics |= {"cache_hit": True, "suggestions": len(cached)}
                metrics["latency_ms"] = _elapsed_ms(started)
                log_metrics(logger, "check", metrics)
                return cached

        # Rules and LLM run side by side: the LLM is the slow part, and it does not need
        # the rules result.
        use_llm = self._llm is not None and any(char.isalpha() for char in text)
        llm_task = asyncio.create_task(self._llm_pass(text, language)) if use_llm else None
        try:
            rules = await self._languagetool.check(text, language)
        except BaseException:
            if llm_task:
                llm_task.cancel()
                with suppress(asyncio.CancelledError):
                    await llm_task
            raise
        metrics |= {"rules_suggestions": len(rules), "rules_latency_ms": _elapsed_ms(started)}

        llm_pass = await llm_task if llm_task else None
        if llm_task:
            metrics["llm_failed"] = llm_pass is None
        if llm_pass:
            stats = llm_pass.stats
            metrics |= {
                "llm_latency_ms": llm_pass.latency_ms,
                "llm_received": stats.received,
                "llm_accepted": stats.accepted,
                "llm_low_confidence": stats.low_confidence,
                "llm_not_located": stats.not_located,
                "llm_invalid": stats.invalid,
            }

        suggestions = merge_suggestions(rules, llm_pass.suggestions if llm_pass else [])

        # A rules-only result caused by an LLM failure is not stored: it would hide the
        # LLM's findings for this text for the whole TTL.
        if self._cache and key and not (llm_task and llm_pass is None):
            await self._cache.set(
                key,
                CheckResponse(suggestions=suggestions).model_dump_json(),
                self._cache_ttl_seconds,
            )

        metrics |= {"cache_hit": False, "suggestions": len(suggestions)}
        metrics["latency_ms"] = _elapsed_ms(started)
        log_metrics(logger, "check", metrics)
        return suggestions

    async def _read_cache(self, key: str) -> list[Suggestion] | None:
        if not self._cache:
            return None
        raw = await self._cache.get(key)
        if raw is None:
            return None
        try:
            return CheckResponse.model_validate_json(raw).suggestions
        except ValidationError:
            return None  # written by an incompatible version: treat as a miss

    async def _llm_pass(self, text: str, language: str) -> _LLMPass | None:
        """Validated LLM suggestions, or None when the call failed or timed out."""
        if not self._llm or not self._llm_model:
            return None
        started = time.perf_counter()
        try:
            async with asyncio.timeout(self._llm_timeout_seconds):
                output = await self._llm.generate_json(
                    model=self._llm_model,
                    system=SYSTEM_PROMPT,
                    user=build_user_prompt(text, None if language == "auto" else language),
                    schema=LLMCheckOutput,
                    max_output_tokens=MAX_OUTPUT_TOKENS,
                )
        except TimeoutError:
            logger.warning("llm check failed reason=timeout")
            return None
        except LLMError as exc:
            # `reason` is a fixed string set by the provider: never text or model output.
            logger.warning("llm check failed reason=%r status=%s", exc.reason, exc.status_code)
            return None
        suggestions, stats = validate_llm_suggestions(text, output.suggestions)
        return _LLMPass(suggestions, stats, _elapsed_ms(started))


def _elapsed_ms(started: float) -> float:
    return round((time.perf_counter() - started) * 1000, 1)
