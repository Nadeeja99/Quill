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
    this.applyStyles();
    this.measureLayer = this.createLayer('measure');
    this.underlineLayer = this.createLayer('underlines');
    this.uiLayer = this.createLayer('ui');
    this.root.append(this.measureLayer, this.underlineLayer, this.uiLayer);
    this.ensureAttached();
  }

  /** Re-attaches the overlay if the page removed it (some apps rebuild <html> children). */
  ensureAttached(): void {
    if (!this.host.isConnected) this.doc.documentElement.append(this.host);
  }

  destroy(): void {
    this.host.remove();
  }

  /**
   * Sites such as Gmail send a Content-Security-Policy that blocks inline <style>
   * elements. A constructed stylesheet is not inline, so it is allowed. The <style>
   * element is only a fallback for browsers without constructed stylesheets.
   */
  private applyStyles(): void {
    const view = this.doc.defaultView;
    try {
      if (view && 'adoptedStyleSheets' in this.root) {
        const sheet = new view.CSSStyleSheet();
        sheet.replaceSync(OVERLAY_CSS);
        this.root.adoptedStyleSheets = [sheet];
        return;
      }
    } catch {
      // Fall through to the <style> element.
    }
    const style = this.doc.createElement('style');
    style.textContent = OVERLAY_CSS;
    this.root.append(style);
  }

  private createLayer(name: string): HTMLDivElement {
    const layer = this.doc.createElement('div');
    layer.className = `layer ${name}`;
    return layer;
  }
}
