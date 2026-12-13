import { describe, expect, it, vi } from 'vitest';
import { detectGoogleEditor } from '../../src/detectors/googleDocs';
import { pageHostnames } from '../../src/detectors/site';
import {
  DEFAULT_SETTINGS,
  MAX_DICTIONARY_WORDS,
  addWord,
  addWordToStoredDictionary,
  dictionaryKey,
  getClientId,
  isLocalApiUrl,
  isSiteDisabled,
  loadSettings,
  normalizeSite,
  normalizeWord,
  originPattern,
  parseApiBaseUrl,
  parseSettings,
  removeWord,
  setSiteDisabled,
  shouldRunOn,
  watchSettings,
  type Settings,
} from '../../src/storage/settings';
import { FakeStorage, flushPromises } from './helpers';

const settings = (patch: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...patch });

describe('parseSettings', () => {
  it('gives defaults for an empty store', () => {
    expect(parseSettings({})).toEqual({
      enabled: true,
      disabledSites: [],
      apiBaseUrl: 'http://localhost:8000',
      dictionary: [],
    });
  });

  it('reads stored values', () => {
    expect(
      parseSettings({
        enabled: false,
        disabledSites: ['example.com'],
        apiBaseUrl: 'https://api.example.com/',
        dictionary: ['Kubernetes'],
      }),
    ).toEqual({
      enabled: false,
      disabledSites: ['example.com'],
      apiBaseUrl: 'https://api.example.com',
      dictionary: ['Kubernetes'],
    });
  });

  it('survives malformed values', () => {
    expect(
      parseSettings({
        enabled: 'no',
        disabledSites: 'example.com',
        apiBaseUrl: 'javascript:alert(1)',
        dictionary: [5, null, 'ok', 'two words', '', 'ok', 'x'.repeat(51)],
      }),
    ).toEqual({ ...DEFAULT_SETTINGS, dictionary: ['ok'] });
  });

  it('normalises site entries and drops duplicates', () => {
    expect(
      parseSettings({ disabledSites: ['WWW.Example.com', 'example.com', ' mail.test. '] })
        .disabledSites,
    ).toEqual(['example.com', 'mail.test']);
  });

  it('falls back to defaults when storage cannot be read', async () => {
    const storage = new FakeStorage({ enabled: false });
    storage.failure = new Error('context invalidated');
    expect(await loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
  });
});

describe('per-site switch', () => {
  it('normalises hostnames', () => {
    expect(normalizeSite('WWW.Example.COM')).toBe('example.com');
    expect(normalizeSite('mail.google.com')).toBe('mail.google.com');
    expect(normalizeSite('')).toBe('');
  });

  it('matches the exact site, with or without www', () => {
    const current = settings({ disabledSites: ['example.com'] });
    expect(isSiteDisabled(current, 'example.com')).toBe(true);
    expect(isSiteDisabled(current, 'www.example.com')).toBe(true);
    expect(isSiteDisabled(current, 'mail.example.com')).toBe(false);
    expect(isSiteDisabled(current, 'notexample.com')).toBe(false);
    expect(isSiteDisabled(current, '')).toBe(false);
  });

  it('runs only when switched on and no hostname of the page is disabled', () => {
    const current = settings({ disabledSites: ['blocked.test'] });
    expect(shouldRunOn(current, ['ok.test'])).toBe(true);
    expect(shouldRunOn(current, ['blocked.test'])).toBe(false);
    // A frame from another site, embedded in a disabled page, and the other way round.
    expect(shouldRunOn(current, ['widget.test', 'blocked.test'])).toBe(false);
    expect(shouldRunOn(current, ['blocked.test', 'ok.test'])).toBe(false);
    expect(shouldRunOn(settings({ enabled: false }), ['ok.test'])).toBe(false);
    // A page without a hostname (a local file) follows the master switch.
    expect(shouldRunOn(current, [])).toBe(true);
  });

  it('adds and removes sites', () => {
    expect(setSiteDisabled([], 'www.B.test', true)).toEqual(['b.test']);
    expect(setSiteDisabled(['b.test'], 'a.test', true)).toEqual(['a.test', 'b.test']);
    expect(setSiteDisabled(['a.test', 'b.test'], 'a.test', true)).toEqual(['a.test', 'b.test']);
    expect(setSiteDisabled(['a.test', 'b.test'], 'www.a.test', false)).toEqual(['b.test']);
    expect(setSiteDisabled(['a.test'], '', true)).toEqual(['a.test']);
  });

  it('collects the frame and top-level hostnames', () => {
    const page = {
      location: { hostname: 'site.test' },
      top: { location: { hostname: 'site.test' } },
    };
    expect(pageHostnames(page as unknown as Window)).toEqual(['site.test']);

    const sameOriginFrame = {
      location: { hostname: 'frame.test' },
      top: { location: { hostname: 'top.test' } },
    };
    expect(pageHostnames(sameOriginFrame as unknown as Window)).toEqual(['frame.test', 'top.test']);

    const crossOriginFrame = {
      location: {
        hostname: 'frame.test',
        ancestorOrigins: ['https://middle.test', 'https://top.test'],
      },
      get top(): never {
        throw new DOMException('Blocked a frame from accessing a cross-origin frame.');
      },
    };
    expect(pageHostnames(crossOriginFrame as unknown as Window)).toEqual([
      'frame.test',
      'top.test',
    ]);

    const firefoxCrossOriginFrame = {
      location: { hostname: 'frame.test' },
      get top(): never {
        throw new DOMException('denied');
      },
    };
    expect(pageHostnames(firefoxCrossOriginFrame as unknown as Window)).toEqual(['frame.test']);
  });
});

describe('personal dictionary', () => {
  it('accepts single words only', () => {
    expect(normalizeWord('  Kubernetes ')).toBe('Kubernetes');
    expect(normalizeWord("O'Brien")).toBe("O'Brien");
    expect(normalizeWord('two words')).toBeNull();
    expect(normalizeWord('   ')).toBeNull();
    expect(normalizeWord('x'.repeat(51))).toBeNull();
  });

  it('adds words in alphabetical order, ignoring case for duplicates', () => {
    let words = addWord([], 'zsh');
    words = addWord(words, 'Kubernetes');
    words = addWord(words, 'kubernetes');
    words = addWord(words, 'not valid');
    expect(words).toEqual(['Kubernetes', 'zsh']);
  });

  it('removes a word whatever its case', () => {
    expect(removeWord(['Kubernetes', 'zsh'], 'KUBERNETES')).toEqual(['zsh']);
  });

  it('stops at the maximum size', () => {
    const full = Array.from({ length: MAX_DICTIONARY_WORDS }, (_, index) => `word${index}`);
    expect(addWord(full, 'onemore')).toHaveLength(MAX_DICTIONARY_WORDS);
  });

  it('compares words without regard to case or surrounding space', () => {
    expect(dictionaryKey(' Quill ')).toBe(dictionaryKey('quill'));
  });

  it('adds to the stored dictionary, keeping what is there', async () => {
    const storage = new FakeStorage({ dictionary: ['zsh'] });
    await addWordToStoredDictionary(storage, 'Nadee');
    expect(storage.data.dictionary).toEqual(['Nadee', 'zsh']);
  });
});

describe('API address', () => {
  it('parses http and https addresses and rejects the rest', () => {
    expect(parseApiBaseUrl(' https://api.example.com/quill/ ')).toBe(
      'https://api.example.com/quill',
    );
    expect(parseApiBaseUrl('http://localhost:9000')).toBe('http://localhost:9000');
    expect(parseApiBaseUrl('ftp://example.com')).toBeNull();
    expect(parseApiBaseUrl('localhost:8000')).toBeNull();
    expect(parseApiBaseUrl('')).toBeNull();
    expect(parseApiBaseUrl(undefined)).toBeNull();
  });

  it('knows which addresses the manifest already allows', () => {
    expect(isLocalApiUrl('http://localhost:8000')).toBe(true);
    expect(isLocalApiUrl('http://127.0.0.1:9999/api')).toBe(true);
    expect(isLocalApiUrl('https://localhost:8000')).toBe(false);
    expect(isLocalApiUrl('http://localhost.evil.test')).toBe(false);
    expect(isLocalApiUrl('https://api.example.com')).toBe(false);
  });

  it('builds the permission pattern for an origin', () => {
    expect(originPattern('https://api.example.com:8443/quill')).toBe(
      'https://api.example.com:8443/*',
    );
  });
});

describe('watchSettings', () => {
  it('reports the settings at once and again on every change, until stopped', async () => {
    const storage = new FakeStorage({ enabled: false });
    const onChange = vi.fn();

    const stop = watchSettings(storage, storage.changed, onChange);
    await flushPromises();
    expect(onChange).toHaveBeenLastCalledWith(settings({ enabled: false }));

    await storage.set({ enabled: true, dictionary: ['zsh'] });
    await flushPromises();
    expect(onChange).toHaveBeenLastCalledWith(settings({ dictionary: ['zsh'] }));
    expect(onChange).toHaveBeenCalledTimes(2);

    stop();
    await storage.set({ enabled: false });
    await flushPromises();
    expect(onChange).toHaveBeenCalledTimes(2);
    expect(storage.listenerCount).toBe(0);
  });

  it('ignores changes to other keys and other storage areas', async () => {
    const storage = new FakeStorage();
    const onChange = vi.fn();
    let listener: ((changes: Record<string, unknown>, area: string) => void) | undefined;
    watchSettings(
      storage,
      {
        addListener: (added) => {
          listener = added;
        },
        removeListener: () => undefined,
      },
      onChange,
    );
    await flushPromises();

    listener?.({ somethingElse: {} }, 'sync');
    listener?.({ enabled: {} }, 'local');
    await flushPromises();

    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

describe('client id', () => {
  it('creates an id once and reuses it', async () => {
    const storage = new FakeStorage();
    const randomId = vi.fn(() => '3f2b8c1e-aaaa-4bbb-8ccc-0123456789ab');

    expect(await getClientId(storage, randomId)).toBe('3f2b8c1e-aaaa-4bbb-8ccc-0123456789ab');
    expect(await getClientId(storage, randomId)).toBe('3f2b8c1e-aaaa-4bbb-8ccc-0123456789ab');

    expect(randomId).toHaveBeenCalledTimes(1);
    expect(storage.data.clientId).toBe('3f2b8c1e-aaaa-4bbb-8ccc-0123456789ab');
  });

  it('replaces a stored value that is not a usable id', async () => {
    const storage = new FakeStorage({ clientId: 'no good!' });
    expect(await getClientId(storage, () => 'fresh-id-12345')).toBe('fresh-id-12345');
  });

  it('makes real ids that the API accepts', async () => {
    const id = await getClientId(new FakeStorage());
    expect(id).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
  });

  it('gives null when storage is unavailable', async () => {
    const storage = new FakeStorage();
    storage.failure = new Error('gone');
    expect(await getClientId(storage)).toBeNull();
  });
});

describe('Google editors', () => {
  it.each([
    ['https://docs.google.com/document/d/abc123/edit', 'Google Docs'],
    ['https://docs.google.com/document/u/0/', 'Google Docs'],
    ['https://docs.google.com/spreadsheets/d/abc/edit#gid=0', 'Google Sheets'],
    ['https://docs.google.com/presentation/d/abc/edit', 'Google Slides'],
  ])('recognises %s', (url, name) => {
    expect(detectGoogleEditor(url)).toBe(name);
    expect(detectGoogleEditor(new URL(url))).toBe(name);
  });

  it.each([
    'https://docs.google.com/forms/d/abc/edit',
    'https://docs.google.com/',
    'https://docs.google.com/constructor/x',
    'https://mail.google.com/mail/u/0/',
    'https://example.com/document/d/abc',
    'https://docs.google.com.evil.test/document/d/abc',
    'chrome://extensions',
    'not a url',
  ])('leaves %s alone', (url) => {
    expect(detectGoogleEditor(url)).toBeNull();
  });
});
