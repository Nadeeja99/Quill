import { watchFieldFocus, type TextField } from '../src/detectors/fields';

function textLength(field: TextField): number {
  if (field.kind === 'contenteditable') return field.element.textContent.length;
  return (field.element as HTMLInputElement | HTMLTextAreaElement).value.length;
}

export default defineContentScript({
  matches: ['<all_urls>'],
  allFrames: true,
  runAt: 'document_idle',
  main(ctx) {
    const stop = watchFieldFocus(document, (field) => {
      // Log the kind and length only, never the text itself.
      if (field) console.info(`[Quill] focus: ${field.kind} (${textLength(field)} chars)`);
      else console.info('[Quill] focus left text field');
    });
    ctx.onInvalidated(stop);
  },
});
