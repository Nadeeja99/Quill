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

  it('hides suggestions the caller suppresses, and shows them again when it stops', async () => {
    const editor = new FakeEditor('teh cat is wrng');
    const dictionary = new Set(['teh']);
    const session = new FieldSession(editor, {
      check: fakeCheck,
      cache: new SuggestionCache(),
      onChange: vi.fn(),
      isSuppressed: (suggestion) => dictionary.has(suggestion.original),
    });
    session.start();
    await vi.advanceTimersByTimeAsync(0);

    expect(session.getSuggestions().map((s) => s.original)).toEqual(['wrng']);

    dictionary.clear();
    expect(session.getSuggestions().map((s) => s.original)).toEqual(['teh', 'wrng']);
  });

  describe('applyRewrite', () => {
    /** An editor that records every replacement it is asked to make. */
    class RecordingEditor extends FakeEditor {
      edits: [number, number, string][] = [];
      refuseFrom = Infinity;
      constructor(
        text: string,
        readonly prefersSmallEdits: boolean,
      ) {
        super(text);
      }
      override applyReplacement(start: number, end: number, replacement: string): boolean {
        if (this.edits.length >= this.refuseFrom) return false;
        this.edits.push([start, end, replacement]);
        return super.applyReplacement(start, end, replacement);
      }
    }

    function rewriteSetup(text: string, prefersSmallEdits: boolean) {
      const editor = new RecordingEditor(text, prefersSmallEdits);
      const checkSpy = vi.fn(fakeCheck);
      const session = new FieldSession(editor, {
        check: checkSpy,
        cache: new SuggestionCache(),
        onChange: vi.fn(),
      });
      return { editor, session, checkSpy };
    }

    const ORIGINAL = 'hey Dana, teh call is at 3pm.\nsee you there';
    const REWRITTEN = 'Hello Dana, the call is at 3pm.\nI will see you there';

    it('makes one edit over the changed range in a plain text control', () => {
      const { editor, session } = rewriteSetup(ORIGINAL, false);

      expect(session.applyRewrite(ORIGINAL, REWRITTEN)).toBe('applied');

      expect(editor.text).toBe(REWRITTEN);
      expect(editor.edits).toHaveLength(1);
      const [start, end] = editor.edits[0] ?? [];
      // Only the part between the first and the last difference is replaced.
      expect(start).toBe(0);
      expect(end).toBe(ORIGINAL.indexOf('see you'));
    });

    it('makes one edit per changed phrase, last first, in a rich editor', () => {
      const { editor, session } = rewriteSetup(ORIGINAL, true);

      expect(session.applyRewrite(ORIGINAL, REWRITTEN)).toBe('applied');

      expect(editor.text).toBe(REWRITTEN);
      expect(editor.edits.length).toBeGreaterThan(1);
      const starts = editor.edits.map(([start]) => start);
      expect(starts).toEqual([...starts].sort((a, b) => b - a));
      // No edit touches a line break or is an empty range.
      for (const [start, end, replacement] of editor.edits) {
        expect(end).toBeGreaterThan(start);
        expect(ORIGINAL.slice(start, end)).not.toContain('\n');
        expect(replacement).not.toContain('\n');
      }
    });

    it('re-checks the new text at once', async () => {
      const { session, checkSpy } = rewriteSetup(ORIGINAL, false);
      session.applyRewrite(ORIGINAL, REWRITTEN);
      await vi.advanceTimersByTimeAsync(0);
      expect(checkSpy).toHaveBeenCalledTimes(1);
      expect(checkSpy.mock.calls[0]?.[0]).toContain('Hello Dana');
    });

    it('refuses when the text changed since the rewrite was requested', () => {
      const { editor, session } = rewriteSetup(ORIGINAL, false);
      editor.text = `${ORIGINAL} PS: thanks`;

      expect(session.applyRewrite(ORIGINAL, REWRITTEN)).toBe('stale');

      expect(editor.edits).toEqual([]);
      expect(editor.text).toBe(`${ORIGINAL} PS: thanks`);
    });

    it('does nothing when the rewrite equals the text', () => {
      const { editor, session } = rewriteSetup(ORIGINAL, true);
      expect(session.applyRewrite(ORIGINAL, ORIGINAL)).toBe('applied');
      expect(editor.edits).toEqual([]);
    });

    it('reports failure and stops when the editor refuses an edit', () => {
      const { editor, session } = rewriteSetup(ORIGINAL, true);
      editor.refuseFrom = 1;

      expect(session.applyRewrite(ORIGINAL, REWRITTEN)).toBe('failed');

      expect(editor.edits).toHaveLength(1);
    });

    it('stops when the editor changes the text in an unexpected way', () => {
      const { editor, session } = rewriteSetup(ORIGINAL, true);
      const apply = editor.applyReplacement.bind(editor);
      editor.applyReplacement = (start, end, replacement) => {
        const done = apply(start, end, replacement);
        editor.text += ' [autoformatted]';
        return done;
      };

      expect(session.applyRewrite(ORIGINAL, REWRITTEN)).toBe('failed');
      expect(editor.edits).toHaveLength(1);
    });
  });
});
