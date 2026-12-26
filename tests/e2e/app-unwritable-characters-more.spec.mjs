// Beyond the acceptance tests of unwritable characters: a built-in font the
// menu does not list is named by its code, a text a later change of the
// default font left behind is caught before generation, the ZapfDingbats
// presets keep generating, and a text holding `$` is named as typed.
import { test, expect } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { makeFixtures, extractPageText, ARTIFACTS } from './fixtures.mjs';

let pdfPath;

test.beforeAll(async () => {
  ({ pdfPath } = await makeFixtures());
});

const EN_ADVICE = 'Choose another font for this text: in the font menu, “+ Google Fonts…” or “+ Font file…” adds one that holds it.';
const enAlert = (text, char, font) => `“${text}”: “${char}” cannot be written in ${font}. ${EN_ADVICE}`;

function collectDialogs(page) {
  const messages = [];
  page.on('dialog', async (d) => { messages.push(d.message()); await d.dismiss(); });
  return messages;
}

async function openEnglish(browser, files) {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const dialogs = collectDialogs(page);
  await page.goto('/');
  await page.setInputFiles('#file-input', files);
  await expect(page.locator('#editor')).toBeVisible();
  return { context, page, dialogs };
}

test('a built-in font the menu does not list is named by its code', async ({ browser }) => {
  const tomlPath = `${ARTIFACTS}unwritable-hebi.toml`;
  writeFileSync(tomlPath, [
    'source = "formulaire.pdf"', 'output = "formulaire-rempli.pdf"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 100', 'font = "hebi"', 'text = "Łódź"', '',
  ].join('\n'), 'utf8');
  const { context, page, dialogs } = await openEnglish(browser, [pdfPath, tomlPath]);
  await expect(page.locator('.entry')).toHaveCount(1);
  await page.click('#generate');
  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toBe(enAlert('Łódź', 'Ł', 'hebi'));
  await expect(page.locator('#done')).toBeHidden();
  await context.close();
});

test('a text left behind by a change of the default font is caught at generation', async ({ browser }) => {
  const fontPath = [
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/TTF/DejaVuSans.ttf',
    '/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf',
  ].find((p) => existsSync(p));
  expect(fontPath, 'DejaVu Sans not found on this machine').toBeTruthy();
  const { context, page, dialogs } = await openEnglish(browser, pdfPath);

  // The default font becomes DejaVu Sans: Łukasz, with no font of its own,
  // is placed in it with no alert.
  const chooser = page.waitForEvent('filechooser');
  await page.selectOption('#style-font', '+file');
  await (await chooser).setFiles(fontPath);
  await expect(page.locator('#style-font')).toHaveValue('DejaVuSans');
  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', 'Łukasz');
  await page.click('#popover-place');
  await expect(page.locator('#popover')).toBeHidden();
  await expect(page.locator('.entry')).toHaveCount(1);
  expect(dialogs).toEqual([]);

  // Back to Times: Łukasz is now drawn in Times, which cannot write Ł.
  await page.selectOption('#style-font', 'tiro');
  await page.click('#generate');
  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toBe(enAlert('Łukasz', 'Ł', 'Times'));
  await expect(page.locator('.entry', { hasText: 'Łukasz' })).toHaveClass(/is-selected/);
  await expect(page.locator('#done')).toBeHidden();
  await context.close();
});

test('the ZapfDingbats check presets still generate with no alert', async ({ browser }) => {
  const { context, page, dialogs } = await openEnglish(browser, pdfPath);
  await page.click('.tool[data-tool="check"]');
  await page.click('#overlay', { position: { x: 300, y: 400 } });
  await page.locator('.placed', { hasText: 'X' }).dblclick();
  await page.selectOption('#popover-mark', 'check');
  await page.click('#popover-place');
  await expect(page.locator('.placed')).toHaveText('✓');
  await page.click('#generate');
  await expect(page.locator('#done')).toBeVisible();
  expect(dialogs).toEqual([]);
  await context.close();
});

