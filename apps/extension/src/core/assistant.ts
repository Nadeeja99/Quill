// State behind the panel for one field: the detected tone and the rewrite flow
// (request, preview, replace). No DOM here, so it can be tested on its own.
import type { RewriteTone, ToneScore } from '@quill/shared';
import { ApiError } from '../api/client';
import type { ApiErrorCode, RewriteResult } from '../api/messages';
import { diffWords, type DiffPart } from './diff';
import type { RewriteOutcome } from './session';

/** Wait this long after the last edit before asking for the tone again. */
export const TONE_DEBOUNCE_MS = 1200;
/** Same threshold as the API: tone cannot be judged from fewer words. */
export const MIN_TONE_WORDS = 3;

export type ToneState =
  | { status: 'idle' }
  | { status: 'short' }
  | { status: 'loading' }
  | { status: 'ready'; tones: ToneScore[] }
  | { status: 'error' };

export type RewriteState =
  | { status: 'idle' }
  | { status: 'loading'; tone: RewriteTone }
  | {
      status: 'preview';
      tone: RewriteTone;
      original: string;
      rewritten: string;
      notes: string | null;
      diff: DiffPart[];
    }
  /** The rewrite came back identical to the text. */
  | { status: 'unchanged'; tone: RewriteTone }
  | { status: 'error'; message: string };

export interface AssistantDeps {
  getText(): string;
  detectTone(text: string, signal: AbortSignal): Promise<ToneScore[]>;
  rewrite(text: string, tone: RewriteTone, signal: AbortSignal): Promise<RewriteResult>;
  applyRewrite(original: string, rewritten: string): RewriteOutcome;
  /** Called whenever state changed and the panel should redraw. */
  onChange(): void;
  toneDebounceMs?: number;
}

const REWRITE_ERRORS: Record<ApiErrorCode, string> = {
  aborted: '',
  bad_request: 'Quill could not rewrite this text.',
  bad_response: 'The Quill API sent an answer Quill does not understand.',
  network: 'Quill cannot reach its API. Check that it is running.',
  rate_limited: 'Too many requests. Try again in a minute.',
  rejected:
    'The rewrite changed a number, a link or the line breaks, so Quill discarded it. ' +
    'Try again or pick another tone.',
  too_large: 'This text is too long to rewrite in one go.',
  unavailable: 'Rewriting is not available. The Quill API needs a working LLM key.',
};

function countWords(text: string): number {
  return text.match(/[\p{L}\p{N}_]+/gu)?.length ?? 0;
}

export class Assistant {
  private toneState: ToneState = { status: 'idle' };
  private rewriteState: RewriteState = { status: 'idle' };
  private isOpen = false;
  private lastText: string;
  /** The text the current tone result (or request) belongs to. */
  private toneText: string | null = null;
  private toneTimer: ReturnType<typeof setTimeout> | undefined;
  private toneRequest: AbortController | undefined;
  private rewriteRequest: AbortController | undefined;

  constructor(private readonly deps: AssistantDeps) {
    this.lastText = deps.getText();
  }

  get open(): boolean {
    return this.isOpen;
  }

  get tone(): ToneState {
    return this.toneState;
  }

  get rewrite(): RewriteState {
    return this.rewriteState;
  }

  /** The panel was opened: find the tone of the current text. */
  show(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.lastText = this.deps.getText();
    this.refreshTone();
    this.deps.onChange();
  }

  /** The panel was closed: stop everything in flight and forget the rewrite. */
  hide(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    clearTimeout(this.toneTimer);
    this.toneRequest?.abort();
    this.rewriteRequest?.abort();
    this.rewriteState = { status: 'idle' };
    if (this.toneState.status === 'loading') {
      this.toneState = { status: 'idle' };
      this.toneText = null;
    }
    this.deps.onChange();
  }

  /** Call when the field's text may have changed. */
  syncText(): void {
    const text = this.deps.getText();
    if (text === this.lastText) return;
    this.lastText = text;
    if (!this.isOpen) return;

    // A rewrite belongs to the text it was made from.
    if (this.rewriteState.status !== 'idle') {
      this.rewriteRequest?.abort();
      this.rewriteState = { status: 'idle' };
      this.deps.onChange();
    }
    clearTimeout(this.toneTimer);
    this.toneTimer = setTimeout(() => {
      this.refreshTone();
    }, this.deps.toneDebounceMs ?? TONE_DEBOUNCE_MS);
  }

  requestRewrite(tone: RewriteTone): void {
    this.rewriteRequest?.abort();
    const controller = new AbortController();
    this.rewriteRequest = controller;
    const original = this.deps.getText();
    this.setRewrite({ status: 'loading', tone });

    this.deps.rewrite(original, tone, controller.signal).then(
      ({ rewritten, notes }) => {
        if (controller.signal.aborted) return;
        if (this.deps.getText() !== original) {
          this.setRewrite({ status: 'idle' });
        } else if (rewritten === original) {
          this.setRewrite({ status: 'unchanged', tone });
        } else {
          this.setRewrite({
            status: 'preview',
            tone,
            original,
            rewritten,
            notes,
            diff: diffWords(original, rewritten),
          });
        }
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const code: ApiErrorCode = error instanceof ApiError ? error.code : 'unavailable';
        if (code === 'aborted') this.setRewrite({ status: 'idle' });
        else this.setRewrite({ status: 'error', message: REWRITE_ERRORS[code] });
      },
    );
  }

  /** Cancels a rewrite in flight, or throws away the preview. */
  discardRewrite(): void {
    this.rewriteRequest?.abort();
    this.setRewrite({ status: 'idle' });
  }

  /** Replaces the field's text with the previewed rewrite. */
  acceptRewrite(): void {
    const state = this.rewriteState;
    if (state.status !== 'preview') return;
    const outcome = this.deps.applyRewrite(state.original, state.rewritten);
    if (outcome === 'applied') {
      this.setRewrite({ status: 'idle' });
    } else if (outcome === 'stale') {
      this.setRewrite({
        status: 'error',
        message: 'The text changed after this rewrite was made. Rewrite it again.',
      });
    } else {
      this.setRewrite({
        status: 'error',
        message:
          'This editor did not accept every change. Check the text; undo (Ctrl/Cmd+Z) restores it.',
      });
    }
  }

  dispose(): void {
    clearTimeout(this.toneTimer);
    this.toneRequest?.abort();
    this.rewriteRequest?.abort();
  }

  private setRewrite(state: RewriteState): void {
    this.rewriteState = state;
    this.deps.onChange();
  }

  private setTone(state: ToneState): void {
    this.toneState = state;
    this.deps.onChange();
  }

  private refreshTone(): void {
    clearTimeout(this.toneTimer);
    if (!this.isOpen) return;
    const text = this.deps.getText();
    // Already known, or being fetched, for exactly this text.
    if (text === this.toneText && this.toneState.status !== 'error') return;

    this.toneRequest?.abort();
    this.toneText = text;
    if (countWords(text) < MIN_TONE_WORDS) {
      this.setTone({ status: 'short' });
      return;
    }

    const controller = new AbortController();
    this.toneRequest = controller;
    // Keep showing the previous tones while the new ones load: less flicker.
    if (this.toneState.status !== 'ready') this.setTone({ status: 'loading' });

    this.deps.detectTone(text, controller.signal).then(
      (tones) => {
        if (controller.signal.aborted) return;
        this.setTone(tones.length > 0 ? { status: 'ready', tones } : { status: 'short' });
      },
      () => {
        if (controller.signal.aborted) return;
        this.toneText = null;
        this.setTone({ status: 'error' });
      },
    );
  }
}
