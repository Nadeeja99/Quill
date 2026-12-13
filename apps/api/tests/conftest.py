from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
import pytest
from fakeredis import FakeAsyncRedis
from fastapi import FastAPI

from quill_api.config import Settings
from quill_api.main import create_app
from quill_api.services.llm import LLMProvider
from tests.helpers import FakeLLM

LT_URL = "http://languagetool.test"
LLM_MODEL = "test-fast-model"


@pytest.fixture
def settings() -> Settings:
    # _env_file=None: tests never read a developer's real .env.
    return Settings(_env_file=None, languagetool_url=LT_URL)


@pytest.fixture
def llm_settings() -> Settings:
    return Settings(_env_file=None, languagetool_url=LT_URL, llm_model_fast=LLM_MODEL)


@pytest.fixture
async def redis() -> AsyncIterator[FakeAsyncRedis]:
    fake = FakeAsyncRedis()
    yield fake
    await fake.aclose()


@asynccontextmanager
async def running_app(
    settings: Settings, redis: FakeAsyncRedis, llm: LLMProvider | None = None
) -> AsyncIterator[FastAPI]:
    async with httpx.AsyncClient() as http:
        application = create_app(settings, http_client=http, redis_client=redis, llm_provider=llm)
        # ASGITransport does not run lifespan events, so enter the lifespan here.
        async with application.router.lifespan_context(application):
            yield application


@asynccontextmanager
async def api_client(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://api.test") as client:
        yield client


@pytest.fixture
async def app(settings: Settings, redis: FakeAsyncRedis) -> AsyncIterator[FastAPI]:
    """The app with no LLM configured: rules only."""
    async with running_app(settings, redis) as application:
        yield application


@pytest.fixture
async def client(app: FastAPI) -> AsyncIterator[httpx.AsyncClient]:
    async with api_client(app) as c:
        yield c


@pytest.fixture
def fake_llm() -> FakeLLM:
    return FakeLLM()


@pytest.fixture
async def llm_client(
    llm_settings: Settings, redis: FakeAsyncRedis, fake_llm: FakeLLM
) -> AsyncIterator[httpx.AsyncClient]:
    """A client for the app with `fake_llm` as its LLM provider."""
    async with (
        running_app(llm_settings, redis, fake_llm) as application,
        api_client(application) as c,
    ):
        yield c
