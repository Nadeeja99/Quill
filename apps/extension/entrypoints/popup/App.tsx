import { useEffect, useState, type SyntheticEvent } from 'react';
import type { HealthInfo } from '../../src/api/messages';
import { detectGoogleEditor } from '../../src/detectors/googleDocs';
import {
  API_BASE_URL_KEY,
  DEFAULT_SETTINGS,
  DICTIONARY_KEY,
  DISABLED_SITES_KEY,
  ENABLED_KEY,
  MAX_DICTIONARY_WORDS,
  addWord,
  isLocalApiUrl,
  isSiteDisabled,
  loadSettings,
  normalizeSite,
  normalizeWord,
  originPattern,
  parseSettings,
  parseApiBaseUrl,
  removeWord,
  setSiteDisabled,
  watchSettings,
  type Settings,
  type StorageAreaLike,
  type StorageChangeEvent,
} from '../../src/storage/settings';

/** Everything the popup needs from the browser. Tests pass fakes. */
export interface PopupDeps {
  storage: Required<StorageAreaLike>;
  changed: StorageChangeEvent;
  /** Address of the tab the popup was opened on, or null when it cannot be read. */
  getActiveTabUrl: () => Promise<string | null>;
  /** Asks the user to let Quill reach an origin. Must run inside a click handler. */
  requestOrigin: (pattern: string) => Promise<boolean>;
  /** Asks the API (through the service worker) how it is doing. Null: unreachable. */
  checkHealth: () => Promise<HealthInfo | null>;
}

type Site =
  | { kind: 'loading' }
  | { kind: 'web'; hostname: string }
  | { kind: 'unsupported'; message: string };

function describeSite(url: string | null): Site {
  const none: Site = { kind: 'unsupported', message: 'Quill does not run on this page.' };
  if (url === null) return none;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return none;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return none;
  const editor = detectGoogleEditor(parsed);
  if (editor) return { kind: 'unsupported', message: `${editor} is not supported yet.` };
  const hostname = normalizeSite(parsed.hostname);
  return hostname === '' ? none : { kind: 'web', hostname };
}

type Health = { state: 'checking' } | { state: 'down' } | ({ state: 'up' } & HealthInfo);

function HealthLine({ health }: { health: Health }) {
  if (health.state === 'checking') return <p className="status">Checking the API…</p>;
  if (health.state === 'down') {
    return (
      <p className="status bad" data-testid="health">
        Cannot reach the API at this address.
      </p>
    );
  }
  const parts = [
    health.languagetool ? 'grammar engine ready' : 'grammar engine not ready',
    health.llmConfigured ? 'LLM on' : 'LLM off (no key)',
  ];
  return (
    <p className={`status ${health.languagetool ? 'good' : 'bad'}`} data-testid="health">
      Connected: {parts.join(', ')}.
    </p>
  );
}

