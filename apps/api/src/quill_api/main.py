"""Application factory."""

import logging
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from redis.asyncio import Redis

from quill_api import __version__
from quill_api.config import Settings, get_settings
from quill_api.log import configure_logging, log_metrics
from quill_api.pipeline.check import CheckPipeline
from quill_api.pipeline.rewrite import Rewriter
from quill_api.pipeline.tone import ToneDetector
from quill_api.routers import check, health, rewrite, tone
from quill_api.services.cache import Cache
from quill_api.services.languagetool import LanguageToolClient
from quill_api.services.llm import LLMProvider, create_provider
from quill_api.services.ratelimit import RateLimiter

logger = logging.getLogger("quill_api")


def create_app(
    settings: Settings | None = None,
    *,
    http_client: httpx.AsyncClient | None = None,
    redis_client: Redis | None = None,
    llm_provider: LLMProvider | None = None,
) -> FastAPI:
    """Build the app. `http_client`, `redis_client` and `llm_provider` exist so tests can
    inject fakes; in production all three are created (and closed) by the lifespan."""
    settings = settings or get_settings()
    configure_logging(settings.log_level)

    @asynccontextmanager
    async def lifespan(app: FastAPI) -> AsyncIterator[None]:
        http = http_client or httpx.AsyncClient(timeout=httpx.Timeout(10.0, connect=3.0))
        redis = redis_client or Redis.from_url(
            settings.redis_url, socket_connect_timeout=2.0, socket_timeout=2.0
        )
        app.state.settings = settings
        app.state.languagetool = LanguageToolClient(
            settings.languagetool_url, http, settings.languagetool_disabled_rules
        )
        cache = Cache(redis)
        app.state.cache = cache
        app.state.rate_limiter = RateLimiter(redis, settings.rate_limit_per_minute)
        llm = llm_provider or create_provider(settings)
        if llm and not settings.llm_model_fast:
            logger.warning("llm pass of /check is off: LLM_MODEL_FAST is not set")
        app.state.check_pipeline = CheckPipeline(
            app.state.languagetool,
            cache=cache if settings.cache_enabled else None,
            cache_ttl_seconds=settings.cache_ttl_seconds,
            llm=llm,
            llm_model=settings.llm_model_fast,
            llm_timeout_seconds=settings.llm_timeout_seconds,
            rules_variant=settings.languagetool_disabled_rules,
        )
        app.state.tone_detector = ToneDetector(
            llm=llm,
            model=settings.llm_model_fast,
            timeout_seconds=settings.llm_timeout_seconds,
            cache=cache if settings.cache_enabled else None,
            cache_ttl_seconds=settings.cache_ttl_seconds,
        )
        app.state.rewriter = Rewriter(
            llm=llm,
            # The fast model stands in when no rewrite model is named.
            model=settings.llm_model_rewrite or settings.llm_model_fast,
            timeout_seconds=settings.llm_rewrite_timeout_seconds,
        )
        try:
            yield
        finally:
            if llm and llm_provider is None:
                await llm.aclose()
            if http_client is None:
                await http.aclose()
            if redis_client is None:
                await redis.aclose()

    app = FastAPI(title="Quill API", version=__version__, lifespan=lifespan)

    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origins,
        allow_origin_regex=settings.cors_allow_origin_regex,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "X-Client-Id"],
        expose_headers=["Retry-After"],
        allow_credentials=False,
    )

    @app.middleware("http")
    async def log_request(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        # Method, route, status and latency only. Bodies are never read here.
        started = time.perf_counter()
        response = await call_next(request)
        latency_ms = round((time.perf_counter() - started) * 1000, 1)
        log_metrics(
            logger,
            f"request {request.method} {request.url.path}",
            {"status": response.status_code, "latency_ms": latency_ms},
        )
        return response

    app.include_router(health.router)
    app.include_router(check.router)
    app.include_router(tone.router)
    app.include_router(rewrite.router)
    return app


app = create_app()
