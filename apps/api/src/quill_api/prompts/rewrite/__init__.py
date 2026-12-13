"""Rewrite prompts: one template per tone, each with two examples."""

from quill_api.prompts.rewrite import concise, confident, diplomatic, formal, friendly, persuasive
from quill_api.prompts.rewrite.base import (
    PROMPT_VERSION,
    Example,
    LLMRewriteOutput,
    build_user_prompt,
)
from quill_api.schemas import RewriteTone

TEMPLATES: dict[RewriteTone, str] = {
    "formal": formal.TEMPLATE,
    "friendly": friendly.TEMPLATE,
    "confident": confident.TEMPLATE,
    "concise": concise.TEMPLATE,
    "diplomatic": diplomatic.TEMPLATE,
    "persuasive": persuasive.TEMPLATE,
}

EXAMPLES: dict[RewriteTone, tuple[Example, Example]] = {
    "formal": formal.EXAMPLES,
    "friendly": friendly.EXAMPLES,
    "confident": confident.EXAMPLES,
    "concise": concise.EXAMPLES,
    "diplomatic": diplomatic.EXAMPLES,
    "persuasive": persuasive.EXAMPLES,
}

__all__ = ["EXAMPLES", "PROMPT_VERSION", "TEMPLATES", "LLMRewriteOutput", "build_user_prompt"]
