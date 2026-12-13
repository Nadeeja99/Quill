import logging

from fastapi import APIRouter, HTTPException, status

from quill_api.deps import RateLimited, SettingsDep, ToneDetectorDep
from quill_api.schemas import ToneDetectRequest, ToneDetectResponse
from quill_api.services.llm import LLMError

router = APIRouter(prefix="/v1", tags=["tone"], dependencies=[RateLimited])
logger = logging.getLogger("quill_api.tone")


@router.post(
    "/tone/detect",
    responses={
        413: {"description": "Text is longer than the configured maximum."},
        429: {"description": "Too many requests from this client. See Retry-After."},
        503: {"description": "The LLM is not configured or did not answer."},
    },
)
async def detect_tone(
    body: ToneDetectRequest, settings: SettingsDep, detector: ToneDetectorDep
) -> ToneDetectResponse:
    """How the text sounds: up to three tones, strongest first. Returns an empty list
    for text that is too short to judge."""
    if len(body.text) > settings.max_text_chars:
        raise HTTPException(
            status.HTTP_413_CONTENT_TOO_LARGE,
            detail=f"text is longer than {settings.max_text_chars} characters",
        )
    try:
        return ToneDetectResponse(tones=await detector.detect(body.text))
    except LLMError as exc:
        logger.warning("tone failed reason=%r status=%s", exc.reason, exc.status_code)
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="tone detection unavailable"
        ) from None
