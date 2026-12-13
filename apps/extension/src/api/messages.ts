// Messages exchanged between content scripts and the background service worker.
// Content scripts never call the API themselves: every request goes over a port.
import {
  REWRITE_TONES,
  SUGGESTION_SOURCES,
  SUGGESTION_TYPES,
  TONE_LABELS,
  type RewriteTone,
  type Suggestion,
  type SuggestionSource,
  type SuggestionType,
  type ToneLabel,
  type ToneScore,
} from '@quill/shared';

/** One port per request. Disconnecting the port cancels the request. */
export const API_PORT_NAME = 'quill-api';

export interface CheckRequestMessage {
  kind: 'check';
  text: string;
  language?: string;
}

export interface ToneRequestMessage {
  kind: 'tone';
  text: string;
}

export interface RewriteRequestMessage {
  kind: 'rewrite';
  text: string;
  tone: RewriteTone;
}

export type ApiRequestMessage = CheckRequestMessage | ToneRequestMessage | RewriteRequestMessage;

export type ApiErrorCode =
  | 'aborted'
  | 'bad_request'
  | 'bad_response'
  | 'network'
  | 'rate_limited'
  /** The API discarded a rewrite because it changed a number, link or line break. */
  | 'rejected'
  | 'too_large'
  | 'unavailable';

export interface RewriteResult {
  rewritten: string;
  notes: string | null;
}

export type ApiSuccessMessage =
  | { ok: true; kind: 'check'; suggestions: Suggestion[] }
  | { ok: true; kind: 'tone'; tones: ToneScore[] }
  | ({ ok: true; kind: 'rewrite' } & RewriteResult);

export type ApiResponseMessage =
  ApiSuccessMessage | { ok: false; error: ApiErrorCode; status?: number };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isApiRequestMessage(value: unknown): value is ApiRequestMessage {
  if (!isRecord(value) || typeof value.text !== 'string') return false;
  switch (value.kind) {
    case 'check':
      return value.language === undefined || typeof value.language === 'string';
    case 'tone':
      return true;
    case 'rewrite':
      return REWRITE_TONES.includes(value.tone as RewriteTone);
    default:
      return false;
  }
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

function isToneScore(value: unknown): value is ToneScore {
  return (
    isRecord(value) &&
    TONE_LABELS.includes(value.label as ToneLabel) &&
    typeof value.score === 'number' &&
    value.score >= 0 &&
    value.score <= 1
  );
}

/** Validates an API `/v1/tone/detect` body. */
export function parseToneResponse(body: unknown): ToneScore[] | null {
  if (!isRecord(body) || !Array.isArray(body.tones)) return null;
  const tones: unknown[] = body.tones;
  return tones.every(isToneScore) ? tones : null;
}

/** Validates an API `/v1/rewrite` body. */
export function parseRewriteResponse(body: unknown): RewriteResult | null {
  if (!isRecord(body) || typeof body.rewritten !== 'string') return null;
  const { notes } = body;
  if (notes !== undefined && notes !== null && typeof notes !== 'string') return null;
  return { rewritten: body.rewritten, notes: notes ?? null };
}

export function isApiResponseMessage(value: unknown): value is ApiResponseMessage {
  if (!isRecord(value) || typeof value.ok !== 'boolean') return false;
  if (!value.ok) return typeof value.error === 'string';
  switch (value.kind) {
    case 'check':
      return parseCheckResponse(value) !== null;
    case 'tone':
      return parseToneResponse(value) !== null;
    case 'rewrite':
      return parseRewriteResponse(value) !== null && value.notes !== undefined;
    default:
      return false;
  }
}
