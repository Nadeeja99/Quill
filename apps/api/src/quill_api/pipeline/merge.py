"""Merging rule-based and LLM suggestions into one list without overlaps.

Rules (LanguageTool) are the trusted source. Policy:

1. Within one source, when two suggestions overlap, the more confident one stays.
2. An LLM suggestion with the same span and replacement as a rules one is a duplicate:
   the rules one stays.
3. An LLM suggestion that overlaps rules suggestions replaces them only if it fully
   contains every one it overlaps and is more confident than each. Otherwise it is
   dropped.
4. An LLM suggestion that overlaps nothing is kept.
"""

from quill_api.schemas import Suggestion


def overlaps(a: Suggestion, b: Suggestion) -> bool:
    return a.start < b.end and b.start < a.end


def contains(outer: Suggestion, inner: Suggestion) -> bool:
    return outer.start <= inner.start and inner.end <= outer.end


def _without_overlaps(suggestions: list[Suggestion]) -> list[Suggestion]:
    """Greedy pick: most confident first; on a tie the earlier, then the shorter one."""
    ranked = sorted(suggestions, key=lambda s: (-s.confidence, s.start, s.end - s.start))
    kept: list[Suggestion] = []
    for candidate in ranked:
        if not any(overlaps(candidate, other) for other in kept):
            kept.append(candidate)
    return kept


def merge_suggestions(rules: list[Suggestion], llm: list[Suggestion]) -> list[Suggestion]:
    """Combine both sources. The result is sorted by position and has no overlaps."""
    merged = _without_overlaps(rules)

    # LLM suggestions do not overlap each other, so anything a candidate clashes with
    # in `merged` is a rules suggestion.
    for candidate in _without_overlaps(llm):
        clashes = [other for other in merged if overlaps(candidate, other)]
        if not clashes:
            merged.append(candidate)
            continue
        is_duplicate = any(
            (rule.start, rule.end, rule.replacement)
            == (candidate.start, candidate.end, candidate.replacement)
            for rule in clashes
        )
        wins = all(
            contains(candidate, rule) and candidate.confidence > rule.confidence for rule in clashes
        )
        if wins and not is_duplicate:
            merged = [other for other in merged if other not in clashes]
            merged.append(candidate)

    return sorted(merged, key=lambda s: (s.start, s.end))
