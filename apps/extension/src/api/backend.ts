// Runs in the background service worker: turns a request message into an API call.
import {
  parseCheckResponse,
  parseHealthResponse,
  parseRewriteResponse,
  parseToneResponse,
  type ApiErrorCode,
  type ApiRequestMessage,
  type ApiResponseMessage,
  type ApiSuccessMessage,
} from './messages';

export interface BackendDeps {
  baseUrl: string;
  fetch: typeof fetch;
  signal: AbortSignal;
  /** Sent as X-Client-Id so the API can rate-limit per installation. */
  clientId?: string | null;
}

function errorForStatus(status: number): ApiErrorCode {
  if (status === 413) return 'too_large';
  if (status === 429) return 'rate_limited';
  if (status === 400 || status === 422) return 'bad_request';
  if (status === 502) return 'rejected';
  return 'unavailable';
}

interface Route {
  path: string;
  /** JSON body of a POST. A route without one is a GET. */
  body?: Record<string, string>;
  /** Validates the response body; null when it does not match the contract. */
  parse(body: unknown): ApiSuccessMessage | null;
}

function routeFor(request: ApiRequestMessage): Route {
  switch (request.kind) {
    case 'health':
      return {
        path: '/health',
        parse: (json) => {
          const health = parseHealthResponse(json);
          return health && { ok: true, kind: 'health', ...health };
        },
      };
    case 'check': {
      const body: Record<string, string> = { text: request.text };
      if (request.language !== undefined) body.language = request.language;
      return {
        path: '/v1/check',
        body,
        parse: (json) => {
          const suggestions = parseCheckResponse(json);
          return suggestions && { ok: true, kind: 'check', suggestions };
        },
      };
    }
    case 'tone':
      return {
        path: '/v1/tone/detect',
        body: { text: request.text },
        parse: (json) => {
          const tones = parseToneResponse(json);
          return tones && { ok: true, kind: 'tone', tones };
        },
      };
    case 'rewrite':
      return {
        path: '/v1/rewrite',
        body: { text: request.text, tone: request.tone },
        parse: (json) => {
          const result = parseRewriteResponse(json);
          return result && { ok: true, kind: 'rewrite', ...result };
        },
      };
  }
}

export async function handleApiRequest(
  request: ApiRequestMessage,
  { baseUrl, fetch, signal, clientId }: BackendDeps,
): Promise<ApiResponseMessage> {
  const route = routeFor(request);
  const headers: Record<string, string> = {};
  if (clientId) headers['X-Client-Id'] = clientId;
  const init: RequestInit = { method: 'GET', headers, signal };
  if (route.body) {
    init.method = 'POST';
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(route.body);
  }
  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}${route.path}`, init);
    if (!response.ok) {
      return { ok: false, error: errorForStatus(response.status), status: response.status };
    }
    return route.parse(await response.json()) ?? { ok: false, error: 'bad_response' };
  } catch {
    // Network failure, abort, or a body that is not JSON. Details are not logged:
    // error objects can carry the request, and the request carries user text.
    return { ok: false, error: signal.aborted ? 'aborted' : 'network' };
  }
}
