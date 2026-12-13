"""Redis-backed cache. Every operation fails soft: a Redis outage must never fail a request."""

import hashlib

from redis.asyncio import Redis
from redis.exceptions import RedisError


def digest_key(namespace: str, parts: tuple[str, ...]) -> str:
    """`quill:<namespace>:<sha256 of parts>`.

    Each part is length-prefixed, so ("ab", "c") and ("a", "bc") hash differently. The
    key holds no user text, only the digest.
    """
    digest = hashlib.sha256()
    for part in parts:
        data = part.encode("utf-8", "surrogatepass")
        digest.update(len(data).to_bytes(8, "big"))
        digest.update(data)
    return f"quill:{namespace}:{digest.hexdigest()}"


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
