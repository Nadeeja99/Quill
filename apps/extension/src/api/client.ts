// Runs in the content script: sends a request to the background service worker over a
// port and waits for the answer. Aborting the signal disconnects the port, which makes
// the service worker abort its fetch.
import type { Suggestion } from '@quill/shared';
import {
  isApiResponseMessage,
  type ApiErrorCode,
  type ApiRequestMessage,
  type ApiResponseMessage,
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
): Promise<Extract<ApiResponseMessage, { ok: true }>> {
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
  return response.suggestions;
}
