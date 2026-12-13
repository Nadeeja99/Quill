// User settings, kept in `storage.sync` so they follow the user's browser profile.
// The popup writes them; the content script and the service worker read them.

export const DEFAULT_API_BASE_URL = 'http://localhost:8000';
export const API_BASE_URL_KEY = 'apiBaseUrl';
export const ENABLED_KEY = 'enabled';
export const DISABLED_SITES_KEY = 'disabledSites';
export const DICTIONARY_KEY = 'dictionary';
/** Kept in `storage.local`: one id per browser installation, sent as X-Client-Id. */
export const CLIENT_ID_KEY = 'clientId';

// `storage.sync` allows about 8 KB per item, so the lists are capped.
export const MAX_DICTIONARY_WORDS = 500;
export const MAX_WORD_LENGTH = 50;
export const MAX_DISABLED_SITES = 200;

export interface Settings {
  /** The master switch. */
  enabled: boolean;
  /** Hostnames Quill stays out of, lower-case, without "www.". */
  disabledSites: string[];
  apiBaseUrl: string;
  /** Words the user never wants flagged as misspelled. */
  dictionary: string[];
}

export const DEFAULT_SETTINGS: Settings = {
  enabled: true,
  disabledSites: [],
  apiBaseUrl: DEFAULT_API_BASE_URL,
  dictionary: [],
};

const SETTINGS_KEYS = [ENABLED_KEY, DISABLED_SITES_KEY, API_BASE_URL_KEY, DICTIONARY_KEY];

/** The part of `storage.StorageArea` this module needs. */
export interface StorageAreaLike {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set?(items: Record<string, unknown>): Promise<void>;
}

/** Returns `value` when it is an http(s) URL, otherwise the default. */
export function normalizeApiBaseUrl(value: unknown): string {
  return parseApiBaseUrl(value) ?? DEFAULT_API_BASE_URL;
}

/** `value` as a clean http(s) base URL, or null when it is not one. */
export function parseApiBaseUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/** True for the addresses the manifest already grants: localhost on any port. */
export function isLocalApiUrl(baseUrl: string): boolean {
  try {
    const { protocol, hostname } = new URL(baseUrl);
    return protocol === 'http:' && (hostname === 'localhost' || hostname === '127.0.0.1');
  } catch {
    return false;
  }
}

/** The match pattern to request permission for, e.g. "https://api.example.com/*". */
export function originPattern(baseUrl: string): string {
  return `${new URL(baseUrl).origin}/*`;
}

export async function getApiBaseUrl(storage: StorageAreaLike): Promise<string> {
  try {
    const stored = await storage.get(API_BASE_URL_KEY);
    return normalizeApiBaseUrl(stored[API_BASE_URL_KEY]);
  } catch {
    return DEFAULT_API_BASE_URL;
  }
}

/** "WWW.Example.com" -> "example.com". Empty string when there is no usable hostname. */
export function normalizeSite(hostname: string): string {
  return hostname
    .trim()
    .toLowerCase()
    .replace(/\.$/, '')
    .replace(/^www\./, '');
}

export function isSiteDisabled(
  settings: Pick<Settings, 'disabledSites'>,
  hostname: string,
): boolean {
  const site = normalizeSite(hostname);
  return site !== '' && settings.disabledSites.includes(site);
}

/** Whether Quill should run on a page, given every hostname that names it. */
export function shouldRunOn(settings: Settings, hostnames: readonly string[]): boolean {
  return settings.enabled && !hostnames.some((hostname) => isSiteDisabled(settings, hostname));
}

export function setSiteDisabled(
  sites: readonly string[],
  hostname: string,
  disabled: boolean,
): string[] {
  const site = normalizeSite(hostname);
  if (site === '') return [...sites];
  const others = sites.filter((entry) => entry !== site);
  return disabled ? [...others, site].sort().slice(0, MAX_DISABLED_SITES) : others;
}

/** A dictionary entry is one word: trimmed, no spaces, not too long. Null when unusable. */
export function normalizeWord(word: string): string | null {
  const trimmed = word.trim();
  if (trimmed === '' || /\s/.test(trimmed) || trimmed.length > MAX_WORD_LENGTH) return null;
  return trimmed;
}

