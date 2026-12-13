import { describe, expect, it } from 'vitest';
import { diffTexts, matchesOriginal, shiftSpans, type Span } from '../../src/core/offsets';

/** Applies an edit the way a user would, and returns the spans that survive. */
function edit(before: string, after: string, spans: Span[]): Span[] {
  const change = diffTexts(before, after);
  if (!change) return spans;
  return shiftSpans(spans, change, after);
}

function spanOf(text: string, word: string): Span {
  const start = text.indexOf(word);
  return { start, end: start + word.length };
}

describe('diffTexts', () => {
  it('returns null for identical texts', () => {
    expect(diffTexts('same', 'same')).toBeNull();
  });

  it('finds an insertion', () => {
    // "I has a" is common to both, so the inserted text is reported as "n a".
    expect(diffTexts('I has apple', 'I has an apple')).toEqual({ start: 7, oldEnd: 7, newEnd: 10 });
  });

  it('finds a deletion', () => {
    expect(diffTexts('the the cat', 'the cat')).toEqual({ start: 4, oldEnd: 8, newEnd: 4 });
  });

  it('finds a replacement', () => {
    expect(diffTexts('I has a pen', 'I have a pen')).toEqual({ start: 4, oldEnd: 5, newEnd: 6 });
  });

  it('handles repeated characters without overlapping prefix and suffix', () => {
    expect(diffTexts('aa', 'aaa')).toEqual({ start: 2, oldEnd: 2, newEnd: 3 });
    expect(diffTexts('aaa', 'aa')).toEqual({ start: 2, oldEnd: 3, newEnd: 2 });
  });

  it('handles edits at the very start and very end', () => {
    expect(diffTexts('bc', 'abc')).toEqual({ start: 0, oldEnd: 0, newEnd: 1 });
    expect(diffTexts('ab', 'abc')).toEqual({ start: 2, oldEnd: 2, newEnd: 3 });
    expect(diffTexts('', 'abc')).toEqual({ start: 0, oldEnd: 0, newEnd: 3 });
    expect(diffTexts('abc', '')).toEqual({ start: 0, oldEnd: 3, newEnd: 0 });
  });
});

describe('shiftSpans after applying a fix', () => {
  const before = 'I has a apple and teh pear.';

  it('shifts later suggestions by the length difference', () => {
    const after = 'I have a apple and teh pear.';
    const result = edit(before, after, [
      spanOf(before, 'has'),
      { start: 6, end: 7 }, // the article "a"
      spanOf(before, 'teh'),
    ]);
    // "has" itself was replaced and is gone; the other two moved right by one.
    expect(result).toEqual([
      { start: 7, end: 8 },
      { start: 19, end: 22 },
    ]);
    expect(after.slice(7, 8)).toBe('a');
    expect(after.slice(19, 22)).toBe('teh');
  });

  it('leaves earlier suggestions untouched', () => {
    const after = 'I has a apple and the pear.';
    const result = edit(before, after, [spanOf(before, 'has'), spanOf(before, 'teh')]);
    expect(result).toEqual([{ start: 2, end: 5 }]);
  });

  it('shifts left when a fix shortens the text', () => {
    const text = 'the the cat sat teh mat';
    const after = 'the cat sat teh mat';
    const result = edit(text, after, [spanOf(text, 'teh')]);
    expect(result).toEqual([{ start: 12, end: 15 }]);
    expect(after.slice(12, 15)).toBe('teh');
  });

  it('keeps extra properties on shifted spans', () => {
    const change = diffTexts('ab cd', 'abX cd');
    if (!change) throw new Error('expected an edit');
    const result = shiftSpans([{ start: 3, end: 5, id: 'keep-me' }], change, 'abX cd');
    expect(result).toEqual([{ start: 4, end: 6, id: 'keep-me' }]);
  });

  it('handles emoji before the edit (offsets are UTF-16 units)', () => {
    const text = '😀 I has a teh';
    const after = '😀 I have a teh';
    const result = edit(text, after, [spanOf(text, 'teh')]);
    expect(after.slice(result[0]?.start, result[0]?.end)).toBe('teh');
  });
});

describe('shiftSpans while typing', () => {
  it('drops a suggestion when typing inside its word', () => {
    expect(edit('teh cat', 'tehh cat', [{ start: 0, end: 3 }])).toEqual([]);
    expect(edit('teh cat', 'tXeh cat', [{ start: 0, end: 3 }])).toEqual([]);
  });

  it('drops a suggestion when a letter is typed right after its word', () => {
    expect(edit('teh', 'tehm', [{ start: 0, end: 3 }])).toEqual([]);
  });

  it('keeps a suggestion when a space or punctuation is typed right after its word', () => {
    expect(edit('teh', 'teh ', [{ start: 0, end: 3 }])).toEqual([{ start: 0, end: 3 }]);
    expect(edit('teh', 'teh.', [{ start: 0, end: 3 }])).toEqual([{ start: 0, end: 3 }]);
  });

  it('drops a suggestion when a letter is typed right before its word', () => {
    expect(edit('a teh', 'a xteh', [{ start: 2, end: 5 }])).toEqual([]);
  });

  it('keeps and shifts a suggestion when a space is typed right before its word', () => {
    expect(edit('a teh', 'a  teh', [{ start: 2, end: 5 }])).toEqual([{ start: 3, end: 6 }]);
  });

  it('drops suggestions on both sides when the space between two words is deleted', () => {
    expect(
      edit('teh cat', 'tehcat', [
        { start: 0, end: 3 },
        { start: 4, end: 7 },
      ]),
    ).toEqual([]);
  });

  it('drops a suggestion that overlaps a deleted range', () => {
    expect(edit('one teh two', 'one two', [{ start: 4, end: 7 }])).toEqual([]);
  });

  it('keeps suggestions in other paragraphs when one paragraph is edited', () => {
    const before = 'First teh.\n\nSecond wrng.';
    const after = 'First teh.\n\nSecond wrng. More';
    expect(edit(before, after, [spanOf(before, 'teh'), spanOf(before, 'wrng')])).toEqual([
      spanOf(before, 'teh'),
      spanOf(before, 'wrng'),
    ]);
  });
});

describe('matchesOriginal', () => {
  it('accepts a span whose text is unchanged', () => {
    expect(matchesOriginal('a teh b', { start: 2, end: 5, original: 'teh' })).toBe(true);
  });

  it('rejects a span whose text changed or that is out of range', () => {
    expect(matchesOriginal('a the b', { start: 2, end: 5, original: 'teh' })).toBe(false);
    expect(matchesOriginal('a te', { start: 2, end: 5, original: 'teh' })).toBe(false);
    expect(matchesOriginal('abc', { start: 2, end: 2, original: '' })).toBe(false);
  });
});
