// Letters a built-in font cannot write (Ł, ř, Cyrillic, ✓ in Helvetica):
// the web app says so where the text enters (Place, Save) and again
// before generation, in its own words, never in pdf-lib's. Alerts are
// read through the page's `dialog` event; the generated PDF's text is
// read with extractPageText.
import { test, expect } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { makeFixtures, extractPageText, ARTIFACTS } from './fixtures.mjs';

let pdfPath;

test.beforeAll(async () => {
  ({ pdfPath } = await makeFixtures());
});

const EN_ADVICE = 'Choose another font for this text: in the font menu, “+ Google Fonts…” or “+ Font file…” adds one that holds it.';
const enAlert = (text, char, font) => `“${text}”: “${char}” cannot be written in ${font}. ${EN_ADVICE}`;

// Every dialog the page opens, its message kept, dismissed at once so
// it never blocks the page.
function collectDialogs(page) {
  const messages = [];
  page.on('dialog', async (d) => { messages.push(d.message()); await d.dismiss(); });
  return messages;
}

// A page in English (en-US) with the blank 4-page form open in the
// editor; the default font is Helvetica.
async function openEnglish(browser) {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const dialogs = collectDialogs(page);
  await page.goto('/');
  await page.setInputFiles('#file-input', pdfPath);
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.locator('#style-font')).toHaveValue('helv');
  return { context, page, dialogs };
}

// Told when placed
// Given a form open with the default font Helvetica,
// When I type `Łukasz` in a new text and press Place,
// Then an alert says the English sentence naming “Łukasz”, “Ł” and
//   Helvetica, the box stays open with `Łukasz` in it, and no entry is
//   added.
//
// Clauses:
// - Given, default font Helvetica: the style font select reads helv,
//   the popover's font is left on its default.
// - an alert: exactly one dialog (today none: the text is placed).
// - says the sentence: the message equals it whole, so the text, the
//   character (the first at fault, Ł), the font name and the advice are
//   each checked.
// - the box stays open: #popover visible.
// - with Łukasz in it: #popover-text has the value Łukasz.
// - no entry added: .entry count 0, no .placed.
// Cheapest wrong change: an alert after placing anyway; refused by the
//   entry count and the open box.
test('placing Łukasz in Helvetica is refused with an alert, the box kept open', async ({ browser }) => {
  const { context, page, dialogs } = await openEnglish(browser);
  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', 'Łukasz');
  await page.click('#popover-place');

  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toBe(enAlert('Łukasz', 'Ł', 'Helvetica'));
  await expect(page.locator('#popover')).toBeVisible();
  await expect(page.locator('#popover-text')).toHaveValue('Łukasz');
  await expect(page.locator('.entry')).toHaveCount(0);
  await expect(page.locator('.placed')).toHaveCount(0);
  await context.close();
});

// Told when edited
// Given a placed text `DOE`,
// When I edit it to `Dvořák` and press Save,
// Then the same alert names `Dvořák` and `ř`, the box stays open, and
//   the entry still reads `DOE`.
//
// Clauses:
// - Given: DOE placed in the default font, with no alert.
// - the same alert: exactly one dialog, equal to the sentence with
//   “Dvořák” and “ř” (not “D”, nor “á”, which Helvetica writes).
// - the box stays open: #popover visible, still holding Dvořák.
// - the entry still reads DOE: its row's .entry-text and the overlay's
//   .placed both read DOE.
// Cheapest wrong change: checking only new texts at Place; the edit
//   passes, no alert, the entry reads Dvořák.
test('editing DOE to Dvořák is refused with an alert, the entry unchanged', async ({ browser }) => {
  const { context, page, dialogs } = await openEnglish(browser);
  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', 'DOE');
  await page.click('#popover-place');
  await expect(page.locator('#popover')).toBeHidden();
  await expect(page.locator('.entry')).toHaveCount(1);
  expect(dialogs).toEqual([]);

  await page.locator('.placed', { hasText: 'DOE' }).dblclick();
  await expect(page.locator('#popover-text')).toHaveValue('DOE');
  await page.fill('#popover-text', 'Dvořák');
  await page.click('#popover-place');

  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toBe(enAlert('Dvořák', 'ř', 'Helvetica'));
  await expect(page.locator('#popover')).toBeVisible();
  await expect(page.locator('#popover-text')).toHaveValue('Dvořák');
  await expect(page.locator('.entry .entry-text')).toHaveText('DOE');
  await expect(page.locator('.placed')).toHaveText('DOE');
  await context.close();
});

