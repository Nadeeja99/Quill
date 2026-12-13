import type { Span } from '../core/offsets';

/** A rectangle in viewport coordinates (same space as getBoundingClientRect). */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Everything the rest of the extension needs from an editable field. One
 * implementation per field technology (textarea/input, contenteditable).
 * Offsets are UTF-16 code units into `getText()`.
 */
export interface EditorAdapter {
  readonly element: HTMLElement;
  getText(): string;
  /**
   * For each span, the visible rectangles of its text: one per visual line, clipped to
   * the field's visible area. A span that is scrolled out of view gets an empty list.
   */
  measure(spans: readonly Span[]): Rect[][];
  /**
   * Replaces `[start, end)` with `replacement` in a way the host page notices (an
   * `input` event fires). Returns false when the field refused the change.
   */
  applyReplacement(start: number, end: number, replacement: string): boolean;
  dispose(): void;
}
