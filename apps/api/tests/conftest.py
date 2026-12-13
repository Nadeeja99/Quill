from collections.abc import AsyncIterator

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from fastapi import FastAPI

from quill_api.config import Settings
from quill_api.main import create_app

LT_URL = "http://languagetool.test"


@pytest.fixture
def settings() -> Settings:
    # _env_file=None: tests never read a developer's real .env.
    return Settings(_env_file=None, languagetool_url=LT_URL)


@pytest.fixture
async def app(settings: Settings) -> AsyncIterator[FastAPI]:
    redis = FakeAsyncRedis()
    async with httpx.AsyncClient() as http:
        application = create_app(settings, http_client=http, redis_client=redis)
        # ASGITransport does not run lifespan events, so enter the lifespan here.
        async with application.router.lifespan_context(application):
            yield application
    await redis.aclose()


@pytest.fixture
async def client(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as c:
        yield c
