// Word-level diff between a text and its rewrite. Used twice: to show the user what a
// rewrite changes before anything is replaced, and to turn a rewrite into the smallest
// set of edits, so untouched words (and their formatting) are left alone.
//
// Written in-house: a longest-common-subsequence table over word tokens is about forty
// lines, and the texts are short.

export type DiffOp = 'equal' | 'delete' | 'insert';

export interface DiffPart {
  op: DiffOp;
  text: string;
}

/** Replace `before[start, end)` with `text`. Offsets are UTF-16 code units. */
export interface Replacement {
  start: number;
  end: number;
  text: string;
}

/** Above this many table cells the diff falls back to one big change. */
const MAX_CELLS = 4_000_000;

// A line break, a run of other whitespace, a word, or one other character (punctuation,
// emoji). Every character of the text lands in exactly one token.
const TOKEN = /\n|[^\S\n]+|[\p{L}\p{M}\p{N}'’_]+|[^\s\p{L}\p{M}\p{N}'’_]/gu;

export function tokenize(text: string): string[] {
  return text.match(TOKEN) ?? [];
}

/** Either unchanged text, or a change: `removed` became `added` (one may be empty). */
type Run = { equal: string } | { removed: string; added: string };

function isChange(run: Run | undefined): run is { removed: string; added: string } {
  return run !== undefined && 'removed' in run;
}

function pushEqual(runs: Run[], text: string): void {
  if (text === '') return;
  const last = runs[runs.length - 1];
  if (last && 'equal' in last) last.equal += text;
  else runs.push({ equal: text });
}

function pushChange(runs: Run[], removed: string, added: string): void {
  if (removed === '' && added === '') return;
  const last = runs[runs.length - 1];
  if (isChange(last)) {
    last.removed += removed;
    last.added += added;
  } else {
    runs.push({ removed, added });
  }
}

/** Longest-common-subsequence diff of two token lists, appended to `runs`. */
function diffTokens(a: readonly string[], b: readonly string[], runs: Run[]): void {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }

  pushEqual(runs, a.slice(0, start).join(''));

  const n = endA - start;
  const m = endB - start;
  if (n === 0 || m === 0 || n * m > MAX_CELLS) {
    pushChange(runs, a.slice(start, endA).join(''), b.slice(start, endB).join(''));
  } else {
    // lengths[i * width + j] = LCS length of a[start+i..endA) and b[start+j..endB).
    const width = m + 1;
    const lengths = new Uint16Array((n + 1) * width);
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        lengths[i * width + j] =
          a[start + i] === b[start + j]
            ? (lengths[(i + 1) * width + j + 1] ?? 0) + 1
            : Math.max(lengths[(i + 1) * width + j] ?? 0, lengths[i * width + j + 1] ?? 0);
      }
    }
    let i = 0;
    let j = 0;
    while (i < n || j < m) {
      const tokenA = a[start + i];
      const tokenB = b[start + j];
      if (i < n && j < m && tokenA === tokenB) {
        pushEqual(runs, tokenA ?? '');
        i++;
        j++;
      } else if (
        j >= m ||
        (i < n && (lengths[(i + 1) * width + j] ?? 0) >= (lengths[i * width + j + 1] ?? 0))
      ) {
        pushChange(runs, tokenA ?? '', '');
        i++;
      } else {
        pushChange(runs, '', tokenB ?? '');
        j++;
      }
    }
  }

  pushEqual(runs, a.slice(endA).join(''));
}

/**
 * "the quick fox" -> "a fast fox" diffs as two changes with an unchanged space between
 * them. Reading that is harder than one change ("the quick" -> "a fast"), so a space
 * that sits between two changes is folded into them. Only when the result both removes
 * and adds text: two neighbouring deletions stay as they are.
 */
function joinAcrossSpaces(runs: Run[]): Run[] {
  const result: Run[] = [];
  for (let index = 0; index < runs.length; index++) {
    const run = runs[index];
    if (!run) continue;
    const previous = result[result.length - 1];
    const next = runs[index + 1];
    if (
      'equal' in run &&
      /^[^\S\n]+$/.test(run.equal) &&
      isChange(previous) &&
      isChange(next) &&
      previous.removed + next.removed !== '' &&
      previous.added + next.added !== ''
    ) {
      previous.removed += run.equal + next.removed;
      previous.added += run.equal + next.added;
      index++; // `next` is consumed
    } else if (isChange(run)) {
      pushChange(result, run.removed, run.added);
    } else {
      pushEqual(result, run.equal);
    }
  }
  return result;
}

function computeRuns(before: string, after: string): Run[] {
  const runs: Run[] = [];
  const linesBefore = before.split('\n');
  const linesAfter = after.split('\n');
  if (linesBefore.length === linesAfter.length) {
    // Same line structure (a rewrite keeps line breaks): compare line by line, so no
    // change ever spans a line break.
    linesBefore.forEach((line, index) => {
      if (index > 0) pushEqual(runs, '\n');
      diffTokens(tokenize(line), tokenize(linesAfter[index] ?? ''), runs);
    });
  } else {
    diffTokens(tokenize(before), tokenize(after), runs);
  }
  return joinAcrossSpaces(runs);
}

/** The parts of a word-level diff, in reading order. Removed text comes before added. */
export function diffWords(before: string, after: string): DiffPart[] {
  const parts: DiffPart[] = [];
  for (const run of computeRuns(before, after)) {
    if ('equal' in run) {
      parts.push({ op: 'equal', text: run.equal });
    } else {
      if (run.removed !== '') parts.push({ op: 'delete', text: run.removed });
      if (run.added !== '') parts.push({ op: 'insert', text: run.added });
    }
  }
  return parts;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/**
 * The edits that turn `before` into `after`, in ascending order, never overlapping.
 *
 * With `nonEmpty`, an edit that only inserts is widened to also cover one neighbouring
 * character on the same line. Some editors can only replace a selection, not insert at
 * a caret position. An insertion on an empty line cannot be widened and stays empty.
 */
export function replacementsFor(
  before: string,
  after: string,
  options: { nonEmpty?: boolean } = {},
): Replacement[] {
  const replacements: Replacement[] = [];
  let position = 0;
  for (const run of computeRuns(before, after)) {
    if ('equal' in run) {
      position += run.equal.length;
      continue;
    }
    let start = position;
    let end = position + run.removed.length;
    let text = run.added;
    position = end;

    if (options.nonEmpty && start === end) {
      const previous = replacements[replacements.length - 1];
      if (end < before.length && before[end] !== '\n') {
        end += isHighSurrogate(before.charCodeAt(end)) && end + 1 < before.length ? 2 : 1;
        text += before.slice(start, end);
      } else if (
        start > 0 &&
        before[start - 1] !== '\n' &&
        // The character before must not belong to the previous edit.
        (!previous || previous.end < start)
      ) {
        start -= isLowSurrogate(before.charCodeAt(start - 1)) && start > 1 ? 2 : 1;
        text = before.slice(start, end) + text;
      }
    }
    replacements.push({ start, end, text });
  }
  return replacements;
}

/** Applies replacements to a string. For tests and for checking a plan before use. */
export function applyReplacements(before: string, replacements: readonly Replacement[]): string {
  let result = '';
  let position = 0;
  for (const { start, end, text } of replacements) {
    result += before.slice(position, start) + text;
    position = end;
  }
  return result + before.slice(position);
}
