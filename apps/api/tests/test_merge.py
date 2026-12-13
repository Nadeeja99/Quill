import random
from typing import Literal

from quill_api.pipeline.merge import merge_suggestions, overlaps
from quill_api.schemas import Suggestion


def make(
    start: int,
    end: int,
    *,
    source: Literal["rules", "llm"] = "rules",
    replacement: str = "x",
    confidence: float = 0.9,
) -> Suggestion:
    return Suggestion(
        id=f"{source}-{start}-{end}-{replacement}-{confidence}",
        start=start,
        end=end,
        original="o" * (end - start),
        replacement=replacement,
        type="grammar",
        explanation="",
        confidence=confidence,
        source=source,
    )


def spans(suggestions: list[Suggestion]) -> list[tuple[str, int, int]]:
    return [(s.source, s.start, s.end) for s in suggestions]


def test_non_overlapping_suggestions_are_all_kept_in_position_order() -> None:
    rules = [make(10, 13)]
    llm = [make(20, 25, source="llm"), make(0, 4, source="llm")]
    assert spans(merge_suggestions(rules, llm)) == [
        ("llm", 0, 4),
        ("rules", 10, 13),
        ("llm", 20, 25),
    ]


def test_touching_spans_do_not_overlap() -> None:
    assert spans(merge_suggestions([make(0, 3)], [make(3, 6, source="llm")])) == [
        ("rules", 0, 3),
        ("llm", 3, 6),
    ]


def test_same_span_and_replacement_is_a_duplicate_rules_wins() -> None:
    rules = [make(5, 8, replacement="the", confidence=0.85)]
    llm = [make(5, 8, source="llm", replacement="the", confidence=0.99)]
    assert merge_suggestions(rules, llm) == rules


def test_partial_overlap_keeps_rules_even_when_llm_is_more_confident() -> None:
    rules = [make(5, 10, confidence=0.7)]
    llm = [make(8, 14, source="llm", confidence=0.99)]
    assert merge_suggestions(rules, llm) == rules


def test_llm_inside_a_rules_span_is_dropped() -> None:
    rules = [make(5, 15, confidence=0.7)]
    llm = [make(7, 9, source="llm", confidence=0.99)]
    assert merge_suggestions(rules, llm) == rules


def test_llm_that_contains_rules_with_higher_confidence_wins() -> None:
    rules = [make(5, 8, confidence=0.85)]
    llm = [make(3, 12, source="llm", confidence=0.95)]
    assert merge_suggestions(rules, llm) == llm


def test_llm_that_contains_rules_needs_strictly_higher_confidence() -> None:
    rules = [make(5, 8, confidence=0.9)]
    assert merge_suggestions(rules, [make(3, 12, source="llm", confidence=0.9)]) == rules
    assert merge_suggestions(rules, [make(3, 12, source="llm", confidence=0.8)]) == rules


def test_same_span_different_replacement_follows_the_containment_rule() -> None:
    rules = [make(5, 8, replacement="the", confidence=0.85)]
    stronger = [make(5, 8, source="llm", replacement="tech", confidence=0.95)]
    weaker = [make(5, 8, source="llm", replacement="tech", confidence=0.8)]
    assert merge_suggestions(rules, stronger) == stronger
    assert merge_suggestions(rules, weaker) == rules


def test_llm_over_several_rules_must_beat_every_one() -> None:
    rules = [make(2, 5, confidence=0.75), make(8, 11, confidence=0.9)]
    beats_both = [make(0, 12, source="llm", confidence=0.95)]
    beats_one = [make(0, 12, source="llm", confidence=0.8)]
    assert merge_suggestions(rules, beats_both) == beats_both
    assert merge_suggestions(rules, beats_one) == rules


def test_llm_that_contains_one_rule_but_cuts_another_is_dropped() -> None:
    rules = [make(2, 5, confidence=0.7), make(8, 14, confidence=0.7)]
    llm = [make(0, 10, source="llm", confidence=0.99)]
    assert merge_suggestions(rules, llm) == rules


def test_overlaps_within_one_source_keep_the_more_confident() -> None:
    llm = [make(0, 10, source="llm", confidence=0.8), make(5, 12, source="llm", confidence=0.9)]
    assert spans(merge_suggestions([], llm)) == [("llm", 5, 12)]

    rules = [make(0, 10, confidence=0.9), make(5, 12, confidence=0.9), make(20, 22)]
    # A tie goes to the earlier suggestion.
    assert spans(merge_suggestions(rules, [])) == [("rules", 0, 10), ("rules", 20, 22)]


def test_exact_duplicates_within_a_source_collapse() -> None:
    llm = [make(0, 3, source="llm"), make(0, 3, source="llm")]
    assert len(merge_suggestions([], llm)) == 1


def test_inputs_are_not_modified() -> None:
    rules = [make(5, 8, confidence=0.85)]
    llm = [make(3, 12, source="llm", confidence=0.95)]
    merge_suggestions(rules, llm)
    assert len(rules) == 1
    assert len(llm) == 1


def test_result_never_overlaps_and_is_sorted() -> None:
    rng = random.Random(7)
    for _ in range(300):
        rules: list[Suggestion] = []
        llm: list[Suggestion] = []
        sources: tuple[Literal["rules", "llm"], ...] = ("rules", "llm")
        for bucket, source in zip((rules, llm), sources, strict=True):
            for _ in range(rng.randint(0, 6)):
                start = rng.randint(0, 40)
                bucket.append(
                    make(
                        start,
                        start + rng.randint(1, 8),
                        source=source,
                        replacement=rng.choice(["x", "y"]),
                        confidence=rng.choice([0.7, 0.8, 0.9, 0.95]),
                    )
                )
        merged = merge_suggestions(rules, llm)
        assert merged == sorted(merged, key=lambda s: (s.start, s.end))
        for i, first in enumerate(merged):
            for second in merged[i + 1 :]:
                assert not overlaps(first, second)
        # Every result came from an input.
        assert all(s in rules or s in llm for s in merged)
