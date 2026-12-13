import type { Suggestion } from '@quill/shared';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SuggestionCache } from '../../src/core/paragraphs';
import { DEBOUNCE_MS, FieldSession } from '../../src/core/session';
import { flushPromises, suggestionFor } from './helpers';

/** A stand-in for a text field. */
class FakeEditor {
  constructor(public text: string) {}
  getText(): string {
    return this.text;
  }
  applyReplacement(start: number, end: number, replacement: string): boolean {
    this.text = this.text.slice(0, start) + replacement + this.text.slice(end);
    return true;
  }
}

type CheckFn = (text: string, signal: AbortSignal) => Promise<Suggestion[]>;

/** A fake API: flags every "teh" and "wrng" in whatever text it is sent. */
const fakeCheck: CheckFn = (text) => {
  const found: Suggestion[] = [];
  for (const [word, fix] of [
    ['teh', 'the'],
    ['wrng', 'wrong'],
  ] as const) {
    let from = 0;
    while (text.includes(word, from)) {
      const suggestion = suggestionFor(text, word, fix, {}, from);
      found.push(suggestion);
      from = suggestion.end;
    }
  }
  return Promise.resolve(found);
};

function setup(initialText: string, check: CheckFn = fakeCheck) {
  const editor = new FakeEditor(initialText);
  const checkSpy = vi.fn(check);
  const onChange = vi.fn();
  const session = new FieldSession(editor, {
    check: checkSpy,
    cache: new SuggestionCache(),
    onChange,
  });
  const texts = () => session.getSuggestions().map((s) => editor.text.slice(s.start, s.end));
  /** Simulates the user typing: the text changes, then the field reports it. */
  const type = (text: string) => {
    editor.text = text;
    session.sync();
  };
  return { editor, session, checkSpy, onChange, texts, type };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('FieldSession checking', () => {
  it('checks existing text as soon as the field is focused', async () => {
    const { session, checkSpy, texts } = setup('I saw teh cat.');
    session.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(checkSpy).toHaveBeenCalledTimes(1);
    expect(checkSpy.mock.calls[0]?.[0]).toBe('I saw teh cat.');
    expect(texts()).toEqual(['teh']);
    expect(session.status).toBe('idle');
  });

  it('waits 700 ms after typing stops before checking', async () => {
    const { session, checkSpy, type } = setup('');
    session.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(checkSpy).not.toHaveBeenCalled(); // empty field: nothing to check

    type('teh');
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
    type('teh c');
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS - 1);
    expect(checkSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(checkSpy).toHaveBeenCalledTimes(1);
    expect(checkSpy.mock.calls[0]?.[0]).toBe('teh c');
  });

  it('sends only the paragraph that changed', async () => {
    const { session, checkSpy, type, texts } = setup('First teh.\n\nSecond wrng.');
    session.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(checkSpy.mock.calls.map((c) => c[0])).toEqual(['First teh.\n\nSecond wrng.']);

    type('First teh.\n\nSecond wrng. And teh end.');
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);

    expect(checkSpy.mock.calls.map((c) => c[0])).toEqual([
      'First teh.\n\nSecond wrng.',
      'Second wrng. And teh end.',
    ]);
    expect(texts()).toEqual(['teh', 'wrng', 'teh']);
  });

  it('sends nothing when the text returns to an already-checked state', async () => {
    const { session, checkSpy, type } = setup('Some teh text.');
    session.start();
    await vi.advanceTimersByTimeAsync(0);

    type('Some teh text. More');
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    type('Some teh text.');
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);

    expect(checkSpy).toHaveBeenCalledTimes(2);
  });

  it('aborts the request in flight when the user types again', async () => {
    const signals: AbortSignal[] = [];
    const slowCheck: CheckFn = (_text, signal) => {
      signals.push(signal);
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          reject(new Error('aborted'));
        });
      });
    };
    const { session, type } = setup('teh', slowCheck);
    session.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(signals).toHaveLength(1);
    expect(signals[0]?.aborted).toBe(false);

    type('teh c');
    expect(signals[0]?.aborted).toBe(true);
    await flushPromises();
    // An aborted request is not an error state.
    expect(session.status).toBe('checking');
  });

  it('discards a result that arrives for text that has since changed', async () => {
    let release: (value: Suggestion[]) => void = () => undefined;
    const check: CheckFn = (text) =>
      new Promise((resolve) => {
        release = () => {
          resolve([suggestionFor(text, 'teh', 'the')]);
        };
      });
    const { editor, session, texts } = setup('teh', check);
    session.start();
    await vi.advanceTimersByTimeAsync(0);

    // The field changes without the session hearing about it before the answer lands.
    editor.text = 'completely different';
    session.sync();
    release([]);
    await flushPromises();

    expect(texts()).toEqual([]);
  });

  it('reports an error status when the API fails', async () => {
    const { session, onChange } = setup('teh', () => Promise.reject(new Error('down')));
    session.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(session.status).toBe('error');
    expect(onChange).toHaveBeenCalled();
  });

  it('stops checking after dispose', async () => {
    const { session, checkSpy, type } = setup('');
    session.start();
    session.dispose();
    type('teh');
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS * 2);
    expect(checkSpy).not.toHaveBeenCalled();
  });
});

