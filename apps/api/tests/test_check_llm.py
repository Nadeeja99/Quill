"""The /check pipeline with the LLM pass, the merge step and the cache."""

import asyncio
import logging

import httpx
import pytest
import respx
from fakeredis import FakeAsyncRedis

from quill_api.config import Settings
from quill_api.pipeline.check import cache_key
from quill_api.prompts.check import SYSTEM_PROMPT, LLMCheckOutput
from quill_api.services.llm import LLMError
from tests.conftest import LLM_MODEL, LT_URL, api_client, running_app
from tests.helpers import FakeLLM, js_index, js_slice, llm_item, lt_match

LANGUAGES = [{"name": "English (US)", "code": "en", "longCode": "en-US"}]
TEXT = "😀 I has a apple and their going home."


def mock_languagetool(matches: list[dict[str, object]]) -> respx.Route:
    respx.get(f"{LT_URL}/v2/languages").respond(200, json=LANGUAGES)
    return respx.post(f"{LT_URL}/v2/check").respond(200, json={"matches": matches})


async def check(
    client: httpx.AsyncClient, text: str = TEXT, **extra: str
) -> list[dict[str, object]]:
    response = await client.post("/v1/check", json={"text": text, **extra})
    assert response.status_code == 200
    suggestions: list[dict[str, object]] = response.json()["suggestions"]
    return suggestions


@respx.mock
async def test_rules_and_llm_suggestions_are_merged(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM
) -> None:
    mock_languagetool([lt_match(TEXT, "has", ["have"])])
    fake_llm.items = [
        llm_item("has", "have", confidence=0.99),  # same fix as the rules engine
        llm_item("their", "they're", confidence=0.9),
        llm_item("apple", "apples", confidence=0.4),  # below the threshold
        llm_item("pear", "pears"),  # not in the text
    ]

    suggestions = await check(llm_client)

    assert [(s["original"], s["replacement"], s["source"]) for s in suggestions] == [
        ("has", "have", "rules"),
        ("their", "they're", "llm"),
    ]
    llm = suggestions[1]
    assert llm["start"] == js_index(TEXT, "their")
    assert js_slice(TEXT, int(str(llm["start"])), int(str(llm["end"]))) == "their"


@respx.mock
async def test_llm_request_carries_the_text_language_and_fast_model(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM
) -> None:
    mock_languagetool([])

    await check(llm_client, language="en-GB")

    [call] = fake_llm.calls
    assert call["model"] == LLM_MODEL
    assert call["system"] == SYSTEM_PROMPT
    assert call["schema"] is LLMCheckOutput
    assert call["user"] == f"Language: en-GB\n<text>\n{TEXT}\n</text>"


@respx.mock
async def test_llm_is_skipped_for_text_without_letters(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM
) -> None:
    mock_languagetool([])
    assert await check(llm_client, "12345 !!! 😀") == []
    assert fake_llm.calls == []


@respx.mock
async def test_llm_checks_a_language_the_rules_engine_does_not_know(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM
) -> None:
    route = mock_languagetool([])
    await check(llm_client, "මම පාසල් යනවා", language="si")
    assert not route.called
    assert len(fake_llm.calls) == 1


@respx.mock
async def test_health_reports_the_llm_as_configured(llm_client: httpx.AsyncClient) -> None:
    respx.get(f"{LT_URL}/v2/languages").respond(200, json=[])
    assert (await llm_client.get("/health")).json()["llm_configured"] is True


# --- failure handling -----------------------------------------------------------------


@respx.mock
async def test_llm_error_degrades_to_rules_only_and_is_not_cached(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM
) -> None:
    route = mock_languagetool([lt_match(TEXT, "has", ["have"])])
    fake_llm.error = LLMError("provider returned an error", status_code=503)

    first = await check(llm_client)
    assert [s["source"] for s in first] == ["rules"]

    # The LLM recovers: the next identical request must reach it.
    fake_llm.error = None
    fake_llm.items = [llm_item("their", "they're")]
    second = await check(llm_client)

    assert [s["source"] for s in second] == ["rules", "llm"]
    assert route.call_count == 2
    assert len(fake_llm.calls) == 2


@respx.mock
async def test_llm_timeout_degrades_to_rules_only(redis: FakeAsyncRedis) -> None:
    settings = Settings(
        _env_file=None,
        languagetool_url=LT_URL,
        llm_model_fast=LLM_MODEL,
        llm_timeout_seconds=0.05,
    )
    slow_llm = FakeLLM()
    slow_llm.delay_seconds = 30
    slow_llm.items = [llm_item("their", "they're")]
    mock_languagetool([lt_match(TEXT, "has", ["have"])])

    async with running_app(settings, redis, slow_llm) as app, api_client(app) as client:
        suggestions = await check(client)

    assert [s["source"] for s in suggestions] == ["rules"]
    assert slow_llm.cancelled