test('a text holding $ is named as typed in the alert', async ({ browser }) => {
  const { context, page, dialogs } = await openEnglish(browser, pdfPath);
  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', "$' Łukasz $&");
  await page.click('#popover-place');
  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toBe(enAlert("$' Łukasz $&", 'Ł', 'Helvetica'));
  await expect(page.locator('#popover')).toBeVisible();
  await context.close();
});

// pdf-lib's drawText turns a tab into spaces and splits the lines before it
// asks the font: neither is a character the font is asked to write.
async function generatedText(page, name) {
  await page.click('#generate');
  await expect(page.locator('#done')).toBeVisible();
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.click('#done-pdf')]);
  await pdf.saveAs(`${ARTIFACTS}${name}`);
  return extractPageText(readFileSync(`${ARTIFACTS}${name}`), 1);
}

test('two pasted cells, DOE<tab>John, are placed and generated', async ({ browser }) => {
  const { context, page, dialogs } = await openEnglish(browser, pdfPath);
  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', 'DOE\tJohn');
  await page.click('#popover-place');
  await expect(page.locator('#popover')).toBeHidden();
  await expect(page.locator('.entry')).toHaveCount(1);
  const text = await generatedText(page, 'unwritable-tab.pdf');
  expect(text).toMatch(/DOE\s+John/);
  expect(dialogs).toEqual([]);
  await context.close();
});

test('a .toml text holding \\n, \\r\\n, \\t and U+2028 is generated', async ({ browser }) => {
  const tomlPath = `${ARTIFACTS}unwritable-breaks.toml`;
  writeFileSync(tomlPath, [
    'source = "formulaire.pdf"', 'output = "formulaire-rempli.pdf"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "Line1\\nLine2"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 200', 'text = "Win1\\r\\nWin2"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 300', 'text = "Tab1\\tTab2"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 400', 'text = "Sep1\\u2028Sep2"', '',
  ].join('\n'), 'utf8');
  const { context, page, dialogs } = await openEnglish(browser, [pdfPath, tomlPath]);
  await expect(page.locator('.entry')).toHaveCount(4);
  const text = await generatedText(page, 'unwritable-breaks.pdf');
  for (const word of ['Line1', 'Line2', 'Win1', 'Win2', 'Tab1', 'Tab2', 'Sep1', 'Sep2']) {
    expect(text).toContain(word);
  }
  expect(dialogs).toEqual([]);
  await context.close();
});

test('a letter the font cannot write is refused beside a tab or a line break', async ({ browser }) => {
  const tomlPath = `${ARTIFACTS}unwritable-break-and-letter.toml`;
  writeFileSync(tomlPath, [
    'source = "formulaire.pdf"', 'output = "formulaire-rempli.pdf"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DOE\\nŁukasz"', '',
  ].join('\n'), 'utf8');
  const { context, page, dialogs } = await openEnglish(browser, [pdfPath, tomlPath]);
  await page.click('#generate');
  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toBe(enAlert('DOE\nŁukasz', 'Ł', 'Helvetica'));
  await expect(page.locator('#done')).toBeHidden();

  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', 'DOE\tŁukasz');
  await page.click('#popover-place');
  await expect.poll(() => dialogs.length).toBe(2);
  expect(dialogs[1]).toBe(enAlert('DOE\tŁukasz', 'Ł', 'Helvetica'));
  await expect(page.locator('#popover')).toBeVisible();
  await context.close();
});

test('a text holding {char} or {font} is named as typed in the alert', async ({ browser }) => {
  const { context, page, dialogs } = await openEnglish(browser, pdfPath);
  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', 'Ł {char} {font}');
  await page.click('#popover-place');
  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toBe(enAlert('Ł {char} {font}', 'Ł', 'Helvetica'));
  await context.close();
});
