// Runs in the content script: sends a request to the background service worker over a
// port and waits for the answer. Aborting the signal disconnects the port, which makes
// the service worker abort its fetch.
import type { RewriteTone, Suggestion, ToneScore } from '@quill/shared';
import {
  isApiResponseMessage,
  type ApiErrorCode,
  type ApiRequestMessage,
  type ApiSuccessMessage,
  type HealthInfo,
  type RewriteResult,
} from './messages';

/** The part of `runtime.Port` this module needs (lets tests pass a fake). */
export interface PortLike {
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: { addListener(listener: (message: unknown) => void): void };
  onDisconnect: { addListener(listener: () => void): void };
}

export type PortConnector = () => PortLike;

export class ApiError extends Error {
  constructor(
    readonly code: ApiErrorCode,
    readonly status?: number,
  ) {
    super(`Quill API request failed: ${code}`);
    this.name = 'ApiError';
  }
}

export function requestOverPort(
  connect: PortConnector,
  request: ApiRequestMessage,
  signal: AbortSignal,
): Promise<ApiSuccessMessage> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new ApiError('aborted'));
      return;
    }

    let port: PortLike;
    try {
      // Throws when the extension was reloaded and this content script is orphaned.
      port = connect();
    } catch {
      reject(new ApiError('unavailable'));
      return;
    }

    let settled = false;
    const finish = (run: () => void): void => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      run();
    };
    const onAbort = (): void => {
      finish(() => {
        port.disconnect();
        reject(new ApiError('aborted'));
      });
    };

    signal.addEventListener('abort', onAbort);
    port.onMessage.addListener((message) => {
      finish(() => {
        port.disconnect();
        if (!isApiResponseMessage(message)) reject(new ApiError('bad_response'));
        else if (message.ok) resolve(message);
        else reject(new ApiError(message.error, message.status));
      });
    });
    // The service worker went away before answering.
    port.onDisconnect.addListener(() => {
      finish(() => {
        reject(new ApiError('unavailable'));
      });
    });

    try {
      port.postMessage(request);
    } catch {
      finish(() => {
        reject(new ApiError('unavailable'));
      });
    }
  });
}

export async function checkText(
  connect: PortConnector,
  text: string,
  signal: AbortSignal,
): Promise<Suggestion[]> {
  const response = await requestOverPort(connect, { kind: 'check', text }, signal);
  if (response.kind !== 'check') throw new ApiError('bad_response');
  return response.suggestions;
}

export async function detectTone(
  connect: PortConnector,
  text: string,
  signal: AbortSignal,
): Promise<ToneScore[]> {
  const response = await requestOverPort(connect, { kind: 'tone', text }, signal);
  if (response.kind !== 'tone') throw new ApiError('bad_response');
  return response.tones;
}

export async function rewriteText(
  connect: PortConnector,
  text: string,
  tone: RewriteTone,
  signal: AbortSignal,
): Promise<RewriteResult> {
  const response = await requestOverPort(connect, { kind: 'rewrite', text, tone }, signal);
  if (response.kind !== 'rewrite') throw new ApiError('bad_response');
  return { rewritten: response.rewritten, notes: response.notes };
}

/** How the API is doing, or null when it cannot be reached. */
export async function checkHealth(
  connect: PortConnector,
  signal: AbortSignal,
): Promise<HealthInfo | null> {
  try {
    const response = await requestOverPort(connect, { kind: 'health' }, signal);
    if (response.kind !== 'health') return null;
    const { languagetool, redis, llmConfigured } = response;
    return { languagetool, redis, llmConfigured };
  } catch {
    return null;
  }
}
