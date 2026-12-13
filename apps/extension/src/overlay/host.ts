// The overlay: one custom element attached to <html>, with an open shadow root that
// holds everything Quill draws. Nothing in the host page's own DOM is modified.
import { OVERLAY_CSS } from './styles';

export const OVERLAY_TAG = 'quill-overlay';

export class OverlayHost {
  readonly host: HTMLElement;
  readonly root: ShadowRoot;
  /** Hidden mirror elements used to measure text positions. */
  readonly measureLayer: HTMLDivElement;
  readonly underlineLayer: HTMLDivElement;
  /** Interactive UI (the suggestion card). */
  readonly uiLayer: HTMLDivElement;

  constructor(private readonly doc: Document) {
    this.host = doc.createElement(OVERLAY_TAG);
    // Inline !important styles: page CSS must not be able to move or hide the overlay.
    const style = this.host.style;
    for (const [property, value] of [
      ['all', 'initial'],
      ['position', 'fixed'],
      ['top', '0'],
      ['left', '0'],
      ['width', '0'],
      ['height', '0'],
      ['z-index', '2147483647'],
      ['pointer-events', 'none'],
    ] as const) {
      style.setProperty(property, value, 'important');
    }

    // Open, so automated tests can see inside. It only ever contains suggestions about
    // text the page already has.
    this.root = this.host.attachShadow({ mode: 'open' });
    const sheet = doc.createElement('style');
    sheet.textContent = OVERLAY_CSS;
    this.measureLayer = this.createLayer('measure');
    this.underlineLayer = this.createLayer('underlines');
    this.uiLayer = this.createLayer('ui');
    this.root.append(sheet, this.measureLayer, this.underlineLayer, this.uiLayer);
    this.ensureAttached();
  }

  /** Re-attaches the overlay if the page removed it (some apps rebuild <html> children). */
  ensureAttached(): void {
    if (!this.host.isConnected) this.doc.documentElement.append(this.host);
  }

  destroy(): void {
    this.host.remove();
  }

  private createLayer(name: string): HTMLDivElement {
    const layer = this.doc.createElement('div');
    layer.className = `layer ${name}`;
    return layer;
  }
}
