import type { Locator, Page } from '@playwright/test';
import { expect, test } from './fixtures';

const underlines = (page: Page) => page.locator('quill-overlay [data-testid="quill-underline"]');
const card = (page: Page) => page.locator('quill-overlay [data-testid="quill-card"]');
const badge = (page: Page) => page.locator('quill-overlay [data-testid="quill-badge"]');
const panel = (page: Page) => page.locator('quill-overlay [data-testid="quill-panel"]');

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error('element has no bounding box');
  return bounds;
}

/** Moves the pointer onto the text just above an underline, as a user hovering the word. */
async function hoverUnderline(page: Page, underline: Locator) {
  const bounds = await box(underline);
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y - 6, { steps: 4 });
}

/** Width of `text` in the element's font, measured independently with a canvas. */
async function measureTextWidth(element: Locator, text: string): Promise<number> {
  return element.evaluate((node, value) => {
    const style = getComputedStyle(node);
    const context = document.createElement('canvas').getContext('2d');
    if (!context) throw new Error('no canvas');
    context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    return context.measureText(value).width;
  }, text);
}

test.describe('textarea', () => {
  test('underlines an error, and applying the fix updates the text', async ({ page }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('I saw teh cat.');

    await expect(underlines(page)).toHaveCount(1);

    await hoverUnderline(page, underlines(page).first());
    await expect(card(page)).toBeVisible();
    await expect(card(page)).toContainText('Possible spelling mistake');

    await card(page).getByTestId('quill-apply').click();

    await expect(textarea).toHaveValue('I saw the cat.');
    await expect(underlines(page)).toHaveCount(0);
    await expect(card(page)).toBeHidden();
    // The field keeps focus, so the user can carry on typing.
    await expect(textarea).toBeFocused();
  });

  test('draws the underline exactly under the word', async ({ page }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('I saw teh cat.');
    await expect(underlines(page)).toHaveCount(1);

    const field = await box(textarea);
    const underline = await box(underlines(page).first());
    const inset = await textarea.evaluate((node) => {
      const style = getComputedStyle(node);
      return {
        left: Number.parseFloat(style.borderLeftWidth) + Number.parseFloat(style.paddingLeft),
        top: Number.parseFloat(style.borderTopWidth) + Number.parseFloat(style.paddingTop),
        lineHeight: Number.parseFloat(style.lineHeight) || Number.parseFloat(style.fontSize) * 1.5,
      };
    });
    const before = await measureTextWidth(textarea, 'I saw ');
    const word = await measureTextWidth(textarea, 'teh');

    expect(Math.abs(underline.x - (field.x + inset.left + before))).toBeLessThan(1.5);
    expect(Math.abs(underline.width - word)).toBeLessThan(1.5);
    // On the first line: below the top padding, above the end of the first line box.
    expect(underline.y).toBeGreaterThan(field.y + inset.top);
    expect(underline.y).toBeLessThan(field.y + inset.top + inset.lineHeight + 2);
  });

  test('an applied fix can be undone with the keyboard', async ({ page }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('teh end');
    await hoverUnderline(page, underlines(page).first());
    await card(page).getByTestId('quill-apply').click();
    await expect(textarea).toHaveValue('the end');

    await page.keyboard.press('ControlOrMeta+z');
    await expect(textarea).toHaveValue('teh end');
  });

  test('fixes several errors in a row with correct offsets', async ({ page }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('😀 teh cat was wrng and teh dog too');
    await expect(underlines(page)).toHaveCount(3);

    for (const remaining of [2, 1, 0]) {
      await hoverUnderline(page, underlines(page).first());
      await card(page).getByTestId('quill-apply').click();
      await expect(underlines(page)).toHaveCount(remaining);
    }
    await expect(textarea).toHaveValue('😀 the cat was wrong and the dog too');
  });

  test('wraps: an error on a later line is underlined on that line', async ({ page }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('first line\nsecond line\nthird teh line');
    await expect(underlines(page)).toHaveCount(1);

    const field = await box(textarea);
    const underline = await box(underlines(page).first());
    const lineHeight = await textarea.evaluate(
      (node) => node.scrollHeight / 3, // three lines, no wrapping at this width
    );
    expect(underline.y).toBeGreaterThan(field.y + lineHeight * 2);
  });

  test('underlines follow the text when the textarea scrolls, and hide when out of view', async ({
    page,
  }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.fill(`teh top\n${'filler line\n'.repeat(30)}`);
    await textarea.evaluate((node) => {
      node.scrollTop = 0;
    });
    await expect(underlines(page)).toHaveCount(1);
    const before = await box(underlines(page).first());

    await textarea.evaluate((node) => {
      node.scrollTop = 6;
    });
    await expect
      .poll(async () => (await box(underlines(page).first())).y)
      .toBeCloseTo(before.y - 6, 0);

    await textarea.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
    });
    await expect(underlines(page)).toHaveCount(0);
  });

  test('"Ignore" removes the underline without changing the text', async ({ page }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('I saw teh cat.');
    await hoverUnderline(page, underlines(page).first());
    await card(page).getByTestId('quill-ignore').click();

    await expect(underlines(page)).toHaveCount(0);
    await expect(textarea).toHaveValue('I saw teh cat.');
  });

  test('clicking an underlined word still places the caret in the field', async ({ page }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('teh');
    await expect(underlines(page)).toHaveCount(1);

    const underline = await box(underlines(page).first());
    await page.mouse.click(underline.x + 1, underline.y - 6);
    await expect(textarea).toBeFocused();
    await expect(card(page)).toBeVisible(); // a click opens the card at once
    await page.keyboard.press('Escape');
    await expect(card(page)).toBeHidden();
  });
});

