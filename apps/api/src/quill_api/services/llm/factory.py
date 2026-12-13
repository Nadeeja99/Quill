"""Builds the provider named by `LLM_PROVIDER`."""

import logging

from quill_api.config import Settings
from quill_api.services.llm.base import LLMProvider

logger = logging.getLogger("quill_api.llm")


def create_provider(settings: Settings) -> LLMProvider | None:
    """The configured provider, or None when the LLM is off.

    The LLM is off (rules-only checks) when there is no API key or the provider name is
    unknown. Neither is fatal: the API still starts.
    """
    if settings.llm_api_key is None or not settings.llm_api_key.get_secret_value():
        logger.info("llm disabled: LLM_API_KEY is not set")
        return None

    provider = settings.llm_provider.strip().lower()
    if provider == "gemini":
        # Imported here so another provider's SDK is not loaded when it is not used.
        from quill_api.services.llm.gemini import GeminiProvider

        return GeminiProvider(
            settings.llm_api_key.get_secret_value(),
            timeout_seconds=settings.llm_timeout_seconds,
            thinking_level=settings.llm_thinking_level,
        )

    logger.warning("llm disabled: unknown LLM_PROVIDER (supported: gemini)")
    return None
