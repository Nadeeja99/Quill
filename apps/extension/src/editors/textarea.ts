// Editor adapter for <textarea> and text-like <input>.
import type { Span } from '../core/offsets';
import type { Mirror } from '../overlay/mirror';
import type { EditorAdapter, Rect } from './types';

type TextControl = HTMLTextAreaElement | HTMLInputElement;

export class TextareaEditor implements EditorAdapter {
  constructor(
    readonly element: TextControl,
    private readonly mirror: Mirror,
  ) {}

  getText(): string {
    return this.element.value;
  }

  measure(spans: readonly Span[]): Rect[][] {
    return this.mirror.measure(this.element, spans);
  }

  applyReplacement(start: number, end: number, replacement: string): boolean {
    const element = this.element;
    const before = element.value;
    const expected = before.slice(0, start) + replacement + before.slice(end);
    if (expected === before) return true;

    const doc = element.ownerDocument;
    element.focus();

    // 1. execCommand('insertText'): goes through the browser's editing pipeline, so the
    //    page gets a trusted `input` event and Cmd/Ctrl+Z undoes the fix.
    if (this.select(start, end)) {
      this.exec(doc, replacement);
    } else {
      // type="email" has no selection API: select everything and retype the value.
      element.select();
      this.exec(doc, expected);
    }
    if (element.value === expected) {
      this.placeCaret(start + replacement.length);
      return true;
    }
    // execCommand did something unexpected: put the old text back before falling back.
    if (element.value !== before) element.value = before;

    // 2. Fallback: write the value directly and announce it with an `input` event.
    try {
      element.setRangeText(replacement, start, end, 'end');
    } catch {
      element.value = expected;
    }
    if (element.value !== expected) return false;
    element.dispatchEvent(
      new InputEvent('input', {
        bubbles: true,
        composed: true,
        inputType: 'insertReplacementText',
        data: replacement,
      }),
    );
    return true;
  }

  setActive(): void {
    // Nothing to watch: a text control reports every change through `input` events.
  }

  private select(start: number, end: number): boolean {
    try {
      this.element.setSelectionRange(start, end);
      return this.element.selectionStart === start && this.element.selectionEnd === end;
    } catch {
      return false;
    }
  }

  private placeCaret(position: number): void {
    try {
      this.element.setSelectionRange(position, position);
    } catch {
      // No selection API on this input type.
    }
  }

  private exec(doc: Document, text: string): void {
    try {
      // Deprecated but still the only way to make an undoable, framework-visible edit.
      // An empty string cannot be "inserted", so deletion uses the delete command.
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      if (text === '') doc.execCommand('delete');
      // eslint-disable-next-line @typescript-eslint/no-deprecated
      else doc.execCommand('insertText', false, text);
    } catch {
      // Not supported here; the caller falls back.
    }
  }
}
