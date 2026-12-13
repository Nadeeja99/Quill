// Splits text into paragraphs so only the ones that changed are sent to the API.
//
// A paragraph is a run of non-blank lines. Blank lines separate paragraphs. A single
// line break does NOT end a paragraph, because hard-wrapped text continues a sentence
// on the next line and checking the two halves separately would produce false errors.
import type { Suggestion } from '@quill/shared';

export interface Paragraph {
  /** Offset of the paragraph in the full text. */
  start: number;
  end: number;
  text: string;
}

/** Adjacent paragraphs sent to the API as one request. */
export interface Chunk {
  start: number;
  end: number;
  text: string;
  paragraphs: Paragraph[];
}

export function splitParagraphs(text: string): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  let paragraphStart = -1;
  let paragraphEnd = -1;
  let lineStart = 0;

  const flush = (): void => {
    if (paragraphStart >= 0) {
      paragraphs.push({
        start: paragraphStart,
        end: paragraphEnd,
        text: text.slice(paragraphStart, paragraphEnd),
      });
    }
    paragraphStart = -1;
  };

  while (lineStart <= text.length) {
    let lineEnd = text.indexOf('\n', lineStart);
    if (lineEnd === -1) lineEnd = text.length;

    if (text.slice(lineStart, lineEnd).trim() === '') {
      flush();
    } else {
      if (paragraphStart < 0) paragraphStart = lineStart;
      paragraphEnd = lineEnd;
    }
    lineStart = lineEnd + 1;
  }
  flush();
  return paragraphs;
}

/**
 * Groups the paragraphs that still need checking into requests. Neighbouring
 * paragraphs share a request (up to `maxChunkChars`), so opening a long document costs
 * a few requests, while typing in one paragraph sends only that paragraph.
 * Paragraphs longer than `maxParagraphChars` are skipped: the API would reject them.
 */
export function planChunks(
  text: string,
  paragraphs: readonly Paragraph[],
  isCached: (paragraphText: string) => boolean,
  maxChunkChars: number,
  maxParagraphChars: number,
): Chunk[] {
  const chunks: Chunk[] = [];
  let current: Paragraph[] = [];

  const flush = (): void => {
    const first = current[0];
    const last = current[current.length - 1];
    if (first && last) {
      chunks.push({
        start: first.start,
        end: last.end,
        text: text.slice(first.start, last.end),
        paragraphs: current,
      });
    }
    current = [];
  };

  for (const paragraph of paragraphs) {
    const skip = isCached(paragraph.text) || paragraph.text.length > maxParagraphChars;
    if (skip) {
      flush();
      continue;
    }
    const first = current[0];
    if (first && paragraph.end - first.start > maxChunkChars) flush();
    current.push(paragraph);
  }
  flush();
  return chunks;
}

/**
 * Splits a chunk's suggestions (offsets relative to the chunk) by paragraph, with
 * offsets relative to each paragraph. Every paragraph of the chunk gets an entry, so an
 * empty list means "checked, nothing found". A suggestion that is not fully inside one
 * paragraph is dropped.
 */
export function distributeSuggestions(
  chunk: Chunk,
  suggestions: readonly Suggestion[],
): Map<Paragraph, Suggestion[]> {
  const byParagraph = new Map<Paragraph, Suggestion[]>();
  for (const paragraph of chunk.paragraphs) byParagraph.set(paragraph, []);

  for (const suggestion of suggestions) {
    const start = chunk.start + suggestion.start;
    const end = chunk.start + suggestion.end;
    const paragraph = chunk.paragraphs.find((p) => start >= p.start && end <= p.end);
    if (!paragraph) continue;
    byParagraph.get(paragraph)?.push({
      ...suggestion,
      start: start - paragraph.start,
      end: end - paragraph.start,
    });
  }
  return byParagraph;
}

/** Paragraph text -> suggestions relative to the paragraph. Least recently used out first. */
export class SuggestionCache {
  private readonly entries = new Map<string, Suggestion[]>();

  constructor(private readonly maxEntries = 300) {}

  has(paragraphText: string): boolean {
    return this.entries.has(paragraphText);
  }

  get(paragraphText: string): Suggestion[] | undefined {
    const value = this.entries.get(paragraphText);
    if (value) {
      // Re-insert to mark as most recently used.
      this.entries.delete(paragraphText);
      this.entries.set(paragraphText, value);
    }
    return value;
  }

  set(paragraphText: string, suggestions: Suggestion[]): void {
    this.entries.delete(paragraphText);
    this.entries.set(paragraphText, suggestions);
    while (this.entries.size > this.maxEntries) {
      const oldest = this.entries.keys().next();
      if (oldest.done) break;
      this.entries.delete(oldest.value);
    }
  }

  get size(): number {
    return this.entries.size;
  }
}

/**
 * Builds full-text suggestions from the cache, ordered by position. Uncached paragraphs
 * contribute nothing.
 */
export function assembleSuggestions(
  paragraphs: readonly Paragraph[],
  cache: SuggestionCache,
): Suggestion[] {
  const result: Suggestion[] = [];
  for (const paragraph of paragraphs) {
    for (const suggestion of cache.get(paragraph.text) ?? []) {
      result.push({
        ...suggestion,
        start: paragraph.start + suggestion.start,
        end: paragraph.start + suggestion.end,
      });
    }
  }
  // The API does not promise an order within a paragraph.
  return result.sort((a, b) => a.start - b.start || a.end - b.end);
}
