// One FieldSession per editable field: tracks its text, decides what to send to the
// API and when, and keeps suggestion offsets correct while the text changes.
import type { Suggestion } from '@quill/shared';
import type { EditorAdapter } from '../editors/types';
import { applyReplacements, replacementsFor, type Replacement } from './diff';
import { diffTexts, matchesOriginal, shiftSpans } from './offsets';
import {
  assembleSuggestions,
  distributeSuggestions,
  planChunks,
  splitParagraphs,
  type SuggestionCache,
} from './paragraphs';

export const DEBOUNCE_MS = 700;
/** Neighbouring unchecked paragraphs are grouped into requests of at most this size. */
export const MAX_CHUNK_CHARS = 6000;
/** The API rejects longer texts; such a paragraph is not checked. */
export const MAX_PARAGRAPH_CHARS = 20_000;

export type SessionStatus = 'idle' | 'checking' | 'error';

export interface SessionDeps {
  /** Checks one piece of text. Must reject when `signal` aborts. */
  check(text: string, signal: AbortSignal): Promise<Suggestion[]>;
  cache: SuggestionCache;
  /** Called whenever suggestions or status changed and the UI should redraw. */
  onChange(): void;
  /** True for a suggestion the user has opted out of (e.g. a word in their dictionary). */
  isSuppressed?(suggestion: Suggestion): boolean;
  debounceMs?: number;
}

type SessionEditor = Pick<
  EditorAdapter,
  'getText' | 'applyReplacement' | 'isSpanEditable' | 'prefersSmallEdits'
>;

/**
 * - applied: the field now holds the rewritten text.
 * - stale: the field's text changed after the rewrite was requested; nothing was done.
 * - failed: the field refused an edit. Some edits may already have been made.
 */
export type RewriteOutcome = 'applied' | 'stale' | 'failed';

function ignoreKey(suggestion: Suggestion): string {
  return `${suggestion.type}\u0000${suggestion.original}\u0000${suggestion.replacement}`;
}

export class FieldSession {
  private text: string;
  private suggestions: Suggestion[] = [];
  private readonly ignored = new Set<string>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private inFlight: AbortController | undefined;
  private currentStatus: SessionStatus = 'idle';
  private disposed = false;

  constructor(
    private readonly editor: SessionEditor,
    private readonly deps: SessionDeps,
  ) {
    this.text = editor.getText();
  }

  get status(): SessionStatus {
    return this.currentStatus;
  }

  /** The field's text as of the last sync. */
  get currentText(): string {
    return this.text;
  }

  /** Suggestions to show: still matching the text, editable, and not ignored by the user. */
  getSuggestions(): Suggestion[] {
    return this.suggestions.filter(
      (s) =>
        matchesOriginal(this.text, s) &&
        !this.ignored.has(ignoreKey(s)) &&
        !(this.deps.isSuppressed?.(s) ?? false) &&
        (this.editor.isSpanEditable?.(s) ?? true),
    );
  }

  /** Checks the field's current content right away (used when a field gains focus). */
  start(): void {
    this.sync();
    this.schedule(0);
  }

  /**
   * Call when the field's text may have changed. Shifts existing suggestions through
   * the edit, cancels the request in flight, and schedules a new check after the user
   * stops typing (or at once when `immediate`).
   */
  sync(immediate = false): void {
    if (this.disposed) return;
    const next = this.editor.getText();
    const edit = diffTexts(this.text, next);
    if (!edit) return;

    this.suggestions = shiftSpans(this.suggestions, edit, next);
    this.text = next;
    this.inFlight?.abort();
    this.deps.onChange();
    this.schedule(immediate ? 0 : (this.deps.debounceMs ?? DEBOUNCE_MS));
  }

  /** Applies a suggestion to the field. Returns false if it no longer fits the text. */
  apply(id: string): boolean {
    this.sync();
    const suggestion = this.suggestions.find((s) => s.id === id);
    if (!suggestion || !matchesOriginal(this.text, suggestion)) return false;

    const applied = this.editor.applyReplacement(
      suggestion.start,
      suggestion.end,
      suggestion.replacement,
    );
    // The field's `input` event has usually synced the change already; sync() then does
    // nothing. Either way, re-check now instead of waiting for the typing debounce.
    this.sync();
    if (applied) this.schedule(0);
    return applied;
  }

