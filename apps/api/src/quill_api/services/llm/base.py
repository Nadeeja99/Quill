"""The provider interface. To add a vendor: implement `LLMProvider` in a new module and
register it in factory.py."""

from typing import Protocol

from pydantic import BaseModel


class LLMError(Exception):
    """The model call failed, was blocked, or returned output that does not match the
    requested schema.

    Messages must never contain user text or model output: they are logged. Use a short
    fixed reason, optionally with the HTTP status code.
    """

    def __init__(self, reason: str, *, status_code: int | None = None) -> None:
        super().__init__(reason)
        self.reason = reason
        self.status_code = status_code


class LLMProvider(Protocol):
    @property
    def name(self) -> str:
        """Provider id as used in `LLM_PROVIDER`, e.g. "gemini"."""
        ...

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
        """One request that returns JSON matching `schema`, parsed and validated.

        Raises LLMError on any failure, including a timeout and a blocked or truncated
        response.
        """
        ...

    async def aclose(self) -> None:
        """Release network resources."""
        ...
