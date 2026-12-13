// Messages exchanged between content scripts and the background service worker.
// Content scripts never call the API themselves: every request goes over a port.
import {
  SUGGESTION_SOURCES,
  SUGGESTION_TYPES,
  type Suggestion,
  type SuggestionSource,
  type SuggestionType,
} from '@quill/shared';

/** One port per request. Disconnecting the port cancels the request. */
export const API_PORT_NAME = 'quill-api';

export interface CheckRequestMessage {
  kind: 'check';
  text: string;
  language?: string;
}

export type ApiRequestMessage = CheckRequestMessage;

export type ApiErrorCode =
  | 'aborted'
  | 'bad_request'
  | 'bad_response'
  | 'network'
  | 'rate_limited'
  | 'too_large'
  | 'unavailable';

export type ApiResponseMessage =
  | { ok: true; kind: 'check'; suggestions: Suggestion[] }
  | { ok: false; error: ApiErrorCode; status?: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isApiRequestMessage(value: unknown): value is ApiRequestMessage {
  if (!isRecord(value) || value.kind !== 'check' || typeof value.text !== 'string') return false;
  return value.language === undefined || typeof value.language === 'string';
}

function isSuggestion(value: unknown): value is Suggestion {
  if (!isRecord(value)) return false;
  const { id, start, end, original, replacement, type, explanation, confidence, source } = value;
  return (
    typeof id === 'string' &&
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    (start as number) >= 0 &&
    (start as number) < (end as number) &&
    typeof original === 'string' &&
    typeof replacement === 'string' &&
    typeof explanation === 'string' &&
    typeof confidence === 'number' &&
    SUGGESTION_TYPES.includes(type as SuggestionType) &&
    SUGGESTION_SOURCES.includes(source as SuggestionSource)
  );
}

/** Validates an API `/v1/check` body. Returns null when it does not match the contract. */
export function parseCheckResponse(body: unknown): Suggestion[] | null {
  if (!isRecord(body) || !Array.isArray(body.suggestions)) return null;
  const suggestions: unknown[] = body.suggestions;
  return suggestions.every(isSuggestion) ? suggestions : null;
}

export function isApiResponseMessage(value: unknown): value is ApiResponseMessage {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return false;
  if (!value.ok) return typeof value.error === 'string';
  return value.kind === 'check' && parseCheckResponse(value) !== null;
}