@respx.mock
async def test_rules_engine_outage_is_503_and_cancels_the_llm_call(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM
) -> None:
    respx.get(f"{LT_URL}/v2/languages").respond(200, json=LANGUAGES)

    async def fail_after_the_llm_call_started(request: httpx.Request) -> httpx.Response:
        await asyncio.sleep(0.05)
        raise httpx.ConnectError("refused")

    respx.post(f"{LT_URL}/v2/check").mock(side_effect=fail_after_the_llm_call_started)
    fake_llm.delay_seconds = 30

    response = await llm_client.post("/v1/check", json={"text": TEXT})

    assert response.status_code == 503
    assert len(fake_llm.calls) == 1
    assert fake_llm.cancelled


@respx.mock
async def test_llm_is_off_without_a_fast_model(redis: FakeAsyncRedis, settings: Settings) -> None:
    llm = FakeLLM()
    mock_languagetool([])
    async with running_app(settings, redis, llm) as app, api_client(app) as client:
        await check(client)
        health = (await client.get("/health")).json()
    assert llm.calls == []
    assert health["llm_configured"] is False


# --- cache ----------------------------------------------------------------------------


@respx.mock
async def test_second_identical_request_is_served_from_the_cache(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM, redis: FakeAsyncRedis
) -> None:
    route = mock_languagetool([lt_match(TEXT, "has", ["have"])])
    fake_llm.items = [llm_item("their", "they're")]

    first = await check(llm_client)
    second = await check(llm_client)

    assert first == second
    assert len(first) == 2
    assert route.call_count == 1
    assert len(fake_llm.calls) == 1
    [key] = await redis.keys("quill:check:*")
    assert 0 < await redis.ttl(key) <= 86_400


@respx.mock
async def test_cache_is_keyed_by_text_and_language(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM
) -> None:
    respx.get(f"{LT_URL}/v2/languages").respond(
        200, json=[*LANGUAGES, {"name": "English (GB)", "code": "en", "longCode": "en-GB"}]
    )
    route = respx.post(f"{LT_URL}/v2/check").respond(200, json={"matches": []})

    await check(llm_client)
    await check(llm_client, language="en-GB")
    await check(llm_client, TEXT + " More.")

    assert route.call_count == 3
    assert len(fake_llm.calls) == 3


@respx.mock
async def test_rules_only_results_are_cached_too(client: httpx.AsyncClient) -> None:
    route = mock_languagetool([lt_match(TEXT, "has", ["have"])])
    assert await check(client) == await check(client)
    assert route.call_count == 1


@respx.mock
async def test_cache_can_be_switched_off(redis: FakeAsyncRedis) -> None:
    settings = Settings(_env_file=None, languagetool_url=LT_URL, cache_enabled=False)
    route = mock_languagetool([])
    async with running_app(settings, redis) as app, api_client(app) as client:
        await check(client)
        await check(client)
    assert route.call_count == 2
    assert await redis.keys("quill:check:*") == []


@respx.mock
async def test_unreadable_cache_entry_is_treated_as_a_miss(
    client: httpx.AsyncClient, redis: FakeAsyncRedis, settings: Settings
) -> None:
    route = mock_languagetool([lt_match(TEXT, "has", ["have"])])
    key = cache_key(TEXT, "en-US", (settings.languagetool_disabled_rules, ""))
    await redis.set(key, "not json")

    suggestions = await check(client)

    assert [s["original"] for s in suggestions] == ["has"]
    assert route.call_count == 1


def test_cache_key_is_a_digest_of_every_input() -> None:
    base = cache_key("some text", "en-US", ("rules", "gemini:model-a"))
    assert base == cache_key("some text", "en-US", ("rules", "gemini:model-a"))
    assert base.startswith("quill:check:")
    assert len(base) == len("quill:check:") + 64
    assert "some text" not in base
    others = {
        cache_key("some text!", "en-US", ("rules", "gemini:model-a")),
        cache_key("some text", "en-GB", ("rules", "gemini:model-a")),
        cache_key("some text", "en-US", ("rules", "gemini:model-b")),
        cache_key("some text", "en-US", ("other", "gemini:model-a")),
    }
    assert base not in others
    assert len(others) == 4
    # Length-prefixed parts: moving a character between fields changes the key.
    assert cache_key("ab", "c", ()) != cache_key("a", "bc", ())


# --- privacy --------------------------------------------------------------------------


@respx.mock
async def test_user_text_and_model_output_are_never_logged(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM, caplog: pytest.LogCaptureFixture
) -> None:
    text = "Zanzibar sekret sentense about there plans."
    mock_languagetool([lt_match(text, "sekret", ["secret"])])
    fake_llm.items = [
        llm_item("there", "their", context=text, explanation="Possessive needed: xylophone."),
        llm_item("sentense", "sentence", confidence=0.3),
    ]

    with caplog.at_level(logging.DEBUG):
        await check(llm_client, text)  # miss
        await check(llm_client, text)  # hit
        fake_llm.error = LLMError("provider returned an error", status_code=429)
        await check(llm_client, text + " Extra wurds.")  # LLM failure

    logged = "\n".join(record.getMessage() for record in caplog.records)
    for fragment in ("Zanzibar", "sekret", "sentense", "secret", "their", "xylophone", "wurds"):
        assert fragment not in logged
    assert "llm_accepted=1" in logged
    assert "llm_low_confidence=1" in logged
    assert "cache_hit=True" in logged
    assert "llm check failed reason='provider returned an error' status=429" in logged
