// Wires everything together for one document: watches focus, owns the overlay, runs a
// FieldSession for the focused field, and turns pointer movement into cards.
import type { RewriteTone, Suggestion, ToneScore } from '@quill/shared';
import type { RewriteResult } from '../api/messages';
import { watchFieldFocus, type TextField } from '../detectors/fields';
import { ContentEditableEditor } from '../editors/contenteditable';
import { visibleBox } from '../editors/geometry';
import { TextareaEditor } from '../editors/textarea';
import type { EditorAdapter } from '../editors/types';
import { CardView } from '../overlay/cardView';
import { OverlayHost } from '../overlay/host';
import { Mirror } from '../overlay/mirror';
import { BadgeView, PanelView, TEXTAREA_BADGE_INSET } from '../overlay/panelView';
import { dictionaryKey, normalizeWord } from '../storage/settings';
import { UnderlineLayer, underlineKind, type UnderlineItem } from '../overlay/underlines';
import { Assistant } from './assistant';
import { SuggestionCache } from './paragraphs';
import { FieldSession } from './session';

/** How long the pointer must rest on an underline before its card opens. */
const HOVER_OPEN_MS = 250;
/** Grace period to move the pointer from the underline onto the card. */
const HOVER_CLOSE_MS = 350;

export interface ControllerDeps {
  check(text: string, signal: AbortSignal): Promise<Suggestion[]>;
  detectTone(text: string, signal: AbortSignal): Promise<ToneScore[]>;
  rewrite(text: string, tone: RewriteTone, signal: AbortSignal): Promise<RewriteResult>;
  /** Saves a word to the user's personal dictionary. */
  addToDictionary(word: string): void;
}

/** The word a spelling suggestion is about, if it is a single word. */
function dictionaryWordOf(suggestion: Suggestion): string | null {
  return suggestion.type === 'spelling' ? normalizeWord(suggestion.original) : null;
}

interface Ui {
  overlay: OverlayHost;
  mirror: Mirror;
  underlines: UnderlineLayer;
  card: CardView;
  badge: BadgeView;
  panel: PanelView;
}

interface ActiveField {
  editor: EditorAdapter;
  session: FieldSession;
  /** Tone and rewrite state for the panel. Lives while the field has focus. */
  assistant: Assistant;
  detach(): void;
}

export class QuillController {
  private readonly cache = new SuggestionCache();
  /** Editor and session live as long as the field element does, across focus changes. */
  private fields = new WeakMap<HTMLElement, { editor: EditorAdapter; session: FieldSession }>();
  /** Lower-cased words from the user's personal dictionary. */
  private dictionary = new Set<string>();
  /** Aborted when the controller stops: cancels every request still in flight. */
  private lifetime = new AbortController();
  private ui: Ui | undefined;
  private active: ActiveField | undefined;
  private frame: number | undefined;
  private openTimer: ReturnType<typeof setTimeout> | undefined;
  private closeTimer: ReturnType<typeof setTimeout> | undefined;
  private pendingOpenId: string | null = null;
  /** The panel's content changed and it must be rendered again (not just moved). */
  private panelDirty = false;

  constructor(
    private readonly doc: Document,
    private readonly deps: ControllerDeps,
  ) {}

  /** Starts watching the document. Returns a function that removes everything again. */
  start(): () => void {
    this.lifetime = new AbortController();
    const stopFocus = watchFieldFocus(this.doc, (field) => {
      this.onFocusChange(field);
    });
    return () => {
      stopFocus();
      // Nothing may reach the API after a stop (the user switched Quill off): cancel
      // what is in flight, and drop the sessions so their timers cannot start more.
      this.lifetime.abort();
      this.active?.session.dispose();
      this.deactivate();
      this.fields = new WeakMap();
      this.ui?.card.destroy();
      this.ui?.panel.destroy();
      this.ui?.badge.destroy();
      this.ui?.mirror.dispose();
      this.ui?.overlay.destroy();
      this.ui = undefined;
    };
  }

  /** Replaces the personal dictionary. Matching spelling suggestions disappear. */
  setDictionary(words: readonly string[]): void {
    this.dictionary = new Set(words.map(dictionaryKey));
    this.invalidatePanel();
  }

