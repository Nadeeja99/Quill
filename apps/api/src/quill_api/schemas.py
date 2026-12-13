"""Request/response models. These define the API contract; the TypeScript types in
packages/shared are generated from the OpenAPI schema built from them."""

from typing import Literal

from pydantic import BaseModel, Field

SuggestionType = Literal["spelling", "grammar", "punctuation", "clarity", "style"]
SuggestionSource = Literal["rules", "llm"]
ToneLabel = Literal["formal", "friendly", "confident", "unsure", "blunt", "neutral"]
RewriteTone = Literal["formal", "friendly", "confident", "concise", "diplomatic", "persuasive"]


class HealthResponse(BaseModel):
    status: Literal["ok", "degraded"]
    version: str
    languagetool: bool
    redis: bool
    llm_configured: bool


class CheckRequest(BaseModel):
    text: str
    language: str | None = Field(
        default=None,
        description='BCP 47 code such as "en-US", or "auto". Defaults to "en-US".',
        max_length=20,
    )


class Suggestion(BaseModel):
    id: str
    start: int = Field(description="UTF-16 code-unit offset into the submitted text, inclusive.")
    end: int = Field(description="UTF-16 code-unit offset into the submitted text, exclusive.")
    original: str
    replacement: str
    type: SuggestionType
    explanation: str
    confidence: float = Field(ge=0.0, le=1.0)
    source: SuggestionSource


class CheckResponse(BaseModel):
    suggestions: list[Suggestion]


class ToneDetectRequest(BaseModel):
    text: str


class ToneScore(BaseModel):
    label: ToneLabel
    score: float = Field(ge=0.0, le=1.0, description="How strongly the text shows this tone.")


class ToneDetectResponse(BaseModel):
    tones: list[ToneScore] = Field(
        description="Strongest first, at most three. Empty when the text is too short to judge."
    )


class RewriteRequest(BaseModel):
    text: str
    tone: RewriteTone


class RewriteResponse(BaseModel):
    rewritten: str
    notes: str | None = Field(
        default=None, description="Set only when the model could not fully follow the request."
    )
