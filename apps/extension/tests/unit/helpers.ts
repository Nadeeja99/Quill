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

type ChangeListener = (changes: Record<string, unknown>, areaName: string) => void;

/** An in-memory `storage.sync` with its `onChanged` event. */
export class FakeStorage {
  data: Record<string, unknown>;
  /** When set, every read and write rejects with it. */
  failure: Error | null = null;
  private listeners = new Set<ChangeListener>();

  constructor(initial: Record<string, unknown> = {}) {
    this.data = { ...initial };
  }

  readonly changed = {
    addListener: (listener: ChangeListener): void => {
      this.listeners.add(listener);
    },
    removeListener: (listener: ChangeListener): void => {
      this.listeners.delete(listener);
    },
  };

  get listenerCount(): number {
    return this.listeners.size;
  }

  get = (keys: string | string[]): Promise<Record<string, unknown>> => {
    if (this.failure) return Promise.reject(this.failure);
    const wanted = typeof keys === 'string' ? [keys] : keys;
    return Promise.resolve(
      Object.fromEntries(
        wanted.filter((key) => key in this.data).map((key) => [key, this.data[key]]),
      ),
    );
  };

  set = (items: Record<string, unknown>): Promise<void> => {
    if (this.failure) return Promise.reject(this.failure);
    Object.assign(this.data, items);
    const changes = Object.fromEntries(
      Object.entries(items).map(([key, newValue]) => [key, { newValue }]),
    );
    for (const listener of this.listeners) listener(changes, 'sync');
    return Promise.resolve();
  };
}
