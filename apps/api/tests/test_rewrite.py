import logging
from collections.abc import AsyncIterator
from typing import get_args

import httpx
import pytest
from fakeredis import FakeAsyncRedis

from quill_api.config import Settings
from quill_api.pipeline.rewrite import check_rewrite
from quill_api.prompts.rewrite import EXAMPLES, TEMPLATES, LLMRewriteOutput
from quill_api.prompts.rewrite.base import HARD_RULES
from quill_api.schemas import RewriteTone
from quill_api.services.llm import LLMError
from tests.conftest import LLM_MODEL, LT_URL, api_client, running_app
from tests.helpers import FakeLLM

TONES: tuple[RewriteTone, ...] = get_args(RewriteTone)
TEXT = "hey Dana, can't make the 3pm call.\nsee https://example.com/notes for details"
REWRITTEN = (
    "Hello Dana, I am unable to attend the 3pm call.\n"
    "Please see https://example.com/notes for details."
)


# --- prompts --------------------------------------------------------------------------


def test_there_is_one_template_per_tone() -> None:
    assert set(TEMPLATES) == set(TONES) == set(EXAMPLES)
    assert len(set(TEMPLATES.values())) == len(TONES)


@pytest.mark.parametrize("tone", TONES)
def test_template_names_its_tone_and_carries_the_hard_rules_and_two_examples(
    tone: RewriteTone,
) -> None:
    template = TEMPLATES[tone]
    assert f"You rewrite text in a {tone} tone" in template
    assert HARD_RULES in template
    assert len(EXAMPLES[tone]) == 2
    assert template.count("Input:\n<text>\n") == 2
    for example in EXAMPLES[tone]:
        assert example.text in template


@pytest.mark.parametrize("tone", TONES)
def test_the_examples_themselves_obey_the_hard_rules(tone: RewriteTone) -> None:
    for example in EXAMPLES[tone]:
        assert check_rewrite(example.text, example.rewritten) is None
        assert example.text != example.rewritten
    # At least one example per tone shows a text with several lines.
    assert any("\n" in example.text for example in EXAMPLES[tone])


# --- check_rewrite --------------------------------------------------------------------


def test_good_rewrite_passes() -> None:
    assert check_rewrite(TEXT, REWRITTEN) is None


@pytest.mark.parametrize(
    ("original", "rewritten", "reason"),
    [
        ("Meet at 3pm.", "   ", "empty"),
        ("Meet at 3pm.", "Meet at 4pm.", "protected_tokens"),  # number changed
        ("Meet at 3pm.", "Meet in the afternoon.", "protected_tokens"),  # number dropped
        ("Meet soon.", "Meet at 3pm.", "protected_tokens"),  # number invented
        ("It costs $1,450.", "It costs $1,540.", "protected_tokens"),
        ("See https://a.example/x now", "See https://b.example/x now", "protected_tokens"),
        ("Mail bob@a.example", "Mail the team", "protected_tokens"),
        ("Thanks @dana", "Thanks Dana", "protected_tokens"),
        ("Line one.\nLine two.", "Line one. Line two.", "line_breaks"),
        ("Line one.", "Line one.\n\nBest regards", "line_breaks"),
        ("Short note.", "Short note. " + "More words. " * 40, "too_long"),
    ],
)
def test_rewrites_that_break_a_hard_rule(original: str, rewritten: str, reason: str) -> None:
    assert check_rewrite(original, rewritten) == reason


def test_punctuation_next_to_a_protected_token_may_change() -> None:
    assert check_rewrite("see https://a.example/x.", "Please see (https://a.example/x)") is None
    assert check_rewrite("call at 3pm!", "Please call at 3pm.") is None


# --- endpoint -------------------------------------------------------------------------


@pytest.fixture
async def rewrite_client(
    redis: FakeAsyncRedis, fake_llm: FakeLLM
) -> AsyncIterator[httpx.AsyncClient]:
    settings = Settings(
        _env_file=None,
        languagetool_url=LT_URL,
        llm_model_fast=LLM_MODEL,
        llm_model_rewrite="test-rewrite-model",
    )
    async with running_app(settings, redis, fake_llm) as app, api_client(app) as client:
        yield client


@pytest.mark.parametrize("tone", TONES)
async def test_rewrite_uses_the_template_of_the_requested_tone(
    rewrite_client: httpx.AsyncClient, fake_llm: FakeLLM, tone: RewriteTone
) -> None:
    fake_llm.output = {"rewritten": REWRITTEN, "notes": None}

    response = await rewrite_client.post("/v1/rewrite", json={"text": TEXT, "tone": tone})

    assert response.status_code == 200
    assert response.json() == {"rewritten": REWRITTEN, "notes": None}
    [call] = fake_llm.calls
    assert call["system"] == TEMPLATES[tone]
    assert call["model"] == "test-rewrite-model"
    assert call["schema"] is LLMRewriteOutput
    assert call["user"] == f"<text>\n{TEXT}\n</text>"
    assert call["timeout_seconds"] == 30.0


