import { afterEach, describe, expect, it, vi } from 'vitest';
import { TextareaEditor } from '../../src/editors/textarea';
import type { Mirror } from '../../src/overlay/mirror';
import { UnderlineLayer, underlineKind } from '../../src/overlay/underlines';

// jsdom has no layout engine and no execCommand, so these tests cover the fallback
// path of applyReplacement. The execCommand path and real geometry are covered by the
// Playwright test, which runs in Chromium.
const noMirror = { measure: () => [], dispose: () => undefined } as unknown as Mirror;

function textareaField(): HTMLTextAreaElement {
  const textarea = document.createElement('textarea');
  document.body.append(textarea);
  return textarea;
}

function inputField(type: string): HTMLInputElement {
  const input = document.createElement('input');
  input.type = type;
  document.body.append(input);
  return input;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('TextareaEditor.applyReplacement', () => {
  it('replaces the range in a textarea and fires an input event', () => {
    const textarea = textareaField();
    textarea.value = 'I saw teh cat.';
    const onInput = vi.fn();
    textarea.addEventListener('input', onInput);

    const ok = new TextareaEditor(textarea, noMirror).applyReplacement(6, 9, 'the');

    expect(ok).toBe(true);
    expect(textarea.value).toBe('I saw the cat.');
    expect(onInput).toHaveBeenCalledTimes(1);
  });

  it('lets the input event bubble, so framework listeners on ancestors see it', () => {
    document.body.innerHTML = '<form><textarea></textarea></form>';
    const textarea = document.querySelector('textarea');
    if (!textarea) throw new Error('missing textarea');
    textarea.value = 'teh';
    const onInput = vi.fn();
    document.body.addEventListener('input', onInput);

    new TextareaEditor(textarea, noMirror).applyReplacement(0, 3, 'the');

    expect(onInput).toHaveBeenCalledTimes(1);
    document.body.removeEventListener('input', onInput);
  });

  it('works on a text input', () => {
    const input = inputField('text');
    input.value = 'teh end';
    new TextareaEditor(input, noMirror).applyReplacement(0, 3, 'the');
    expect(input.value).toBe('the end');
  });

  it('works on an email input, which has no selection API', () => {
    const input = inputField('email');
    input.value = 'teh@example.com';
    const ok = new TextareaEditor(input, noMirror).applyReplacement(0, 3, 'the');
    expect(ok).toBe(true);
    expect(input.value).toBe('the@example.com');
  });

  it('deletes text for an empty replacement', () => {
    const textarea = textareaField();
    textarea.value = 'the the cat';
    new TextareaEditor(textarea, noMirror).applyReplacement(4, 8, '');
    expect(textarea.value).toBe('the cat');
  });

  it('handles text containing emoji (UTF-16 offsets)', () => {
    const textarea = textareaField();
    textarea.value = '😀 I has a pen';
    const start = textarea.value.indexOf('has');
    new TextareaEditor(textarea, noMirror).applyReplacement(start, start + 3, 'have');
    expect(textarea.value).toBe('😀 I have a pen');
  });

  it('reads the current value as its text', () => {
    const textarea = textareaField();
    textarea.value = 'line one\nline two';
    expect(new TextareaEditor(textarea, noMirror).getText()).toBe('line one\nline two');
  });
});

describe('UnderlineLayer', () => {
  const rect = (left: number, top: number, width: number) => ({ left, top, width, height: 16 });

  it('uses red for correctness and blue for clarity and style', () => {
    expect(underlineKind('spelling')).toBe('error');
    expect(underlineKind('grammar')).toBe('error');
    expect(underlineKind('punctuation')).toBe('error');
    expect(underlineKind('clarity')).toBe('advice');
    expect(underlineKind('style')).toBe('advice');
  });

  it('draws one element per visual line, placed under the text', () => {
    const container = document.createElement('div');
    const layer = new UnderlineLayer(container);
    layer.render(
      [
        { id: 'a', kind: 'error', rects: [rect(10, 20, 30), rect(0, 40, 12)] },
        { id: 'b', kind: 'advice', rects: [rect(50, 20, 40)] },
      ],
      'b',
    );

    const nodes = [...container.querySelectorAll<HTMLElement>('[data-testid="quill-underline"]')];
    expect(nodes).toHaveLength(3);
    expect(nodes[0]?.className).toBe('underline error');
    expect(nodes[0]?.style.left).toBe('10px');
    expect(nodes[0]?.style.top).toBe('34px'); // 20 + 16 - 2: the bottom of the line
    expect(nodes[0]?.style.width).toBe('30px');
    expect(nodes[2]?.className).toBe('underline advice active');
    expect(nodes[2]?.dataset.suggestionId).toBe('b');
  });

  it('hit-tests the pointer against the drawn rectangles', () => {
    const layer = new UnderlineLayer(document.createElement('div'));
    layer.render(
      [
        { id: 'a', kind: 'error', rects: [rect(10, 20, 30)] },
        { id: 'b', kind: 'error', rects: [rect(60, 20, 30)] },
      ],
      null,
    );
    expect(layer.hitTest(15, 28)?.id).toBe('a');
    expect(layer.hitTest(75, 28)?.id).toBe('b');
    expect(layer.hitTest(50, 28)).toBeNull(); // the gap between the words
    expect(layer.hitTest(15, 60)).toBeNull(); // a different line
  });

  it('prefers the shorter suggestion when two overlap', () => {
    const layer = new UnderlineLayer(document.createElement('div'));
    layer.render(
      [
        { id: 'sentence', kind: 'advice', rects: [rect(0, 20, 200)] },
        { id: 'word', kind: 'error', rects: [rect(40, 20, 30)] },
      ],
      null,
    );
    expect(layer.hitTest(50, 28)?.id).toBe('word');
    expect(layer.hitTest(150, 28)?.id).toBe('sentence');
  });

  it('forgets everything on clear', () => {
    const container = document.createElement('div');
    const layer = new UnderlineLayer(container);
    layer.render([{ id: 'a', kind: 'error', rects: [rect(10, 20, 30)] }], null);
    layer.clear();
    expect(container.children).toHaveLength(0);
    expect(layer.hitTest(15, 28)).toBeNull();
    expect(layer.anchorFor('a')).toBeNull();
  });
});
