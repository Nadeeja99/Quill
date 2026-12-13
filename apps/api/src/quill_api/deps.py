"""FastAPI dependencies that hand out the services created in the app lifespan."""

import logging
from typing import Annotated, cast

from fastapi import Depends, HTTPException, Request, status

from quill_api.config import Settings
from quill_api.log import log_metrics
from quill_api.pipeline.check import CheckPipeline
from quill_api.pipeline.rewrite import Rewriter
from quill_api.pipeline.tone import ToneDetector
from quill_api.services.cache import Cache
from quill_api.services.languagetool import LanguageToolClient
from quill_api.services.ratelimit import RateLimiter, client_key

_logger = logging.getLogger("quill_api.ratelimit")


def get_app_settings(request: Request) -> Settings:
    return cast(Settings, request.app.state.settings)


def get_languagetool(request: Request) -> LanguageToolClient:
    return cast(LanguageToolClient, request.app.state.languagetool)


def get_cache(request: Request) -> Cache:
    return cast(Cache, request.app.state.cache)


def get_check_pipeline(request: Request) -> CheckPipeline:
    return cast(CheckPipeline, request.app.state.check_pipeline)


def get_tone_detector(request: Request) -> ToneDetector:
    return cast(ToneDetector, request.app.state.tone_detector)


def get_rewriter(request: Request) -> Rewriter:
    return cast(Rewriter, request.app.state.rewriter)


async def enforce_rate_limit(request: Request) -> None:
    """Dependency for the /v1 routes: 429 once a client is over its per-minute limit."""
    limiter = cast(RateLimiter, request.app.state.rate_limiter)
    key = client_key(
        request.headers.get("x-client-id"), request.client.host if request.client else None
    )
    decision = await limiter.hit(key)
    if not decision.allowed:
        log_metrics(_logger, "rate_limited", {"limit": decision.limit})
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            detail="too many requests, slow down",
            headers={"Retry-After": str(decision.retry_after)},
        )


SettingsDep = Annotated[Settings, Depends(get_app_settings)]
LanguageToolDep = Annotated[LanguageToolClient, Depends(get_languagetool)]
CacheDep = Annotated[Cache, Depends(get_cache)]
CheckPipelineDep = Annotated[CheckPipeline, Depends(get_check_pipeline)]
ToneDetectorDep = Annotated[ToneDetector, Depends(get_tone_detector)]
RewriterDep = Annotated[Rewriter, Depends(get_rewriter)]
RateLimited = Depends(enforce_rate_limit)
