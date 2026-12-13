import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, type PopupDeps } from '../../entrypoints/popup/App';
import type { HealthInfo } from '../../src/api/messages';
import { FakeStorage } from './helpers';

const HEALTHY: HealthInfo = { languagetool: true, redis: true, llmConfigured: true };

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
});

interface Options {
  stored?: Record<string, unknown>;
  tabUrl?: string | null;
  health?: HealthInfo | null;
  grant?: boolean;
}

async function open({
  stored = {},
  tabUrl = 'https://www.example.com/page',
  health = HEALTHY,
  grant = true,
}: Options = {}) {
  const storage = new FakeStorage(stored);
  const deps: PopupDeps = {
    storage,
    changed: storage.changed,
    getActiveTabUrl: vi.fn(() => Promise.resolve(tabUrl)),
    requestOrigin: vi.fn(() => Promise.resolve(grant)),
    checkHealth: vi.fn(() => Promise.resolve(health)),
  };
  await act(async () => {
    root.render(<App deps={deps} />);
    await Promise.resolve();
  });
  return { storage, deps };
}

function byTestId(id: string): HTMLElement {
  const element = container.querySelector<HTMLElement>(`[data-testid="${id}"]`);
  if (!element) throw new Error(`no element with data-testid="${id}"`);
  return element;
}

function input(id: string): HTMLInputElement {
  const element = byTestId(id);
  if (!(element instanceof HTMLInputElement)) throw new Error(`"${id}" is not an input`);
  return element;
}

const query = (id: string) => container.querySelector(`[data-testid="${id}"]`);

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
}

/** Types into a React-controlled input. */
async function type(field: HTMLInputElement, value: string): Promise<void> {
  await act(async () => {
    // React tracks the value through its own setter on the element, so go through the
    // prototype's, as the browser does when a user types.
    Reflect.set(HTMLInputElement.prototype, 'value', value, field);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    await Promise.resolve();
  });
}

describe('master switch', () => {
  it('is on by default and writes the change to storage', async () => {
    const { storage } = await open();
    const toggle = input('enabled');
    expect(toggle.checked).toBe(true);

    await click(toggle);

    expect(storage.data.enabled).toBe(false);
    expect(input('enabled').checked).toBe(false);
    // With Quill off everywhere, the site switch cannot be used.
    expect(input('site-enabled').disabled).toBe(true);
  });

  it('shows what is really stored when a change cannot be saved', async () => {
    const { storage } = await open();
    storage.failure = new Error('QUOTA_BYTES_PER_ITEM quota exceeded');
    await click(input('enabled'));
    storage.failure = null;
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(storage.data.enabled).toBeUndefined();
    expect(input('enabled').checked).toBe(true);
  });
});

describe('this site', () => {
  it('names the site of the active tab and disables it', async () => {
    const { storage } = await open();
    const toggle = input('site-enabled');
    expect(container.textContent).toContain('example.com');
    expect(toggle.checked).toBe(true);

    await click(toggle);
    expect(storage.data.disabledSites).toEqual(['example.com']);
    expect(input('site-enabled').checked).toBe(false);

    await click(byTestId('site-enabled'));
    expect(storage.data.disabledSites).toEqual([]);
  });

  it('shows a disabled site as off', async () => {
    await open({ stored: { disabledSites: ['example.com'] } });
    expect(input('site-enabled').checked).toBe(false);
  });

  it.each([
    ['https://docs.google.com/document/d/abc/edit', 'Google Docs is not supported yet.'],
    ['https://docs.google.com/spreadsheets/d/abc/edit', 'Google Sheets is not supported yet.'],
    ['chrome://extensions/', 'Quill does not run on this page.'],
    [null, 'Quill does not run on this page.'],
  ])('for %s says "%s" and offers no site switch', async (tabUrl, message) => {
    await open({ tabUrl });
    expect(byTestId('site-message').textContent).toBe(message);
    expect(query('site-enabled')).toBeNull();
  });
});

describe('API address', () => {
  it('shows the stored address and the state of the API', async () => {
    await open({ stored: { apiBaseUrl: 'http://localhost:9000' } });
    expect(input('api-url').value).toBe('http://localhost:9000');
    expect(byTestId('health').textContent).toBe('Connected: grammar engine ready, LLM on.');
  });

  it('says when the LLM has no key, and when the API is unreachable', async () => {
    await open({ health: { languagetool: true, redis: true, llmConfigured: false } });
    expect(byTestId('health').textContent).toContain('LLM off (no key)');
    act(() => {
      root.unmount();
    });
    root = createRoot(container);

    await open({ health: null });
    expect(byTestId('health').textContent).toBe('Cannot reach the API at this address.');
  });

  it('saves a localhost address without asking for permission', async () => {
    const { storage, deps } = await open();
    await type(input('api-url'), 'http://127.0.0.1:9000/');
    await click(byTestId('api-url-save'));

    expect(deps.requestOrigin).not.toHaveBeenCalled();
    expect(storage.data.apiBaseUrl).toBe('http://127.0.0.1:9000');
    // The new address is checked.
    expect(deps.checkHealth).toHaveBeenCalledTimes(2);
  });

  it('asks for permission for another origin, then saves', async () => {
    const { storage, deps } = await open();
    await type(input('api-url'), 'https://api.example.com/quill');
    await click(byTestId('api-url-save'));

    expect(deps.requestOrigin).toHaveBeenCalledWith('https://api.example.com/*');
    expect(storage.data.apiBaseUrl).toBe('https://api.example.com/quill');
  });

  it('does not save when permission is refused', async () => {
    const { storage } = await open({ grant: false });
    await type(input('api-url'), 'https://api.example.com');
    await click(byTestId('api-url-save'));

    expect(storage.data.apiBaseUrl).toBeUndefined();
    expect(byTestId('api-url-error').textContent).toContain('needs your permission');
  });

  it('rejects something that is not an http address', async () => {
    const { storage, deps } = await open();
    await type(input('api-url'), 'localhost:8000');
    await click(byTestId('api-url-save'));

    expect(deps.requestOrigin).not.toHaveBeenCalled();
    expect(storage.data.apiBaseUrl).toBeUndefined();
    expect(byTestId('api-url-error').textContent).toContain('http://');
  });
});

describe('personal dictionary', () => {
  it('lists words, adds one and removes one', async () => {
    const { storage } = await open({ stored: { dictionary: ['zsh'] } });
    expect(byTestId('dictionary').textContent).toContain('zsh');

    await type(input('new-word'), 'Kubernetes');
    await click(byTestId('add-word'));
    expect(storage.data.dictionary).toEqual(['Kubernetes', 'zsh']);
    expect(input('new-word').value).toBe('');

    const remove = container.querySelector<HTMLButtonElement>('[aria-label="Remove zsh"]');
    if (!remove) throw new Error('no remove button');
    await click(remove);
    expect(storage.data.dictionary).toEqual(['Kubernetes']);
  });

  it('refuses an entry with a space', async () => {
    const { storage } = await open();
    await type(input('new-word'), 'two words');
    await click(byTestId('add-word'));
    expect(storage.data.dictionary).toBeUndefined();
    expect(container.textContent).toContain('single word');
  });

  it('follows changes made elsewhere (the "Add to dictionary" button on a page)', async () => {
    const { storage } = await open();
    expect(query('dictionary')).toBeNull();
    await act(async () => {
      await storage.set({ dictionary: ['Quill'] });
      await Promise.resolve();
    });
    expect(byTestId('dictionary').textContent).toContain('Quill');
  });
});
