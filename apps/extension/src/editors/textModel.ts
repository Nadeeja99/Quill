// Plain-text model of a contenteditable region, with a mapping between plain-text
// offsets and DOM positions in both directions.
//
// The text is what gets sent to the API, so it has to read like what the user sees:
//
// - Each block element (<div>, <p>, <li>, ...) is its own line: a "\n" separates blocks.
// - <br> is a line break. A trailing <br> in a block is only a placeholder that keeps
//   an empty line open (`<div><br></div>`), so it stands for an empty line, not two.
// - Whitespace is collapsed where CSS collapses it, so indentation in the page's HTML
//   source does not show up as double spaces.
// - Non-breaking spaces become ordinary spaces (browsers insert them while typing).
// - Zero-width characters that editors use as caret placeholders are left out.
//   Zero-width joiners are kept: Sinhala conjuncts and emoji sequences need them.
// - Non-editable islands (mentions, chips) keep their text, so the sentence around them
//   still reads correctly, but no suggestion may touch them.
// - Quoted replies, signatures and `data-quill-ignore` subtrees are left out.
import { IGNORE_ATTRIBUTE } from '../detectors/privacy';

/** Subtrees that are never checked. The Gmail classes cover quoted mail and signatures. */
const SKIP_SELECTOR = `.gmail_quote, .gmail_signature, [${IGNORE_ATTRIBUTE}]`;
const SKIP_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'TEMPLATE',
  'NOSCRIPT',
  'TEXTAREA',
  'INPUT',
  'SELECT',
  'BUTTON',
  'SVG',
  'CANVAS',
  'VIDEO',
  'AUDIO',
  'IFRAME',
  'OBJECT',
]);

const NBSP = /\u00A0/g;

function isZeroWidth(char: string): boolean {
  return char === '\u200B' || char === '\uFEFF' || char === '\u2060';
}

interface TextSegment {
  kind: 'text';
  start: number;
  length: number;
  node: Text;
  domStart: number;
  domEnd: number;
  /** A run of collapsible whitespace that stands for one space in the model. */
  collapsed: boolean;
}

interface BreakSegment {
  kind: 'break';
  start: number;
  length: 1;
  /**
   * The <br> that makes this line break: a real one, or the placeholder <br> of the line
   * that ends here. Null for a break between two blocks that has no <br> at all.
   */
  node: Element | null;
}

interface AtomicSegment {
  kind: 'atomic';
  start: number;
  length: number;
  node: Element;
}

export type Segment = TextSegment | BreakSegment | AtomicSegment;

export interface TextModel {
  text: string;
  /** Contiguous and ordered: every character of `text` belongs to exactly one segment. */
  segments: Segment[];
}

export interface DomPoint {
  node: Node;
  offset: number;
}

export interface ElementStyle {
  display: string;
  whiteSpace: string;
}

export type StyleReader = (element: Element) => ElementStyle;

const computedStyleReader: StyleReader = (element) => {
  const style = element.ownerDocument.defaultView?.getComputedStyle(element);
  return { display: style?.display ?? '', whiteSpace: style?.whiteSpace ?? '' };
};

function isBlockDisplay(display: string): boolean {
  return (
    display !== '' && display !== 'none' && display !== 'contents' && !display.startsWith('inline')
  );
}

function indexInParent(node: Node): number {
  let index = 0;
  for (let sibling = node.previousSibling; sibling; sibling = sibling.previousSibling) index++;
  return index;
}

/** Moves the walker past the current node's subtree. */
function nextAfterSubtree(walker: TreeWalker): Node | null {
  for (;;) {
    const sibling = walker.nextSibling();
    if (sibling) return sibling;
    if (!walker.parentNode()) return null;
  }
}

