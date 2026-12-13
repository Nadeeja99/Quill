import math

import pytest

from quill_api.pipeline.ids import suggestion_id
from quill_api.pipeline.validate import (
    MAX_ORIGINAL_CHARS,
    locate,
    tighten,
    validate_llm_suggestions,
)
from quill_api.prompts.check import LLMSuggestion
from quill_api.schemas import Suggestion
from tests.helpers import js_index, js_length, js_slice, llm_item


def raw(*items: dict[str, object]) -> list[LLMSuggestion]:
    return [LLMSuggestion.model_validate(item) for item in items]


def validate(text: str, *items: dict[str, object]) -> list[Suggestion]:
    return validate_llm_suggestions(text, raw(*items))[0]


# --- locate ---------------------------------------------------------------------------


def test_locate_unique_quote() -> None:
    assert locate("I has a apple.", "has", "") == 2


def test_locate_is_exact_no_case_or_fuzzy_match() -> None:
    assert locate("I has a apple.", "Has", "I has a apple.") is None
    assert locate("I has a apple.", "hass", "I has a apple.") is None
    assert locate("I has a apple.", "", "I has a apple.") is None


def test_locate_repeated_quote_uses_context() -> None:
    text = "The cat sat. The dog sat down."
    assert locate(text, "sat", "The dog sat down.") == text.index("sat", 10)
    assert locate(text, "sat", "The cat sat.") == text.index("sat")


def test_locate_repeated_quote_without_usable_context_is_dropped() -> None:
    text = "The cat sat. The dog sat down."
    assert locate(text, "sat", "") is None
    assert locate(text, "sat", "A bird sat.") is None  # context is not in the text


def test_locate_repeated_context_is_dropped() -> None:
    text = "It is to late. It is to late."
    assert locate(text, "to", "It is to late.") is None


def test_locate_quote_twice_inside_context_is_dropped() -> None:
    text = "He said that that was fine. I said that too."
    assert locate(text, "that", "He said that that was fine.") is None


def test_locate_matches_whole_words_only() -> None:
    text = "Meet me tomorrow to talk."
    # "to" also starts "tomorrow"; only the standalone word counts.
    assert locate(text, "to", "") == text.index(" to ") + 1
    assert locate("Please be thereby noon.", "there", "") is None


def test_locate_does_not_split_a_word_at_a_combining_mark() -> None:
    word = "පාසල්"  # ends with a combining mark (hal kirima)
    text = f"මම {word} යනවා"
    assert locate(text, word, "") == 3
    assert locate(text, word[:-1], "") is None


def test_locate_quote_with_punctuation_edges() -> None:
    text = "Well , that is odd."
    assert locate(text, "Well ,", "") == 0


# --- tighten --------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("original", "replacement", "expected"),
    [
        ("She go to school", "She goes to school", (4, "go", "goes")),
        ("a apple", "an apple", (0, "a", "an")),
        ("teh", "the", (0, "teh", "the")),
        ("I has a apple", "I have an apple", (2, "has a", "have an")),
        # Insertion: anchored to the following word.
        ("went store", "went to the store", (5, "store", "to the store")),
        # Deletion of a repeated word: both sides keep a word.
        ("very very good", "very good", (5, "very good", "good")),
        ("the the", "", (0, "the the", "")),
        ("a  b", "a b", (1, "  b", " b")),
        ("same words", "same words", (5, "words", "words")),
    ],
)
def test_tighten(original: str, replacement: str, expected: tuple[int, str, str]) -> None:
    assert tighten(original, replacement) == expected


# --- validate_llm_suggestions ---------------------------------------------------------


def test_offsets_are_utf16_after_emoji_and_sinhala() -> None:
    text = "😀 මම පාසල් 👍🏽 I has a apple and teh pear."
    suggestions = validate(text, llm_item("has", "have"), llm_item("teh", "the", kind="spelling"))

    assert [s.original for s in suggestions] == ["has", "teh"]
    for suggestion in suggestions:
        assert suggestion.start == js_index(text, suggestion.original)
        assert suggestion.end == suggestion.start + js_length(suggestion.original)
        assert js_slice(text, suggestion.start, suggestion.end) == suggestion.original
        assert suggestion.source == "llm"
    assert suggestions[0].start > text.index("has")  # code units, not code points


def test_emoji_inside_the_quote() -> None:
    text = "Greate job 🎉 team"
    [suggestion] = validate(text, llm_item("Greate job 🎉", "Great job 🎉", kind="spelling"))
    assert (suggestion.original, suggestion.replacement) == ("Greate", "Great")
    assert (suggestion.start, suggestion.end) == (0, 6)


