"""Client for the LanguageTool HTTP server, and mapping of its matches to suggestions."""

import hashlib
from typing import Any

import httpx

from quill_api.pipeline.offsets import OffsetMap
from quill_api.schemas import Suggestion, SuggestionType

DEFAULT_LANGUAGE = "en-US"

# LanguageTool category id -> suggestion type. Anything not listed is "grammar".
_CATEGORY_TYPES: dict[str, SuggestionType] = {
    "TYPOS": "spelling",
    "CASING": "grammar",
    "PUNCTUATION": "punctuation",
    "TYPOGRAPHY": "punctuation",
    "STYLE": "style",
    "REDUNDANCY": "clarity",
    "PLAIN_ENGLISH": "clarity",
    "WORDINESS": "clarity",
}
# Individual rules whose category/issue type would give the wrong label.
_RULE_TYPES: dict[str, SuggestionType] = {
    "EN_A_VS_AN": "grammar",
}
# Fallback on the rule's issue type when the category is not listed above.
_ISSUE_TYPES: dict[str, SuggestionType] = {
    "misspelling": "spelling",
    "typographical": "punctuation",
    "whitespace": "punctuation",
    "style": "style",
}
# LanguageTool gives no confidence score, so rule matches get a fixed one per type.
# Spell-check and style rules misfire more often than grammar rules.
_CONFIDENCE: dict[SuggestionType, float] = {
    "grammar": 0.9,
    "spelling": 0.85,
    "punctuation": 0.85,
    "clarity": 0.75,
    "style": 0.7,
}


class LanguageToolError(Exception):
    """LanguageTool could not be reached or returned an error."""


def suggestion_id(source: str, rule: str, start: int, end: int, replacement: str) -> str:
    """Deterministic id: the same finding on the same text always gets the same id."""
    digest = hashlib.sha256(f"{source}|{rule}|{start}|{end}|{replacement}".encode())
    return digest.hexdigest()[:16]


def _classify(rule: dict[str, Any]) -> SuggestionType:
    rule_id = str(rule.get("id", ""))
    if rule_id in _RULE_TYPES:
        return _RULE_TYPES[rule_id]
    category = str(rule.get("category", {}).get("id", ""))
    if category in _CATEGORY_TYPES:
        return _CATEGORY_TYPES[category]
    return _ISSUE_TYPES.get(str(rule.get("issueType", "")), "grammar")


def map_matches(text: str, matches: list[dict[str, Any]]) -> list[Suggestion]:
    """Convert LanguageTool matches to suggestions.

    LanguageTool runs on the JVM, so `offset`/`length` are already UTF-16 code units and
    pass straight through as `start`/`end`. They are converted to code points only to
    slice `original` out of the Python string. Precision over recall: a match is dropped
    when it has no replacement, a no-op replacement, or offsets that are not valid
    character boundaries.
    """
    offsets = OffsetMap(text)
    suggestions: list[Suggestion] = []
    for match in matches:
        replacements = match.get("replacements") or []
        if not replacements:
            continue
        replacement = str(replacements[0].get("value", ""))

        start = int(match["offset"])
        end = start + int(match["length"])
        span = offsets.span_to_codepoints(start, end)
        if span is None or span[0] == span[1]:
            continue
        original = text[span[0] : span[1]]
        if replacement == original:
            continue

        rule = match.get("rule") or {}
        kind = _classify(rule)
        suggestions.append(
            Suggestion(
                id=suggestion_id("rules", str(rule.get("id", "")), start, end, replacement),
                start=start,
                end=end,
                original=original,
                replacement=replacement,
                type=kind,
                explanation=str(match.get("message", "")),
                confidence=_CONFIDENCE[kind],
                source="rules",
            )
        )
    return suggestions


class LanguageToolClient:
    def __init__(self, base_url: str, http: httpx.AsyncClient, disabled_rules: str = "") -> None:
        self._base_url = base_url.rstrip("/")
        self._http = http
        self._disabled_rules = disabled_rules
        self._languages: frozenset[str] | None = None

    async def ping(self) -> bool:
        """True when the server answers. It needs up to a minute after container start."""
        try:
            response = await self._http.get(f"{self._base_url}/v2/languages", timeout=3.0)
        except httpx.HTTPError:
            return False
        return response.status_code == httpx.codes.OK

    async def _supported_languages(self) -> frozenset[str]:
        """Language codes the server knows, lower-cased. Fetched once, then cached."""
        if self._languages is None:
            try:
                response = await self._http.get(f"{self._base_url}/v2/languages")
                response.raise_for_status()
            except httpx.HTTPError as exc:
                raise LanguageToolError("could not list languages") from exc
            codes: set[str] = set()
            for entry in response.json():
                codes.add(str(entry.get("code", "")).lower())
                codes.add(str(entry.get("longCode", "")).lower())
            codes.discard("")
            self._languages = frozenset(codes)
        return self._languages

    async def supports(self, language: str) -> bool:
        if language.lower() == "auto":
            return True
        return language.lower() in await self._supported_languages()

    async def check(self, text: str, language: str = DEFAULT_LANGUAGE) -> list[Suggestion]:
        """Run the rule-based check. Returns [] for a language LanguageTool has no rules
        for (e.g. Sinhala). Raises LanguageToolError when the server is unavailable."""
        if not await self.supports(language):
            return []

        form = {"text": text, "language": language, "level": "default"}
        if language.lower() == "auto":
            form["preferredVariants"] = "en-US,de-DE,pt-BR,ca-ES"
        if self._disabled_rules:
            form["disabledRules"] = self._disabled_rules
        try:
            response = await self._http.post(f"{self._base_url}/v2/check", data=form)
            response.raise_for_status()
        except httpx.HTTPError as exc:
            # Do not attach the request to the message: it contains the user's text.
            raise LanguageToolError("check request failed") from exc
        return map_matches(text, response.json().get("matches", []))