export function buildTextModel(
  root: HTMLElement,
  readStyle: StyleReader = computedStyleReader,
): TextModel {
  const parts: string[] = [];
  const segments: Segment[] = [];
  let length = 0;
  /** The current line has content, or was deliberately left empty by a placeholder <br>. */
  let lineUsed = false;
  /** A block ended; a "\n" is owed before the next content (never at the very end). */
  let pendingBreak = false;
  /**
   * The placeholder <br> of the line that is ending. The line break after it is anchored
   * to this <br>, so an offset on an empty line maps into that line's own element.
   */
  let lineEndAnchor: Element | null = null;
  const openBlocks: Element[] = [];
  const styles = new Map<Element, ElementStyle>();

  const styleOf = (element: Element): ElementStyle => {
    let style = styles.get(element);
    if (!style) {
      style = readStyle(element);
      styles.set(element, style);
    }
    return style;
  };

  const push = (text: string, segment: Segment): void => {
    parts.push(text);
    segments.push(segment);
    length += text.length;
  };

  /** Collapsed whitespace is not rendered at the end of a line. */
  const trimTrailingSpace = (): void => {
    const last = segments[segments.length - 1];
    if (last?.kind === 'text' && last.collapsed) {
      segments.pop();
      parts.pop();
      length -= 1;
    }
  };

  const flushPendingBreak = (): void => {
    if (!pendingBreak) return;
    pendingBreak = false;
    trimTrailingSpace();
    push('\n', { kind: 'break', start: length, length: 1, node: lineEndAnchor });
    lineEndAnchor = null;
  };

  const blockBoundary = (): void => {
    if (!lineUsed) return;
    pendingBreak = true;
    lineUsed = false;
  };

  const addText = (node: Text): void => {
    const parent = node.parentElement;
    const whiteSpace = parent ? styleOf(parent).whiteSpace : '';
    // pre, pre-wrap and break-spaces keep all whitespace; pre-line keeps only newlines.
    const collapseSpaces = !/^(pre|pre-wrap|break-spaces)$/.test(whiteSpace);
    const collapseNewlines = collapseSpaces && whiteSpace !== 'pre-line';
    const isCollapsible = (char: string): boolean =>
      collapseSpaces &&
      (char === ' ' ||
        char === '\t' ||
        char === '\f' ||
        (collapseNewlines && (char === '\n' || char === '\r')));

    const data = node.data;
    let i = 0;
    while (i < data.length) {
      const char = data.charAt(i);
      if (isZeroWidth(char)) {
        i++;
        continue;
      }

      let j = i + 1;
      if (isCollapsible(char)) {
        while (j < data.length && (isCollapsible(data.charAt(j)) || isZeroWidth(data.charAt(j)))) {
          j++;
        }
        const last = segments[segments.length - 1];
        const afterSpace = last?.kind === 'text' && last.collapsed;
        // Not rendered at the start of a line, nor after another collapsed space.
        if (lineUsed && !pendingBreak && !afterSpace) {
          push(' ', {
            kind: 'text',
            start: length,
            length: 1,
            node,
            domStart: i,
            domEnd: j,
            collapsed: true,
          });
        }
      } else {
        while (j < data.length && !isZeroWidth(data.charAt(j)) && !isCollapsible(data.charAt(j))) {
          j++;
        }
        flushPendingBreak();
        lineUsed = true;
        push(data.slice(i, j).replace(NBSP, ' '), {
          kind: 'text',
          start: length,
          length: j - i,
          node,
          domStart: i,
          domEnd: j,
          collapsed: false,
        });
      }
      i = j;
    }
  };

  /** True when nothing rendered follows the <br> inside its block. */
  const isPlaceholderBreak = (br: Element): boolean => {
    let node: Node = br;
    for (;;) {
      let next: Node | null = node.nextSibling;
      while (!next) {
        const parent: Node | null = node.parentNode;
        if (!parent || parent === root) return true;
        if (parent instanceof Element && isBlockDisplay(styleOf(parent).display)) return true;
        node = parent;
        next = node.nextSibling;
      }
      node = next;
      if (node instanceof Text) {
        const parent = node.parentElement;
        const preserved = parent ? styleOf(parent).whiteSpace.startsWith('pre') : false;
        let visible = false;
        for (let i = 0; i < node.data.length && !visible; i++) {
          const char = node.data.charAt(i);
          visible = !isZeroWidth(char) && (preserved || !/[ \t\n\r\f]/.test(char));
        }
        if (visible) return false;
      } else if (node instanceof Element) {
        if (node.tagName === 'BR') return false;
        const display = styleOf(node).display;
        if (display === 'none') continue;
        if (isBlockDisplay(display)) return true;
        if (node.textContent.trim() !== '' || node.tagName === 'IMG') return false;
      }
    }
  };

  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
  let node = walker.nextNode();
  while (node) {
    // Leaving a block ends its line.
    while (openBlocks.length > 0 && !openBlocks[openBlocks.length - 1]?.contains(node)) {
      openBlocks.pop();
      blockBoundary();
    }

    let skipSubtree = false;
    if (node instanceof Text) {
      addText(node);
    } else if (node instanceof Element) {
      const display = styleOf(node).display;
      const block = isBlockDisplay(display);
      if (display === 'none' || SKIP_TAGS.has(node.tagName.toUpperCase())) {
        skipSubtree = true;
      } else if (node.matches(SKIP_SELECTOR)) {
        skipSubtree = true;
        blockBoundary();
      } else if (node.tagName === 'BR') {
        if (isPlaceholderBreak(node)) {
          flushPendingBreak();
          lineUsed = true;
          lineEndAnchor = node;
        } else {
          flushPendingBreak();
          trimTrailingSpace();
          push('\n', { kind: 'break', start: length, length: 1, node });
          lineUsed = false;
        }
      } else if (
        node.tagName === 'IMG' ||
        (node.getAttribute('contenteditable') ?? '').toLowerCase() === 'false'
      ) {
        skipSubtree = true;
        const label =
          node.tagName === 'IMG'
            ? (node.getAttribute('alt') ?? '')
            : node.textContent.replace(/\s+/g, ' ').trim();
        if (block) blockBoundary();
        if (label !== '' && !block) {
          flushPendingBreak();
          lineUsed = true;
          push(label, { kind: 'atomic', start: length, length: label.length, node });
        }
      } else if (block) {
        blockBoundary();
        openBlocks.push(node);
      }
    }
    node = skipSubtree ? nextAfterSubtree(walker) : walker.nextNode();
  }

  return { text: parts.join(''), segments };
}

