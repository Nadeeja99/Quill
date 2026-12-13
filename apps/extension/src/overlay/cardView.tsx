// Mounts the suggestion card (React) inside the overlay and positions it next to the
// underlined text.
import type { Suggestion } from '@quill/shared';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import type { Rect } from '../editors/types';
import { Card } from './Card';

const GAP = 6;
const MARGIN = 8;

export interface CardHandlers {
  onApply: (id: string) => void;
  onIgnore: (id: string) => void;
  /** The word that the suggestion can add to the dictionary, or null when it cannot. */
  dictionaryWord: (suggestion: Suggestion) => string | null;
  onAddToDictionary: (id: string, word: string) => void;
}

export class CardView {
  private readonly element: HTMLDivElement;
  private readonly root: Root;
  private current: Suggestion | null = null;
  private hovered = false;

  constructor(
    container: HTMLElement,
    private readonly handlers: CardHandlers,
  ) {
    this.element = container.ownerDocument.createElement('div');
    this.element.className = 'card';
    this.element.dataset.testid = 'quill-card';
    this.element.setAttribute('role', 'dialog');
    this.element.setAttribute('aria-label', 'Quill suggestion');
    this.element.hidden = true;
    // Keep keyboard focus in the field: a click on the card must not blur it, or the
    // fix could not be applied to the focused field.
    this.element.addEventListener('mousedown', (event) => {
      event.preventDefault();
    });
    this.element.addEventListener('mouseenter', () => {
      this.hovered = true;
    });
    this.element.addEventListener('mouseleave', () => {
      this.hovered = false;
    });
    container.append(this.element);
    this.root = createRoot(this.element);
  }

  get openId(): string | null {
    return this.current?.id ?? null;
  }

  /** True while the pointer is over the card. */
  get isHovered(): boolean {
    return this.hovered;
  }

  show(suggestion: Suggestion, anchor: Rect): void {
    this.current = suggestion;
    const { onApply, onIgnore, onAddToDictionary } = this.handlers;
    const word = this.handlers.dictionaryWord(suggestion);
    // Synchronous, so the card can be measured and positioned in the same frame.
    flushSync(() => {
      this.root.render(
        <Card
          suggestion={suggestion}
          onApply={() => {
            onApply(suggestion.id);
          }}
          onIgnore={() => {
            onIgnore(suggestion.id);
          }}
          onAddToDictionary={
            word === null
              ? undefined
              : () => {
                  onAddToDictionary(suggestion.id, word);
                }
          }
        />,
      );
    });
    this.element.hidden = false;
    this.position(anchor);
  }

  /** Moves the open card to follow its text (scroll, resize, edits elsewhere). */
  position(anchor: Rect): void {
    const view = this.element.ownerDocument.defaultView;
    if (!view || this.element.hidden) return;
    const { width, height } = this.element.getBoundingClientRect();
    const maxLeft = Math.max(MARGIN, view.innerWidth - width - MARGIN);
    const left = Math.min(Math.max(anchor.left, MARGIN), maxLeft);

    let top = anchor.top + anchor.height + GAP;
    const overflowsBelow = top + height > view.innerHeight - MARGIN;
    const fitsAbove = anchor.top - GAP - height >= MARGIN;
    if (overflowsBelow && fitsAbove) top = anchor.top - GAP - height;

    this.element.style.left = `${left}px`;
    this.element.style.top = `${top}px`;
  }

  hide(): void {
    if (!this.current) return;
    this.current = null;
    this.hovered = false;
    this.element.hidden = true;
    this.root.render(null);
  }

  destroy(): void {
    this.root.unmount();
    this.element.remove();
  }
}