  private getUi(): Ui {
    if (!this.ui) {
      const overlay = new OverlayHost(this.doc);
      this.ui = {
        overlay,
        mirror: new Mirror(overlay.measureLayer),
        underlines: new UnderlineLayer(overlay.underlineLayer),
        card: new CardView(overlay.uiLayer, {
          onApply: (id) => {
            this.closeCard();
            this.active?.session.apply(id);
          },
          onIgnore: (id) => {
            this.closeCard();
            this.active?.session.ignore(id);
          },
          dictionaryWord: dictionaryWordOf,
          onAddToDictionary: (_id, word) => {
            this.closeCard();
            // Hide the underline at once; the stored dictionary confirms it shortly.
            this.dictionary.add(dictionaryKey(word));
            this.deps.addToDictionary(word);
            this.invalidatePanel();
          },
        }),
        badge: new BadgeView(overlay.uiLayer, () => {
          this.togglePanel();
        }),
        panel: new PanelView(overlay.uiLayer),
      };
    }
    this.ui.overlay.ensureAttached();
    return this.ui;
  }

  private onFocusChange(field: TextField | null): void {
    this.deactivate();
    if (!field) return;

    const ui = this.getUi();
    const element = field.element;
    let entry = this.fields.get(element);
    if (!entry) {
      const editor: EditorAdapter =
        field.kind === 'contenteditable'
          ? new ContentEditableEditor(element, () => {
              // The page changed the DOM (typing, or an editor framework re-rendering).
              this.scheduleRender();
            })
          : new TextareaEditor(element as HTMLTextAreaElement | HTMLInputElement, ui.mirror);
      const lifetime = this.lifetime.signal;
      const session = new FieldSession(editor, {
        check: (text, signal) => this.deps.check(text, AbortSignal.any([signal, lifetime])),
        cache: this.cache,
        isSuppressed: (suggestion) => {
          const word = dictionaryWordOf(suggestion);
          return word !== null && this.dictionary.has(dictionaryKey(word));
        },
        onChange: () => {
          this.invalidatePanel();
        },
      });
      entry = { editor, session };
      this.fields.set(element, entry);
    }

    entry.editor.setActive(true);
    const { editor, session } = entry;
    const assistant = new Assistant({
      getText: () => editor.getText(),
      detectTone: (text, signal) => this.deps.detectTone(text, signal),
      rewrite: (text, tone, signal) => this.deps.rewrite(text, tone, signal),
      applyRewrite: (original, rewritten) => session.applyRewrite(original, rewritten),
      onChange: () => {
        this.invalidatePanel();
      },
    });
    this.active = { ...entry, assistant, detach: this.attachListeners(element, session) };
    entry.session.start();
    this.scheduleRender();
  }

  private deactivate(): void {
    if (!this.active) return;
    this.active.detach();
    this.active.assistant.dispose();
    this.active.editor.setActive(false);
    this.active = undefined;
    this.closeCard();
    this.ui?.underlines.clear();
    this.ui?.panel.hide();
    this.ui?.badge.hide();
  }

  private attachListeners(element: HTMLElement, session: FieldSession): () => void {
    const view = this.doc.defaultView;
    const abort = new AbortController();
    const options = { signal: abort.signal, passive: true } as const;
    const capture = { ...options, capture: true } as const;
    const redraw = (): void => {
      this.scheduleRender();
    };

    element.addEventListener(
      'input',
      () => {
        this.closeCard();
        session.sync();
      },
      options,
    );
    // Covers value changes that fire no input event (form reset, script-set values).
    element.addEventListener(
      'change',
      () => {
        session.sync();
      },
      options,
    );
    element.addEventListener(
      'keydown',
      (event) => {
        if (event.key === 'Escape') {
          this.closeCard();
          this.active?.assistant.hide();
        }
      },
      options,
    );
    element.addEventListener(
      'click',
      (event) => {
        this.onPointer(event, true);
      },
      options,
    );
    this.doc.addEventListener(
      'mousemove',
      (event) => {
        this.onPointer(event, false);
      },
      capture,
    );
    this.doc.addEventListener(
      'mousedown',
      (event) => {
        // A click anywhere outside the card dismisses it. Clicks inside the card never
        // reach here as "outside": the card is in the overlay's shadow tree.
        if (!this.isInsideOverlay(event)) this.closeCard();
      },
      capture,
    );
    // Capture phase on the document catches scrolling of any ancestor and of the field.
    this.doc.addEventListener('scroll', redraw, capture);
    view?.addEventListener('resize', redraw, options);

    let observer: ResizeObserver | undefined;
    if (view && 'ResizeObserver' in view) {
      observer = new view.ResizeObserver(redraw);
      observer.observe(element);
    }

    return () => {
      abort.abort();
      observer?.disconnect();
    };
  }

  private isInsideOverlay(event: Event): boolean {
    return this.ui !== undefined && event.composedPath().includes(this.ui.overlay.host);
  }

