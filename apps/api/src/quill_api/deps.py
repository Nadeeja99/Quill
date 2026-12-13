"""FastAPI dependencies that hand out the services created in the app lifespan."""

from typing import Annotated, cast

from fastapi import Depends, Request

from quill_api.config import Settings
from quill_api.pipeline.check import CheckPipeline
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


SettingsDep = Annotated[Settings, Depends(get_app_settings)]
LanguageToolDep = Annotated[LanguageToolClient, Depends(get_languagetool)]
CacheDep = Annotated[Cache, Depends(get_cache)]
CheckPipelineDep = Annotated[CheckPipeline, Depends(get_check_pipeline)]
