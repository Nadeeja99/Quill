"""Tone rewrite: one LLM call, then server-side checks of the hard rules that can be
checked by code. A rewrite that fails a check is rejected, never returned.

Rewrites are not cached: the value would be a full copy of the user's text.
"""

import asyncio
import logging
import time

from quill_api.log import log_metrics
from quill_api.pipeline.offsets import utf16_len
from quill_api.pipeline.validate import protected_tokens
from quill_api.prompts.rewrite import TEMPLATES, LLMRewriteOutput, build_user_prompt
from quill_api.schemas import RewriteResponse, RewriteTone
from quill_api.services.llm.base import LLMError, LLMProvider

logger = logging.getLogger("quill_api.rewrite")

MAX_OUTPUT_TOKENS = 16_384
MAX_NOTES_CHARS = 300
# A rewrite changes wording, not size. Far longer output means added content.
MAX_GROWTH_FACTOR = 3
GROWTH_ALLOWANCE_CHARS = 200


class RewriteRejectedError(Exception):
    """The model's rewrite broke a hard rule. `reason` is a fixed code, safe to log."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def check_rewrite(original: str, rewritten: str) -> str | None:
    """None when `rewritten` keeps what a rewrite must keep, else a reason code.

    Code can verify layout and literal tokens. Meaning and names are left to the prompt
    and to the diff the user sees before replacing anything.
    """
    if not rewritten.strip():
        return "empty"
    if len(rewritten) > len(original) * MAX_GROWTH_FACTOR + GROWTH_ALLOWANCE_CHARS:
        return "too_long"
    if original.count("\n") != rewritten.count("\n"):
        return "line_breaks"
    # Numbers, dates, times, URLs, email addresses and @mentions: none changed, dropped
    # or added.
    if protected_tokens(original) != protected_tokens(rewritten):
        return "protected_tokens"
    return None


class Rewriter:
    def __init__(
        self, *, llm: LLMProvider | None, model: str | None, timeout_seconds: float
    ) -> None:
        self._llm = llm if model else None
        self._model = model
        self._timeout_seconds = timeout_seconds

    @property
    def enabled(self) -> bool:
        return self._llm is not None

    async def rewrite(self, text: str, tone: RewriteTone) -> RewriteResponse:
        """`text` in the requested tone, with its outer whitespace kept as it was.

        Raises LLMError when the LLM is not configured, fails or times out, and
        RewriteRejectedError when the result breaks a hard rule.
        """
        core = text.strip()
        if not any(char.isalpha() for char in core):
            return RewriteResponse(rewritten=text)
        if not self._llm or not self._model:
            raise LLMError("llm is not configured")

        started = time.perf_counter()
        try:
            async with asyncio.timeout(self._timeout_seconds):
                output = await self._llm.generate_json(
                    model=self._model,
                    system=TEMPLATES[tone],
                    user=build_user_prompt(core),
                    schema=LLMRewriteOutput,
                    max_output_tokens=MAX_OUTPUT_TOKENS,
                    timeout_seconds=self._timeout_seconds,
                )
        except TimeoutError:
            raise LLMError("timeout") from None

        rewritten = output.rewritten.strip()
        reason = check_rewrite(core, rewritten)
        metrics: dict[str, int | float | bool] = {
            "text_utf16_len": utf16_len(text),
            "rewritten_utf16_len": utf16_len(rewritten),
            "latency_ms": round((time.perf_counter() - started) * 1000, 1),
            "rejected": reason is not None,
        }
        # `tone` is one of six fixed words, never user text.
        log_metrics(logger, f"rewrite tone={tone}", metrics)
        if reason:
            logger.warning("rewrite rejected reason=%s", reason)
            raise RewriteRejectedError(reason)

        # Put back the whitespace around the text: the model only saw the core.
        start = len(text) - len(text.lstrip())
        end = len(text.rstrip())
        notes = " ".join((output.notes or "").split())[:MAX_NOTES_CHARS]
        return RewriteResponse(rewritten=text[:start] + rewritten + text[end:], notes=notes or None)