test.describe('text input', () => {
  test('underlines and fixes an error in a single-line input', async ({ page }) => {
    const input = page.getByTestId('text-input');
    await input.click();
    await input.pressSequentially('recieve teh parcel');
    await expect(underlines(page)).toHaveCount(2);

    // Vertically inside the input, not above or below it.
    const field = await box(input);
    const underline = await box(underlines(page).first());
    expect(underline.y).toBeGreaterThan(field.y);
    expect(underline.y).toBeLessThan(field.y + field.height);

    await hoverUnderline(page, underlines(page).first());
    await card(page).getByTestId('quill-apply').click();
    await expect(input).toHaveValue('receive teh parcel');
  });
});

test.describe('contenteditable', () => {
  /** Where the browser itself draws `word` inside the element. */
  async function wordRect(element: Locator, word: string) {
    return element.evaluate((node, value) => {
      const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
      for (let text = walker.nextNode(); text; text = walker.nextNode()) {
        const index = (text as Text).data.indexOf(value);
        if (index < 0) continue;
        const range = document.createRange();
        range.setStart(text, index);
        range.setEnd(text, index + value.length);
        const rect = range.getBoundingClientRect();
        return { left: rect.left, width: rect.width, bottom: rect.bottom };
      }
      throw new Error(`"${value}" not found`);
    }, word);
  }

  test('underlines an error, and applying the fix updates the text', async ({ page }) => {
    const editable = page.getByTestId('editable');
    await editable.click();
    await editable.pressSequentially('I saw teh cat.');

    await expect(underlines(page)).toHaveCount(1);

    await hoverUnderline(page, underlines(page).first());
    await expect(card(page)).toBeVisible();
    await card(page).getByTestId('quill-apply').click();

    await expect(editable).toHaveText('I saw the cat.');
    await expect(underlines(page)).toHaveCount(0);
    await expect(editable).toBeFocused();

    // The page's own listeners saw a real edit, and it can be undone.
    await page.keyboard.press('ControlOrMeta+z');
    await expect(editable).toHaveText('I saw teh cat.');
  });

  test('draws the underline exactly under the word', async ({ page }) => {
    const editable = page.getByTestId('editable');
    await editable.click();
    await editable.pressSequentially('I saw teh cat.');
    await expect(underlines(page)).toHaveCount(1);

    const expected = await wordRect(editable, 'teh');
    const underline = await box(underlines(page).first());
    expect(Math.abs(underline.x - expected.left)).toBeLessThan(1);
    expect(Math.abs(underline.width - expected.width)).toBeLessThan(1);
    expect(Math.abs(underline.y + underline.height - expected.bottom)).toBeLessThan(1.5);
  });

  test('handles lines made with Enter, including an empty line', async ({ page, api }) => {
    const editable = page.getByTestId('editable');
    await editable.click();
    await editable.pressSequentially('first line');
    await page.keyboard.press('Enter');
    await editable.pressSequentially('second teh line');
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await editable.pressSequentially('third wrng');

    await expect(underlines(page)).toHaveCount(2);
    // Each block is a line; the empty block is an empty line.
    expect(api.checkedTexts).toContain('first line\nsecond teh line\n\nthird wrng');

    const second = await wordRect(editable, 'teh');
    const underline = await box(underlines(page).first());
    expect(Math.abs(underline.x - second.left)).toBeLessThan(1);
    expect(Math.abs(underline.y + underline.height - second.bottom)).toBeLessThan(1.5);

    const blocksBefore = await editable.evaluate((node) => node.childNodes.length);
    await hoverUnderline(page, underlines(page).first());
    await card(page).getByTestId('quill-apply').click();
    await expect(underlines(page)).toHaveCount(1);

    // The fix changed one word and left the line structure alone.
    expect(
      await editable.evaluate((node) => [...node.childNodes].map((child) => child.textContent)),
    ).toEqual(['first line', 'second the line', '', 'third wrng']);
    expect(await editable.evaluate((node) => node.childNodes.length)).toBe(blocksBefore);
  });

  test('fixes several errors in a row with correct offsets', async ({ page }) => {
    const editable = page.getByTestId('editable');
    await editable.click();
    await editable.pressSequentially('😀 teh cat was wrng and teh dog too');
    await expect(underlines(page)).toHaveCount(3);

    for (const remaining of [2, 1, 0]) {
      await hoverUnderline(page, underlines(page).first());
      await card(page).getByTestId('quill-apply').click();
      await expect(underlines(page)).toHaveCount(remaining);
    }
    await expect(editable).toHaveText('😀 the cat was wrong and the dog too');
  });

  test('keeps formatting, and skips quoted text', async ({ page, api }) => {
    const editable = page.getByTestId('editable-rich');
    await editable.click();

    // "teh" in bold and "wrng" are flagged; the "teh" inside the quoted mail is not.
    await expect(underlines(page)).toHaveCount(2);
    expect(api.checkedTexts).toEqual(['Hello teh world\n\nSecond wrng line']);

    const bold = await wordRect(editable.locator('b'), 'teh');
    const underline = await box(underlines(page).first());
    expect(Math.abs(underline.x - bold.left)).toBeLessThan(1);
    expect(Math.abs(underline.width - bold.width)).toBeLessThan(1);

    await hoverUnderline(page, underlines(page).first());
    await card(page).getByTestId('quill-apply').click();
    await expect(underlines(page)).toHaveCount(1);

    await expect(editable.locator('b')).toHaveText('the');
    await expect(editable.locator('.gmail_quote')).toHaveText(
      'On Monday someone wrote: quoted teh text',
    );
  });

  test('underlines follow the text when the page scrolls', async ({ page }) => {
    await page.evaluate(() => {
      document.body.style.paddingBottom = '3000px';
    });
    const editable = page.getByTestId('editable');
    await editable.click();
    await editable.pressSequentially('I saw teh cat.');
    await expect(underlines(page)).toHaveCount(1);
    const before = await box(underlines(page).first());

    await page.evaluate(() => {
      window.scrollBy(0, 40);
    });
    await expect
      .poll(async () => (await box(underlines(page).first())).y)
      .toBeCloseTo(before.y - 40, 0);

    // Scrolled far away: the field is off screen, so nothing is drawn.
    await page.evaluate(() => {
      window.scrollBy(0, 2500);
    });
    await expect(underlines(page)).toHaveCount(0);
  });

  test('"Ignore" removes the underline without changing the text', async ({ page }) => {
    const editable = page.getByTestId('editable');
    await editable.click();
    await editable.pressSequentially('I saw teh cat.');
    await hoverUnderline(page, underlines(page).first());
    await card(page).getByTestId('quill-ignore').click();

    await expect(underlines(page)).toHaveCount(0);
    await expect(editable).toHaveText('I saw teh cat.');
  });
});

