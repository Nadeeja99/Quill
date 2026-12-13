"""Per-client rate limiting with a fixed one-minute window in Redis.

The client is named by the `X-Client-Id` header, a random id the extension makes up for
itself, with the caller's IP address as the fallback. The header is chosen by the client,
so this is fairness between well-behaved clients and a brake on runaway loops. It is not
a security control: a hostile client can rotate ids. Put a gateway in front for that.
"""

import hashlib
import re
import time
from dataclasses import dataclass

from redis.asyncio import Redis
from redis.exceptions import RedisError

WINDOW_SECONDS = 60
_CLIENT_ID = re.compile(r"^[A-Za-z0-9_-]{8,64}$")


@dataclass(frozen=True)
class RateLimitDecision:
    allowed: bool
    limit: int
    remaining: int
    # Seconds until the window ends. Meaningful when `allowed` is False.
    retry_after: int


def client_key(client_id: str | None, ip: str | None) -> str:
    """The identity to count requests for. A malformed id falls back to the IP, so a
    client cannot dodge the limit by sending junk."""
    if client_id and _CLIENT_ID.fullmatch(client_id):
        return f"id:{client_id}"
    return f"ip:{ip or 'unknown'}"


class RateLimiter:
    def __init__(self, redis: Redis, limit_per_minute: int) -> None:
        """`limit_per_minute` of 0 or less switches limiting off."""
        self._redis = redis
        self._limit = limit_per_minute

    async def hit(self, key: str, *, now: float | None = None) -> RateLimitDecision:
        """Count one request for `key` and say whether it may proceed.

        Fails open: when Redis is unavailable the request is allowed. Losing the limiter
        must not take the API down with it.
        """
        limit = self._limit
        if limit <= 0:
            return RateLimitDecision(True, limit, 0, 0)

        current = time.time() if now is None else now
        window = int(current // WINDOW_SECONDS)
        retry_after = max(1, int((window + 1) * WINDOW_SECONDS - current))
        # Hashed: neither client ids nor IP addresses are stored as Redis keys.
        digest = hashlib.sha256(key.encode()).hexdigest()[:32]
        redis_key = f"quill:rl:{digest}:{window}"
        try:
            async with self._redis.pipeline(transaction=True) as pipe:
                pipe.incr(redis_key)
                # Twice the window, so a key always outlives the window it counts.
                pipe.expire(redis_key, WINDOW_SECONDS * 2)
                count, _ = await pipe.execute()
        except (RedisError, OSError):
            return RateLimitDecision(True, limit, limit, 0)

        count = int(count)
        return RateLimitDecision(count <= limit, limit, max(0, limit - count), retry_after)
