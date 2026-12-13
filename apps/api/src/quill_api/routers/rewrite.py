import logging

from fastapi import APIRouter, HTTPException, status

from quill_api.deps import RateLimited, RewriterDep, SettingsDep
from quill_api.pipeline.rewrite import RewriteRejectedError
from quill_api.schemas import RewriteRequest, RewriteResponse
from quill_api.services.llm import LLMError

router = APIRouter(prefix="/v1", tags=["rewrite"], dependencies=[RateLimited])
logger = logging.getLogger("quill_api.rewrite")


@router.post(
    "/rewrite",
    responses={
        413: {"description": "Text is longer than the configured maximum."},
        429: {"description": "Too many requests from this client. See Retry-After."},
        502: {"description": "The rewrite broke a hard rule and was discarded."},
        503: {"description": "The LLM is not configured or did not answer."},
    },
)
async def rewrite(
    body: RewriteRequest, settings: SettingsDep, rewriter: RewriterDep
) -> RewriteResponse:
    """The text rewritten in the requested tone. Meaning, names, numbers, dates, URLs
    and line breaks are preserved; a result that changes a number, URL or line break is
    rejected with 502 instead of being returned."""
    if len(body.text) > settings.max_text_chars:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"text is longer than {settings.max_text_chars} characters",
        )
    try:
        return await rewriter.rewrite(body.text, body.tone)
    except RewriteRejectedError:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="rewrite discarded: it changed protected content"
        ) from None
    except LLMError as exc:
        logger.warning("rewrite failed reason=%r status=%s", exc.reason, exc.status_code)
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="rewrite unavailable"
        ) from None