test.describe('badge and panel', () => {
  test('the badge shows the suggestion count and sits inside the focused field', async ({
    page,
  }) => {
    const textarea = page.getByTestId('textarea');
    await expect(badge(page)).toBeHidden();

    await textarea.click();
    await textarea.pressSequentially('I saw teh cat and a wrng dog.');
    await expect(badge(page)).toHaveText('2');

    const field = await box(textarea);
    const mark = await box(badge(page));
    expect(mark.x).toBeGreaterThan(field.x + field.width / 2);
    expect(mark.x + mark.width).toBeLessThanOrEqual(field.x + field.width);
    expect(mark.y + mark.height).toBeLessThanOrEqual(field.y + field.height);

    await hoverUnderline(page, underlines(page).first());
    await card(page).getByTestId('quill-apply').click();
    await expect(badge(page)).toHaveText('1');

    await textarea.fill('All good here.');
    await expect(badge(page)).toHaveText('✓');

    // Focus leaves the field: the badge goes away with it.
    await page.getByRole('heading', { name: 'Quill test page' }).click();
    await expect(badge(page)).toBeHidden();
  });

  test('the panel lists suggestions and applies one without taking focus', async ({ page }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('I saw teh cat and a wrng dog.');
    await expect(badge(page)).toHaveText('2');

    await badge(page).click();
    await expect(panel(page)).toBeVisible();
    await expect(textarea).toBeFocused();
    const rows = panel(page).getByTestId('quill-panel-suggestion');
    await expect(rows).toHaveCount(2);
    await expect(rows.first()).toContainText('teh');

    await rows.first().getByTestId('quill-panel-apply').click();

    await expect(textarea).toHaveValue('I saw the cat and a wrng dog.');
    await expect(rows).toHaveCount(1);
    await expect(panel(page)).toContainText('1 suggestion');
    await expect(textarea).toBeFocused();

    // The panel stays inside the viewport.
    const bounds = await box(panel(page));
    const viewport = page.viewportSize();
    expect(bounds.x).toBeGreaterThanOrEqual(0);
    expect(bounds.y).toBeGreaterThanOrEqual(0);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport?.width ?? 0);
    expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport?.height ?? 0);

    await textarea.press('Escape');
    await expect(panel(page)).toBeHidden();
  });

  test('the panel shows the detected tone and updates it after typing', async ({ page, api }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('hey Dana, wanna meet at 3pm?');
    await badge(page).click();

    const tones = panel(page).getByTestId('quill-tones');
    await expect(tones).toContainText('Friendly 80%');
    await expect(tones).toContainText('Confident 40%');
    expect(api.toneTexts).toEqual(['hey Dana, wanna meet at 3pm?']);

    await textarea.pressSequentially(' sorry to ask');
    await expect(tones).toContainText('Unsure 90%');
    await expect(panel(page)).toBeVisible();
  });

  test('too little text shows a hint instead of a tone', async ({ page, api }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('ok thanks');
    await badge(page).click();
    await expect(panel(page)).toContainText('Write a little more to see the tone.');
    expect(api.toneTexts).toEqual([]);
  });
});