  private onPointer(event: MouseEvent, isClick: boolean): void {
    const { ui, active } = this;
    if (!ui || !active) return;
    if (this.isInsideOverlay(event)) {
      // Pointer is on the card: keep it open.
      clearTimeout(this.closeTimer);
      this.closeTimer = undefined;
      return;
    }

    // Only text that is actually under the pointer counts: the event target must be
    // the field or something inside it, not an element drawn on top of it.
    const overField = event.composedPath().includes(active.editor.element);
    const hit = overField ? ui.underlines.hitTest(event.clientX, event.clientY) : null;

    if (hit) {
      clearTimeout(this.closeTimer);
      this.closeTimer = undefined;
      if (hit.id === ui.card.openId) return;
      if (isClick) {
        this.openCard(hit.id);
      } else if (this.pendingOpenId !== hit.id) {
        clearTimeout(this.openTimer);
        this.pendingOpenId = hit.id;
        this.openTimer = setTimeout(() => {
          this.openCard(hit.id);
        }, HOVER_OPEN_MS);
      }
      return;
    }

    clearTimeout(this.openTimer);
    this.pendingOpenId = null;
    if (ui.card.openId !== null && this.closeTimer === undefined) {
      this.closeTimer = setTimeout(() => {
        this.closeTimer = undefined;
        if (!ui.card.isHovered) this.closeCard();
      }, HOVER_CLOSE_MS);
    }
  }

  private openCard(id: string): void {
    clearTimeout(this.openTimer);
    this.pendingOpenId = null;
    const { ui, active } = this;
    if (!ui || !active) return;
    const suggestion = active.session.getSuggestions().find((s) => s.id === id);
    const anchor = ui.underlines.anchorFor(id);
    if (!suggestion || !anchor) return;
    ui.card.show(suggestion, anchor);
    this.scheduleRender();
  }

  private closeCard(): void {
    clearTimeout(this.openTimer);
    clearTimeout(this.closeTimer);
    this.closeTimer = undefined;
    this.pendingOpenId = null;
    if (this.ui?.card.openId != null) {
      this.ui.card.hide();
      this.scheduleRender();
    }
  }

  private togglePanel(): void {
    const assistant = this.active?.assistant;
    if (!assistant) return;
    if (assistant.open) {
      assistant.hide();
    } else {
      this.closeCard();
      assistant.show();
    }
  }

  /** The panel's content changed: render it again on the next frame. */
  private invalidatePanel(): void {
    this.panelDirty = true;
    this.scheduleRender();
  }

  private scheduleRender(): void {
    const view = this.doc.defaultView;
    if (!view || this.frame !== undefined) return;
    this.frame = view.requestAnimationFrame(() => {
      this.frame = undefined;
      this.render();
    });
  }

  private render(): void {
    const { ui, active } = this;
    if (!ui || !active) return;
    ui.overlay.ensureAttached();

    // Pick up text that changed without an input event before measuring.
    active.session.sync();
    const suggestions = active.session.getSuggestions();
    const rects = active.editor.measure(suggestions);
    const items: UnderlineItem[] = suggestions.map((suggestion, index) => ({
      id: suggestion.id,
      kind: underlineKind(suggestion.type),
      rects: rects[index] ?? [],
    }));
    ui.underlines.render(items, ui.card.openId);

    const openId = ui.card.openId;
    if (openId !== null) {
      const anchor = ui.underlines.anchorFor(openId);
      // The suggestion is gone or scrolled out of view.
      if (anchor) ui.card.position(anchor);
      else this.closeCard();
    }

    this.renderAssistant(ui, active, suggestions);
  }

  private renderAssistant(ui: Ui, active: ActiveField, suggestions: Suggestion[]): void {
    const { assistant, session } = active;
    // Drops a rewrite preview that no longer matches the text, and refreshes the tone.
    assistant.syncText();

    ui.badge.update(
      visibleBox(active.editor.element),
      suggestions.length,
      session.status,
      assistant.open,
      active.editor.element.tagName === 'TEXTAREA' ? TEXTAREA_BADGE_INSET : undefined,
    );
    const badge = ui.badge.rect;
    if (!assistant.open || !badge) {
      // Closed by the user, or the field scrolled out of view.
      if (assistant.open) assistant.hide();
      ui.panel.hide();
      return;
    }

    if (this.panelDirty || !ui.panel.isOpen) {
      this.panelDirty = false;
      ui.panel.render({
        suggestions,
        status: session.status,
        tone: assistant.tone,
        rewrite: assistant.rewrite,
        onApply: (id) => {
          session.apply(id);
        },
        onIgnore: (id) => {
          session.ignore(id);
        },
        onRewrite: (tone) => {
          assistant.requestRewrite(tone);
        },
        onDiscardRewrite: () => {
          assistant.discardRewrite();
        },
        onAcceptRewrite: () => {
          assistant.acceptRewrite();
        },
        onClose: () => {
          assistant.hide();
        },
      });
    }
    ui.panel.position(badge);
  }
}
