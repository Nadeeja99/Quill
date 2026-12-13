import { browser } from 'wxt/browser';
import { checkText, detectTone, rewriteText } from '../src/api/client';
import { API_PORT_NAME } from '../src/api/messages';
import { QuillController } from '../src/core/controller';
import { detectGoogleEditor } from '../src/detectors/googleDocs';
import { pageHostnames } from '../src/detectors/site';
import { addWordToStoredDictionary, shouldRunOn, watchSettings } from '../src/storage/settings';

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  runAt: 'document_idle',
  main(ctx) {
    // Google Docs, Sheets and Slides are not supported: see detectors/googleDocs.ts.
    if (detectGoogleEditor(location)) return;

    // All network access happens in the background service worker; this only opens a
    // message port to it.
    const connect = () => browser.runtime.connect({ name: API_PORT_NAME });
    const controller = new QuillController(document, {
      check: (text, signal) => checkText(connect, text, signal),
      detectTone: (text, signal) => detectTone(connect, text, signal),
      rewrite: (text, tone, signal) => rewriteText(connect, text, tone, signal),
      addToDictionary: (word) => {
        void addWordToStoredDictionary(browser.storage.sync, word).catch(() => undefined);
      },
    });

    // Quill runs only while it is switched on and this site is not on the disabled
    // list. A change in the popup takes effect at once, without reloading the page.
    const hostnames = pageHostnames(window);
    let stop: (() => void) | undefined;
    const stopWatching = watchSettings(
      browser.storage.sync,
      browser.storage.onChanged,
      (settings) => {
        controller.setDictionary(settings.dictionary);
        const run = shouldRunOn(settings, hostnames);
        if (run && !stop) {
          stop = controller.start();
        } else if (!run && stop) {
          stop();
          stop = undefined;
        }
      },
    );

    ctx.onInvalidated(() => {
      stopWatching();
      stop?.();
    });
  },
});
