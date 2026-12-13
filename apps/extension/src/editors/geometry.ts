// Shared rectangle maths for editors. All coordinates are viewport coordinates.
import type { Rect } from './types';

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function paddingBox(element: Element): Box {
  const rect = element.getBoundingClientRect();
  const left = rect.left + element.clientLeft;
  const top = rect.top + element.clientTop;
  return { left, top, right: left + element.clientWidth, bottom: top + element.clientHeight };
}

function parentAcrossShadow(element: Element): Element | null {
  if (element.parentElement) return element.parentElement;
  const root = element.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

/**
 * The part of `element` the user can actually see: its padding box, cut down by every
 * scrolling ancestor and by the viewport. Null when nothing is visible. Underlines are
 * clipped to this, so they never float over unrelated page content.
 */
export function visibleBox(element: HTMLElement): Box | null {
  const view = element.ownerDocument.defaultView;
  if (!view) return null;

  const box = paddingBox(element);
  const intersect = (other: Box): void => {
    box.left = Math.max(box.left, other.left);
    box.top = Math.max(box.top, other.top);
    box.right = Math.min(box.right, other.right);
    box.bottom = Math.min(box.bottom, other.bottom);
  };

  const root = element.ownerDocument.documentElement;
  for (
    let ancestor = parentAcrossShadow(element);
    ancestor && ancestor !== root;
    ancestor = parentAcrossShadow(ancestor)
  ) {
    const style = view.getComputedStyle(ancestor);
    if (style.overflowX !== 'visible' || style.overflowY !== 'visible') {
      intersect(paddingBox(ancestor));
    }
  }
  intersect({ left: 0, top: 0, right: view.innerWidth, bottom: view.innerHeight });

  return box.right - box.left > 0 && box.bottom - box.top > 0 ? box : null;
}

interface RawRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Moves rects by (dx, dy) and clips them to `box`. Horizontally a rect is trimmed. A
 * rect is dropped when its bottom edge, where the underline is drawn, is outside the box.
 */
export function clipRects(rects: Iterable<RawRect>, box: Box, dx = 0, dy = 0): Rect[] {
  const result: Rect[] = [];
  for (const raw of rects) {
    const left = Math.max(raw.left + dx, box.left);
    const right = Math.min(raw.right + dx, box.right);
    const top = raw.top + dy;
    const bottom = raw.bottom + dy;
    if (right - left < 1 || bottom > box.bottom + 1 || bottom < box.top) continue;
    result.push({ left, top, width: right - left, height: bottom - top });
  }
  return result;
}

/**
 * A DOM Range reports one rect per inline box, so a word inside <b> or <span> can yield
 * several overlapping rects on one line. This merges rects that share a line and touch.
 */
export function mergeLineRects(rects: readonly Rect[]): Rect[] {
  const sorted = [...rects].sort((a, b) => a.top - b.top || a.left - b.left);
  const merged: Rect[] = [];
  for (const rect of sorted) {
    const bottom = rect.top + rect.height;
    const same = merged.find((other) => {
      const otherBottom = other.top + other.height;
      const overlap = Math.min(bottom, otherBottom) - Math.max(rect.top, other.top);
      const sameLine = overlap > Math.min(rect.height, other.height) / 2;
      const touches =
        rect.left <= other.left + other.width + 1 && other.left <= rect.left + rect.width + 1;
      return sameLine && touches;
    });
    if (!same) {
      merged.push({ ...rect });
      continue;
    }
    const left = Math.min(same.left, rect.left);
    const right = Math.max(same.left + same.width, rect.left + rect.width);
    const top = Math.min(same.top, rect.top);
    const newBottom = Math.max(same.top + same.height, bottom);
    same.left = left;
    same.width = right - left;
    same.top = top;
    same.height = newBottom - top;
  }
  return merged;
}