/** Index of the segment holding the character at `position`. */
function segmentIndexAt(model: TextModel, position: number): number {
  let low = 0;
  let high = model.segments.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const segment = model.segments[middle];
    if (!segment) break;
    if (position < segment.start) high = middle - 1;
    else if (position >= segment.start + segment.length) low = middle + 1;
    else return middle;
  }
  return -1;
}

function pointInSegment(segment: Segment, local: number): DomPoint | null {
  if (segment.kind === 'text') {
    if (!segment.collapsed) return { node: segment.node, offset: segment.domStart + local };
    return { node: segment.node, offset: local === 0 ? segment.domStart : segment.domEnd };
  }
  const element = segment.node;
  const parent = element?.parentNode;
  if (!element || !parent) return null;
  if (local === 0) return { node: parent, offset: indexInParent(element) };
  if (local === segment.length) return { node: parent, offset: indexInParent(element) + 1 };
  return null; // inside a non-editable island
}

/** A block-boundary line break has no node of its own; use the neighbouring content. */
function neighbourPoint(model: TextModel, index: number, direction: 1 | -1): DomPoint | null {
  for (let i = index + direction; i >= 0 && i < model.segments.length; i += direction) {
    const segment = model.segments[i];
    if (!segment) break;
    const point = pointInSegment(segment, direction === 1 ? 0 : segment.length);
    if (point) return point;
  }
  return null;
}

/**
 * DOM position for a plain-text offset.
 *
 * Between two segments an offset has two possible DOM positions (end of one node, start
 * of the next). `bias` picks one: a range's start belongs with the text that follows it
 * and its end with the text before it. This keeps a word at the start of a paragraph
 * from being selected together with the end of the previous paragraph.
 */
export function pointFromOffset(
  model: TextModel,
  offset: number,
  bias: 'start' | 'end',
): DomPoint | null {
  const total = model.text.length;
  if (offset < 0 || offset > total || model.segments.length === 0) return null;

  const useStart = bias === 'start' ? offset < total : offset === 0;
  const index = segmentIndexAt(model, useStart ? offset : offset - 1);
  const segment = model.segments[index];
  if (!segment) return null;

  if (segment.kind === 'break' && segment.node === null) {
    return useStart
      ? (neighbourPoint(model, index, -1) ?? neighbourPoint(model, index, 1))
      : (neighbourPoint(model, index, 1) ?? neighbourPoint(model, index, -1));
  }
  return pointInSegment(segment, offset - segment.start);
}

/** True when `[start, end)` touches a non-editable island. */
export function touchesAtomic(model: TextModel, start: number, end: number): boolean {
  return model.segments.some(
    (segment) =>
      segment.kind === 'atomic' && segment.start < end && segment.start + segment.length > start,
  );
}

/** A DOM Range covering plain-text `[start, end)`, or null when it cannot be edited. */
export function rangeFromOffsets(model: TextModel, start: number, end: number): Range | null {
  if (start < 0 || end > model.text.length || start >= end) return null;
  if (touchesAtomic(model, start, end)) return null;
  const from = pointFromOffset(model, start, 'start');
  const to = pointFromOffset(model, end, 'end');
  if (!from || !to) return null;

  const range = from.node.ownerDocument?.createRange();
  if (!range) return null;
  try {
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
  } catch {
    return null; // the DOM changed underneath the model
  }
  return range.collapsed ? null : range;
}

/** Plain-text offset for a DOM position inside the region (e.g. a selection boundary). */
export function offsetFromPoint(model: TextModel, node: Node, domOffset: number): number {
  if (node instanceof Text) {
    const own = model.segments.filter(
      (segment): segment is TextSegment => segment.kind === 'text' && segment.node === node,
    );
    const last = own[own.length - 1];
    if (last) {
      for (const segment of own) {
        if (domOffset < segment.domStart) return segment.start;
        if (domOffset <= segment.domEnd) {
          if (!segment.collapsed) return segment.start + (domOffset - segment.domStart);
          return domOffset === segment.domStart ? segment.start : segment.start + 1;
        }
      }
      return last.start + last.length;
    }
  }

  // An element boundary, or a text node that contributed nothing: the offset of the
  // first content at or after the position.
  const range = node.ownerDocument?.createRange();
  if (!range) return model.text.length;
  range.setStart(node, domOffset);
  range.collapse(true);
  for (const segment of model.segments) {
    const point = pointInSegment(segment, 0);
    if (point && range.comparePoint(point.node, point.offset) >= 0) return segment.start;
  }
  return model.text.length;
}
