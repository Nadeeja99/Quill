import { describe, expect, it } from 'vitest';
import {
  applyReplacements,
  diffWords,
  replacementsFor,
  tokenize,
  type DiffPart,
} from '../../src/core/diff';

/** Compact form: "=same", "-removed", "+added". */
function show(parts: DiffPart[]): string[] {
  const sign = { equal: '=', delete: '-', insert: '+' } as const;
  return parts.map((part) => `${sign[part.op]}${part.text}`);
}

function rebuild(parts: DiffPart[], side: 'before' | 'after'): string {
  const skip = side === 'before' ? 'insert' : 'delete';
  return parts
    .filter((part) => part.op !== skip)
    .map((part) => part.text)
    .join('');
}

const SAMPLES: [string, string][] = [
  ['', ''],
  ['same text', 'same text'],
  ['', 'new text'],
  ['old text', ''],
  ["hey Dana, can't make the 3pm call", 'Hello Dana, I cannot attend the 3pm call.'],
  ['one\ntwo\nthree', 'one\n2\nthree'],
  ['one\n\nthree', 'uno\n\ntres'],
  ['😀 nice 👍🏽 work', '😀 great 👍 work'],
  ['මම පාසල් යනවා', 'මම අද පාසල් යනවා'],
  ['a  b\tc', 'a b c'],
  ['line one\nline two', 'line one line two'],
  ['x', 'a\nb\nc'],
];

describe('tokenize', () => {
  it('splits into words, spaces, line breaks and single other characters', () => {
    expect(tokenize("Don't stop,\n  ok?")).toEqual([
      "Don't",
      ' ',
      'stop',
      ',',
      '\n',
      '  ',
      'ok',
      '?',
    ]);
  });

  it('keeps a word with combining marks whole', () => {
    expect(tokenize('මම පාසල් යනවා')).toEqual(['මම', ' ', 'පාසල්', ' ', 'යනවා']);
  });

  it.each(SAMPLES.flat())('loses no character of %j', (text) => {
    expect(tokenize(text).join('')).toBe(text);
  });
});

describe('diffWords', () => {
  it('returns one equal part for identical texts and nothing for empty ones', () => {
    expect(show(diffWords('same text', 'same text'))).toEqual(['=same text']);
    expect(diffWords('', '')).toEqual([]);
  });

  it('marks a replaced word', () => {
    expect(show(diffWords('I saw teh cat', 'I saw the cat'))).toEqual([
      '=I saw ',
      '-teh',
      '+the',
      '= cat',
    ]);
  });

  it('marks pure insertions and pure deletions', () => {
    expect(show(diffWords('went store', 'went to the store'))).toEqual([
      '=went ',
      '+to the ',
      '=store',
    ]);
    expect(show(diffWords('a very very good day', 'a very good day'))).toEqual([
      '=a very ',
      '-very ',
      '=good day',
    ]);
  });

  it('joins changes that are separated only by a space', () => {
    expect(show(diffWords('the quick fox', 'a fast fox'))).toEqual([
      '-the quick',
      '+a fast',
      '= fox',
    ]);
  });

  it('does not join two deletions, or changes separated by a word', () => {
    expect(show(diffWords('a big old red car', 'a red car'))).toEqual([
      '=a ',
      '-big old ',
      '=red car',
    ]);
    expect(show(diffWords('teh cat and teh dog', 'the cat and the dog'))).toEqual([
      '-teh',
      '+the',
      '= cat and ',
      '-teh',
      '+the',
      '= dog',
    ]);
  });

  it('treats punctuation as its own token', () => {
    expect(show(diffWords('Hello, world', 'Hello world!'))).toEqual([
      '=Hello',
      '-,',
      '= world',
      '+!',
    ]);
  });

  it('never lets a change cross a line break when the line count is the same', () => {
    const parts = diffWords('hey there\nsee you soon\nbye', 'Hello there\nSee you later\nGoodbye');
    for (const part of parts) {
      if (part.op !== 'equal') expect(part.text).not.toContain('\n');
    }
    expect(parts.filter((part) => part.op === 'equal' && part.text.includes('\n'))).not.toEqual([]);
  });

  it('still works when the line count differs', () => {
    const parts = diffWords('line one\nline two', 'line one line two');
    expect(rebuild(parts, 'before')).toBe('line one\nline two');
    expect(rebuild(parts, 'after')).toBe('line one line two');
  });

  it('handles emoji and non-Latin scripts', () => {
    expect(show(diffWords('😀 nice work', '😀 great work'))).toEqual([
      '=😀 ',
      '-nice',
      '+great',
      '= work',
    ]);
    expect(show(diffWords('මම පාසල් යනවා', 'මම අද පාසල් යනවා'))).toEqual([
      '=මම ',
      '+අද ',
      '=පාසල් යනවා',
    ]);
  });

  it.each(SAMPLES)('parts of %j -> %j rebuild both texts', (before, after) => {
    const parts = diffWords(before, after);
    expect(rebuild(parts, 'before')).toBe(before);
    expect(rebuild(parts, 'after')).toBe(after);
    // No empty parts, and no two neighbouring parts of the same kind.
    parts.forEach((part, index) => {
      expect(part.text).not.toBe('');
      expect(part.op).not.toBe(parts[index - 1]?.op);
    });
  });

  it('falls back to one change for very large inputs instead of exhausting memory', () => {
    const before = Array.from({ length: 3000 }, (_, i) => `a${i}`).join(' ');
    const after = Array.from({ length: 3000 }, (_, i) => `b${i}`).join(' ');
    const parts = diffWords(before, after);
    expect(rebuild(parts, 'before')).toBe(before);
    expect(rebuild(parts, 'after')).toBe(after);
    expect(parts.length).toBeLessThanOrEqual(2);
  });
});

