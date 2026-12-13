"""Test helpers. `js_index` is an independent oracle for JavaScript string offsets: it
encodes to UTF-16 and counts code units, instead of reusing the code under test."""

import asyncio
from typing import Any

from pydantic import BaseModel


def js_length(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def js_index(text: str, needle: str, occurrence: int = 0) -> int:
    """`text.indexOf(needle)` as JavaScript would report it (UTF-16 code units)."""
    position = -1
    for _ in range(occurrence + 1):
        position = text.index(needle, position + 1)
    return js_length(text[:position])


def lt_match(
    text: str,
    original: str,
    replacements: list[str],
    *,
    rule_id: str = "TEST_RULE",
    category: str = "GRAMMAR",
    issue_type: str = "grammar",
    message: str = "Test message.",
    occurrence: int = 0,
) -> dict[str, Any]:
    """A LanguageTool match for `original` inside `text`, with JVM-style UTF-16 offsets."""
    return {
        "message": message,
        "offset": js_index(text, original, occurrence),
        "length": js_length(original),
        "replacements": [{"value": value} for value in replacements],
        "rule": {"id": rule_id, "issueType": issue_type, "category": {"id": category}},
    }


def js_slice(text: str, start: int, end: int) -> str:
    """`text.slice(start, end)` as JavaScript would return it."""
    return text.encode("utf-16-le")[2 * start : 2 * end].decode("utf-16-le")


def llm_item(
    original: str,
    replacement: str,
    *,
    context: str = "",
    kind: str = "grammar",
    explanation: str = "Test explanation.",
    confidence: float = 0.9,
) -> dict[str, Any]:
    """One raw suggestion as the model would return it."""
    return {
        "context": context,
        "original": original,
        "replacement": replacement,
        "type": kind,
        "explanation": explanation,
        "confidence": confidence,
    }


class FakeLLM:
    """An LLMProvider that returns canned check output and records its calls."""

    name = "fake"

    def __init__(self) -> None:
        self.items: list[dict[str, Any]] = []
        # When set, returned as the model's whole answer instead of check suggestions.
        self.output: dict[str, Any] | None = None
        self.error: Exception | None = None
        self.delay_seconds = 0.0
        self.calls: list[dict[str, Any]] = []
        self.cancelled = False
        self.closed = False

    async def generate_json[T: BaseModel](
        self,
        *,
        model: str,
        system: str,
        user: str,
        schema: type[T],
        max_output_tokens: int,
        timeout_seconds: float,
    ) -> T:
        self.calls.append(
            {
                "model": model,
                "system": system,
                "user": user,
                "schema": schema,
                "max_output_tokens": max_output_tokens,
                "timeout_seconds": timeout_seconds,
            }
        )
        try:
            await asyncio.sleep(self.delay_seconds)
        except asyncio.CancelledError:
            self.cancelled = True
            raise
        if self.error:
            raise self.error
        if self.output is not None:
            return schema.model_validate(self.output)
        return schema.model_validate({"suggestions": self.items})

    async def aclose(self) -> None:
        self.closed = True
