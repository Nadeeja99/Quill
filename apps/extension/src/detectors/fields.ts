// Decides which focused elements Quill attaches to.
import { isPrivateField } from './privacy';

export type FieldKind = 'textarea' | 'input' | 'contenteditable';

export interface TextField {
  kind: FieldKind;
  element: HTMLElement;
}

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email']);

/**
 * The outermost element of the editable region containing `element`, or null.
 * `contenteditable` is inherited, and `contenteditable="false"` ends the region.
 * (Computed by hand because `isContentEditable` is not available in every DOM.)
 */
export function findEditingHost(element: Element): HTMLElement | null {
  let host: HTMLElement | null = null;
  for (let node: Element | null = element; node; node = node.parentElement) {
    const value = node.getAttribute('contenteditable');
    if (value === null) continue;
    if (value.toLowerCase() === 'false') break;
    host = node as HTMLElement;
  }
  return host;
}

/** Classifies an element as a supported, non-private text field, or returns null. */
export function classifyField(element: Element | null): TextField | null {
  if (!element) return null;
  // Privacy first, for every element: this is also what records a password input, so
  // it stays private if a "show password" toggle later changes its type to "text".
  if (isPrivateField(element)) return null;

  let field: TextField | null = null;
  if (element.tagName === 'TEXTAREA') {
    const textarea = element as HTMLTextAreaElement;
    if (!textarea.disabled && !textarea.readOnly) field = { kind: 'textarea', element: textarea };
  } else if (element.tagName === 'INPUT') {
    const input = element as HTMLInputElement;
    // `input.type` reports "text" when the attribute is missing or unknown.
    if (TEXT_INPUT_TYPES.has(input.type) && !input.disabled && !input.readOnly) {
      field = { kind: 'input', element: input };
    }
  } else {
    const host = findEditingHost(element);
    if (host) field = { kind: 'contenteditable', element: host };
  }

  if (!field) return null;
  // The editing host can carry the markers even when the focused descendant does not.
  if (field.element !== element && isPrivateField(field.element)) return null;
  return field;
}

/** The focused element, looking through open shadow roots. */
export function deepActiveElement(doc: Document): Element | null {
  let active = doc.activeElement;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  return active;
}

/**
 * Calls `onChange` with the supported field that gained focus, or null when focus
 * moves to anything else. Returns a function that stops watching.
 */
export function watchFieldFocus(
  doc: Document,
  onChange: (field: TextField | null) => void,
): () => void {
  let current: HTMLElement | null = null;

  const update = (target: Element | null): void => {
    const field = classifyField(target);
    const element = field?.element ?? null;
    if (element === current) return;
    current = element;
    onChange(field);
  };

  const onFocusIn = (event: FocusEvent): void => {
    // composedPath()[0] is the real target when focus lands inside an open shadow root.
    const target = event.composedPath()[0] ?? event.target;
    update(target instanceof Element ? target : null);
  };
  const onFocusOut = (event: FocusEvent): void => {
    // relatedTarget is null when focus leaves the document; focusin handles the rest.
    if (event.relatedTarget === null) update(null);
  };

  doc.addEventListener('focusin', onFocusIn, true);
  doc.addEventListener('focusout', onFocusOut, true);
  update(deepActiveElement(doc));

  return () => {
    doc.removeEventListener('focusin', onFocusIn, true);
    doc.removeEventListener('focusout', onFocusOut, true);
  };
}
