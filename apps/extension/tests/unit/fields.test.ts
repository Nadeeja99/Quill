import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  classifyField,
  findEditingHost,
  watchFieldFocus,
  type TextField,
} from '../../src/detectors/fields';
import { isPrivateField } from '../../src/detectors/privacy';

function mount(html: string): HTMLElement {
  document.body.innerHTML = html;
  const target = document.body.querySelector<HTMLElement>('[data-target]');
  if (!target) throw new Error('test markup needs a [data-target] element');
  return target;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('classifyField', () => {
  it('accepts a textarea', () => {
    expect(classifyField(mount('<textarea data-target></textarea>'))?.kind).toBe('textarea');
  });

  it.each(['text', 'search', 'email'])('accepts input type=%s', (type) => {
    expect(classifyField(mount(`<input type="${type}" data-target />`))?.kind).toBe('input');
  });

  it('accepts an input with no type attribute (defaults to text)', () => {
    expect(classifyField(mount('<input data-target />'))?.kind).toBe('input');
  });

  it.each(['password', 'number', 'tel', 'url', 'date', 'checkbox', 'hidden', 'file'])(
    'rejects input type=%s',
    (type) => {
      expect(classifyField(mount(`<input type="${type}" data-target />`))).toBeNull();
    },
  );

  it('rejects disabled and read-only fields', () => {
    expect(classifyField(mount('<textarea disabled data-target></textarea>'))).toBeNull();
    expect(classifyField(mount('<input readonly data-target />'))).toBeNull();
  });

  it('resolves a nested node to its outermost editing host', () => {
    const inner = mount('<div id="host" contenteditable="true"><p><b data-target>x</b></p></div>');
    const field = classifyField(inner);
    expect(field?.kind).toBe('contenteditable');
    expect(field?.element.id).toBe('host');
  });

  it('accepts contenteditable="" and "plaintext-only"', () => {
    expect(classifyField(mount('<div contenteditable data-target></div>'))?.kind).toBe(
      'contenteditable',
    );
    expect(
      classifyField(mount('<div contenteditable="plaintext-only" data-target></div>'))?.kind,
    ).toBe('contenteditable');
  });

  it('rejects ordinary elements and null', () => {
    expect(classifyField(mount('<div data-target>plain</div>'))).toBeNull();
    expect(classifyField(null)).toBeNull();
  });
});

describe('findEditingHost', () => {
  it('stops at contenteditable="false"', () => {
    const target = mount(
      '<div contenteditable="true"><div contenteditable="false"><span data-target>x</span></div></div>',
    );
    expect(findEditingHost(target)).toBeNull();
  });

  it('finds an editable island inside a non-editable block', () => {
    const target = mount(
      '<div contenteditable="true"><div contenteditable="false"><div id="island" contenteditable="true"><span data-target>x</span></div></div></div>',
    );
    expect(findEditingHost(target)?.id).toBe('island');
  });
});

describe('privacy exclusions', () => {
  it.each(['cc-number', 'cc-csc', 'cc-exp', 'cc-name', 'one-time-code', 'section-a cc-number'])(
    'never reads autocomplete="%s"',
    (autocomplete) => {
      const input = mount(`<input type="text" autocomplete="${autocomplete}" data-target />`);
      expect(isPrivateField(input)).toBe(true);
      expect(classifyField(input)).toBeNull();
    },
  );

  it('never reads fields inside a data-quill-ignore subtree', () => {
    expect(
      classifyField(
        mount('<section data-quill-ignore><textarea data-target></textarea></section>'),
      ),
    ).toBeNull();
    expect(
      classifyField(
        mount('<div data-quill-ignore><div contenteditable="true" data-target></div></div>'),
      ),
    ).toBeNull();
  });

  it('respects data-quill-ignore across a shadow root boundary', () => {
    document.body.innerHTML = '<div data-quill-ignore id="outer"></div>';
    const outer = document.getElementById('outer');
    if (!outer) throw new Error('missing host');
    const shadow = outer.attachShadow({ mode: 'open' });
    shadow.innerHTML = '<textarea></textarea>';
    expect(classifyField(shadow.querySelector('textarea'))).toBeNull();
  });

  it('keeps a password field private after a "show password" toggle', () => {
    const input = mount('<input type="password" data-target />') as HTMLInputElement;
    expect(classifyField(input)).toBeNull();
    input.type = 'text';
    expect(classifyField(input)).toBeNull();
  });

  it('allows an ordinary text input', () => {
    expect(isPrivateField(mount('<input type="text" autocomplete="name" data-target />'))).toBe(
      false,
    );
  });
});

describe('watchFieldFocus', () => {
  it('reports focus entering and leaving supported fields', () => {
    document.body.innerHTML =
      '<textarea id="a"></textarea><input id="pw" type="password" /><button id="b">x</button>';
    const onChange = vi.fn<(field: TextField | null) => void>();
    const stop = watchFieldFocus(document, onChange);

    document.getElementById('a')?.focus();
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'textarea' }));

    document.getElementById('pw')?.focus();
    expect(onChange).toHaveBeenLastCalledWith(null);

    // Moving between two unsupported elements is not a change.
    const calls = onChange.mock.calls.length;
    document.getElementById('b')?.focus();
    expect(onChange.mock.calls.length).toBe(calls);

    stop();
    document.getElementById('a')?.focus();
    expect(onChange.mock.calls.length).toBe(calls);
  });

  it('reports a field that is already focused when watching starts', () => {
    document.body.innerHTML = '<textarea id="a"></textarea>';
    document.getElementById('a')?.focus();
    const onChange = vi.fn<(field: TextField | null) => void>();
    const stop = watchFieldFocus(document, onChange);
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ kind: 'textarea' }));
    stop();
  });
});
