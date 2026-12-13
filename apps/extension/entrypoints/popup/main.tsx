import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { browser } from 'wxt/browser';
import { checkHealth } from '../../src/api/client';
import { API_PORT_NAME } from '../../src/api/messages';
import { App, type PopupDeps } from './App';
import './style.css';

const deps: PopupDeps = {
  storage: browser.storage.sync,
  changed: browser.storage.onChanged,
  getActiveTabUrl: async () => {
    // `activeTab` makes the URL of the tab under the popup readable, and no other.
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    return tab?.url ?? null;
  },
  requestOrigin: (pattern) => browser.permissions.request({ origins: [pattern] }),
  // The popup does not call the API itself: like the content script, it asks the
  // service worker.
  checkHealth: () =>
    checkHealth(
      () => browser.runtime.connect({ name: API_PORT_NAME }),
      new AbortController().signal,
    ),
};

const root = document.getElementById('root');
if (!root) throw new Error('Popup root element is missing');

createRoot(root).render(
  <StrictMode>
    <App deps={deps} />
  </StrictMode>,
);
