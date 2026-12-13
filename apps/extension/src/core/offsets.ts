// Offset bookkeeping. All offsets are UTF-16 code units, i.e. plain JavaScript string
// indices, which is also what the API returns.

export interface Span {
  start: number;
  end: number;
}

/** One contiguous change: `before[start, oldEnd)` became `after[start, newEnd)`. */
export interface TextEdit {
  start: number;
  oldEnd: number;
  newEnd: number;
}

/** The smallest single edit that turns `before` into `after`, or null when equal. */
export function diffTexts(before: string, after: string): TextEdit | null {
  if (before === after) return null;
  const shortest = Math.min(before.length, after.length);

  let prefix = 0;
  while (prefix < shortest && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix++;

  let suffix = 0;
  while (
    suffix < shortest - prefix &&
    before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)
  ) {
    suffix++;
  }

  return { start: prefix, oldEnd: before.length - suffix, newEnd: after.length - suffix };
}

const WORD_CHAR = /[\p{L}\p{M}\p{N}'’_-]/u;

function isWordChar(text: string, index: number): boolean {
  if (index < 0 || index >= text.length) return false;
  const codePoint = text.codePointAt(index);
  return codePoint !== undefined && WORD_CHAR.test(String.fromCodePoint(codePoint));
}

/**
 * Moves spans through an edit. `after` is the text once the edit has been made.
 *
 * - A span entirely before the edit is kept; one entirely after is shifted.
 * - A span that overlaps the edit is dropped: its text changed.
 * - A span that only touches the edit is dropped when the edit put a word character
 *   next to it (typing "s" after "teh" makes a different word), and kept otherwise
 *   (typing a space after "teh" leaves the word as it was).
 */
export function shiftSpans<T extends Span>(
  spans: readonly T[],
  edit: TextEdit,
  after: string,
): T[] {
  const delta = edit.newEnd - edit.oldEnd;
  const changed = edit.newEnd > edit.start || edit.oldEnd > edit.start;
  const result: T[] = [];

  for (const span of spans) {
    if (span.end < edit.start) {
      result.push(span);
    } else if (span.start > edit.oldEnd) {
      result.push({ ...span, start: span.start + delta, end: span.end + delta });
    } else if (span.end === edit.start && span.start < span.end) {
      // Touches the edit from the left: look at the character that now follows it.
      if (!changed || !isWordChar(after, edit.start)) result.push(span);
    } else if (span.start === edit.oldEnd && span.start < span.end) {
      // Touches the edit from the right: look at the character that now precedes it.
      if (!isWordChar(after, edit.newEnd - 1)) {
        result.push({ ...span, start: span.start + delta, end: span.end + delta });
      }
    }
    // Otherwise the span overlaps the edit and is dropped.
  }
  return result;
}

/** True when the text under the span is still exactly what the suggestion was made for. */
export function matchesOriginal(text: string, span: Span & { original: string }): boolean {
  return (
    span.start >= 0 &&
    span.end <= text.length &&
    span.start < span.end &&
    text.slice(span.start, span.end) === span.original
  );
}
