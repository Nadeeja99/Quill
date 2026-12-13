// Mirror-div technique: a textarea does not expose where its characters are drawn, so
// we lay the same text out in a hidden <div> with identical typography and box metrics,
// then read character positions from that div with a Range.
import type { Span } from '../core/offsets';
import type { Rect } from '../editors/types';

type MirroredField = HTMLTextAreaElement | HTMLInputElement;

// Computed-style properties that affect where glyphs land.
const COPIED_PROPERTIES = [
  'direction',
  'boxSizing',
  'borderTopWidth',
  'borderRightWidth',
  'borderBottomWidth',
  'borderLeftWidth',
  'paddingTop',
  'paddingRight',
  'paddingBottom',
  'paddingLeft',
  'fontStyle',
  'fontVariant',
  'fontWeight',
  'fontStretch',
  'fontSize',
  'fontSizeAdjust',
  'fontFamily',
  'fontKerning',
  'fontFeatureSettings',
  'fontVariantLigatures',
  'fontVariationSettings',
  'lineHeight',
  'letterSpacing',
  'wordSpacing',
  'textAlign',
  'textIndent',
  'textTransform',
  'textRendering',
  'tabSize',
  'wordBreak',
  'lineBreak',
  'hyphens',
] as const satisfies readonly (keyof CSSStyleDeclaration)[];

function px(value: string): number {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export class Mirror {
  private readonly element: HTMLDivElement;
  private readonly textNode: Text;

  constructor(container: Node) {
    const doc = container.ownerDocument ?? document;
    this.element = doc.createElement('div');
    this.element.setAttribute('aria-hidden', 'true');
    this.textNode = doc.createTextNode('');
    this.element.append(this.textNode);
    container.appendChild(this.element);
  }

  /** Lays out the field's text and returns viewport rects for each span. */
  measure(field: MirroredField, spans: readonly Span[]): Rect[][] {
    const view = field.ownerDocument.defaultView;
    if (!view || spans.length === 0) return spans.map(() => []);

    const computed = view.getComputedStyle(field);
    const isInput = field.tagName === 'INPUT';
    const style = this.element.style;

    for (const property of COPIED_PROPERTIES) style[property] = computed[property];
    style.position = 'absolute';
    style.top = '0';
    style.left = '0';
    style.visibility = 'hidden';
    style.pointerEvents = 'none';
    style.overflow = 'hidden';
    style.borderStyle = 'solid';
    style.borderColor = 'transparent';
    style.height = 'auto';
    style.margin = '0';
    // An <input> never wraps. A <textarea> wraps unless the page turned wrapping off.
    style.whiteSpace = isInput ? 'pre' : computed.whiteSpace;
    style.overflowWrap = isInput ? 'normal' : 'break-word';
    // clientWidth excludes a vertical scrollbar, so wrapping matches the real field.
    const borderX = px(computed.borderLeftWidth) + px(computed.borderRightWidth);
    style.boxSizing = 'border-box';
    style.width = isInput ? 'auto' : `${field.clientWidth + borderX}px`;

    const text = field.value;
    if (this.textNode.data !== text) this.textNode.data = text;

    const fieldRect = field.getBoundingClientRect();
    const mirrorRect = this.element.getBoundingClientRect();

    // An <input> centres its single line vertically; a <div> starts at the top.
    let centerOffset = 0;
    if (isInput) {
      const paddingY = px(computed.paddingTop) + px(computed.paddingBottom);
      const lineHeight = this.element.clientHeight - paddingY;
      centerOffset = Math.max(0, (field.clientHeight - paddingY - lineHeight) / 2);
    }

    const offsetX = fieldRect.left - mirrorRect.left - field.scrollLeft;
    const offsetY = fieldRect.top - mirrorRect.top - field.scrollTop + centerOffset;

    // Visible area: the padding box (inside the borders, excluding scrollbars).
    const clipLeft = fieldRect.left + field.clientLeft;
    const clipTop = fieldRect.top + field.clientTop;
    const clipRight = clipLeft + field.clientWidth;
    const clipBottom = clipTop + field.clientHeight;

    const range = field.ownerDocument.createRange();
    const length = this.textNode.length;

    return spans.map((span) => {
      if (span.start < 0 || span.end > length || span.start >= span.end) return [];
      range.setStart(this.textNode, span.start);
      range.setEnd(this.textNode, span.end);

      const rects: Rect[] = [];
      for (const raw of range.getClientRects()) {
        const left = Math.max(raw.left + offsetX, clipLeft);
        const right = Math.min(raw.right + offsetX, clipRight);
        const top = raw.top + offsetY;
        const bottom = raw.bottom + offsetY;
        // Keep a line only if its baseline area is visible; never draw outside the field.
        if (right - left < 1 || bottom > clipBottom + 1 || bottom < clipTop) continue;
        rects.push({ left, top, width: right - left, height: bottom - top });
      }
      return rects;
    });
  }

  dispose(): void {
    this.element.remove();
  }
}
