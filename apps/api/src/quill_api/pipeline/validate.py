"""Server-side validation of LLM suggestions.

Nothing the model says about position is trusted. Each suggestion quotes the text it
wants to replace; this module finds that quote in the submitted text and computes the
offsets itself. A suggestion is dropped unless its quote can be placed at exactly one
position. Precision over recall: every doubtful case is a drop.
"""

import math
import re
import unicodedata
from dataclasses import dataclass

from quill_api.pipeline.ids import suggestion_id
from quill_api.pipeline.offsets import OffsetMap
from quill_api.prompts.check import LLMSuggestion
from quill_api.schemas import Suggestion

MIN_CONFIDENCE = 0.7
# A suggestion is a local fix. A longer quote means the model is rewriting, not correcting.
MAX_ORIGINAL_CHARS = 300
MAX_EXPLANATION_CHARS = 300

_TOKENS = re.compile(r"\s+|\S+")
# Things a correction must never alter: numbers (with separators, so dates, times and
# versions count as one), URLs, email addresses and @mentions.
_PROTECTED = re.compile(r"\S*(?:://|www\.|@)\S*|\d+(?:[.,:/-]\d+)*")
# Includes the curly quotes U+201C, U+201D, U+2018 and U+2019.
_EDGE_PUNCTUATION = ".,;:!?()[]{}<>'\"\u201c\u201d\u2018\u2019"


@dataclass
class ValidationStats:
    """Counts only: safe to log."""

    received: int = 0
    accepted: int = 0
    low_confidence: int = 0
    not_located: int = 0
    invalid: int = 0


def _is_word_char(char: str) -> bool:
    # Letters, digits and combining marks. Marks matter for scripts such as Sinhala,
    # where a vowel sign after a consonant is part of the same word.
    return unicodedata.category(char)[0] in "LMN"


def _splits_a_word(text: str, start: int, end: int) -> bool:
    """True when [start, end) begins or ends in the middle of a word of `text`."""
    if start > 0 and _is_word_char(text[start - 1]) and _is_word_char(text[start]):
        return True
    return end < len(text) and _is_word_char(text[end - 1]) and _is_word_char(text[end])


def _find_all(text: str, needle: str, *, whole_words: bool = False) -> list[int]:
    """Start index of every occurrence of `needle`, overlapping ones included.

    With `whole_words`, an occurrence that starts or ends inside a longer word is not
    counted: "to" is not found in "tomorrow".
    """
    positions: list[int] = []
    position = text.find(needle)
    while position != -1:
        if not (whole_words and _splits_a_word(text, position, position + len(needle))):
            positions.append(position)
        position = text.find(needle, position + 1)
    return positions


def locate(text: str, original: str, context: str) -> int | None:
    """Code-point index where `original` sits in `text`, or None when it cannot be placed
    at exactly one position.

    - `original` occurs once: that is the position.
    - `original` occurs several times: `context` must occur exactly once in the text and
      contain `original` exactly once.
    - Matching is exact. There is no fuzzy or case-insensitive fallback.
    - `original` is matched as whole words, so a short word is not "found" inside a
      longer one.
    """
    if not original:
        return None
    occurrences = _find_all(text, original, whole_words=True)
    if len(occurrences) == 1:
        return occurrences[0]
    if not occurrences or not context:
        return None
    context_hits = _find_all(text, context)
    inner = _find_all(context, original, whole_words=True)
    if len(context_hits) != 1 or len(inner) != 1:
        return None
    return context_hits[0] + inner[0]


def _has_word(tokens: list[str]) -> bool:
    return any(not token.isspace() for token in tokens)


def tighten(original: str, replacement: str) -> tuple[int, str, str]:
    """Trim whole words that `original` and `replacement` share at either end.

    Returns (characters removed from the front, original, replacement). This makes the
    underline cover only what changes ("She go to" -> "She goes to" becomes "go" ->
    "goes") and lets the merge step recognise the same fix from the rules engine. At
    least one word is always kept on each side, so an insertion or deletion stays
    anchored to a neighbouring word instead of becoming an empty span.
    """
    old = _TOKENS.findall(original)
    new = _TOKENS.findall(replacement)
    limit = min(len(old), len(new))

    lead = 0
    while lead < limit and old[lead] == new[lead]:
        lead += 1
    trail = 0
    while trail < limit - lead and old[-1 - trail] == new[-1 - trail]:
        trail += 1

    keep_new_word = _has_word(new)

    def enough(lead: int, trail: int) -> bool:
        if not _has_word(old[lead : len(old) - trail]):
            return False
        return not keep_new_word or _has_word(new[lead : len(new) - trail])

    # Give shared words back, from the end first, until both sides have a word.
    while not enough(lead, trail):
        if trail > 0:
            trail -= 1
        elif lead > 0:
            lead -= 1
        else:
            break

    removed = sum(len(token) for token in old[:lead])
    return (
        removed,
        "".join(old[lead : len(old) - trail]),
        "".join(new[lead : len(new) - trail]),
    )


def protected_tokens(text: str) -> list[str]:
    """The numbers, URLs, email addresses and @mentions in `text`, sorted.

    Punctuation around a token is not part of it, so a URL that ends a sentence equals
    the same URL in the middle of one.
    """
    tokens = (match.strip(_EDGE_PUNCTUATION) for match in _PROTECTED.findall(text))
    return sorted(token for token in tokens if token)


def _is_acceptable_edit(original: str, replacement: str) -> bool:
    if not original.strip() or original == replacement:
        return False
    if len(original) > MAX_ORIGINAL_CHARS:
        return False
    # Line breaks are formatting, and formatting is preserved.
    if original.count("\n") != replacement.count("\n"):
        return False
    # Numbers, URLs, emails and mentions must come through unchanged.
    return protected_tokens(original) == protected_tokens(replacement)


def validate_llm_suggestions(
    text: str, raw: list[LLMSuggestion]
) -> tuple[list[Suggestion], ValidationStats]:
    """Turn raw model output into suggestions with verified UTF-16 offsets."""
    stats = ValidationStats(received=len(raw))
    offsets = OffsetMap(text)
    accepted: list[Suggestion] = []

    for item in raw:
        confidence = item.confidence
        if math.isnan(confidence) or not 0.0 <= confidence <= 1.0:
            stats.invalid += 1
            continue
        if confidence < MIN_CONFIDENCE:
            stats.low_confidence += 1
            continue
        if not _is_acceptable_edit(item.original, item.replacement):
            stats.invalid += 1
            continue

        position = locate(text, item.original, item.context)
        if position is None:
            stats.not_located += 1
            continue

        removed, original, replacement = tighten(item.original, item.replacement)
        cp_start = position + removed
        cp_end = cp_start + len(original)
        # Cannot fail for a located quote; checked anyway, because this is the invariant
        # the extension relies on.
        if text[cp_start:cp_end] != original or original == replacement:
            stats.invalid += 1
            continue

        start = offsets.to_utf16(cp_start)
        end = offsets.to_utf16(cp_end)
        explanation = " ".join(item.explanation.split())[:MAX_EXPLANATION_CHARS]
        accepted.append(
            Suggestion(
                id=suggestion_id("llm", item.type, start, end, replacement),
                start=start,
                end=end,
                original=original,
                replacement=replacement,
                type=item.type,
                explanation=explanation or f"Possible {item.type} problem.",
                confidence=confidence,
                source="llm",
            )
        )

    stats.accepted = len(accepted)
    return accepted, stats
