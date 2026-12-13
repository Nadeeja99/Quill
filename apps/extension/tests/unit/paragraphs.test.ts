import { describe, expect, it } from 'vitest';
import {
  assembleSuggestions,
  distributeSuggestions,
  planChunks,
  splitParagraphs,
  SuggestionCache,
} from '../../src/core/paragraphs';
import { suggestionFor } from './helpers';

const plan = (text: string, cached: string[] = [], maxChunk = 6000, maxParagraph = 20_000) =>
  planChunks(text, splitParagraphs(text), (t) => cached.includes(t), maxChunk, maxParagraph);

describe('splitParagraphs', () => {
  it('returns nothing for empty or blank text', () => {
    expect(splitParagraphs('')).toEqual([]);
    expect(splitParagraphs(' \n\t\n  ')).toEqual([]);
  });

  it('treats text without blank lines as one paragraph', () => {
    expect(splitParagraphs('one line')).toEqual([{ start: 0, end: 8, text: 'one line' }]);
  });

  it('splits on blank lines and reports offsets into the full text', () => {
    const text = 'First para.\n\nSecond para.\n \n\nThird.';
    const paragraphs = splitParagraphs(text);
    expect(paragraphs.map((p) => p.text)).toEqual(['First para.', 'Second para.', 'Third.']);
    for (const p of paragraphs) expect(text.slice(p.start, p.end)).toBe(p.text);
  });

  it('keeps a hard-wrapped sentence in one paragraph', () => {
    const text = 'This sentence is wrapped\nacross two lines.\n\nNext.';
    expect(splitParagraphs(text).map((p) => p.text)).toEqual([
      'This sentence is wrapped\nacross two lines.',
      'Next.',
    ]);
  });

  it('ignores leading and trailing blank lines', () => {
    const text = '\n\nBody text.\n\n';
    expect(splitParagraphs(text)).toEqual([{ start: 2, end: 12, text: 'Body text.' }]);
  });
});

describe('planChunks', () => {
  const text = 'Alpha one.\n\nBeta two.\n\nGamma three.';

  it('sends everything as one request when nothing is cached', () => {
    const chunks = plan(text);
    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.text).toBe(text);
    expect(chunks[0]?.paragraphs).toHaveLength(3);
  });

  it('sends only the changed paragraph when the others are cached', () => {
    const chunks = plan(text, ['Alpha one.', 'Gamma three.']);
    expect(chunks.map((c) => c.text)).toEqual(['Beta two.']);
    expect(chunks[0]?.start).toBe(text.indexOf('Beta'));
  });

  it('sends nothing when every paragraph is cached', () => {
    expect(plan(text, ['Alpha one.', 'Beta two.', 'Gamma three.'])).toEqual([]);
  });

  it('does not merge changed paragraphs across a cached one', () => {
    expect(plan(text, ['Beta two.']).map((c) => c.text)).toEqual(['Alpha one.', 'Gamma three.']);
  });

  it('starts a new request when a chunk would exceed the size limit', () => {
    const chunks = plan(text, [], 22);
    expect(chunks.map((c) => c.text)).toEqual(['Alpha one.\n\nBeta two.', 'Gamma three.']);
  });

  it('skips a paragraph that is too long for the API', () => {
    const chunks = plan(text, [], 6000, 10);
    expect(chunks.map((c) => c.text)).toEqual(['Alpha one.\n\nBeta two.']);
  });
});

describe('distributeSuggestions', () => {
  const text = 'I has pen.\n\nShe dont know.';

  it('re-bases suggestions onto their paragraph', () => {
    const [chunk] = plan(text);
    if (!chunk) throw new Error('expected one chunk');
    const result = distributeSuggestions(chunk, [
      suggestionFor(text, 'has', 'have'),
      suggestionFor(text, 'dont', "don't"),
    ]);

    const [first, second] = chunk.paragraphs;
    if (!first || !second) throw new Error('expected two paragraphs');
    expect(result.get(first)?.map((s) => [s.start, s.end])).toEqual([[2, 5]]);
    expect(result.get(second)?.map((s) => [s.start, s.end])).toEqual([[4, 8]]);
    expect(second.text.slice(4, 8)).toBe('dont');
  });

  it('gives every checked paragraph an entry, even with no findings', () => {
    const [chunk] = plan(text);
    if (!chunk) throw new Error('expected one chunk');
    const result = distributeSuggestions(chunk, []);
    expect([...result.values()]).toEqual([[], []]);
  });

  it('drops a suggestion that crosses a paragraph boundary', () => {
    const [chunk] = plan(text);
    if (!chunk) throw new Error('expected one chunk');
    const crossing = { ...suggestionFor(text, 'pen.', 'x'), end: text.indexOf('She') + 3 };
    expect([...distributeSuggestions(chunk, [crossing]).values()]).toEqual([[], []]);
  });

  it('handles a chunk that does not start at offset 0', () => {
    const [chunk] = plan(text, ['I has pen.']);
    if (!chunk) throw new Error('expected one chunk');
    // The API answers relative to the chunk it was sent.
    const result = distributeSuggestions(chunk, [suggestionFor(chunk.text, 'dont', "don't")]);
    expect([...result.values()][0]?.map((s) => [s.start, s.end])).toEqual([[4, 8]]);
  });
});

describe('SuggestionCache and assembleSuggestions', () => {
  it('rebuilds full-text offsets from per-paragraph entries', () => {
    const text = 'I has pen.\n\nShe dont know.\n\nI has pen.';
    const paragraphs = splitParagraphs(text);
    const cache = new SuggestionCache();
    cache.set('I has pen.', [suggestionFor('I has pen.', 'has', 'have')]);
    cache.set('She dont know.', [suggestionFor('She dont know.', 'dont', "don't")]);

    const all = assembleSuggestions(paragraphs, cache);
    expect(all.map((s) => text.slice(s.start, s.end))).toEqual(['has', 'dont', 'has']);
    // The repeated paragraph reuses the cached entry at its own offset.
    expect(all[2]?.start).toBe(text.lastIndexOf('has'));
  });

  it('contributes nothing for paragraphs that are not cached', () => {
    expect(assembleSuggestions(splitParagraphs('Unknown text.'), new SuggestionCache())).toEqual(
      [],
    );
  });

  it('evicts the least recently used entry', () => {
    const cache = new SuggestionCache(2);
    cache.set('a', []);
    cache.set('b', []);
    cache.get('a'); // "a" is now the most recently used
    cache.set('c', []);
    expect(cache.has('a')).toBe(true);
    expect(cache.has('b')).toBe(false);
    expect(cache.has('c')).toBe(true);
    expect(cache.size).toBe(2);
  });
});
