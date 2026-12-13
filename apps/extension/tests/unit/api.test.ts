import type { Suggestion } from '@quill/shared';
import { describe, expect, it, vi } from 'vitest';
import { handleApiRequest } from '../../src/api/backend';
import { ApiError, checkText, requestOverPort, type PortLike } from '../../src/api/client';
import { isApiRequestMessage, parseCheckResponse } from '../../src/api/messages';
import { getApiBaseUrl, normalizeApiBaseUrl } from '../../src/storage/settings';

const SUGGESTION: Suggestion = {
  id: 'abc',
  start: 0,
  end: 3,
  original: 'teh',
  replacement: 'the',
  type: 'spelling',
  explanation: 'Possible spelling mistake.',
  confidence: 0.85,
  source: 'rules',
};

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

class FakePort implements PortLike {
  posted: unknown[] = [];
  disconnected = false;
  private messageListeners: ((message: unknown) => void)[] = [];
  private disconnectListeners: (() => void)[] = [];
  onMessage = {
    addListener: (listener: (message: unknown) => void) => {
      this.messageListeners.push(listener);
    },
  };
  onDisconnect = {
    addListener: (listener: () => void) => {
      this.disconnectListeners.push(listener);
    },
  };
  postMessage(message: unknown): void {
    this.posted.push(message);
  }
  disconnect(): void {
    this.disconnected = true;
  }
  receive(message: unknown): void {
    for (const listener of this.messageListeners) listener(message);
  }
  drop(): void {
    for (const listener of this.disconnectListeners) listener();
  }
}

describe('message validation', () => {
  it('accepts a check request and rejects anything else', () => {
    expect(isApiRequestMessage({ kind: 'check', text: 'hi' })).toBe(true);
    expect(isApiRequestMessage({ kind: 'check', text: 'hi', language: 'en-US' })).toBe(true);
    expect(isApiRequestMessage({ kind: 'check' })).toBe(false);
    expect(isApiRequestMessage({ kind: 'other', text: 'hi' })).toBe(false);
    expect(isApiRequestMessage({ kind: 'check', text: 'hi', language: 5 })).toBe(false);
    expect(isApiRequestMessage(null)).toBe(false);
  });

  it('accepts a well-formed API body', () => {
    expect(parseCheckResponse({ suggestions: [SUGGESTION] })).toEqual([SUGGESTION]);
    expect(parseCheckResponse({ suggestions: [] })).toEqual([]);
  });

  it.each([
    ['missing list', {}],
    ['unknown type', { suggestions: [{ ...SUGGESTION, type: 'vibes' }] }],
    ['unknown source', { suggestions: [{ ...SUGGESTION, source: 'magic' }] }],
    ['empty span', { suggestions: [{ ...SUGGESTION, end: 0 }] }],
    ['negative start', { suggestions: [{ ...SUGGESTION, start: -1 }] }],
    ['fractional offset', { suggestions: [{ ...SUGGESTION, start: 0.5 }] }],
    ['missing replacement', { suggestions: [{ ...SUGGESTION, replacement: undefined }] }],
  ])('rejects a body with %s', (_name, body) => {
    expect(parseCheckResponse(body)).toBeNull();
  });
});

describe('handleApiRequest (service worker side)', () => {
  const signal = new AbortController().signal;

  it('posts JSON to /v1/check and returns the suggestions', async () => {
    const fetchMock = vi.fn<typeof fetch>(() =>
      Promise.resolve(jsonResponse({ suggestions: [SUGGESTION] })),
    );
    const result = await handleApiRequest(
      { kind: 'check', text: 'teh' },
      { baseUrl: 'http://localhost:8000/', fetch: fetchMock, signal },
    );

    expect(result).toEqual({ ok: true, kind: 'check', suggestions: [SUGGESTION] });
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe('http://localhost:8000/v1/check');
    expect(init?.method).toBe('POST');
    expect(init?.signal).toBe(signal);
    expect(JSON.parse(init?.body as string)).toEqual({ text: 'teh' });
  });

  it('forwards the language when given', async () => {
    const fetchMock = vi.fn<typeof fetch>(() => Promise.resolve(jsonResponse({ suggestions: [] })));
    await handleApiRequest(
      { kind: 'check', text: 'x', language: 'en-GB' },
      { baseUrl: 'http://localhost:8000', fetch: fetchMock, signal },
    );
    expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
      text: 'x',
      language: 'en-GB',
    });
  });

  it.each([
    [413, 'too_large'],
    [429, 'rate_limited'],
    [422, 'bad_request'],
    [503, 'unavailable'],
    [500, 'unavailable'],
  ])('maps HTTP %i to %s', async (status, error) => {
    const result = await handleApiRequest(
      { kind: 'check', text: 'x' },
      { baseUrl: 'http://x', fetch: () => Promise.resolve(jsonResponse({}, status)), signal },
    );
    expect(result).toEqual({ ok: false, error, status });
  });

  it('reports a malformed body as bad_response', async () => {
    const result = await handleApiRequest(
      { kind: 'check', text: 'x' },
      { baseUrl: 'http://x', fetch: () => Promise.resolve(jsonResponse({ nope: 1 })), signal },
    );
    expect(result).toEqual({ ok: false, error: 'bad_response' });
  });

  it('reports a network failure', async () => {
    const result = await handleApiRequest(
      { kind: 'check', text: 'x' },
      { baseUrl: 'http://x', fetch: () => Promise.reject(new TypeError('failed')), signal },
    );
    expect(result).toEqual({ ok: false, error: 'network' });
  });

  it('reports an aborted request as aborted, not as a network failure', async () => {
    const controller = new AbortController();
    const pending = handleApiRequest(
      { kind: 'check', text: 'x' },
      {
        baseUrl: 'http://x',
        signal: controller.signal,
        fetch: (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => {
              reject(new DOMException('Aborted', 'AbortError'));
            });
          }),
      },
    );
    controller.abort();
    expect(await pending).toEqual({ ok: false, error: 'aborted' });
  });
});