export function App({ deps }: { deps: PopupDeps }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [site, setSite] = useState<Site>({ kind: 'loading' });
  // The last answer, with the address it was for. An answer for another address is stale.
  const [checked, setChecked] = useState<{ url: string; info: HealthInfo | null } | null>(null);
  const [urlDraft, setUrlDraft] = useState<string | null>(null);
  const [urlError, setUrlError] = useState<string | null>(null);
  const [wordDraft, setWordDraft] = useState('');
  const [wordError, setWordError] = useState<string | null>(null);

  useEffect(() => watchSettings(deps.storage, deps.changed, setSettings), [deps]);

  useEffect(() => {
    let current = true;
    void deps.getActiveTabUrl().then(
      (url) => {
        if (current) setSite(describeSite(url));
      },
      () => {
        if (current) setSite(describeSite(null));
      },
    );
    return () => {
      current = false;
    };
  }, [deps]);

  const apiBaseUrl = settings?.apiBaseUrl;
  useEffect(() => {
    if (apiBaseUrl === undefined) return;
    let current = true;
    void deps.checkHealth().then((info) => {
      if (current) setChecked({ url: apiBaseUrl, info });
    });
    return () => {
      current = false;
    };
  }, [deps, apiBaseUrl]);

  if (!settings) return <main className="popup" aria-busy="true" />;

  // Shown at once, so a switch does not wait for storage; if the write fails (the sync
  // quota, say), what is really stored is shown again.
  const save = (patch: Record<string, unknown>): void => {
    setSettings(parseSettings({ ...settings, ...patch }));
    void deps.storage.set(patch).catch(async () => {
      setSettings(await loadSettings(deps.storage));
    });
  };

  const saveUrl = (event: SyntheticEvent): void => {
    event.preventDefault();
    const parsed = parseApiBaseUrl(urlDraft ?? settings.apiBaseUrl);
    if (parsed === null) {
      setUrlError('Enter an address that starts with http:// or https://');
      return;
    }
    setUrlError(null);
    // Asked first, with nothing awaited before it: the browser only shows the
    // permission prompt as a direct result of the click.
    const allowed = isLocalApiUrl(parsed)
      ? Promise.resolve(true)
      : deps.requestOrigin(originPattern(parsed)).catch(() => false);
    void allowed.then((granted) => {
      if (!granted) {
        setUrlError('Quill needs your permission to reach that address.');
        return;
      }
      setUrlDraft(null);
      save({ [API_BASE_URL_KEY]: parsed });
    });
  };

  const addDictionaryWord = (event: SyntheticEvent): void => {
    event.preventDefault();
    const word = normalizeWord(wordDraft);
    if (word === null) {
      setWordError('Enter a single word, without spaces.');
      return;
    }
    if (settings.dictionary.length >= MAX_DICTIONARY_WORDS) {
      setWordError(`The dictionary holds at most ${MAX_DICTIONARY_WORDS} words.`);
      return;
    }
    setWordError(null);
    setWordDraft('');
    save({ [DICTIONARY_KEY]: addWord(settings.dictionary, word) });
  };

  let health: Health = { state: 'checking' };
  if (checked?.url === settings.apiBaseUrl) {
    health = checked.info ? { state: 'up', ...checked.info } : { state: 'down' };
  }
  const siteOn = site.kind === 'web' && !isSiteDisabled(settings, site.hostname);

  return (
    <main className="popup">
      <header>
        <h1>Quill</h1>
        <label className="switch">
          <input
            type="checkbox"
            data-testid="enabled"
            checked={settings.enabled}
            onChange={(event) => {
              save({ [ENABLED_KEY]: event.target.checked });
            }}
          />
          <span>{settings.enabled ? 'On' : 'Off'}</span>
        </label>
      </header>

      <section>
        <h2>This site</h2>
        {site.kind === 'web' && (
          <label className="switch wide">
            <input
              type="checkbox"
              data-testid="site-enabled"
              checked={siteOn}
              disabled={!settings.enabled}
              onChange={(event) => {
                save({
                  [DISABLED_SITES_KEY]: setSiteDisabled(
                    settings.disabledSites,
                    site.hostname,
                    !event.target.checked,
                  ),
                });
              }}
            />
            <span>
              Check my writing on <strong>{site.hostname}</strong>
            </span>
          </label>
        )}
        {site.kind === 'unsupported' && (
          <p className="status" data-testid="site-message">
            {site.message}
          </p>
        )}
        {site.kind === 'web' && !settings.enabled && (
          <p className="status">Quill is switched off everywhere.</p>
        )}
      </section>

      <section>
        <h2>
          <label htmlFor="api-url">API address</label>
        </h2>
        <form className="row" onSubmit={saveUrl}>
          <input
            id="api-url"
            type="url"
            data-testid="api-url"
            spellCheck={false}
            placeholder={DEFAULT_SETTINGS.apiBaseUrl}
            value={urlDraft ?? settings.apiBaseUrl}
            onChange={(event) => {
              setUrlDraft(event.target.value);
            }}
          />
          <button type="submit" data-testid="api-url-save">
            Save
          </button>
        </form>
        {urlError !== null && (
          <p className="status bad" data-testid="api-url-error">
            {urlError}
          </p>
        )}
        <HealthLine health={health} />
      </section>

      <section>
        <h2>
          <label htmlFor="new-word">Personal dictionary</label>
        </h2>
        <form className="row" onSubmit={addDictionaryWord}>
          <input
            id="new-word"
            type="text"
            data-testid="new-word"
            data-quill-ignore=""
            spellCheck={false}
            placeholder="Add a word"
            value={wordDraft}
            onChange={(event) => {
              setWordDraft(event.target.value);
            }}
          />
          <button type="submit" data-testid="add-word">
            Add
          </button>
        </form>
        {wordError !== null && <p className="status bad">{wordError}</p>}
        {settings.dictionary.length === 0 ? (
          <p className="status">
            No words yet. Words you add here are never flagged as misspelled.
          </p>
        ) : (
          <ul className="words" data-testid="dictionary">
            {settings.dictionary.map((word) => (
              <li key={word}>
                <span>{word}</span>
                <button
                  type="button"
                  className="link"
                  aria-label={`Remove ${word}`}
                  onClick={() => {
                    save({ [DICTIONARY_KEY]: removeWord(settings.dictionary, word) });
                  }}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
