"""Gemini provider, using Google's official `google-genai` SDK."""

import asyncio
from typing import Any

from google import genai
from google.genai import errors, types
from pydantic import BaseModel, ValidationError

from quill_api.services.llm.base import LLMError


class GeminiProvider:
    name = "gemini"

    def __init__(
        self,
        api_key: str,
        *,
        thinking_level: str | None = None,
        client: Any = None,
    ) -> None:
        """`client` lets tests pass a fake; in production the SDK client is built here."""
        self._client = client or genai.Client(api_key=api_key)
        self._thinking_level = thinking_level

    async def generate_json[T: BaseModel](
        self,
        *,
        model: str,
        system: str,
        user: str,
        schema: type[T],
        max_output_tokens: int,
        timeout_seconds: float,
    ) -> T:
        config = types.GenerateContentConfig(
            system_instruction=system,
            # Repeatable output: the same text should get the same findings and rewrite.
            temperature=0.0,
            max_output_tokens=max_output_tokens,
            response_mime_type="application/json",
            response_schema=schema,
        )
        if self._thinking_level:
            config.thinking_config = types.ThinkingConfig(
                thinking_level=types.ThinkingLevel(self._thinking_level.upper())
            )

        try:
            # The time limit is kept on this side. The SDK's own `http_options.timeout`
            # is also sent to Google as a server deadline, and the API answers 400 to
            # any deadline under 10 seconds.
            async with asyncio.timeout(timeout_seconds):
                response = await self._client.aio.models.generate_content(
                    model=model, contents=user, config=config
                )
        except TimeoutError:
            raise LLMError("request timed out") from None
        except errors.APIError as exc:
            # `from None`: the SDK error can carry the request, which holds user text.
            raise LLMError("provider returned an error", status_code=exc.code) from None
        except Exception as exc:
            # Timeouts and connection failures come from the HTTP library underneath the
            # SDK. Any failure here degrades the check to rules-only; it must not fail it.
            raise LLMError(f"request failed ({type(exc).__name__})") from None

        # `text` is None when the prompt was blocked or the model produced no text part.
        text = response.text
        if not text:
            raise LLMError("empty or blocked response")
        try:
            return schema.model_validate_json(text)
        except ValidationError:
            # Truncated output (token limit) lands here as invalid JSON.
            raise LLMError("response did not match the schema") from None

    async def aclose(self) -> None:
        await self._client.aio.aclose()
