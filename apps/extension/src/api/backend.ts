// Runs in the background service worker: turns a request message into an API call.
import {
  parseCheckResponse,
  type ApiErrorCode,
  type ApiRequestMessage,
  type ApiResponseMessage,
} from './messages';

export interface BackendDeps {
  baseUrl: string;
  fetch: typeof fetch;
  signal: AbortSignal;
}

function errorForStatus(status: number): ApiErrorCode {
  if (status === 413) return 'too_large';
  if (status === 429) return 'rate_limited';
  if (status === 400 || status === 422) return 'bad_request';
  return 'unavailable';
}

export async function handleApiRequest(
  request: ApiRequestMessage,
  { baseUrl, fetch, signal }: BackendDeps,
): Promise<ApiResponseMessage> {
  const body: { text: string; language?: string } = { text: request.text };
  if (request.language !== undefined) body.language = request.language;

  try {
    const response = await fetch(`${baseUrl.replace(/\/+$/, '')}/v1/check`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    });
    if (!response.ok) {
      return { ok: false, error: errorForStatus(response.status), status: response.status };
    }
    const suggestions = parseCheckResponse(await response.json());
    if (!suggestions) return { ok: false, error: 'bad_response' };
    return { ok: true, kind: 'check', suggestions };
  } catch {
    // Network failure, abort, or a body that is not JSON. Details are not logged:
    // error objects can carry the request, and the request carries user text.
    return { ok: false, error: signal.aborted ? 'aborted' : 'network' };
  }
}