test.describe('rewrite', () => {
  const ORIGINAL = 'hey Dana, wanna meet at 3pm?';
  const REWRITTEN = 'Hello Dana, want to meet at 3pm?';

  async function previewRewrite(page: Page, tone: string) {
    await badge(page).click();
    await panel(page).getByTestId('quill-rewrite-menu').click();
    await panel(page).getByTestId(`quill-rewrite-${tone}`).click();
    await expect(panel(page).getByTestId('quill-diff')).toBeVisible();
  }

  test('previews the rewrite as a diff, and replaces the text only on request', async ({
    page,
    api,
  }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially(ORIGINAL);

    await previewRewrite(page, 'formal');

    expect(api.rewriteRequests).toEqual([{ text: ORIGINAL, tone: 'formal' }]);
    const diff = panel(page).getByTestId('quill-diff');
    await expect(diff.locator('del')).toHaveText(['hey', 'wanna']);
    await expect(diff.locator('ins')).toHaveText(['Hello', 'want to']);
    // Nothing has changed yet.
    await expect(textarea).toHaveValue(ORIGINAL);

    await panel(page).getByTestId('quill-rewrite-accept').click();

    await expect(textarea).toHaveValue(REWRITTEN);
    await expect(panel(page).getByTestId('quill-diff')).toBeHidden();
    await expect(textarea).toBeFocused();

    // One undo step brings the original back.
    await textarea.press('ControlOrMeta+z');
    await expect(textarea).toHaveValue(ORIGINAL);
  });

  test('discarding the preview leaves the text alone', async ({ page }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially(ORIGINAL);
    await previewRewrite(page, 'friendly');

    await panel(page).getByTestId('quill-rewrite-discard').click();

    await expect(panel(page).getByTestId('quill-diff')).toBeHidden();
    await expect(textarea).toHaveValue(ORIGINAL);
    await expect(panel(page).getByTestId('quill-rewrite-menu')).toBeVisible();
  });

  test('typing while a preview is open drops the preview', async ({ page }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially(ORIGINAL);
    await previewRewrite(page, 'formal');

    await textarea.pressSequentially(' Thanks');

    await expect(panel(page).getByTestId('quill-diff')).toBeHidden();
    await expect(textarea).toHaveValue(`${ORIGINAL} Thanks`);
  });

  test('explains a rewrite that the API discarded', async ({ page }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('hey, the budget is 5000 dollars');
    await badge(page).click();
    await panel(page).getByTestId('quill-rewrite-menu').click();
    await panel(page).getByTestId('quill-rewrite-concise').click();

    await expect(panel(page).getByTestId('quill-rewrite-message')).toContainText(
      'Quill discarded it',
    );
    await expect(textarea).toHaveValue('hey, the budget is 5000 dollars');
  });

  test('says so when there is nothing to change', async ({ page }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('This sentence is fine as it is.');
    await badge(page).click();
    await panel(page).getByTestId('quill-rewrite-menu').click();
    await panel(page).getByTestId('quill-rewrite-formal').click();

    await expect(panel(page).getByTestId('quill-rewrite-message')).toContainText(
      'already reads as formal',
    );
  });

  test('in a rich editor, changes only the words that differ', async ({ page, api }) => {
    const editable = page.getByTestId('editable-rich');
    await editable.click();
    await expect(underlines(page)).toHaveCount(2);

    await previewRewrite(page, 'formal');
    // The quoted mail is not part of the text that is rewritten.
    expect(api.rewriteRequests).toEqual([
      { text: 'Hello teh world\n\nSecond wrng line', tone: 'formal' },
    ]);

    await panel(page).getByTestId('quill-rewrite-accept').click();

    await expect(panel(page).getByTestId('quill-diff')).toBeHidden();
    expect(
      await editable.evaluate((node) =>
        [...node.children].map((child) => (child as HTMLElement).innerText.trim()),
      ),
    ).toEqual([
      'Hello teh everyone',
      '',
      'Another wrng line',
      'On Monday someone wrote: quoted teh text',
    ]);
    // Formatting of the untouched word survives, and so does the line structure.
    await expect(editable.locator('b')).toHaveText('teh');
    expect(await editable.evaluate((node) => node.children.length)).toBe(4);
    // The remaining typos are still underlined, in their new positions.
    await expect(underlines(page)).toHaveCount(2);
  });

  test('in a plain contenteditable, replaces the text across several lines', async ({ page }) => {
    const editable = page.getByTestId('editable');
    await editable.click();
    await editable.pressSequentially('hey team');
    await editable.press('Enter');
    await editable.pressSequentially('wanna ship the world today?');

    await previewRewrite(page, 'formal');
    await panel(page).getByTestId('quill-rewrite-accept').click();

    expect(
      await editable.evaluate((node) => [...node.childNodes].map((child) => child.textContent)),
    ).toEqual(['Hello team', 'want to ship the everyone today?']);
  });
});

