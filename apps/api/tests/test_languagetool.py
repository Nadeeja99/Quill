import httpx
import pytest
import respx

from quill_api.pipeline.ids import suggestion_id
from quill_api.services.languagetool import (
    LanguageToolClient,
    LanguageToolError,
    map_matches,
)
from tests.helpers import js_index, lt_match

LT_URL = "http://languagetool.test"
LANGUAGES = [
    {"name": "English (US)", "code": "en", "longCode": "en-US"},
    {"name": "German", "code": "de", "longCode": "de-DE"},
]


def test_maps_offsets_original_and_first_replacement() -> None:
    text = "I has a apple."
    [suggestion] = map_matches(text, [lt_match(text, "has", ["have", "had"])])

    assert (suggestion.start, suggestion.end) == (2, 5)
    assert suggestion.original == "has"
    assert suggestion.replacement == "have"
    assert suggestion.source == "rules"
    assert suggestion.explanation == "Test message."


def test_offsets_after_emoji_stay_utf16_and_original_is_sliced_correctly() -> None:
    text = "😀 I has a apple."
    [suggestion] = map_matches(text, [lt_match(text, "has", ["have"])])

    assert (suggestion.start, suggestion.end) == (5, 8)  # JavaScript offsets
    assert suggestion.original == "has"


def test_sinhala_and_flag_emoji_before_the_match() -> None:
    text = "ශ්‍රී ලංකාව 🇱🇰 is a beautifull country"
    [suggestion] = map_matches(text, [lt_match(text, "beautifull", ["beautiful"])])

    assert suggestion.start == js_index(text, "beautifull")
    assert suggestion.end == suggestion.start + len("beautifull")
    assert suggestion.original == "beautifull"


@pytest.mark.parametrize(
    ("category", "issue_type", "expected"),
    [
        ("TYPOS", "misspelling", "spelling"),
        ("GRAMMAR", "grammar", "grammar"),
        ("PUNCTUATION", "typographical", "punctuation"),
        ("TYPOGRAPHY", "whitespace", "punctuation"),
        ("STYLE", "style", "style"),
        ("REDUNDANCY", "style", "clarity"),
        ("PLAIN_ENGLISH", "style", "clarity"),
        ("MISC", "misspelling", "spelling"),  # falls back to the issue type
        ("CASING", "typographical", "grammar"),
        ("CONFUSED_WORDS", "misspelling", "spelling"),
        ("COLLOCATIONS", "grammar", "grammar"),
        ("SOMETHING_NEW", "uncategorized", "grammar"),
    ],
)
def test_category_mapping(category: str, issue_type: str, expected: str) -> None:
    text = "some text here"
    [suggestion] = map_matches(
        text, [lt_match(text, "text", ["texts"], category=category, issue_type=issue_type)]
    )
    assert suggestion.type == expected


def test_rule_override_beats_category_and_issue_type() -> None:
    text = "a apple"
    [suggestion] = map_matches(
        text,
        [
            lt_match(
                text, "a", ["an"], rule_id="EN_A_VS_AN", category="MISC", issue_type="misspelling"
            )
        ],
    )
    assert suggestion.type == "grammar"


def test_drops_matches_without_a_usable_replacement() -> None:
    text = "one two three"
    matches = [
        lt_match(text, "one", []),  # nothing to offer
        lt_match(text, "two", ["two"]),  # no-op
        lt_match(text, "three", ["3"]),
    ]
    assert [s.original for s in map_matches(text, matches)] == ["three"]


def test_drops_matches_with_invalid_offsets() -> None:
    text = "a😀b"
    matches = [
        {"offset": 2, "length": 1, "replacements": [{"value": "x"}], "rule": {}},  # mid-pair
        {"offset": 3, "length": 9, "replacements": [{"value": "x"}], "rule": {}},  # past end
        {"offset": 1, "length": 0, "replacements": [{"value": "x"}], "rule": {}},  # empty
    ]
    assert map_matches(text, matches) == []


def test_empty_replacement_means_delete() -> None:
    text = "the the cat"
    [suggestion] = map_matches(text, [lt_match(text, "the ", [""])])
    assert suggestion.replacement == ""
    assert suggestion.original == "the "


def test_ids_are_deterministic_and_distinct() -> None:
    text = "teh teh"
    first, second = map_matches(
        text, [lt_match(text, "teh", ["the"]), lt_match(text, "teh", ["the"], occurrence=1)]
    )
    assert first.id != second.id
    assert first.id == suggestion_id("rules", "TEST_RULE", 0, 3, "the")
    assert map_matches(text, [lt_match(text, "teh", ["the"])])[0].id == first.id


@respx.mock
async def test_check_posts_form_and_maps_matches() -> None:
    text = "😀 I has a apple."
    respx.get(f"{LT_URL}/v2/languages").respond(200, json=LANGUAGES)
    route = respx.post(f"{LT_URL}/v2/check").respond(
        200, json={"matches": [lt_match(text, "has", ["have"])]}
    )
    async with httpx.AsyncClient() as http:
        client = LanguageToolClient(LT_URL, http, disabled_rules="EN_QUOTES,DASH_RULE")
        suggestions = await client.check(text, "en-US")

    assert [(s.start, s.end, s.replacement) for s in suggestions] == [(5, 8, "have")]
    form = dict(httpx.QueryParams(route.calls.last.request.content.decode()))
    assert form["text"] == text
    assert form["language"] == "en-US"
    assert form["level"] == "default"
    assert form["disabledRules"] == "EN_QUOTES,DASH_RULE"


@respx.mock
async def test_unsupported_language_skips_languagetool() -> None:
    respx.get(f"{LT_URL}/v2/languages").respond(200, json=LANGUAGES)
    check_route = respx.post(f"{LT_URL}/v2/check").respond(200, json={"matches": []})
    async with httpx.AsyncClient() as http:
        client = LanguageToolClient(LT_URL, http)
        assert await client.check("මම පාසල් යනවා", "si") == []

    assert not check_route.called


@respx.mock
async def test_language_list_is_fetched_once() -> None:
    languages_route = respx.get(f"{LT_URL}/v2/languages").respond(200, json=LANGUAGES)
    respx.post(f"{LT_URL}/v2/check").respond(200, json={"matches": []})
    async with httpx.AsyncClient() as http:
        client = LanguageToolClient(LT_URL, http)
        await client.check("one", "en-US")
        await client.check("two", "de")

    assert languages_route.call_count == 1


@respx.mock
async def test_server_error_raises_without_leaking_text() -> None:
    respx.get(f"{LT_URL}/v2/languages").respond(200, json=LANGUAGES)
    respx.post(f"{LT_URL}/v2/check").respond(500)
    async with httpx.AsyncClient() as http:
        client = LanguageToolClient(LT_URL, http)
        with pytest.raises(LanguageToolError) as excinfo:
            await client.check("my secret sentence", "en-US")

    assert "secret" not in str(excinfo.value)


@respx.mock
async def test_connection_error_raises() -> None:
    respx.get(f"{LT_URL}/v2/languages").mock(side_effect=httpx.ConnectError("refused"))
    async with httpx.AsyncClient() as http:
        client = LanguageToolClient(LT_URL, http)
        with pytest.raises(LanguageToolError):
            await client.check("text", "en-US")
