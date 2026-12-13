import type { Suggestion } from '@quill/shared';

let counter = 0;

/** A suggestion for the first occurrence of `original` in `text` (or at `from`). */
export function suggestionFor(
  text: string,
  original: string,
  replacement: string,
  overrides: Partial<Suggestion> = {},
  from = 0,
): Suggestion {
  const start = text.indexOf(original, from);
  if (start < 0) throw new Error(`"${original}" is not in the test text`);
  counter += 1;
  return {
    id: `s${counter}`,
    start,
    end: start + original.length,
    original,
    replacement,
    type: 'spelling',
    explanation: 'Test explanation.',
    confidence: 0.9,
    source: 'rules',
    ...overrides,
  };
}

/** Resolves after pending promise callbacks have run. */
export async function flushPromises(): Promise<void> {
  for (let i = 0; i < 5; i++) await Promise.resolve();
}
