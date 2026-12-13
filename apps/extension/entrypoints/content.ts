import { browser } from 'wxt/browser';
import { checkText, detectTone, rewriteText } from '../src/api/client';
import { API_PORT_NAME } from '../src/api/messages';
import { QuillController } from '../src/core/controller';

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  runAt: 'document_idle',
  main(ctx) {
    // All network access happens in the background service worker; this only opens a
    // message port to it.
    const connect = () => browser.runtime.connect({ name: API_PORT_NAME });
    const controller = new QuillController(document, {
      check: (text, signal) => checkText(connect, text, signal),
      detectTone: (text, signal) => detectTone(connect, text, signal),
      rewrite: (text, tone, signal) => rewriteText(connect, text, tone, signal),
    });
    ctx.onInvalidated(controller.start());
  },
});