/** Dictionary words are matched without regard to case. */
export function dictionaryKey(word: string): string {
  return word.trim().toLowerCase();
}

export function addWord(dictionary: readonly string[], word: string): string[] {
  const entry = normalizeWord(word);
  if (entry === null) return [...dictionary];
  const key = dictionaryKey(entry);
  if (dictionary.some((existing) => dictionaryKey(existing) === key)) return [...dictionary];
  if (dictionary.length >= MAX_DICTIONARY_WORDS) return [...dictionary];
  return [...dictionary, entry].sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: 'base' }),
  );
}

export function removeWord(dictionary: readonly string[], word: string): string[] {
  const key = dictionaryKey(word);
  return dictionary.filter((existing) => dictionaryKey(existing) !== key);
}

function stringList(
  value: unknown,
  clean: (entry: string) => string | null,
  max: number,
): string[] {
  if (!Array.isArray(value)) return [];
  const result: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') continue;
    const cleaned = clean(entry);
    if (cleaned !== null && cleaned !== '' && !result.includes(cleaned)) result.push(cleaned);
  }
  return result.slice(0, max);
}

/** Builds settings from raw stored values. Anything missing or malformed gets its default. */
export function parseSettings(stored: Record<string, unknown>): Settings {
  return {
    enabled: stored[ENABLED_KEY] !== false,
    disabledSites: stringList(stored[DISABLED_SITES_KEY], normalizeSite, MAX_DISABLED_SITES),
    apiBaseUrl: normalizeApiBaseUrl(stored[API_BASE_URL_KEY]),
    dictionary: stringList(stored[DICTIONARY_KEY], normalizeWord, MAX_DICTIONARY_WORDS),
  };
}

export async function loadSettings(storage: StorageAreaLike): Promise<Settings> {
  try {
    return parseSettings(await storage.get(SETTINGS_KEYS));
  } catch {
    // Storage is unreachable (the extension was reloaded under this page).
    return DEFAULT_SETTINGS;
  }
}

export async function saveSettings(
  storage: StorageAreaLike,
  patch: Partial<Settings>,
): Promise<void> {
  await storage.set?.(patch);
}

/** Reads the dictionary fresh, adds the word, and writes it back. */
export async function addWordToStoredDictionary(
  storage: StorageAreaLike,
  word: string,
): Promise<void> {
  const stored = await storage.get(DICTIONARY_KEY);
  const current = parseSettings(stored).dictionary;
  await storage.set?.({ [DICTIONARY_KEY]: addWord(current, word) });
}

/** The part of `storage.onChanged` this module needs. */
export interface StorageChangeEvent {
  addListener(listener: (changes: Record<string, unknown>, areaName: string) => void): void;
  removeListener(listener: (changes: Record<string, unknown>, areaName: string) => void): void;
}

/**
 * Calls `onChange` with the current settings now and again whenever one changes.
 * Returns a function that stops watching.
 */
export function watchSettings(
  storage: StorageAreaLike,
  changed: StorageChangeEvent,
  onChange: (settings: Settings) => void,
): () => void {
  let stopped = false;
  const refresh = (): void => {
    void loadSettings(storage).then((settings) => {
      if (!stopped) onChange(settings);
    });
  };
  const listener = (changes: Record<string, unknown>, areaName: string): void => {
    if (areaName === 'sync' && SETTINGS_KEYS.some((key) => key in changes)) refresh();
  };
  changed.addListener(listener);
  refresh();
  return () => {
    stopped = true;
    changed.removeListener(listener);
  };
}

/** The installation's client id, created on first use. */
export async function getClientId(
  storage: StorageAreaLike,
  randomId: () => string = () => crypto.randomUUID(),
): Promise<string | null> {
  try {
    const stored = await storage.get(CLIENT_ID_KEY);
    const existing = stored[CLIENT_ID_KEY];
    if (typeof existing === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(existing)) return existing;
    const created = randomId();
    await storage.set?.({ [CLIENT_ID_KEY]: created });
    return created;
  } catch {
    return null;
  }
}
