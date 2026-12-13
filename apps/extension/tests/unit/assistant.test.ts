import type { RewriteTone, ToneScore } from '@quill/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../src/api/client';
import type { RewriteResult } from '../../src/api/messages';
import { Assistant, TONE_DEBOUNCE_MS } from '../../src/core/assistant';
import type { RewriteOutcome } from '../../src/core/session';
import { flushPromises } from './helpers';

const TEXT = 'hey Dana, the call is at 3pm.';
const REWRITTEN = 'Hello Dana, the call is at 3pm.';
const TONES: ToneScore[] = [{ label: 'friendly', score: 0.8 }];

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function setup(initialText = TEXT) {
  const field = { text: initialText };
  const detectTone = vi.fn((_text: string, _signal: AbortSignal) => Promise.resolve(TONES));
  const rewrite = vi.fn(
    (_text: string, _tone: RewriteTone, _signal: AbortSignal): Promise<RewriteResult> =>
      Promise.resolve({ rewritten: REWRITTEN, notes: null }),
  );
  const applyRewrite = vi.fn((_original: string, rewritten: string): RewriteOutcome => {
    field.text = rewritten;
    return 'applied';
  });
  const onChange = vi.fn();
  const assistant = new Assistant({
    getText: () => field.text,
    detectTone,
    rewrite,
    applyRewrite,
    onChange,
  });
  return { field, assistant, detectTone, rewrite, applyRewrite, onChange };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('tone', () => {
  it('asks for the tone when the panel opens, not before', async () => {
    const { assistant, detectTone } = setup();
    expect(detectTone).not.toHaveBeenCalled();
    expect(assistant.tone).toEqual({ status: 'idle' });

    assistant.show();
    expect(assistant.tone).toEqual({ status: 'loading' });
    await flushPromises();

    expect(detectTone).toHaveBeenCalledWith(TEXT, expect.any(AbortSignal));
    expect(assistant.tone).toEqual({ status: 'ready', tones: TONES });
  });

  it('does not ask for text that is too short to judge', () => {
    const { assistant, detectTone } = setup('ok thanks');
    assistant.show();
    expect(assistant.tone).toEqual({ status: 'short' });
    expect(detectTone).not.toHaveBeenCalled();
  });

  it('treats an empty answer as too short', async () => {
    const { assistant, detectTone } = setup();
    detectTone.mockResolvedValueOnce([]);
    assistant.show();
    await flushPromises();
    expect(assistant.tone).toEqual({ status: 'short' });
  });

  it('asks again after the user stops typing, and only then', async () => {
    const { field, assistant, detectTone } = setup();
    assistant.show();
    await flushPromises();

    field.text = `${TEXT} Thanks`;
    assistant.syncText();
    field.text = `${TEXT} Thanks a lot!`;
    assistant.syncText();
    await vi.advanceTimersByTimeAsync(TONE_DEBOUNCE_MS - 1);
    expect(detectTone).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1);
    expect(detectTone).toHaveBeenCalledTimes(2);
    expect(detectTone).toHaveBeenLastCalledWith(`${TEXT} Thanks a lot!`, expect.any(AbortSignal));
    // The earlier tones stay visible while the new ones load.
    expect(assistant.tone.status).toBe('ready');
  });

  it('does not ask again for the same text when reopened', async () => {
    const { assistant, detectTone } = setup();
    assistant.show();
    await flushPromises();
    assistant.hide();
    assistant.show();
    await flushPromises();
    expect(detectTone).toHaveBeenCalledTimes(1);
    expect(assistant.tone.status).toBe('ready');
  });

  it('reports an error, and retries when opened again', async () => {
    const { assistant, detectTone } = setup();
    detectTone.mockRejectedValueOnce(new ApiError('unavailable', 503));
    assistant.show();
    await flushPromises();
    expect(assistant.tone).toEqual({ status: 'error' });

    assistant.hide();
    assistant.show();
    await flushPromises();
    expect(assistant.tone).toEqual({ status: 'ready', tones: TONES });
  });

  it('cancels the request when the panel closes', () => {
    const { assistant, detectTone } = setup();
    const pending = deferred<ToneScore[]>();
    detectTone.mockReturnValueOnce(pending.promise);
    assistant.show();
    const signal = detectTone.mock.calls[0]?.[1];

    assistant.hide();

    expect(signal?.aborted).toBe(true);
    expect(assistant.tone).toEqual({ status: 'idle' });
  });

  it('ignores text changes while the panel is closed', async () => {
    const { field, assistant, detectTone } = setup();
    field.text = `${TEXT} More words here.`;
    assistant.syncText();
    await vi.advanceTimersByTimeAsync(TONE_DEBOUNCE_MS * 2);
    expect(detectTone).not.toHaveBeenCalled();
  });
});

