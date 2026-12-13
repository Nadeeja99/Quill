"""The /check pipeline. Milestone 2: rules only. The LLM pass, merge step and cache are
added in Milestone 4."""

import logging
import time

from quill_api.log import log_metrics
from quill_api.pipeline.offsets import utf16_len
from quill_api.schemas import Suggestion
from quill_api.services.languagetool import DEFAULT_LANGUAGE, LanguageToolClient

logger = logging.getLogger("quill_api.check")


async def run_check(
    text: str, language: str | None, languagetool: LanguageToolClient
) -> list[Suggestion]:
    if not text.strip():
        return []

    started = time.perf_counter()
    suggestions = await languagetool.check(text, language or DEFAULT_LANGUAGE)
    suggestions.sort(key=lambda s: (s.start, s.end))

    log_metrics(
        logger,
        "check",
        {
            "text_utf16_len": utf16_len(text),
            "rules_suggestions": len(suggestions),
            "rules_latency_ms": round((time.perf_counter() - started) * 1000, 1),
        },
    )
    return suggestions
