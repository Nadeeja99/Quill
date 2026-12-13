"""Redis-backed cache. Every operation fails soft: a Redis outage must never fail a request."""

from redis.asyncio import Redis
from redis.exceptions import RedisError


class Cache:
    def __init__(self, redis: Redis) -> None:
        self._redis = redis

    async def ping(self) -> bool:
        try:
            await self._redis.ping()
        except (RedisError, OSError):
            return False
        return True

    async def get(self, key: str) -> str | None:
        """The stored value, or None on a miss or when Redis is unavailable."""
        try:
            value = await self._redis.get(key)
        except (RedisError, OSError):
            return None
        if value is None:
            return None
        return value.decode("utf-8") if isinstance(value, bytes) else str(value)

    async def set(self, key: str, value: str, ttl_seconds: int) -> None:
        try:
            await self._redis.set(key, value, ex=ttl_seconds)
        except (RedisError, OSError):
            return
