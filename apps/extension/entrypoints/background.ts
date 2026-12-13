import { browser } from 'wxt/browser';
import { handleApiRequest } from '../src/api/backend';
import { API_PORT_NAME, isApiRequestMessage, type ApiResponseMessage } from '../src/api/messages';
import { getApiBaseUrl } from '../src/storage/settings';

export default defineBackground(() => {
  // One port per API request. The content script disconnects the port to cancel, which
  // aborts the fetch below.
  browser.runtime.onConnect.addListener((port) => {
    if (port.name !== API_PORT_NAME) return;

    const controller = new AbortController();
    port.onDisconnect.addListener(() => {
      controller.abort();
    });

    const reply = (response: ApiResponseMessage): void => {
      if (controller.signal.aborted) return;
      try {
        port.postMessage(response);
      } catch {
        // The port closed between the check above and the post.
      }
    };

    port.onMessage.addListener((message: unknown) => {
      if (!isApiRequestMessage(message)) {
        reply({ ok: false, error: 'bad_request' });
        return;
      }
      void (async () => {
        const baseUrl = await getApiBaseUrl(browser.storage.sync);
        reply(await handleApiRequest(message, { baseUrl, fetch, signal: controller.signal }));
      })();
    });
  });
});
