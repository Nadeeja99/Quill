from typing import cast

import httpx
import pytest
import respx
from fakeredis import FakeAsyncRedis
from redis.asyncio import Redis
from redis.exceptions import ConnectionError as RedisConnectionError

from quill_api.config import Settings
from quill_api.services.ratelimit import WINDOW_SECONDS, RateLimiter, client_key
from tests.conftest import LT_URL, api_client, running_app

LANGUAGES = [{"name": "English (US)", "code": "en", "longCode": "en-US"}]
ID_A = "3f2b8c1e-aaaa-4bbb-8ccc-0123456789ab"
ID_B = "3f2b8c1e-dddd-4eee-8fff-0123456789ab"


# --- client_key -----------------------------------------------------------------------


def test_a_well_formed_client_id_names_the_client() -> None:
    assert client_key(ID_A, "10.0.0.1") == f"id:{ID_A}"


@pytest.mark.parametrize(
    "bad", [None, "", "short", "x" * 65, "has spaces in it", "semi;colon;id;x", "ünïcödé-id-1"]
)
def test_a_missing_or_malformed_client_id_falls_back_to_the_ip(bad: str | None) -> None:
    assert client_key(bad, "10.0.0.1") == "ip:10.0.0.1"
    assert client_key(bad, None) == "ip:unknown"


# --- RateLimiter ----------------------------------------------------------------------


async def test_allows_up_to_the_limit_then_refuses(redis: FakeAsyncRedis) -> None:
    limiter = RateLimiter(redis, 3)
    now = 1_000_000.0

    decisions = [await limiter.hit("id:a", now=now) for _ in range(5)]

    assert [d.allowed for d in decisions] == [True, True, True, False, False]
    assert [d.remaining for d in decisions] == [2, 1, 0, 0, 0]


async def test_clients_are_counted_separately(redis: FakeAsyncRedis) -> None:
    limiter = RateLimiter(redis, 1)
    now = 1_000_000.0
    assert (await limiter.hit("id:a", now=now)).allowed
    assert not (await limiter.hit("id:a", now=now)).allowed
    assert (await limiter.hit("id:b", now=now)).allowed


async def test_a_new_window_resets_the_count(redis: FakeAsyncRedis) -> None:
    limiter = RateLimiter(redis, 1)
    start = 1_000_020.0 + 20  # 1_000_020 starts a window; this is 20 s into it
    assert (await limiter.hit("id:a", now=start)).allowed

    refused = await limiter.hit("id:a", now=start + 10)
    assert not refused.allowed
    assert refused.retry_after == WINDOW_SECONDS - 30

    assert (await limiter.hit("id:a", now=start + 40)).allowed


async def test_keys_are_hashed_and_expire(redis: FakeAsyncRedis) -> None:
    await RateLimiter(redis, 5).hit(f"id:{ID_A}")
    [key] = await redis.keys("quill:rl:*")
    assert ID_A.encode() not in key
    assert 0 < await redis.ttl(key) <= WINDOW_SECONDS * 2


async def test_a_limit_of_zero_switches_limiting_off(redis: FakeAsyncRedis) -> None:
    limiter = RateLimiter(redis, 0)
    assert all([(await limiter.hit("id:a")).allowed for _ in range(50)])
    assert await redis.keys("*") == []


async def test_fails_open_when_redis_is_down() -> None:
    class BrokenRedis:
        def pipeline(self, transaction: bool = True) -> object:
            raise RedisConnectionError("refused")

    limiter = RateLimiter(cast(Redis, BrokenRedis()), 1)
    assert (await limiter.hit("id:a")).allowed
    assert (await limiter.hit("id:a")).allowed


# --- endpoints ------------------------------------------------------------------------


@pytest.fixture
def limited() -> Settings:
    return Settings(_env_file=None, languagetool_url=LT_URL, rate_limit_per_minute=2)


def mock_languagetool() -> None:
    respx.get(f"{LT_URL}/v2/languages").respond(200, json=LANGUAGES)
    respx.post(f"{LT_URL}/v2/check").respond(200, json={"matches": []})


async def post(
    client: httpx.AsyncClient, text: str, client_id: str | None = ID_A
) -> httpx.Response:
    headers = {"X-Client-Id": client_id} if client_id else {}
    return await client.post("/v1/check", json={"text": text}, headers=headers)


@respx.mock
async def test_third_request_in_a_minute_is_429_with_retry_after(
    limited: Settings, redis: FakeAsyncRedis
) -> None:
    mock_languagetool()
    async with running_app(limited, redis) as app, api_client(app) as client:
        statuses = [(await post(client, f"text {i}")).status_code for i in range(2)]
        refused = await post(client, "text 3")

    assert statuses == [200, 200]
    assert refused.status_code == 429
    assert 1 <= int(refused.headers["retry-after"]) <= WINDOW_SECONDS
    assert refused.json() == {"detail": "too many requests, slow down"}


@respx.mock
async def test_each_client_id_has_its_own_budget(limited: Settings, redis: FakeAsyncRedis) -> None:
    mock_languagetool()
    async with running_app(limited, redis) as app, api_client(app) as client:
        for i in range(2):
            await post(client, f"a {i}", ID_A)
        assert (await post(client, "a 3", ID_A)).status_code == 429
        assert (await post(client, "b 1", ID_B)).status_code == 200


@respx.mock
async def test_requests_without_a_usable_id_share_the_ip_budget(
    limited: Settings, redis: FakeAsyncRedis
) -> None:
    mock_languagetool()
    async with running_app(limited, redis) as app, api_client(app) as client:
        assert (await post(client, "one", None)).status_code == 200
        assert (await post(client, "two", "bad id!")).status_code == 200
        # A third junk id does not buy a fresh budget.
        assert (await post(client, "three", "another bad id")).status_code == 429


@respx.mock
async def test_all_v1_routes_share_the_budget_and_health_is_exempt(
    limited: Settings, redis: FakeAsyncRedis
) -> None:
    mock_languagetool()
    headers = {"X-Client-Id": ID_A}
    async with running_app(limited, redis) as app, api_client(app) as client:
        await client.post("/v1/check", json={"text": "one"}, headers=headers)
        await client.post("/v1/tone/detect", json={"text": "ok"}, headers=headers)
        rewrite = await client.post(
            "/v1/rewrite", json={"text": "123", "tone": "formal"}, headers=headers
        )
        health = [await client.get("/health", headers=headers) for _ in range(5)]

    assert rewrite.status_code == 429
    assert [response.status_code for response in health] == [200] * 5


@respx.mock
async def test_refused_requests_do_no_work(limited: Settings, redis: FakeAsyncRedis) -> None:
    respx.get(f"{LT_URL}/v2/languages").respond(200, json=LANGUAGES)
    route = respx.post(f"{LT_URL}/v2/check").respond(200, json={"matches": []})
    async with running_app(limited, redis) as app, api_client(app) as client:
        for i in range(5):
            await post(client, f"text {i}")
    assert route.call_count == 2


@respx.mock
async def test_cors_preflight_allows_the_client_id_header(client: httpx.AsyncClient) -> None:
    response = await client.options(
        "/v1/check",
        headers={
            "Origin": "chrome-extension://abcdefghijklmnopabcdefghijklmnop",
            "Access-Control-Request-Method": "POST",
            "Access-Control-Request-Headers": "content-type,x-client-id",
        },
    )
    assert response.status_code == 200
    assert "x-client-id" in response.headers["access-control-allow-headers"].lower()
