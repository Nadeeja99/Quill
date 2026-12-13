import { test as base, chromium, type BrowserContext, type Page } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { startStubApi, type StubApi } from './stub-server';

const EXTENSION_PATH = fileURLToPath(new URL('../.output/chrome-mv3', import.meta.url));

/** The part of the extension API used inside the service worker below. */
interface ExtensionGlobal {
  chrome: { storage: { sync: { set(items: Record<string, unknown>): Promise<void> } } };
}

interface Fixtures {
  api: StubApi;
  context: BrowserContext;
  page: Page;
}

export const test = base.extend<Fixtures>({
  // eslint-disable-next-line no-empty-pattern -- Playwright requires a destructuring pattern here.
  api: async ({}, use) => {
    const api = await startStubApi();
    await use(api);
    await api.close();
  },

  context: async ({ api }, use) => {
    // The "chromium" channel is the build that can run extensions headless.
    const context = await chromium.launchPersistentContext('', {
      channel: 'chromium',
      args: [`--disable-extensions-except=${EXTENSION_PATH}`, `--load-extension=${EXTENSION_PATH}`],
    });

    // Point the extension at the stub API, the same way the popup setting will.
    const worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
    await worker.evaluate(async (apiBaseUrl) => {
      const { chrome } = globalThis as unknown as ExtensionGlobal;
      await chrome.storage.sync.set({ apiBaseUrl });
    }, api.url);

    await use(context);
    await context.close();
  },

  page: async ({ context, api }, use) => {
    const page = await context.newPage();
    await page.goto(`${api.url}/test-page.html`);
    await use(page);
  },
});

export const expect = test.expect;