describe('FieldSession editing', () => {
  it('keeps other suggestions in place while the user types elsewhere', async () => {
    const { session, type, texts } = setup('I saw teh cat. It was wrng.');
    session.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(texts()).toEqual(['teh', 'wrng']);

    // Typing at the start shifts both; no re-check has happened yet.
    type('Well, I saw teh cat. It was wrng.');
    expect(texts()).toEqual(['teh', 'wrng']);
  });

  it('applies a fix, shifts the remaining suggestions and re-checks at once', async () => {
    const { editor, session, checkSpy, texts } = setup('I saw teh cat. It was wrng.');
    session.start();
    await vi.advanceTimersByTimeAsync(0);
    const first = session.getSuggestions()[0];
    if (!first) throw new Error('expected a suggestion');

    expect(session.apply(first.id)).toBe(true);

    expect(editor.text).toBe('I saw the cat. It was wrng.');
    // Before any re-check: the remaining suggestion already points at the right text.
    expect(texts()).toEqual(['wrng']);

    await vi.advanceTimersByTimeAsync(0); // no 700 ms wait after a fix
    expect(checkSpy).toHaveBeenCalledTimes(2);
    expect(texts()).toEqual(['wrng']);
  });

  it('applies fixes one after another with correct offsets', async () => {
    const { editor, session } = setup('teh teh teh');
    session.start();
    await vi.advanceTimersByTimeAsync(0);

    for (let i = 0; i < 3; i++) {
      const next = session.getSuggestions()[0];
      if (!next) throw new Error('expected a suggestion');
      session.apply(next.id);
      await vi.advanceTimersByTimeAsync(0);
    }
    expect(editor.text).toBe('the the the');
    expect(session.getSuggestions()).toEqual([]);
  });

  it('refuses to apply a suggestion whose text has changed', async () => {
    const { editor, session } = setup('I saw teh cat.');
    session.start();
    await vi.advanceTimersByTimeAsync(0);
    const stale = session.getSuggestions()[0];
    if (!stale) throw new Error('expected a suggestion');

    editor.text = 'I saw tea cat.'; // changed, and the session has not been told yet
    expect(session.apply(stale.id)).toBe(false);
    expect(editor.text).toBe('I saw tea cat.');
  });

  it('hides suggestions on text the editor says cannot be edited', async () => {
    const editor = Object.assign(new FakeEditor('teh chip teh'), {
      // Pretend the first word is a non-editable mention chip.
      isSpanEditable: (span: { start: number }) => span.start !== 0,
    });
    const session = new FieldSession(editor, {
      check: fakeCheck,
      cache: new SuggestionCache(),
      onChange: vi.fn(),
    });
    session.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(session.getSuggestions().map((s) => s.start)).toEqual([9]);
  });

  it('ignores a suggestion and identical ones, even after a re-check', async () => {
    const { session, type, texts } = setup('teh one. teh two.');
    session.start();
    await vi.advanceTimersByTimeAsync(0);
    const first = session.getSuggestions()[0];
    if (!first) throw new Error('expected a suggestion');

    session.ignore(first.id);
    expect(texts()).toEqual([]);

    type('teh one. teh two. wrng');
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS);
    expect(texts()).toEqual(['wrng']);
  });
});
