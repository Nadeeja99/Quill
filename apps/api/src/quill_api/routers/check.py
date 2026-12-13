from fastapi import APIRouter, HTTPException, status

from quill_api.deps import LanguageToolDep, SettingsDep
from quill_api.pipeline.check import run_check
from quill_api.schemas import CheckRequest, CheckResponse
from quill_api.services.languagetool import LanguageToolError

router = APIRouter(prefix="/v1", tags=["check"])


@router.post(
    "/check",
    responses={
        413: {"description": "Text is longer than the configured maximum."},
        503: {"description": "The grammar engine is unavailable."},
    },
)
async def check(
    body: CheckRequest, settings: SettingsDep, languagetool: LanguageToolDep
) -> CheckResponse:
    """Grammar and spelling suggestions for `text`. `start`/`end` in each suggestion are
    UTF-16 code-unit offsets into the submitted text (JavaScript string indexing)."""
    if len(body.text) > settings.max_text_chars:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"text is longer than {settings.max_text_chars} characters",
        )
    try:
        suggestions = await run_check(body.text, body.language, languagetool)
    except LanguageToolError as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="grammar engine unavailable"
        ) from exc
    return CheckResponse(suggestions=suggestions)
