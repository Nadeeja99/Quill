// Which site a frame belongs to, for the per-site switch in the popup.

/**
 * Every hostname that names the page this frame is part of: its own, and the top-level
 * page's when the frame is embedded. Disabling Quill on a site also covers the frames
 * that site embeds, and a frame from a disabled site stays off wherever it is embedded.
 */
export function pageHostnames(view: Window): string[] {
  const hostnames = new Set<string>();
  const own = view.location.hostname;
  if (own) hostnames.add(own);
  try {
    // Throws for a cross-origin top frame.
    const top = view.top?.location.hostname;
    if (top) hostnames.add(top);
  } catch {
    // Chrome lists the ancestors' origins, outermost last. Firefox has no equivalent,
    // so there a cross-origin frame is matched by its own hostname only.
    const ancestors = view.location.ancestorOrigins as DOMStringList | undefined;
    const topOrigin = ancestors?.[ancestors.length - 1];
    if (topOrigin) {
      try {
        hostnames.add(new URL(topOrigin).hostname);
      } catch {
        // Not a URL (an opaque origin).
      }
    }
  }
  return [...hostnames];
}
