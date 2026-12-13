"""Tone detection: one LLM call, cached by a digest of the text."""

import asyncio
import logging
import re
import time

from pydantic import ValidationError

from quill_api.log import log_metrics
from quill_api.pipeline.offsets import utf16_len
from quill_api.prompts.tone_detect import (
    MAX_OUTPUT_TOKENS,
    PROMPT_VERSION,
    SYSTEM_PROMPT,
    LLMToneOutput,
    LLMToneScore,
    build_user_prompt,
)
from quill_api.schemas import ToneDetectResponse, ToneLabel, ToneScore
from quill_api.services.cache import Cache, digest_key
from quill_api.services.llm.base import LLMError, LLMProvider

logger = logging.getLogger("quill_api.tone")

# Tone cannot be judged from a couple of words.
MIN_WORDS = 3
MAX_TONES = 3
# Tones scored below this are not reported, except the strongest one.
MIN_SCORE = 0.2

_WORD = re.compile(r"\w+")


def select_tones(raw: list[LLMToneScore]) -> list[ToneScore]:
    """Clean model output: one entry per label, scores inside 0..1, strongest first, at
    most MAX_TONES, weak ones dropped (the strongest always stays)."""
    best: dict[ToneLabel, float] = {}
    for item in raw:
        if item.score != item.score:  # NaN
            continue
        score = min(max(item.score, 0.0), 1.0)
        best[item.label] = max(score, best.get(item.label, 0.0))
    ranked = sorted(best.items(), key=lambda pair: -pair[1])
    kept = [pair for index, pair in enumerate(ranked) if index == 0 or pair[1] >= MIN_SCORE]
    return [ToneScore(label=label, score=round(score, 2)) for label, score in kept[:MAX_TONES]]


class ToneDetector:
    def __init__(
        self,
        *,
        llm: LLMProvider | None,
        model: str | None,
        timeout_seconds: float,
        cache: Cache | None = None,
        cache_ttl_seconds: int = 86_400,
    ) -> None:
        self._llm = llm if model else None
        self._model = model
        self._timeout_seconds = timeout_seconds
        self._cache = cache
        self._cache_ttl_seconds = cache_ttl_seconds

    @property
    def enabled(self) -> bool:
        return self._llm is not None

    async def detect(self, text: str) -> list[ToneScore]:
        """Tones of `text`, strongest first. Empty when the text is too short to judge.

        Raises LLMError when the LLM is not configured, fails or times out.
        """
        if len(_WORD.findall(text)) < MIN_WORDS:
            return []
        if not self._llm or not self._model:
            raise LLMError("llm is not configured")

        started = time.perf_counter()
        metrics: dict[str, int | float | bool] = {"text_utf16_len": utf16_len(text)}
        key = (
            digest_key("tone", (PROMPT_VERSION, f"{self._llm.name}:{self._model}", text))
            if self._cache
            else None
        )
        if self._cache and key:
            cached = await self._read_cache(key)
            if cached is not None:
                metrics |= {"cache_hit": True, "tones": len(cached)}
                log_metrics(logger, "tone", metrics)
                return cached

        try:
            async with asyncio.timeout(self._timeout_seconds):
                output = await self._llm.generate_json(
                    model=self._model,
                    system=SYSTEM_PROMPT,
                    user=build_user_prompt(text),
                    schema=LLMToneOutput,
                    max_output_tokens=MAX_OUTPUT_TOKENS,
                    timeout_seconds=self._timeout_seconds,
                )
        except TimeoutError:
            raise LLMError("timeout") from None

        tones = select_tones(output.tones)
        # The cached value holds labels and scores only, no user text.
        if self._cache and key:
            await self._cache.set(
                key, ToneDetectResponse(tones=tones).model_dump_json(), self._cache_ttl_seconds
            )
        metrics |= {
            "cache_hit": False,
            "tones": len(tones),
            "latency_ms": round((time.perf_counter() - started) * 1000, 1),
        }
        log_metrics(logger, "tone", metrics)
        return tones

    async def _read_cache(self, key: str) -> list[ToneScore] | None:
        if not self._cache:
            return None
        raw = await self._cache.get(key)
        if raw is None:
            return None
        try:
            return ToneDetectResponse.model_validate_json(raw).tones
        except ValidationError:
            return None
