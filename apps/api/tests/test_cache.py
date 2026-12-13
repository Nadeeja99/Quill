from typing import cast

from fakeredis import FakeAsyncRedis
from redis.asyncio import Redis
from redis.exceptions import ConnectionError as RedisConnectionError

from quill_api.services.cache import Cache


class BrokenRedis:
    """Every command fails the way an unreachable Redis does."""

    async def ping(self) -> bool:
        raise RedisConnectionError("refused")

    async def get(self, key: str) -> bytes | None:
        raise RedisConnectionError("refused")

    async def set(self, key: str, value: str, ex: int | None = None) -> None:
        raise RedisConnectionError("refused")


async def test_set_then_get_round_trips_unicode(redis: FakeAsyncRedis) -> None:
    cache = Cache(redis)
    await cache.set("k", '{"text": "😀 මම"}', 60)
    assert await cache.get("k") == '{"text": "😀 මම"}'


async def test_miss_returns_none(redis: FakeAsyncRedis) -> None:
    assert await Cache(redis).get("missing") is None


async def test_entries_expire_after_the_ttl(redis: FakeAsyncRedis) -> None:
    await Cache(redis).set("k", "v", 86_400)
    assert 86_390 < await redis.ttl("k") <= 86_400


async def test_redis_outage_is_a_miss_not_an_error() -> None:
    cache = Cache(cast(Redis, BrokenRedis()))
    assert await cache.ping() is False
    assert await cache.get("k") is None
    await cache.set("k", "v", 60)  # must not raise
