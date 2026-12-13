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

/** Every suggestion type, for runtime validation of API responses. */
export const SUGGESTION_TYPES = [
  'spelling',
  'grammar',
  'punctuation',
  'clarity',
  'style',
] as const satisfies readonly SuggestionType[];

export const SUGGESTION_SOURCES = ['rules', 'llm'] as const satisfies readonly SuggestionSource[];
