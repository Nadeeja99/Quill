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
