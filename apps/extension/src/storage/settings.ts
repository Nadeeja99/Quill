// User settings. Milestone 2 only needs the API base URL; the popup that edits these
// arrives in Milestone 6.

export const DEFAULT_API_BASE_URL = 'http://localhost:8000';
export const API_BASE_URL_KEY = 'apiBaseUrl';

/** The part of `storage.StorageArea` this module needs. */
export interface StorageAreaLike {
  get(key: string): Promise<Record<string, unknown>>;
}

/** Returns `value` when it is an http(s) URL, otherwise the default. */
export function normalizeApiBaseUrl(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_API_BASE_URL;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return DEFAULT_API_BASE_URL;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return DEFAULT_API_BASE_URL;
  }
}

export async function getApiBaseUrl(storage: StorageAreaLike): Promise<string> {
  try {
    const stored = await storage.get(API_BASE_URL_KEY);
    return normalizeApiBaseUrl(stored[API_BASE_URL_KEY]);
  } catch {
    return DEFAULT_API_BASE_URL;
  }
}
