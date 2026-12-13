import logging

import httpx
import pytest
import respx

from quill_api.config import Settings
from tests.conftest import LT_URL
from tests.helpers import js_index, lt_match

LANGUAGES = [{"name": "English (US)", "code": "en", "longCode": "en-US"}]


def mock_languagetool(text: str, matches: list[dict[str, object]]) -> respx.Route:
    respx.get(f"{LT_URL}/v2/languages").respond(200, json=LANGUAGES)
    return respx.post(f"{LT_URL}/v2/check").respond(200, json={"matches": matches})


@respx.mock
async def test_check_returns_suggestions_matching_the_contract(
    client: httpx.AsyncClient,
) -> None:
    text = "😀 I has a apple and teh pear."
    mock_languagetool(
        text,
        [
            # Deliberately out of order: the endpoint sorts by position.
            lt_match(text, "teh", ["the"], category="TYPOS", issue_type="misspelling"),
            lt_match(text, "has", ["have"]),
        ],
    )

    response = await client.post("/v1/check", json={"text": text})

    assert response.status_code == 200
    suggestions = response.json()["suggestions"]
    assert [s["original"] for s in suggestions] == ["has", "teh"]
    first = suggestions[0]
    assert set(first) == {
        "id",
        "start",
        "end",
        "original",
        "replacement",
        "type",
        "explanation",
        "confidence",
        "source",
    }
    assert first["start"] == js_index(text, "has") == 5
    assert first["end"] == 8
    assert first["type"] == "grammar"
    assert first["source"] == "rules"
    assert 0.0 <= first["confidence"] <= 1.0
    assert suggestions[1]["type"] == "spelling"


@respx.mock
async def test_blank_text_returns_nothing_without_calling_languagetool(
    client: httpx.AsyncClient,
) -> None:
    route = mock_languagetool("", [])

    response = await client.post("/v1/check", json={"text": "   \n\t "})

    assert response.status_code == 200
    assert response.json() == {"suggestions": []}
    assert not route.called


@respx.mock
async def test_default_language_is_en_us(client: httpx.AsyncClient) -> None:
    route = mock_languagetool("hello", [])

    await client.post("/v1/check", json={"text": "hello"})

    form = dict(httpx.QueryParams(route.calls.last.request.content.decode()))
    assert form["language"] == "en-US"


@respx.mock
async def test_unsupported_language_returns_empty_list(client: httpx.AsyncClient) -> None:
    route = mock_languagetool("x", [])

    response = await client.post("/v1/check", json={"text": "මම පාසල් යනවා", "language": "si"})

    assert response.status_code == 200
    assert response.json() == {"suggestions": []}
    assert not route.called


@respx.mock
async def test_languagetool_outage_returns_503(client: httpx.AsyncClient) -> None:
    respx.get(f"{LT_URL}/v2/languages").respond(200, json=LANGUAGES)
    respx.post(f"{LT_URL}/v2/check").mock(side_effect=httpx.ConnectError("refused"))

    response = await client.post("/v1/check", json={"text": "some text"})

    assert response.status_code == 503


async def test_text_over_the_limit_returns_413(
    client: httpx.AsyncClient, settings: Settings
) -> None:
    response = await client.post("/v1/check", json={"text": "a" * (settings.max_text_chars + 1)})
    assert response.status_code == 413


async def test_missing_text_returns_422(client: httpx.AsyncClient) -> None:
    response = await client.post("/v1/check", json={"language": "en-US"})
    assert response.status_code == 422


@respx.mock
async def test_user_text_is_never_logged(
    client: httpx.AsyncClient, caplog: pytest.LogCaptureFixture
) -> None:
    text = "Zanzibar-flavoured sekret sentense."
    mock_languagetool(text, [lt_match(text, "sekret", ["secret"])])

    with caplog.at_level(logging.DEBUG):
        response = await client.post("/v1/check", json={"text": text})

    assert response.status_code == 200
    logged = "\n".join(record.getMessage() for record in caplog.records)
    for fragment in ("Zanzibar", "sekret", "sentense", "secret"):
        assert fragment not in logged
    assert "text_utf16_len=" in logged
