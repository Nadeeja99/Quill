"""Test helpers. `js_index` is an independent oracle for JavaScript string offsets: it
encodes to UTF-16 and counts code units, instead of reusing the code under test."""

from typing import Any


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
