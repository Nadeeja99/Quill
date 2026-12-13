from fastapi import APIRouter, HTTPException, status

from quill_api.deps import CheckPipelineDep, RateLimited, SettingsDep
from quill_api.schemas import CheckRequest, CheckResponse
from quill_api.services.languagetool import LanguageToolError

router = APIRouter(prefix="/v1", tags=["check"], dependencies=[RateLimited])


@router.post(
    "/check",
    responses={
        413: {"description": "Text is longer than the configured maximum."},
        429: {"description": "Too many requests from this client. See Retry-After."},
        503: {"description": "The grammar engine is unavailable."},
    },
)
async def check(
    body: CheckRequest, settings: SettingsDep, pipeline: CheckPipelineDep
) -> CheckResponse:
    """Writing suggestions for `text`, from the rules engine and (when configured) an
    LLM pass. `start`/`end` in each suggestion are UTF-16 code-unit offsets into the
    submitted text (JavaScript string indexing). Suggestions never overlap."""
    if len(body.text) > settings.max_text_chars:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"text is longer than {settings.max_text_chars} characters",
        )
    try:
        suggestions = await pipeline.run(body.text, body.language)
    except LanguageToolError as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="grammar engine unavailable"
        ) from exc
    return CheckResponse(suggestions=suggestions)