// A font that holds it
// Given the box still open on `Łukasz` (refused in Helvetica),
// When I add a font file holding `Ł` from the font menu (“+ Font
//   file…”, DejaVu Sans from the machine) and press Place,
// Then the text is placed, and the generated PDF holds `Łukasz`.
//
// Clauses:
// - Given, the box still open on Łukasz: after the first Place, one
//   alert, #popover visible with Łukasz (today the text is placed at
//   once and the box closes).
// - the font holds Ł: DejaVu Sans, as the fill-pdf test finds it.
// - added from the font menu: #popover-font lands on its family.
// - the text is placed: the box closes, one entry reading Łukasz, no
//   second alert.
// - the PDF holds Łukasz: page 1's extracted text contains it.
// Cheapest wrong change: checking every text against Helvetica even in
//   an added font; refused, the second Place alerts and places nothing.
test('Łukasz places in an added font file that holds Ł and the PDF holds it', async ({ browser }) => {
  const fontPath = [
    '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/dejavu/DejaVuSans.ttf',
    '/usr/share/fonts/TTF/DejaVuSans.ttf',
    '/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf',
  ].find((p) => existsSync(p));
  expect(fontPath, 'DejaVu Sans not found on this machine').toBeTruthy();

  const { context, page, dialogs } = await openEnglish(browser);
  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', 'Łukasz');
  await page.click('#popover-place');
  await expect(page.locator('#popover')).toBeVisible();
  await expect.poll(() => dialogs.length).toBe(1);
  await expect(page.locator('#popover-text')).toHaveValue('Łukasz');

  const chooser = page.waitForEvent('filechooser');
  await page.selectOption('#popover-font', '+file');
  await (await chooser).setFiles(fontPath);
  await expect(page.locator('#popover-font')).toHaveValue('DejaVuSans');
  await page.click('#popover-place');

  await expect(page.locator('#popover')).toBeHidden();
  await expect(page.locator('.entry')).toHaveCount(1);
  await expect(page.locator('.entry .entry-text')).toHaveText('Łukasz');
  expect(dialogs).toHaveLength(1);

  await page.click('#generate');
  await expect(page.locator('#done')).toBeVisible();
  const [pdf] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#done-pdf'),
  ]);
  await pdf.saveAs(`${ARTIFACTS}unwritable-own-font.pdf`);
  expect(await extractPageText(readFileSync(`${ARTIFACTS}unwritable-own-font.pdf`), 1))
    .toContain('Łukasz');
  expect(dialogs).toHaveLength(1);
  await context.close();
});

// Told at generation
// Given a description loaded from a .toml whose text `Привет` has no
//   font of its own (loaded with the PDF through #file-input; a plain
//   DUPONT on page 1 first, Привет on page 2, the default font helv),
// When I press "Generate the PDF",
// Then the alert names `Привет` and `П`, the entry is selected on its
//   page, and no library message is shown.
//
// Clauses:
// - Given: both entries loaded, the editor on page 1.
// - the alert: exactly one dialog, holding the sentence with “Привет”,
//   “П” (the first character at fault) and Helvetica.
// - no library message: no "WinAnsi", no "Could not generate the PDF"
//   in it; the done dialog stays hidden (nothing is built).
// - selected on its page: the editor shows page 2, the Привет row and
//   its overlay text carry is-selected, DUPONT's row does not.
// Cheapest wrong change: rewording the library's error; refused, the
//   entry is not selected nor its page shown.
test('generating with Привет in Helvetica alerts, selects the entry on its page, builds nothing', async ({ browser }) => {
  const tomlPath = `${ARTIFACTS}unwritable-cyrillic.toml`;
  writeFileSync(tomlPath, [
    'source = "formulaire.pdf"', 'output = "formulaire-rempli.pdf"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DUPONT"', '',
    '[[text]]', 'page = 2', 'x = 100', 'y = 200', 'text = "Привет"', '',
  ].join('\n'), 'utf8');
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  const dialogs = collectDialogs(page);
  await page.goto('/');
  await page.setInputFiles('#file-input', [pdfPath, tomlPath]);
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.locator('.entry')).toHaveCount(2);
  await expect(page.locator('#page-current')).toHaveText('1');
  expect(dialogs).toEqual([]);

  await page.click('#generate');

  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toContain(enAlert('Привет', 'П', 'Helvetica'));
  expect(dialogs[0]).not.toContain('WinAnsi');
  expect(dialogs[0]).not.toContain('Could not generate the PDF');
  await expect(page.locator('#page-current')).toHaveText('2');
  await expect(page.locator('.entry', { hasText: 'Привет' })).toHaveClass(/is-selected/);
  await expect(page.locator('.entry', { hasText: 'DUPONT' })).not.toHaveClass(/is-selected/);
  await expect(page.locator('.placed', { hasText: 'Привет' })).toHaveClass(/is-selected/);
  await expect(page.locator('#done')).toBeHidden();
  expect(dialogs).toHaveLength(1);
  await context.close();
});

