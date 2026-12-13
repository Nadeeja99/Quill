"""FastAPI dependencies that hand out the services created in the app lifespan."""

from typing import Annotated, cast

from fastapi import Depends, Request

from quill_api.config import Settings
from quill_api.pipeline.check import CheckPipeline
from quill_api.pipeline.rewrite import Rewriter
from quill_api.pipeline.tone import ToneDetector
from quill_api.services.cache import Cache
from quill_api.services.languagetool import LanguageToolClient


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


SettingsDep = Annotated[Settings, Depends(get_app_settings)]
LanguageToolDep = Annotated[LanguageToolClient, Depends(get_languagetool)]
CacheDep = Annotated[Cache, Depends(get_cache)]
CheckPipelineDep = Annotated[CheckPipeline, Depends(get_check_pipeline)]
ToneDetectorDep = Annotated[ToneDetector, Depends(get_tone_detector)]
RewriterDep = Annotated[Rewriter, Depends(get_rewriter)]
