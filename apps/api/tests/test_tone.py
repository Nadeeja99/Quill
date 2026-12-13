import logging

import httpx
import pytest
from fakeredis import FakeAsyncRedis

from quill_api.pipeline.tone import select_tones
from quill_api.prompts.tone_detect import SYSTEM_PROMPT, LLMToneOutput, LLMToneScore
from quill_api.schemas import ToneScore
from quill_api.services.llm import LLMError
from tests.conftest import LLM_MODEL
from tests.helpers import FakeLLM

TEXT = "Sorry to bother you, but could you possibly look at this?"


def scores(**values: float) -> dict[str, list[dict[str, object]]]:
    return {"tones": [{"label": label, "score": score} for label, score in values.items()]}


def raw(**values: float) -> list[LLMToneScore]:
    return LLMToneOutput.model_validate(scores(**values)).tones


# --- select_tones ---------------------------------------------------------------------


def test_select_orders_by_score_and_keeps_at_most_three() -> None:
    selected = select_tones(
        raw(formal=0.3, friendly=0.6, confident=0.25, unsure=0.9, blunt=0.0, neutral=0.1)
    )
    assert selected == [
        ToneScore(label="unsure", score=0.9),
        ToneScore(label="friendly", score=0.6),
        ToneScore(label="formal", score=0.3),
    ]


def test_select_drops_weak_tones_but_always_keeps_the_strongest() -> None:
    assert select_tones(raw(neutral=0.15, formal=0.1)) == [ToneScore(label="neutral", score=0.15)]
    assert select_tones(raw(blunt=0.8, formal=0.19)) == [ToneScore(label="blunt", score=0.8)]


def test_select_clamps_scores_and_merges_repeated_labels() -> None:
    items = [
        LLMToneScore(label="formal", score=1.7),
        LLMToneScore(label="friendly", score=-0.5),
        LLMToneScore(label="unsure", score=0.4),
        LLMToneScore(label="unsure", score=0.6),
        LLMToneScore(label="blunt", score=float("nan")),
    ]
    assert select_tones(items) == [
        ToneScore(label="formal", score=1.0),
        ToneScore(label="unsure", score=0.6),
    ]


def test_select_of_nothing_is_empty() -> None:
    assert select_tones([]) == []


# --- endpoint -------------------------------------------------------------------------


async def test_detect_returns_the_strongest_tones(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM
) -> None:
    fake_llm.output = scores(
        formal=0.1, friendly=0.6, confident=0.0, unsure=0.9, blunt=0.0, neutral=0.1
    )

    response = await llm_client.post("/v1/tone/detect", json={"text": TEXT})

    assert response.status_code == 200
    assert response.json() == {
        "tones": [{"label": "unsure", "score": 0.9}, {"label": "friendly", "score": 0.6}]
    }
    [call] = fake_llm.calls
    assert call["model"] == LLM_MODEL
    assert call["system"] == SYSTEM_PROMPT
    assert call["schema"] is LLMToneOutput
    assert call["user"] == f"<text>\n{TEXT}\n</text>"


@pytest.mark.parametrize("text", ["", "   ", "Hi", "ok thanks", "😀 👍"])
async def test_text_too_short_to_judge_returns_no_tones_without_an_llm_call(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM, text: str
) -> None:
    response = await llm_client.post("/v1/tone/detect", json={"text": text})
    assert response.json() == {"tones": []}
    assert fake_llm.calls == []


async def test_result_is_cached_without_storing_the_text(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM, redis: FakeAsyncRedis
) -> None:
    fake_llm.output = scores(blunt=0.8)

    first = await llm_client.post("/v1/tone/detect", json={"text": TEXT})
    second = await llm_client.post("/v1/tone/detect", json={"text": TEXT})
    await llm_client.post("/v1/tone/detect", json={"text": TEXT + " Thanks a lot."})

    assert first.json() == second.json()
    assert len(fake_llm.calls) == 2
    keys = await redis.keys("quill:tone:*")
    assert len(keys) == 2
    for key in keys:
        stored = str(await redis.get(key))
        assert "bother" not in stored
        assert 0 < await redis.ttl(key) <= 86_400


async def test_llm_failure_is_503_and_not_cached(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM, redis: FakeAsyncRedis
) -> None:
    fake_llm.error = LLMError("provider returned an error", status_code=500)
    response = await llm_client.post("/v1/tone/detect", json={"text": TEXT})
    assert response.status_code == 503
    assert await redis.keys("quill:tone:*") == []


async def test_without_an_llm_it_is_503(client: httpx.AsyncClient) -> None:
    response = await client.post("/v1/tone/detect", json={"text": TEXT})
    assert response.status_code == 503


async def test_text_over_the_limit_is_413(llm_client: httpx.AsyncClient) -> None:
    response = await llm_client.post("/v1/tone/detect", json={"text": "word " * 5000})
    assert response.status_code == 413


async def test_user_text_is_never_logged(
    llm_client: httpx.AsyncClient, fake_llm: FakeLLM, caplog: pytest.LogCaptureFixture
) -> None:
    fake_llm.output = scores(unsure=0.9)
    with caplog.at_level(logging.DEBUG):
        await llm_client.post("/v1/tone/detect", json={"text": TEXT})
        await llm_client.post("/v1/tone/detect", json={"text": TEXT})
    logged = "\n".join(record.getMessage() for record in caplog.records)
    assert "bother" not in logged
    assert "tone text_utf16_len=" in logged
    assert "cache_hit=True" in logged
