import { afterEach, describe, expect, it } from 'vitest';
import {
  buildTextModel,
  offsetFromPoint,
  pointFromOffset,
  rangeFromOffsets,
  touchesAtomic,
  type TextModel,
} from '../../src/editors/textModel';

const NBSP = String.fromCharCode(0xa0);
const ZWSP = String.fromCharCode(0x200b);
const BOM = String.fromCharCode(0xfeff);
const SRI = 'ශ්‍රී'; // Sinhala conjunct: contains a zero-width joiner that must be kept

function editable(html: string, style = ''): HTMLElement {
  const host = document.createElement('div');
  host.setAttribute('contenteditable', 'true');
  if (style) host.setAttribute('style', style);
  host.innerHTML = html;
  document.body.append(host);
  return host;
}

function textOf(html: string, style = ''): string {
  return buildTextModel(editable(html, style)).text;
}

/** The Range for the first occurrence of `word` in the model's text. */
function rangeOf(model: TextModel, word: string): Range {
  const start = model.text.indexOf(word);
  if (start < 0) throw new Error(`"${word}" is not in "${model.text}"`);
  const range = rangeFromOffsets(model, start, start + word.length);
  if (!range) throw new Error(`no range for "${word}"`);
  return range;
}

afterEach(() => {
  document.body.innerHTML = '';
});

describe('buildTextModel: text', () => {
  it('reads a single text node as is', () => {
    expect(textOf('I saw teh cat.')).toBe('I saw teh cat.');
  });

  it('reads through inline formatting', () => {
    expect(textOf('I saw <b>teh</b> <i>big <u>cat</u></i>.')).toBe('I saw teh big cat.');
  });

  it('puts each block on its own line', () => {
    expect(textOf('<div>one</div><div>two</div><div>three</div>')).toBe('one\ntwo\nthree');
    expect(textOf('<p>one</p><p>two</p>')).toBe('one\ntwo');
    expect(textOf('<ul><li>one</li><li>two</li></ul>')).toBe('one\ntwo');
  });

  it('handles text before and after a block', () => {
    expect(textOf('start<div>middle</div>end')).toBe('start\nmiddle\nend');
  });

  it('does not add extra lines for nested blocks', () => {
    expect(textOf('<div><div><p>one</p></div></div><div>two</div>')).toBe('one\ntwo');
  });

  it('treats <br> as a line break', () => {
    expect(textOf('one<br>two')).toBe('one\ntwo');
    expect(textOf('one<br><br>two')).toBe('one\n\ntwo');
  });

  it('treats a trailing <br> in a block as a placeholder, not a line', () => {
    expect(textOf('<div>one<br></div><div>two</div>')).toBe('one\ntwo');
  });

  it('keeps an empty line made of a placeholder <br> (Gmail, LinkedIn)', () => {
    expect(textOf('<div>one</div><div><br></div><div>two</div>')).toBe('one\n\ntwo');
    expect(textOf('<p>one</p><p><br></p><p><br></p><p>two</p>')).toBe('one\n\n\ntwo');
    expect(textOf('<div><br></div><div>two</div>')).toBe('\ntwo');
  });

  it('ends with a newline only when the last line is an empty one', () => {
    expect(textOf('<div>one</div><div>two</div>')).toBe('one\ntwo');
    expect(textOf('<div>one</div><div><br></div>')).toBe('one\n');
  });

  it('returns an empty text for an empty region', () => {
    expect(textOf('')).toBe('');
    expect(textOf('<div><br></div>')).toBe('');
  });
});

describe('buildTextModel: whitespace', () => {
  it('collapses source indentation the way the browser renders it', () => {
    const html = '\n  <p>Hello   big\n   world</p>\n  <p>Next</p>\n';
    expect(textOf(html)).toBe('Hello big world\nNext');
  });

  it('collapses whitespace across inline element boundaries', () => {
    expect(textOf('one <b> two</b> three')).toBe('one two three');
  });

  it('drops leading and trailing whitespace of a line', () => {
    expect(textOf('<div>  one  </div><div>  two</div>')).toBe('one\ntwo');
  });

  it('keeps whitespace when the region preserves it', () => {
    expect(textOf('a  b\nc', 'white-space: pre-wrap')).toBe('a  b\nc');
  });

  it('turns non-breaking spaces into ordinary spaces', () => {
    expect(textOf(`one${NBSP}two${NBSP}`)).toBe('one two ');
  });

  it('leaves out zero-width caret placeholders', () => {
    expect(textOf(`te${ZWSP}h${BOM}`)).toBe('teh');
    expect(textOf(`<p>${BOM}</p><p>two</p>`)).toBe('two');
  });

  it('keeps zero-width joiners (Sinhala conjuncts, emoji sequences)', () => {
    expect(textOf(`${SRI} ලංකාව`)).toBe(`${SRI} ලංකාව`);
    expect(textOf('family 👨‍👩‍👧 here')).toBe('family 👨‍👩‍👧 here');
  });
});

