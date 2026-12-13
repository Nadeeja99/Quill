import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContentEditableEditor } from '../../src/editors/contenteditable';
import { clipRects, mergeLineRects } from '../../src/editors/geometry';

// jsdom has no layout and no execCommand. Geometry and the real edit path are covered
// by the Playwright test; here we cover text extraction, change tracking and the maths.

function editable(html: string): HTMLElement {
  const host = document.createElement('div');
  host.setAttribute('contenteditable', 'true');
  host.innerHTML = html;
  document.body.append(host);
  return host;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('ContentEditableEditor', () => {
  it('reads the region as plain text', () => {
    const editor = new ContentEditableEditor(editable('<div>one</div><div>two</div>'), vi.fn());
    expect(editor.getText()).toBe('one\ntwo');
  });

  it('sees a DOM change immediately, before the observer callback has run', () => {
    const host = editable('<div>one</div>');
    const editor = new ContentEditableEditor(host, vi.fn());
    editor.setActive(true);
    expect(editor.getText()).toBe('one');

    // What happens inside an `input` event handler: the DOM is already changed, the
    // MutationObserver callback is still queued.
    host.firstChild?.appendChild(document.createTextNode(' more'));
    expect(editor.getText()).toBe('one more');
  });

  it('notifies when the page changes the DOM', async () => {
    const host = editable('<div>one</div>');
    const onMutation = vi.fn();
    const editor = new ContentEditableEditor(host, onMutation);
    editor.setActive(true);

    host.append(document.createElement('div'));
    await Promise.resolve();
    expect(onMutation).toHaveBeenCalledTimes(1);

    editor.setActive(false);
    host.append(document.createElement('div'));
    await Promise.resolve();
    expect(onMutation).toHaveBeenCalledTimes(1);
  });

  it('reads fresh text while inactive too', () => {
    const host = editable('one');
    const editor = new ContentEditableEditor(host, vi.fn());
    expect(editor.getText()).toBe('one');
    host.textContent = 'two';
    expect(editor.getText()).toBe('two');
  });

  it('reports spans over non-editable chips as not editable', () => {
    const editor = new ContentEditableEditor(
      editable('Hi <span contenteditable="false">@Jon</span> teh'),
      vi.fn(),
    );
    const text = editor.getText();
    const chip = text.indexOf('@Jon');
    const word = text.indexOf('teh');
    expect(editor.isSpanEditable({ start: chip, end: chip + 4 })).toBe(false);
    expect(editor.isSpanEditable({ start: word, end: word + 3 })).toBe(true);
  });

  it('never edits the DOM directly when the browser refuses the edit command', () => {
    const host = editable('I saw teh cat.');
    const before = host.innerHTML;
    const editor = new ContentEditableEditor(host, vi.fn());

    // No execCommand in jsdom: the edit must fail cleanly instead of mutating the DOM
    // behind the back of whatever framework owns it.
    expect(editor.applyReplacement(6, 9, 'the')).toBe(false);
    expect(host.innerHTML).toBe(before);
  });

  it('refuses to replace a span it cannot map', () => {
    const editor = new ContentEditableEditor(editable('short'), vi.fn());
    expect(editor.applyReplacement(2, 99, 'x')).toBe(false);
  });
});

describe('geometry', () => {
  const box = { left: 100, top: 100, right: 300, bottom: 200 };
  const raw = (left: number, top: number, right: number, bottom: number) => ({
    left,
    top,
    right,
    bottom,
  });

  it('keeps a rect that is fully visible', () => {
    expect(clipRects([raw(120, 110, 160, 130)], box)).toEqual([
      { left: 120, top: 110, width: 40, height: 20 },
    ]);
  });

  it('applies an offset before clipping', () => {
    expect(clipRects([raw(20, 10, 60, 30)], box, 100, 100)).toEqual([
      { left: 120, top: 110, width: 40, height: 20 },
    ]);
  });

  it('trims a rect that sticks out sideways', () => {
    expect(clipRects([raw(80, 110, 140, 130), raw(280, 110, 340, 130)], box)).toEqual([
      { left: 100, top: 110, width: 40, height: 20 },
      { left: 280, top: 110, width: 20, height: 20 },
    ]);
  });

  it('drops a rect whose underline would be outside the visible area', () => {
    expect(clipRects([raw(120, 190, 160, 210)], box)).toEqual([]); // bottom below the box
    expect(clipRects([raw(120, 70, 160, 90)], box)).toEqual([]); // entirely above
    expect(clipRects([raw(10, 110, 60, 130)], box)).toEqual([]); // entirely to the left
  });

  it('merges the overlapping rects a Range reports for nested inline elements', () => {
    const merged = mergeLineRects([
      { left: 10, top: 20, width: 30, height: 16 },
      { left: 10, top: 19, width: 30, height: 18 }, // the <b> box around the same text
      { left: 40, top: 20, width: 20, height: 16 }, // the rest of the word, touching
    ]);
    expect(merged).toEqual([{ left: 10, top: 19, width: 50, height: 18 }]);
  });

  it('keeps rects on different lines apart', () => {
    const merged = mergeLineRects([
      { left: 200, top: 20, width: 40, height: 16 },
      { left: 0, top: 40, width: 30, height: 16 },
    ]);
    expect(merged).toHaveLength(2);
  });

  it('keeps separate words on one line apart', () => {
    const merged = mergeLineRects([
      { left: 10, top: 20, width: 30, height: 16 },
      { left: 80, top: 20, width: 30, height: 16 },
    ]);
    expect(merged).toHaveLength(2);
  });
});
