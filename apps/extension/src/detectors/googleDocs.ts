// Google's editors draw their text on a canvas and keep it in their own model, so there
// is no ordinary text field for Quill to read or change. Quill stays out and says so.

export type GoogleEditor = 'Google Docs' | 'Google Sheets' | 'Google Slides';

const EDITORS = new Map<string, GoogleEditor>([
  ['document', 'Google Docs'],
  ['spreadsheets', 'Google Sheets'],
  ['presentation', 'Google Slides'],
]);

/** The Google editor a URL belongs to, or null for any other page. */
export function detectGoogleEditor(url: string | URL | Location): GoogleEditor | null {
  let hostname: string;
  let pathname: string;
  try {
    ({ hostname, pathname } = typeof url === 'string' ? new URL(url) : url);
  } catch {
    return null;
  }
  if (hostname.toLowerCase() !== 'docs.google.com') return null;
  // "/document/d/<id>/edit" -> "document"
  return EDITORS.get(pathname.split('/')[1] ?? '') ?? null;
}
