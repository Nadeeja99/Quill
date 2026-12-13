import asyncio

from fastapi import APIRouter

from quill_api import __version__
from quill_api.deps import CacheDep, LanguageToolDep, SettingsDep
from quill_api.schemas import HealthResponse

router = APIRouter(tags=["health"])


@router.get("/health")
async def health(
    settings: SettingsDep, languagetool: LanguageToolDep, cache: CacheDep
) -> HealthResponse:
    """Liveness plus dependency status. Always 200 while the API process is up;
    `status` is "degraded" when LanguageTool or Redis is unreachable."""
    languagetool_ok, redis_ok = await asyncio.gather(languagetool.ping(), cache.ping())
    return HealthResponse(
        status="ok" if languagetool_ok and redis_ok else "degraded",
        version=__version__,
        languagetool=languagetool_ok,
        redis=redis_ok,
        llm_configured=settings.llm_configured,
    )