describe('rewrite', () => {
  it('shows a preview with a diff and changes nothing until accepted', async () => {
    const { field, assistant, rewrite, applyRewrite } = setup();
    assistant.show();

    assistant.requestRewrite('formal');
    expect(assistant.rewrite).toEqual({ status: 'loading', tone: 'formal' });
    await flushPromises();

    expect(rewrite).toHaveBeenCalledWith(TEXT, 'formal', expect.any(AbortSignal));
    expect(assistant.rewrite).toEqual({
      status: 'preview',
      tone: 'formal',
      original: TEXT,
      rewritten: REWRITTEN,
      notes: null,
      diff: [
        { op: 'delete', text: 'hey' },
        { op: 'insert', text: 'Hello' },
        { op: 'equal', text: ' Dana, the call is at 3pm.' },
      ],
    });
    expect(applyRewrite).not.toHaveBeenCalled();
    expect(field.text).toBe(TEXT);
  });

  it('replaces the text when the preview is accepted', async () => {
    const { field, assistant, applyRewrite } = setup();
    assistant.show();
    assistant.requestRewrite('formal');
    await flushPromises();

    assistant.acceptRewrite();

    expect(applyRewrite).toHaveBeenCalledWith(TEXT, REWRITTEN);
    expect(field.text).toBe(REWRITTEN);
    expect(assistant.rewrite).toEqual({ status: 'idle' });
  });

  it('discards the preview without touching the text', async () => {
    const { field, assistant, applyRewrite } = setup();
    assistant.show();
    assistant.requestRewrite('formal');
    await flushPromises();

    assistant.discardRewrite();

    expect(assistant.rewrite).toEqual({ status: 'idle' });
    expect(applyRewrite).not.toHaveBeenCalled();
    expect(field.text).toBe(TEXT);
  });

  it('says so when the rewrite is identical to the text', async () => {
    const { assistant, rewrite } = setup();
    rewrite.mockResolvedValueOnce({ rewritten: TEXT, notes: null });
    assistant.show();
    assistant.requestRewrite('concise');
    await flushPromises();
    expect(assistant.rewrite).toEqual({ status: 'unchanged', tone: 'concise' });
  });

  it('drops the preview when the text changes underneath it', async () => {
    const { field, assistant } = setup();
    assistant.show();
    assistant.requestRewrite('formal');
    await flushPromises();

    field.text = `${TEXT} PS`;
    assistant.syncText();

    expect(assistant.rewrite).toEqual({ status: 'idle' });
  });

  it('drops an answer that arrives for text that has since changed', async () => {
    const { field, assistant, rewrite } = setup();
    const pending = deferred<RewriteResult>();
    rewrite.mockReturnValueOnce(pending.promise);
    assistant.show();
    assistant.requestRewrite('formal');

    field.text = `${TEXT} PS`; // changed, but syncText has not run yet
    pending.resolve({ rewritten: REWRITTEN, notes: null });
    await flushPromises();

    expect(assistant.rewrite).toEqual({ status: 'idle' });
  });

  it('cancels the request in flight', async () => {
    const { assistant, rewrite } = setup();
    const pending = deferred<RewriteResult>();
    rewrite.mockReturnValueOnce(pending.promise);
    assistant.show();
    assistant.requestRewrite('formal');
    const signal = rewrite.mock.calls[0]?.[2];

    assistant.discardRewrite();
    pending.resolve({ rewritten: REWRITTEN, notes: null });
    await flushPromises();

    expect(signal?.aborted).toBe(true);
    expect(assistant.rewrite).toEqual({ status: 'idle' });
  });

  it('a second request replaces the first', async () => {
    const { assistant, rewrite } = setup();
    const first = deferred<RewriteResult>();
    rewrite.mockReturnValueOnce(first.promise);
    assistant.show();
    assistant.requestRewrite('formal');
    assistant.requestRewrite('friendly');
    first.resolve({ rewritten: 'FIRST', notes: null });
    await flushPromises();

    expect(rewrite.mock.calls[0]?.[2].aborted).toBe(true);
    expect(assistant.rewrite).toMatchObject({ status: 'preview', tone: 'friendly' });
  });

  it.each([
    ['rejected', 'discarded'],
    ['unavailable', 'LLM key'],
    ['too_large', 'too long'],
    ['rate_limited', 'Too many requests'],
    ['network', 'cannot reach'],
  ] as const)('explains a %s error', async (code, fragment) => {
    const { assistant, rewrite } = setup();
    rewrite.mockRejectedValueOnce(new ApiError(code));
    assistant.show();
    assistant.requestRewrite('formal');
    await flushPromises();

    const state = assistant.rewrite;
    if (state.status !== 'error') throw new Error(`expected an error, got ${state.status}`);
    expect(state.message).toContain(fragment);
  });

  it.each([
    ['stale', 'changed after'],
    ['failed', 'did not accept'],
  ] as const)('explains a %s replacement', async (outcome, fragment) => {
    const { assistant, applyRewrite } = setup();
    applyRewrite.mockReturnValueOnce(outcome);
    assistant.show();
    assistant.requestRewrite('formal');
    await flushPromises();

    assistant.acceptRewrite();

    const state = assistant.rewrite;
    if (state.status !== 'error') throw new Error(`expected an error, got ${state.status}`);
    expect(state.message).toContain(fragment);
  });

  it('forgets the rewrite when the panel closes', async () => {
    const { assistant } = setup();
    assistant.show();
    assistant.requestRewrite('formal');
    await flushPromises();
    assistant.hide();
    expect(assistant.rewrite).toEqual({ status: 'idle' });
  });

  it('tells the panel to redraw on every state change', async () => {
    const { assistant, onChange } = setup();
    assistant.show();
    await flushPromises();
    onChange.mockClear();
    assistant.requestRewrite('formal');
    await flushPromises();
    expect(onChange).toHaveBeenCalledTimes(2); // loading, preview
  });
});