// A custom mark
// Given a check mark (the default X, placed with the check tool),
// When I set its style to "Custom…" with `✓` and press Save,
// Then the same alert names `✓`, and the mark is unchanged.
//
// Clauses:
// - Given: one check entry showing X.
// - the same alert: exactly one dialog, equal to the sentence with
//   “✓” as the text and as the character, in Helvetica (a custom mark
//   leaves ZapfDingbats for the default font).
// - the mark unchanged: the overlay still shows X, the row reads
//   "Check mark X", nothing shows ✓.
// Cheapest wrong change: checking texts only; the mark becomes ✓ with
//   no alert.
test('a custom mark ✓ in Helvetica is refused with an alert, the mark unchanged', async ({ browser }) => {
  const { context, page, dialogs } = await openEnglish(browser);
  await page.click('.tool[data-tool="check"]');
  await page.click('#overlay', { position: { x: 300, y: 400 } });
  await expect(page.locator('.entry')).toHaveCount(1);
  await expect(page.locator('.placed')).toHaveText('X');

  await page.locator('.placed', { hasText: 'X' }).dblclick();
  await page.selectOption('#popover-mark', 'custom');
  await page.fill('#popover-text', '✓');
  await page.click('#popover-place');

  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toBe(enAlert('✓', '✓', 'Helvetica'));
  await expect(page.locator('.placed')).toHaveText('X');
  await expect(page.locator('.entry .entry-text')).toHaveText('Check mark X');
  await expect(page.locator('.placed', { hasText: '✓' })).toHaveCount(0);
  await context.close();
});

// Western letters
// Given the default font,
// When I place `Zoë Müller` and `100 €`,
// Then both are placed with no alert and the generated PDF holds them,
//   as today.
//
// Clauses:
// - Given: style font helv, the popover font left on its default.
// - both placed: the box closes each time, two entries.
// - with no alert: no dialog at all, through generation.
// - the PDF holds them: page 1's text contains both, whole.
// Cheapest wrong change: refusing every non-ASCII character; refused,
//   an alert and one entry fewer.
// Guard: passes today and must keep passing.
test('Zoë Müller and 100 € place in Helvetica with no alert and reach the PDF', async ({ page }) => {
  const dialogs = collectDialogs(page);
  await page.goto('/');
  await page.setInputFiles('#file-input', pdfPath);
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.locator('#style-font')).toHaveValue('helv');

  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', 'Zoë Müller');
  await page.click('#popover-place');
  await expect(page.locator('#popover')).toBeHidden();
  await page.click('#overlay', { position: { x: 150, y: 400 } });
  await page.fill('#popover-text', '100 €');
  await page.click('#popover-place');
  await expect(page.locator('#popover')).toBeHidden();
  await expect(page.locator('.entry')).toHaveCount(2);

  await page.click('#generate');
  await expect(page.locator('#done')).toBeVisible();
  const [pdf] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#done-pdf'),
  ]);
  await pdf.saveAs(`${ARTIFACTS}unwritable-western.pdf`);
  const text = await extractPageText(readFileSync(`${ARTIFACTS}unwritable-western.pdf`), 1);
  expect(text).toContain('Zoë Müller');
  expect(text).toContain('100 €');
  expect(dialogs).toEqual([]);
});

// In French
// Given the interface in French (the suite's default locale, fr-FR),
// When I place `Łukasz`,
// Then the alert reads the French sentence whole.
//
// Clauses:
// - Given, French: the Place button reads "Placer".
// - the alert: exactly one dialog, equal to the French sentence, its
//   guillemets, its spaces before the colons and its French menu
//   labels included.
// Cheapest wrong change: the string added in English only; the French
//   page then shows the English sentence and fails here.
test('placing Łukasz in French alerts with the French sentence', async ({ page }) => {
  const dialogs = collectDialogs(page);
  await page.goto('/');
  await page.setInputFiles('#file-input', pdfPath);
  await expect(page.locator('#editor')).toBeVisible();
  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await expect(page.locator('#popover-place')).toHaveText('Placer');
  await page.fill('#popover-text', 'Łukasz');
  await page.click('#popover-place');

  await expect.poll(() => dialogs.length).toBe(1);
  expect(dialogs[0]).toBe('« Łukasz » : « Ł » ne peut pas être écrit en Helvetica. Choisissez une autre police pour ce texte : dans le menu des polices, « + Google Fonts… » ou « + Fichier de police… » en ajoute une qui le contient.');
});