async def test_fast_model_is_used_when_no_rewrite_model_is_set(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM
) -> None:
    fake_llm.output = {"rewritten": REWRITTEN}
    await llm_client.post("/v1/rewrite", json={"text": TEXT, "tone": "formal"})
    assert fake_llm.calls[0]["model"] == LLM_MODEL


async def test_outer_whitespace_is_kept_and_model_padding_removed(
    rewrite_client: httpx.AsyncClient, fake_llm: FakeLLM
) -> None:
    fake_llm.output = {"rewritten": f"\n {REWRITTEN}  \n", "notes": "  kept\n the  link "}

    response = await rewrite_client.post(
        "/v1/rewrite", json={"text": f"\n\n  {TEXT} \n", "tone": "formal"}
    )

    assert response.json() == {"rewritten": f"\n\n  {REWRITTEN} \n", "notes": "kept the link"}
    assert fake_llm.calls[0]["user"] == f"<text>\n{TEXT}\n</text>"


@pytest.mark.parametrize(
    "bad",
    [
        REWRITTEN.replace("3pm", "4pm"),
        REWRITTEN.replace("\n", " "),
        REWRITTEN.replace("https://example.com/notes", "the notes"),
        "",
    ],
)
async def test_rewrite_that_breaks_a_hard_rule_is_discarded_with_502(
    rewrite_client: httpx.AsyncClient, fake_llm: FakeLLM, bad: str
) -> None:
    fake_llm.output = {"rewritten": bad}

    response = await rewrite_client.post("/v1/rewrite", json={"text": TEXT, "tone": "formal"})

    assert response.status_code == 502
    assert "rewritten" not in response.json()


@pytest.mark.parametrize("text", ["", "  \n ", "12345 !!!"])
async def test_text_with_nothing_to_rewrite_comes_back_unchanged_without_an_llm_call(
    rewrite_client: httpx.AsyncClient, fake_llm: FakeLLM, text: str
) -> None:
    response = await rewrite_client.post("/v1/rewrite", json={"text": text, "tone": "concise"})
    assert response.json() == {"rewritten": text, "notes": None}
    assert fake_llm.calls == []


async def test_unknown_tone_is_422(rewrite_client: httpx.AsyncClient) -> None:
    response = await rewrite_client.post("/v1/rewrite", json={"text": TEXT, "tone": "angry"})
    assert response.status_code == 422


async def test_llm_failure_is_503(rewrite_client: httpx.AsyncClient, fake_llm: FakeLLM) -> None:
    fake_llm.error = LLMError("provider returned an error", status_code=429)
    response = await rewrite_client.post("/v1/rewrite", json={"text": TEXT, "tone": "formal"})
    assert response.status_code == 503


async def test_slow_llm_is_503(redis: FakeAsyncRedis) -> None:
    settings = Settings(
        _env_file=None,
        languagetool_url=LT_URL,
        llm_model_fast=LLM_MODEL,
        llm_rewrite_timeout_seconds=0.05,
    )
    slow = FakeLLM()
    slow.delay_seconds = 30
    async with running_app(settings, redis, slow) as app, api_client(app) as client:
        response = await client.post("/v1/rewrite", json={"text": TEXT, "tone": "formal"})
    assert response.status_code == 503
    assert slow.cancelled


async def test_without_an_llm_it_is_503(client: httpx.AsyncClient) -> None:
    response = await client.post("/v1/rewrite", json={"text": TEXT, "tone": "formal"})
    assert response.status_code == 503


async def test_text_over_the_limit_is_413(rewrite_client: httpx.AsyncClient) -> None:
    response = await rewrite_client.post(
        "/v1/rewrite", json={"text": "word " * 5000, "tone": "formal"}
    )
    assert response.status_code == 413


async def test_nothing_is_cached_and_no_text_is_logged(
    rewrite_client: httpx.AsyncClient,
    fake_llm: FakeLLM,
    redis: FakeAsyncRedis,
    caplog: pytest.LogCaptureFixture,
) -> None:
    fake_llm.output = {"rewritten": REWRITTEN, "notes": "Dana stays Dana."}
    with caplog.at_level(logging.DEBUG):
        await rewrite_client.post("/v1/rewrite", json={"text": TEXT, "tone": "formal"})
        fake_llm.output = {"rewritten": REWRITTEN.replace("3pm", "4pm")}
        await rewrite_client.post("/v1/rewrite", json={"text": TEXT, "tone": "formal"})

    # Only the rate-limit counter is in Redis: no copy of the text or the rewrite.
    assert [key for key in await redis.keys("*") if "quill:rl:" not in str(key)] == []
    assert len(fake_llm.calls) == 2
    logged = "\n".join(record.getMessage() for record in caplog.records)
    for fragment in ("Dana", "example.com", "unable", "3pm", "4pm"):
        assert fragment not in logged
    assert "rewrite tone=formal text_utf16_len=" in logged
    assert "rewrite rejected reason=protected_tokens" in logged
