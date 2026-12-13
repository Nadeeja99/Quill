// The floating badge on the focused field, and the panel it opens.
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import type { SessionStatus } from '../core/session';
import type { Box } from '../editors/geometry';
import { Panel, type PanelProps } from './Panel';

const BADGE_SIZE = 22;
const BADGE_INSET = 6;
/** Clears the resize handle in the corner of a textarea. */
export const TEXTAREA_BADGE_INSET = 16;
const GAP = 6;
const MARGIN = 8;

/** Swallows mousedown so a click on Quill's UI never takes focus away from the field. */
function keepFieldFocus(element: HTMLElement): void {
  element.addEventListener('mousedown', (event) => {
    event.preventDefault();
  });
}

export class BadgeView {
  private readonly element: HTMLButtonElement;

  constructor(container: HTMLElement, onClick: () => void) {
    this.element = container.ownerDocument.createElement('button');
    this.element.type = 'button';
    this.element.className = 'badge';
    this.element.dataset.testid = 'quill-badge';
    this.element.hidden = true;
    keepFieldFocus(this.element);
    this.element.addEventListener('click', onClick);
    container.append(this.element);
  }

  /**
   * Shows the badge in the bottom-right corner of the field's visible box. `inset` is
   * the distance from that corner; a textarea needs more, to leave its resize handle free.
   */
  update(
    box: Box | null,
    count: number,
    status: SessionStatus,
    panelOpen: boolean,
    inset = BADGE_INSET,
  ): void {
    if (!box) {
      this.element.hidden = true;
      return;
    }
    const height = box.bottom - box.top;
    // In a single-line input the badge is centred vertically.
    const top =
      height < BADGE_SIZE + 2 * BADGE_INSET + 8
        ? box.top + (height - BADGE_SIZE) / 2
        : box.bottom - BADGE_SIZE - inset;
    this.element.style.left = `${box.right - BADGE_SIZE - inset}px`;
    this.element.style.top = `${top}px`;

    let state: string;
    let label: string;
    let text: string;
    if (count > 0) {
      state = 'has-suggestions';
      text = count > 99 ? '99+' : String(count);
      label = count === 1 ? '1 suggestion' : `${count} suggestions`;
    } else if (status === 'error') {
      state = 'error';
      text = '!';
      label = 'Quill cannot reach its API';
    } else if (status === 'checking') {
      state = 'checking';
      text = '…';
      label = 'Checking';
    } else {
      state = 'clear';
      text = '✓';
      label = 'No suggestions';
    }
    this.element.className = `badge ${state}`;
    this.element.dataset.count = String(count);
    this.element.textContent = text;
    this.element.setAttribute('aria-label', `Quill: ${label}. Open panel`);
    this.element.setAttribute('aria-expanded', String(panelOpen));
    this.element.title = `Quill: ${label}`;
    this.element.hidden = false;
  }

  /** Where the badge is drawn, or null when it is hidden. */
  get rect(): DOMRect | null {
    return this.element.hidden ? null : this.element.getBoundingClientRect();
  }

  hide(): void {
    this.element.hidden = true;
  }

  destroy(): void {
    this.element.remove();
  }
}

export class PanelView {
  private readonly element: HTMLDivElement;
  private readonly root: Root;
  private visible = false;

  constructor(container: HTMLElement) {
    this.element = container.ownerDocument.createElement('div');
    this.element.className = 'panel';
    this.element.dataset.testid = 'quill-panel';
    this.element.setAttribute('role', 'dialog');
    this.element.setAttribute('aria-label', 'Quill');
    this.element.hidden = true;
    keepFieldFocus(this.element);
    container.append(this.element);
    this.root = createRoot(this.element);
  }

  get isOpen(): boolean {
    return this.visible;
  }

  render(props: PanelProps): void {
    // Synchronous, so the panel can be measured and positioned in the same frame.
    flushSync(() => {
      this.root.render(<Panel {...props} />);
    });
    this.visible = true;
    this.element.hidden = false;
  }

  /** Places the panel above the badge, or below it when there is no room above. */
  position(badge: DOMRect): void {
    const view = this.element.ownerDocument.defaultView;
    if (!view || !this.visible) return;
    const { width, height } = this.element.getBoundingClientRect();
    const maxLeft = Math.max(MARGIN, view.innerWidth - width - MARGIN);
    const left = Math.min(Math.max(badge.right - width, MARGIN), maxLeft);

    let top = badge.top - GAP - height;
    if (top < MARGIN) {
      const below = badge.bottom + GAP;
      top = below + height <= view.innerHeight - MARGIN ? below : MARGIN;
    }
    this.element.style.left = `${left}px`;
    this.element.style.top = `${top}px`;
  }

  hide(): void {
    if (!this.visible) return;
    this.visible = false;
    this.element.hidden = true;
    this.root.render(null);
  }

  destroy(): void {
    this.root.unmount();
    this.element.remove();
  }
}
