// Editor adapter for contenteditable regions (Gmail compose, LinkedIn posts, ...).
import type { Span } from '../core/offsets';
import { clipRects, mergeLineRects, visibleBox } from './geometry';
import { buildTextModel, rangeFromOffsets, touchesAtomic, type TextModel } from './textModel';
import type { EditorAdapter, Rect } from './types';

export class ContentEditableEditor implements EditorAdapter {
  readonly prefersSmallEdits = true;
  private model: TextModel | undefined;
  private readonly observer: MutationObserver | undefined;
  private observing = false;

  /** `onMutation` fires when the region's DOM changed (typing, or the page's own code). */
  constructor(
    readonly element: HTMLElement,
    onMutation: () => void,
  ) {
    const view = element.ownerDocument.defaultView;
    if (view && 'MutationObserver' in view) {
      this.observer = new view.MutationObserver(() => {
        this.model = undefined;
        onMutation();
      });
    }
  }

  setActive(active: boolean): void {
    if (active === this.observing) return;
    this.observing = active;
    this.model = undefined;
    if (active) {
      this.observer?.observe(this.element, {
        childList: true,
        characterData: true,
        subtree: true,
      });
    } else {
      this.observer?.disconnect();
    }
  }

  getText(): string {
    return this.getModel().text;
  }

  isSpanEditable(span: Span): boolean {
    return !touchesAtomic(this.getModel(), span.start, span.end);
  }

  measure(spans: readonly Span[]): Rect[][] {
    const box = visibleBox(this.element);
    if (!box) return spans.map(() => []);
    const model = this.getModel();
    return spans.map((span) => {
      const range = rangeFromOffsets(model, span.start, span.end);
      return range ? mergeLineRects(clipRects(range.getClientRects(), box)) : [];
    });
  }

  applyReplacement(start: number, end: number, replacement: string): boolean {
    const doc = this.element.ownerDocument;
    const before = this.getText();
    const range = rangeFromOffsets(this.getModel(), start, end);
    const selection = doc.getSelection();
    if (!range || !selection) return false;

    // execCommand acts on the selection of the focused editing host.
    if (!this.element.contains(doc.activeElement) && doc.activeElement !== this.element) {
      this.element.focus();
    }
    selection.removeAllRanges();
    selection.addRange(range);

    // execCommand runs the edit through the browser's editing pipeline: `beforeinput`
    // and `input` fire, so React, Gmail and editor frameworks register the change, and
    // undo works. There is deliberately no fallback that edits the DOM directly: an
    // editor framework would not know about it and its state would be corrupted.
    let handled: boolean;
    try {
      handled =
        replacement === ''
          ? // eslint-disable-next-line @typescript-eslint/no-deprecated
            doc.execCommand('delete')
          : // eslint-disable-next-line @typescript-eslint/no-deprecated
            doc.execCommand('insertText', false, replacement);
    } catch {
      handled = false;
    }

    // The observer reports asynchronously; the caller reads the text right away.
    this.model = undefined;
    return handled || this.getText() !== before;
  }

  private getModel(): TextModel {
    // Mutations that happened in this task have not been delivered to the observer
    // callback yet. Pull them, so text read inside an `input` handler is never stale.
    if (this.observer && this.observing && this.observer.takeRecords().length > 0) {
      this.model = undefined;
    }
    // Without an active observer nothing invalidates the model, so do not cache it.
    if (!this.model || !this.observing || !this.observer) {
      this.model = buildTextModel(this.element);
    }
    return this.model;
  }
}
