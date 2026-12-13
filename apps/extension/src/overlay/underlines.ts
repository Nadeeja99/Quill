// Draws underlines and answers "which suggestion is under the pointer?".
//
// Underlines never receive pointer events, so clicking an underlined word still places
// the caret in the field. Hover and click are detected by hit-testing pointer
// coordinates against the rectangles drawn last.
import type { SuggestionType } from '@quill/shared';
import type { Rect } from '../editors/types';

export type UnderlineKind = 'error' | 'advice';

/** Red for correctness (spelling, grammar, punctuation); blue for clarity and style. */
export function underlineKind(type: SuggestionType): UnderlineKind {
  return type === 'clarity' || type === 'style' ? 'advice' : 'error';
}

export interface UnderlineItem {
  id: string;
  kind: UnderlineKind;
  rects: Rect[];
}

const THICKNESS = 2;
/** Extra pixels around a word that still count as hovering it. */
const HIT_SLOP = 2;

export class UnderlineLayer {
  private items: UnderlineItem[] = [];
  private readonly nodes: HTMLElement[] = [];

  constructor(private readonly container: HTMLElement) {}

  render(items: UnderlineItem[], activeId: string | null): void {
    this.items = items;
    const doc = this.container.ownerDocument;
    // Reuse the elements from the last render: redraws happen on every scroll frame.
    let used = 0;
    for (const item of items) {
      for (const rect of item.rects) {
        let node = this.nodes[used];
        if (!node) {
          node = doc.createElement('div');
          node.dataset.testid = 'quill-underline';
          this.container.append(node);
          this.nodes.push(node);
        }
        node.className = `underline ${item.kind}${item.id === activeId ? ' active' : ''}`;
        node.dataset.suggestionId = item.id;
        node.style.left = `${rect.left}px`;
        node.style.top = `${rect.top + rect.height - THICKNESS}px`;
        node.style.width = `${rect.width}px`;
        used++;
      }
    }
    for (const extra of this.nodes.splice(used)) extra.remove();
  }

  clear(): void {
    this.render([], null);
  }

  /** The suggestion whose text is at viewport point (x, y), preferring the shortest. */
  hitTest(x: number, y: number): { id: string; rect: Rect } | null {
    let best: { id: string; rect: Rect } | null = null;
    for (const item of this.items) {
      for (const rect of item.rects) {
        const inside =
          x >= rect.left - HIT_SLOP &&
          x <= rect.left + rect.width + HIT_SLOP &&
          y >= rect.top - HIT_SLOP &&
          y <= rect.top + rect.height + HIT_SLOP;
        if (inside && (!best || rect.width < best.rect.width)) best = { id: item.id, rect };
      }
    }
    return best;
  }

  /** The first rectangle drawn for a suggestion, used to anchor its card. */
  anchorFor(id: string): Rect | null {
    return this.items.find((item) => item.id === id)?.rects[0] ?? null;
  }
}
