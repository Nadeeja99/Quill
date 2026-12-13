// Fields Quill must never read. These checks run before any text is touched.

export const IGNORE_ATTRIBUTE = 'data-quill-ignore';

// Inputs that were ever seen as type="password". A "show password" toggle switches the
// type to "text", and the field must stay private after that.
const seenPasswordFields = new WeakSet<Element>();

function parentAcrossShadow(node: Element): Element | null {
  if (node.parentElement) return node.parentElement;
  const root = node.getRootNode();
  return root instanceof ShadowRoot ? root.host : null;
}

/** True when the element, or any ancestor (crossing shadow roots), has `data-quill-ignore`. */
export function isInsideIgnoredSubtree(element: Element): boolean {
  for (let node: Element | null = element; node; node = parentAcrossShadow(node)) {
    if (node.hasAttribute(IGNORE_ATTRIBUTE)) return true;
  }
  return false;
}

function hasSensitiveAutocomplete(element: Element): boolean {
  const tokens = (element.getAttribute('autocomplete') ?? '').toLowerCase().split(/\s+/);
  return tokens.some(
    (token) =>
      token.startsWith('cc-') ||
      token === 'one-time-code' ||
      token === 'current-password' ||
      token === 'new-password',
  );
}

/** True for password fields, payment-card fields, one-time-code fields and ignored subtrees. */
export function isPrivateField(element: Element): boolean {
  if (element.tagName === 'INPUT') {
    const type = (element.getAttribute('type') ?? '').toLowerCase();
    if (type === 'password') seenPasswordFields.add(element);
    if (seenPasswordFields.has(element)) return true;
  }
  return hasSensitiveAutocomplete(element) || isInsideIgnoredSubtree(element);
}
