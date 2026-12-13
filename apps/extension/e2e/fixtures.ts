import {
  test as base,
  chromium,
  type BrowserContext,
  type Page,
  type Worker,
} from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { startStubApi, type StubApi } from './stub-server';

const EXTENSION_PATH = fileURLToPath(new URL('../.output/chrome-mv3', import.meta.url));

type Items = Record<string, unknown>;

/** The part of the extension API used inside the service worker below. */
interface ExtensionGlobal {
  chrome: {
    storage: {
      sync: { set(items: Items): Promise<void>; get(keys: string[]): Promise<Items> };
    };
  };
}

/** Reads and writes the extension's synced settings, as the popup does. */
export interface ExtensionStorage {
  set(items: Items): Promise<void>;
  get(key: string): Promise<unknown>;
}

interface Fixtures {
  api: StubApi;
  context: BrowserContext;
  worker: Worker;
  settings: ExtensionStorage;
  /** Opens the popup in a tab of its own. */
  openPopup: () => Promise<Page>;
  page: Page;
}

export const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires a destructuring pattern here.
  api: async ({}, use) => {
    const api = await startStubApi();
    await use(api);
    await api.close();
  },

  // eslint-disable-next-line no-empty-pattern -- as above.
  context: async ({}, use) => {
    // The "chromium" channel is the build that can run extensions headless.
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      args: [`--disable-extensions-except=${EXTENSION_PATH}`, `--load-extension=${EXTENSION_PATH}`],
    });

    await use(context);
    await context.close();
  },

  worker: async ({ context }, use) => {
    await use(context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker')));
  },

  settings: async ({ worker, api }, use) => {
    const settings: ExtensionStorage = {
      set: (items) =>
        worker.evaluate(async (values) => {
          const { chrome } = globalThis as unknown as ExtensionGlobal;
          await chrome.storage.sync.set(values);
        }, items),
      get: (key) =>
        worker.evaluate(async (name) => {
          const { chrome } = globalThis as unknown as ExtensionGlobal;
          return (await chrome.storage.sync.get([name]))[name];
        }, key),
    };
    // Point the extension at the stub API, the same way the popup setting does.
    await settings.set({ apiBaseUrl: api.url });
    await use(settings);
  },

  openPopup: async ({ context, worker, settings: _settings }, use) => {
    const extensionId = new URL(worker.url()).host;
    await use(async () => {
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${extensionId}/popup.html`);
      return popup;
    });
  },

  // `settings` is listed so that the API address is stored before the page loads.
  page: async ({ context, api, settings: _settings }, use) => {
    const page = await context.newPage();
    await page.goto(`${api.url}/test-page.html`);
    await use(page);
  },
});

export const expect = test.expect;