describe('requestOverPort (content script side)', () => {
  it('posts the request and resolves with the answer, then closes the port', async () => {
    const port = new FakePort();
    const pending = checkText(() => port, 'teh', new AbortController().signal);
    expect(port.posted).toEqual([{ kind: 'check', text: 'teh' }]);

    port.receive({ ok: true, kind: 'check', suggestions: [SUGGESTION] });
    expect(await pending).toEqual([SUGGESTION]);
    expect(port.disconnected).toBe(true);
  });

  it('disconnects the port when the caller aborts', async () => {
    const port = new FakePort();
    const controller = new AbortController();
    const pending = checkText(() => port, 'teh', controller.signal);

    controller.abort();

    await expect(pending).rejects.toMatchObject({ code: 'aborted' });
    expect(port.disconnected).toBe(true);
  });

  it('does not open a port for a signal that is already aborted', async () => {
    const connect = vi.fn(() => new FakePort());
    const controller = new AbortController();
    controller.abort();
    await expect(checkText(connect, 'teh', controller.signal)).rejects.toBeInstanceOf(ApiError);
    expect(connect).not.toHaveBeenCalled();
  });

  it('rejects with the error code the service worker reports', async () => {
    const port = new FakePort();
    const pending = checkText(() => port, 'teh', new AbortController().signal);
    port.receive({ ok: false, error: 'rate_limited', status: 429 });
    await expect(pending).rejects.toMatchObject({ code: 'rate_limited', status: 429 });
  });

  it('rejects when the service worker goes away before answering', async () => {
    const port = new FakePort();
    const pending = checkText(() => port, 'teh', new AbortController().signal);
    port.drop();
    await expect(pending).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('rejects when the extension context is gone and connecting throws', async () => {
    const pending = requestOverPort(
      () => {
        throw new Error('Extension context invalidated.');
      },
      { kind: 'check', text: 'teh' },
      new AbortController().signal,
    );
    await expect(pending).rejects.toMatchObject({ code: 'unavailable' });
  });

  it('rejects an answer that does not match the protocol', async () => {
    const port = new FakePort();
    const pending = checkText(() => port, 'teh', new AbortController().signal);
    port.receive({ ok: true, kind: 'check', suggestions: [{ bogus: true }] });
    await expect(pending).rejects.toMatchObject({ code: 'bad_response' });
  });
});

describe('API base URL setting', () => {
  it('defaults to localhost:8000', async () => {
    expect(await getApiBaseUrl({ get: () => Promise.resolve({}) })).toBe('http://localhost:8000');
  });

  it('uses a stored URL and trims trailing slashes', async () => {
    const storage = {
      get: () => Promise.resolve({ apiBaseUrl: 'https://api.example.com/quill/' }),
    };
    expect(await getApiBaseUrl(storage)).toBe('https://api.example.com/quill');
  });

  it('falls back to the default for unusable values', async () => {
    expect(normalizeApiBaseUrl('javascript:alert(1)')).toBe('http://localhost:8000');
    expect(normalizeApiBaseUrl('not a url')).toBe('http://localhost:8000');
    expect(normalizeApiBaseUrl(42)).toBe('http://localhost:8000');
    expect(await getApiBaseUrl({ get: () => Promise.reject(new Error('no storage')) })).toBe(
      'http://localhost:8000',
    );
  });
});