test.describe('strict Content-Security-Policy page', () => {
  test('still draws styled underlines and a working card', async ({ page, api }) => {
    await page.goto(`${api.url}/test-page.html?csp=strict`);
    const editable = page.getByTestId('editable');
    await editable.click();
    await editable.pressSequentially('I saw teh cat.');
    await expect(underlines(page)).toHaveCount(1);

    // The overlay's stylesheet was applied despite the page forbidding inline styles.
    const style = await underlines(page)
      .first()
      .evaluate((node) => {
        const computed = getComputedStyle(node);
        return { background: computed.backgroundColor, position: computed.position };
      });
    expect(style).toEqual({ background: 'rgb(229, 72, 77)', position: 'fixed' });

    await hoverUnderline(page, underlines(page).first());
    await expect(card(page)).toBeVisible();
    await card(page).getByTestId('quill-apply').click();
    await expect(editable).toHaveText('I saw the cat.');
  });
});

test.describe('what is sent to the API', () => {
  test('waits for typing to stop, then sends only the changed paragraph', async ({ page, api }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.fill('First paragraph teh.\n\nSecond paragraph.');
    await expect(underlines(page)).toHaveCount(1);
    expect(api.checkedTexts).toEqual(['First paragraph teh.\n\nSecond paragraph.']);

    await textarea.press('ControlOrMeta+End');
    await textarea.pressSequentially(' More wrng text', { delay: 20 });
    await expect(underlines(page)).toHaveCount(2);

    // One request for the whole burst of typing, containing the second paragraph only.
    expect(api.checkedTexts).toEqual([
      'First paragraph teh.\n\nSecond paragraph.',
      'Second paragraph. More wrng text',
    ]);
  });

  for (const testId of ['password', 'card', 'otp', 'ignored']) {
    test(`never sends the "${testId}" field`, async ({ page, api }) => {
      const field = page.getByTestId(testId);
      await field.click();
      await field.pressSequentially('teh secret wrng value');
      // Longer than the 700 ms debounce: a request would have been made by now.
      await page.waitForTimeout(1200);

      expect(api.checkedTexts).toEqual([]);
      await expect(underlines(page)).toHaveCount(0);
    });
  }
});

