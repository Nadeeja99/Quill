"""Request/response models. These define the API contract; the TypeScript types in
packages/shared are generated from the OpenAPI schema built from them."""

from typing import Literal

from pydantic import BaseModel


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    version: str
    languagetool: bool
    redis: bool
    llm_configured: bool