def test_span_is_tightened_to_the_changed_words() -> None:
    text = "Yesterday I has a apple."
    [suggestion] = validate(text, llm_item("I has a apple", "I have an apple"))
    assert suggestion.original == "has a"
    assert suggestion.replacement == "have an"
    assert suggestion.start == text.index("has a")
    assert suggestion.end == suggestion.start + len("has a")


def test_confidence_threshold() -> None:
    text = "one teh two wrng three"
    suggestions, stats = validate_llm_suggestions(
        text,
        raw(
            llm_item("teh", "the", confidence=0.69),
            llm_item("wrng", "wrong", confidence=0.7),
        ),
    )
    assert [s.original for s in suggestions] == ["wrng"]
    assert (stats.received, stats.accepted, stats.low_confidence) == (2, 1, 1)


@pytest.mark.parametrize("confidence", [1.5, -0.1, math.nan, 95.0])
def test_out_of_range_confidence_is_invalid(confidence: float) -> None:
    suggestions, stats = validate_llm_suggestions(
        "one teh two", raw(llm_item("teh", "the", confidence=confidence))
    )
    assert suggestions == []
    assert stats.invalid == 1


def test_quote_that_is_missing_or_ambiguous_is_dropped() -> None:
    text = "The cat sat. The dog sat down."
    suggestions, stats = validate_llm_suggestions(
        text,
        raw(
            llm_item("sits", "sat"),  # not in the text
            llm_item("sat", "sits"),  # twice, no context
            llm_item("sat", "sits", context="The dog sat down."),  # placed by context
        ),
    )
    assert [(s.start, s.replacement) for s in suggestions] == [(text.index("sat", 10), "sits")]
    assert (stats.not_located, stats.accepted) == (2, 1)


@pytest.mark.parametrize(
    ("original", "replacement"),
    [
        ("teh", "teh"),  # no-op
        ("   ", " "),  # whitespace only
        ("2 dogs", "two dogs"),  # number changed
        ("at 5:30", "at 5.30"),  # time changed
        ("https://exmaple.com/a", "https://example.com/a"),  # URL changed
        ("bob@exmaple.com", "bob@example.com"),  # email changed
        ("@jon", "@john"),  # mention changed
        ("end.\nNext", "end. Next"),  # line break removed
    ],
)
def test_edits_that_must_never_be_suggested(original: str, replacement: str) -> None:
    text = f"Start {original} finish"
    suggestions, stats = validate_llm_suggestions(text, raw(llm_item(original, replacement)))
    assert suggestions == []
    assert stats.invalid == 1


def test_numbers_and_urls_may_sit_inside_an_unchanged_part() -> None:
    text = "I has 2 dogs, see https://example.com/a now"
    [suggestion] = validate(text, llm_item("I has 2 dogs,", "I have 2 dogs,"))
    assert (suggestion.original, suggestion.replacement) == ("has", "have")


def test_rewrite_sized_quote_is_dropped() -> None:
    long_quote = "word " * (MAX_ORIGINAL_CHARS // 5 + 1)
    text = f"{long_quote}end"
    assert validate(text, llm_item(long_quote, long_quote.replace("word", "term"))) == []


def test_explanation_is_normalised() -> None:
    text = "one teh two wrng"
    first, second = validate(
        text,
        llm_item("teh", "the", explanation="  Spelling\n mistake.  "),
        llm_item("wrng", "wrong", explanation="   ", kind="spelling"),
    )
    assert first.explanation == "Spelling mistake."
    assert second.explanation == "Possible spelling problem."


def test_ids_are_deterministic() -> None:
    text = "one teh two"
    [first] = validate(text, llm_item("teh", "the", kind="spelling"))
    [again] = validate(text, llm_item("teh", "the", kind="spelling"))
    assert first.id == again.id == suggestion_id("llm", "spelling", 4, 7, "the")


def test_stats_account_for_every_item() -> None:
    text = "one teh two wrng three teh"
    _, stats = validate_llm_suggestions(
        text,
        raw(
            llm_item("wrng", "wrong"),
            llm_item("teh", "the"),  # ambiguous
            llm_item("two", "two"),  # no-op
            llm_item("three", "tree", confidence=0.2),
        ),
    )
    assert stats.received == 4
    assert stats.accepted + stats.low_confidence + stats.not_located + stats.invalid == 4