test.describe('settings', () => {
  test('sends the same client id with every request', async ({ page, api }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('hey teh world');
    await expect(underlines(page)).toHaveCount(1);
    await badge(page).click();
    await expect(panel(page).getByTestId('quill-tones')).toBeVisible();

    expect(api.clientIds.length).toBeGreaterThanOrEqual(2);
    const [first] = api.clientIds;
    expect(first).toMatch(/^[A-Za-z0-9_-]{8,64}$/);
    expect(new Set(api.clientIds).size).toBe(1);
  });

  test('the popup switch turns Quill off and on again without a reload', async ({
    page,
    api,
    openPopup,
  }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('I saw teh cat.');
    await expect(underlines(page)).toHaveCount(1);
    await expect(badge(page)).toBeVisible();

    const popup = await openPopup();
    await expect(popup.getByTestId('health')).toContainText('Connected');
    await popup.getByTestId('enabled').uncheck();

    // Off: what was drawn goes away, and typing sends nothing.
    await page.bringToFront();
    await expect(underlines(page)).toHaveCount(0);
    await expect(badge(page)).toBeHidden();
    const sent = api.checkedTexts.length;
    await textarea.click();
    await textarea.pressSequentially(' And teh dog.');
    await page.waitForTimeout(1500);
    expect(api.checkedTexts).toHaveLength(sent);
    await expect(underlines(page)).toHaveCount(0);

    await popup.bringToFront();
    await popup.getByTestId('enabled').check();

    // On again: the field the user is in is picked up on the next focus.
    await page.bringToFront();
    await page.getByTestId('text-input').click();
    await textarea.click();
    await expect(underlines(page)).toHaveCount(2);
  });

  test('a disabled site is left alone until it is enabled again', async ({
    page,
    api,
    settings,
  }) => {
    await settings.set({ disabledSites: ['127.0.0.1'] });

    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('I saw teh cat.');
    await page.waitForTimeout(1500);
    expect(api.checkedTexts).toHaveLength(0);
    await expect(underlines(page)).toHaveCount(0);
    await expect(badge(page)).toBeHidden();

    await settings.set({ disabledSites: [] });
    await page.getByTestId('text-input').click();
    await textarea.click();
    await expect(underlines(page)).toHaveCount(1);
  });

  test('a disabled site stays disabled after a reload', async ({ page, api, settings }) => {
    await settings.set({ disabledSites: ['127.0.0.1'] });
    await page.reload();

    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('I saw teh cat.');
    await page.waitForTimeout(1500);

    expect(api.checkedTexts).toHaveLength(0);
    await expect(underlines(page)).toHaveCount(0);
  });

  test('"Add to dictionary" stops a word being flagged, here and in other fields', async ({
    page,
    settings,
    openPopup,
  }) => {
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('teh cat was wrng and teh dog too');
    await expect(underlines(page)).toHaveCount(3);

    await hoverUnderline(page, underlines(page).first());
    await card(page).getByTestId('quill-add-word').click();

    // Both "teh" go; the text is untouched.
    await expect(underlines(page)).toHaveCount(1);
    await expect(badge(page)).toHaveText('1');
    await expect(textarea).toHaveValue('teh cat was wrng and teh dog too');
    await expect.poll(() => settings.get('dictionary')).toEqual(['teh']);

    const input = page.getByTestId('text-input');
    await input.click();
    await input.pressSequentially('teh end is wrng');
    await expect(underlines(page)).toHaveCount(1);

    // The popup lists the word; removing it there brings the underlines back.
    const popup = await openPopup();
    await expect(popup.getByTestId('dictionary')).toContainText('teh');
    await popup.getByRole('button', { name: 'Remove teh' }).click();
    await expect.poll(() => settings.get('dictionary')).toEqual([]);

    await page.bringToFront();
    await input.click();
    await expect(underlines(page)).toHaveCount(2);
  });

  test('a word added in the popup is not flagged', async ({ page, openPopup }) => {
    const popup = await openPopup();
    await popup.getByTestId('new-word').fill('wrng');
    await popup.getByTestId('add-word').click();
    await expect(popup.getByTestId('dictionary')).toContainText('wrng');

    await page.bringToFront();
    const textarea = page.getByTestId('textarea');
    await textarea.click();
    await textarea.pressSequentially('teh cat was wrng');
    await expect(underlines(page)).toHaveCount(1);
  });

  test('the popup says when the page is one Quill does not run on', async ({ openPopup }) => {
    const popup = await openPopup();
    await expect(popup.getByTestId('site-message')).toHaveText('Quill does not run on this page.');
  });
});