describe('buildTextModel: what is left out', () => {
  it('leaves out quoted mail, signatures and data-quill-ignore subtrees', () => {
    const html =
      '<div>My reply teh</div>' +
      '<div class="gmail_signature">-- Sent from my phone</div>' +
      '<div class="gmail_quote">On Monday someone wrote: old teh text</div>' +
      '<div data-quill-ignore>secret</div>' +
      '<div>after</div>';
    expect(textOf(html)).toBe('My reply teh\nafter');
  });

  it('leaves out hidden elements and non-text controls', () => {
    expect(
      textOf(
        'one<span style="display:none">hidden</span><script>x()</script><button>b</button> two',
      ),
    ).toBe('one two');
  });

  it('keeps the text of a non-editable chip but marks it untouchable', () => {
    const host = editable('Hi <span contenteditable="false">@John  Smith</span> teh end');
    const model = buildTextModel(host);
    expect(model.text).toBe('Hi @John Smith teh end');

    const chip = model.text.indexOf('@John Smith');
    expect(touchesAtomic(model, chip, chip + 5)).toBe(true);
    expect(touchesAtomic(model, 0, 2)).toBe(false);
    expect(rangeFromOffsets(model, chip + 1, chip + 5)).toBeNull();
    // A suggestion that merely sits next to the chip is fine.
    expect(rangeOf(model, 'teh').toString()).toBe('teh');
  });

  it('uses the alt text of an inline image (emoji rendered as <img>)', () => {
    expect(textOf('I <img alt="❤"> it')).toBe('I ❤ it');
  });
});

describe('rangeFromOffsets', () => {
  it('maps offsets inside a single text node', () => {
    const host = editable('I saw teh cat.');
    const range = rangeOf(buildTextModel(host), 'teh');
    expect(range.toString()).toBe('teh');
    expect(range.startContainer).toBe(host.firstChild);
    expect(range.startOffset).toBe(6);
    expect(range.endOffset).toBe(9);
  });

  it('starts and ends inside the formatted node that holds the word', () => {
    const host = editable('I saw <b>teh</b> cat.');
    const range = rangeOf(buildTextModel(host), 'teh');
    const bold = host.querySelector('b')?.firstChild;
    // Not "end of the text before <b>": replacing must keep the bold formatting.
    expect(range.startContainer).toBe(bold);
    expect(range.startOffset).toBe(0);
    expect(range.endContainer).toBe(bold);
    expect(range.endOffset).toBe(3);
  });

  it('spans several nodes when a word is split by formatting', () => {
    const range = rangeOf(buildTextModel(editable('a t<i>e</i>h b')), 'teh');
    expect(range.toString()).toBe('teh');
  });

  it('keeps a word at the start of a block inside that block', () => {
    const host = editable('<div>first line</div><div>teh second</div>');
    const range = rangeOf(buildTextModel(host), 'teh');
    expect(range.toString()).toBe('teh');
    expect(range.startContainer).toBe(host.children[1]?.firstChild);
    expect(range.startOffset).toBe(0);
  });

  it('keeps a word at the end of a block inside that block', () => {
    const host = editable('<div>first teh</div><div>second</div>');
    const range = rangeOf(buildTextModel(host), 'teh');
    expect(range.endContainer).toBe(host.children[0]?.firstChild);
    expect(range.endOffset).toBe(9);
  });

  it('accounts for collapsed whitespace in the DOM', () => {
    const host = editable('\n  <p>Hello    big   wrold</p>\n');
    const model = buildTextModel(host);
    expect(model.text).toBe('Hello big wrold');
    const range = rangeOf(model, 'wrold');
    expect(range.toString()).toBe('wrold');
    expect(range.startOffset).toBe('Hello    big   '.length);
  });

  it('accounts for characters that are left out of the text', () => {
    const host = editable(`${BOM}te${ZWSP}h cat`);
    const model = buildTextModel(host);
    expect(model.text).toBe('teh cat');
    const range = rangeOf(model, 'cat');
    expect(range.toString()).toBe('cat');
    expect(range.startOffset).toBe(6);
  });

  it('uses UTF-16 offsets, so text after emoji and Sinhala maps correctly', () => {
    const host = editable(`😀 ${SRI} <b>ලංකාව</b> 🇱🇰 is beautifull here`);
    const model = buildTextModel(host);
    const start = model.text.indexOf('beautifull');
    // The same index JavaScript reports for the string the API receives.
    expect(start).toBe(`😀 ${SRI} ලංකාව 🇱🇰 is `.length);
    expect(rangeOf(model, 'beautifull').toString()).toBe('beautifull');
    expect(rangeOf(model, 'ලංකාව').toString()).toBe('ලංකාව');
  });

  it('covers a line break when the span includes one', () => {
    const host = editable('<div>the</div><div>the cat</div>');
    const model = buildTextModel(host);
    const range = rangeFromOffsets(model, 0, 7); // "the\nthe"
    expect(range?.startContainer).toBe(host.children[0]?.firstChild);
    expect(range?.endContainer).toBe(host.children[1]?.firstChild);
    expect(range?.endOffset).toBe(3);
  });

  it('returns null for empty, reversed or out-of-range spans', () => {
    const model = buildTextModel(editable('short'));
    expect(rangeFromOffsets(model, 2, 2)).toBeNull();
    expect(rangeFromOffsets(model, 3, 1)).toBeNull();
    expect(rangeFromOffsets(model, -1, 2)).toBeNull();
    expect(rangeFromOffsets(model, 0, 99)).toBeNull();
    expect(rangeFromOffsets(buildTextModel(editable('')), 0, 1)).toBeNull();
  });
});