  /**
   * Replaces the field's text `original` with `rewritten`. Only the parts that differ
   * are touched: one edit for a plain text control (a single undo step), one edit per
   * changed phrase for a rich editor (formatting of the rest survives).
   */
  applyRewrite(original: string, rewritten: string): RewriteOutcome {
    this.sync();
    if (this.text !== original) return 'stale';
    if (original === rewritten) return 'applied';

    let edits: Replacement[] = [];
    if (this.editor.prefersSmallEdits) {
      edits = replacementsFor(original, rewritten, { nonEmpty: true });
      // The plan is checked against the goal before the field is touched.
      if (applyReplacements(original, edits) !== rewritten) edits = [];
    }
    if (edits.length === 0) {
      const edit = diffTexts(original, rewritten);
      if (!edit) return 'applied';
      edits = [
        { start: edit.start, end: edit.oldEnd, text: rewritten.slice(edit.start, edit.newEnd) },
      ];
    }

    // Last edit first, so the offsets of the edits still to come stay valid.
    let outcome: RewriteOutcome = 'applied';
    for (let index = edits.length - 1; index >= 0; index--) {
      const edit = edits[index];
      if (!edit) continue;
      const expected = applyReplacements(original, edits.slice(index + 1));
      // The editor must hold exactly what the previous edits should have produced.
      if (this.editor.getText() !== expected) {
        outcome = 'failed';
        break;
      }
      if (!this.editor.applyReplacement(edit.start, edit.end, edit.text)) {
        outcome = 'failed';
        break;
      }
    }
    if (outcome === 'applied' && this.editor.getText() !== rewritten) outcome = 'failed';

    this.sync();
    this.schedule(0);
    return outcome;
  }

  /** Hides this suggestion, and identical ones, for the lifetime of the session. */
  ignore(id: string): void {
    const suggestion = this.suggestions.find((s) => s.id === id);
    if (!suggestion) return;
    this.ignored.add(ignoreKey(suggestion));
    this.deps.onChange();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    this.inFlight?.abort();
  }

  /** A method, not a field read, so TypeScript does not narrow it across an await. */
  private isDisposed(): boolean {
    return this.disposed;
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      void this.runCheck();
    }, delayMs);
  }

  private setStatus(status: SessionStatus): void {
    if (this.currentStatus === status) return;
    this.currentStatus = status;
    this.deps.onChange();
  }

  private async runCheck(): Promise<void> {
    if (this.disposed) return;
    this.inFlight?.abort();
    const controller = new AbortController();
    this.inFlight = controller;

    const text = this.text;
    const { cache } = this.deps;
    const paragraphs = splitParagraphs(text);
    const chunks = planChunks(
      text,
      paragraphs,
      (paragraphText) => cache.has(paragraphText),
      MAX_CHUNK_CHARS,
      MAX_PARAGRAPH_CHARS,
    );

    if (chunks.length > 0) this.setStatus('checking');
    try {
      await Promise.all(
        chunks.map(async (chunk) => {
          const found = await this.deps.check(chunk.text, controller.signal);
          // Cached by paragraph text, so the result stays valid even if this check
          // turns out to be stale by the time it returns.
          for (const [paragraph, list] of distributeSuggestions(chunk, found)) {
            cache.set(paragraph.text, list);
          }
        }),
      );
    } catch {
      // A newer check superseded this one, or the API is unreachable.
      if (!controller.signal.aborted && !this.isDisposed()) this.setStatus('error');
      return;
    }

    // Both can change while the requests are in flight.
    if (controller.signal.aborted || this.isDisposed() || this.text !== text) return;
    this.suggestions = assembleSuggestions(paragraphs, cache);
    this.currentStatus = 'idle';
    this.deps.onChange();
  }
}
