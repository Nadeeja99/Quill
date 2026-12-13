// Friendly names for the generated API contract types.
// `generated.ts` is produced by `pnpm gen:types`; do not edit it by hand.
import type { components } from './generated';

export type { components, paths } from './generated';

type Schemas = components['schemas'];

export type HealthResponse = Schemas['HealthResponse'];
export type CheckRequest = Schemas['CheckRequest'];
export type CheckResponse = Schemas['CheckResponse'];
export type Suggestion = Schemas['Suggestion'];
export type SuggestionType = Suggestion['type'];
export type SuggestionSource = Suggestion['source'];

export type ToneDetectRequest = Schemas['ToneDetectRequest'];
export type ToneDetectResponse = Schemas['ToneDetectResponse'];
export type ToneScore = Schemas['ToneScore'];
export type ToneLabel = ToneScore['label'];
export type RewriteRequest = Schemas['RewriteRequest'];
export type RewriteResponse = Schemas['RewriteResponse'];
export type RewriteTone = RewriteRequest['tone'];

/** Every suggestion type, for runtime validation of API responses. */
export const SUGGESTION_TYPES = [
  'spelling',
  'grammar',
  'punctuation',
  'clarity',
  'style',
] as const satisfies readonly SuggestionType[];

export const SUGGESTION_SOURCES = ['rules', 'llm'] as const satisfies readonly SuggestionSource[];

/** Tones that /v1/tone/detect can report. */
export const TONE_LABELS = [
  'formal',
  'friendly',
  'confident',
  'unsure',
  'blunt',
  'neutral',
] as const satisfies readonly ToneLabel[];

/** Tones that /v1/rewrite can write in. */
export const REWRITE_TONES = [
  'formal',
  'friendly',
  'confident',
  'concise',
  'diplomatic',
  'persuasive',
] as const satisfies readonly RewriteTone[];