describe('offsetFromPoint', () => {
  const COMPLEX =
    '\n <p>One  <b>two</b> thr<i>e</i>e</p>\n <div>four<br>five</div><div><br></div>' +
    `<p>six${NBSP}😀 <span contenteditable="false">@chip</span> ${SRI}</p>`;

  it('is the inverse of pointFromOffset at every offset', () => {
    const model = buildTextModel(editable(COMPLEX));
    expect(model.text).toBe(`One two three\nfour\nfive\n\nsix 😀 @chip ${SRI}`);

    for (let offset = 0; offset <= model.text.length; offset++) {
      for (const bias of ['start', 'end'] as const) {
        const point = pointFromOffset(model, offset, bias);
        // Offsets strictly inside the chip have no DOM position.
        if (!point) continue;
        expect(offsetFromPoint(model, point.node, point.offset), `offset ${offset} (${bias})`).toBe(
          offset,
        );
      }
    }
  });

  it('maps a caret inside a text node', () => {
    const host = editable('I saw <b>teh</b> cat.');
    const model = buildTextModel(host);
    const bold = host.querySelector('b')?.firstChild;
    if (!bold) throw new Error('missing node');
    expect(offsetFromPoint(model, bold, 0)).toBe(6);
    expect(offsetFromPoint(model, bold, 2)).toBe(8);
    expect(offsetFromPoint(model, bold, 3)).toBe(9);
  });

  it('maps an element boundary (how browsers report a caret in an empty line)', () => {
    const host = editable('<div>one</div><div><br></div><div>two</div>');
    const model = buildTextModel(host);
    expect(model.text).toBe('one\n\ntwo');
    expect(offsetFromPoint(model, host, 0)).toBe(0);
    expect(offsetFromPoint(model, host, 2)).toBe(5); // before the third block: "two"
    expect(offsetFromPoint(model, host, 3)).toBe(8); // after everything
  });

  it('maps a position inside collapsed whitespace to the single space', () => {
    const host = editable('one     two');
    const model = buildTextModel(host);
    const node = host.firstChild;
    if (!node) throw new Error('missing node');
    expect(offsetFromPoint(model, node, 3)).toBe(3); // before the space
    expect(offsetFromPoint(model, node, 5)).toBe(4); // inside the run: after the space
    expect(offsetFromPoint(model, node, 8)).toBe(4); // start of "two"
  });
});