describe('replacementsFor', () => {
  it('returns the changed spans in ascending order', () => {
    const before = 'teh cat and teh dog';
    expect(replacementsFor(before, 'the cat and the dog')).toEqual([
      { start: 0, end: 3, text: 'the' },
      { start: 12, end: 15, text: 'the' },
    ]);
  });

  it('returns nothing for identical texts', () => {
    expect(replacementsFor('same', 'same')).toEqual([]);
  });

  it('uses UTF-16 offsets after emoji', () => {
    const before = '😀 nice 👍🏽 work';
    const [edit] = replacementsFor(before, '😀 great 👍🏽 work');
    expect(edit).toEqual({ start: 3, end: 7, text: 'great' });
    expect(before.slice(3, 7)).toBe('nice');
  });

  it('leaves an insertion empty by default', () => {
    expect(replacementsFor('went store', 'went to the store')).toEqual([
      { start: 5, end: 5, text: 'to the ' },
    ]);
  });

  describe('with nonEmpty', () => {
    const nonEmpty = { nonEmpty: true };

    it('widens an insertion over the next character', () => {
      expect(replacementsFor('went store', 'went to the store', nonEmpty)).toEqual([
        { start: 5, end: 6, text: 'to the s' },
      ]);
    });

    it('widens backwards at the end of a line or of the text', () => {
      expect(replacementsFor('Hello world', 'Hello world!', nonEmpty)).toEqual([
        { start: 10, end: 11, text: 'd!' },
      ]);
      expect(replacementsFor('one\ntwo', 'one more\ntwo', nonEmpty)).toEqual([
        { start: 2, end: 3, text: 'e more' },
      ]);
    });

    it('never widens across a line break or through half an emoji', () => {
      const before = 'a😀\nb';
      const after = 'a😀!\nb';
      const [edit] = replacementsFor(before, after, nonEmpty);
      expect(edit).toEqual({ start: 1, end: 3, text: '😀!' });

      const [forward] = replacementsFor('😀', 'so 😀', nonEmpty);
      expect(forward).toEqual({ start: 0, end: 2, text: 'so 😀' });
    });

    it('cannot widen an insertion on an empty line', () => {
      expect(replacementsFor('a\n\nb', 'a\nnew\nb', nonEmpty)).toEqual([
        { start: 2, end: 2, text: 'new' },
      ]);
    });

    it('leaves ordinary replacements alone', () => {
      expect(replacementsFor('I saw teh cat', 'I saw the cat', nonEmpty)).toEqual([
        { start: 6, end: 9, text: 'the' },
      ]);
    });
  });

  it.each(SAMPLES)('applying the plan for %j gives %j', (before, after) => {
    for (const options of [{}, { nonEmpty: true }]) {
      const plan = replacementsFor(before, after, options);
      expect(applyReplacements(before, plan)).toBe(after);
      // Ascending and not overlapping.
      plan.forEach((edit, index) => {
        expect(edit.start).toBeLessThanOrEqual(edit.end);
        const previous = plan[index - 1];
        if (previous) expect(edit.start).toBeGreaterThanOrEqual(previous.end);
      });
    }
  });
});
