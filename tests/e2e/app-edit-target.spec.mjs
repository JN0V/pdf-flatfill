// The edit box saves into the entry it was opened on, and no other —
// even when the list of entries changes while it is open (a check
// placed on the page, a row deleted from the side panel). Either the
// box closes when something else is done, or it stays open and still
// saves into its own entry: every test here accepts both.
import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { makeFixtures, ARTIFACTS } from './fixtures.mjs';

// The app's own static files, served from the repository to the page
// at the suite's base URL, as the other app specs do: the tests never
// hang on the shared HTTP server.
const WEB = new URL('../../web/', import.meta.url).pathname;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};
async function serveApp(target) {
  await target.route((url) => url.host === '127.0.0.1:8124', (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = join(WEB, path === '/' ? 'index.html' : decodeURIComponent(path.slice(1)));
    if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({
      status: 200,
      contentType: TYPES[extname(file)] ?? 'application/octet-stream',
      body: readFileSync(file),
    });
  });
}

let pdfPath;

test.beforeAll(async () => {
  ({ pdfPath } = await makeFixtures());
});

test.beforeEach(async ({ page }) => {
  await serveApp(page);
});

// Opens the blank form and places each text with the Text tool, at the
// given overlay pixels (fit to width: 150 %, so pt = px / 1.5).
async function openWithTexts(page, texts) {
  await page.goto('/');
  await page.setInputFiles('#file-input', pdfPath);
  await expect(page.locator('#editor')).toBeVisible();
  for (const [text, x, y] of texts) {
    await page.click('#overlay', { position: { x, y } });
    await page.fill('#popover-text', text);
    await page.click('#popover-place');
    await expect(page.locator('#popover')).toBeHidden();
  }
  await expect(page.locator('.entry')).toHaveCount(texts.length);
}

// The [[text]] entries of the exported .toml, as page, x, y, text,
// sorted by text so the paint order does not matter.
async function exportedTexts(page, name) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#export-toml'),
  ]);
  await download.saveAs(`${ARTIFACTS}${name}.toml`);
  const form = parseToml(readFileSync(`${ARTIFACTS}${name}.toml`, 'utf8'));
  return (form.text ?? [])
    .map(({ page: p, x, y, text }) => ({ page: p, x, y, text }))
    .sort((a, b) => a.text.localeCompare(b.text));
}

// Presses Save if the box is still open. If the gesture before closed
// the box, there is nothing to save, and that outcome is allowed too.
async function saveIfOpen(page) {
  if (await page.locator('#popover').isVisible()) await page.click('#popover-place');
  await expect(page.locator('#popover')).toBeHidden();
}

// Tick while editing.
// Given DUPONT (p1 100,166.7) and Marie (p1 300,166.7) placed and the
//   Check tool chosen,
// When I double-click Marie, click inside the "Mr" square (a blank spot
//   of the page, p1 100,466.7, away from the box) and press Save,
// Then the side panel still lists DUPONT and Marie, each at its place.
// Clauses:
//  - DUPONT and Marie placed: openWithTexts checks two entries.
//  - the Check tool chosen: the check click adds a third entry (count 3).
//  - double-click Marie: the box opens on Marie's text.
//  - Save pressed: saveIfOpen, and the box is closed after it either way.
//  - DUPONT still listed: exactly one DUPONT row, at p1 · 100,166.7.
//  - Marie still listed: exactly one Marie row, at p1 · 300,166.7.
//  - each at its place, in the file too: the exported texts are exactly
//    DUPONT at 100,166.7 and Marie at 300,166.7.
// Cheapest cheat: saving into the index the box was opened on turns
// DUPONT into a second Marie, so the DUPONT row count fails.
test('a check placed while a text is edited leaves the other texts alone', async ({ page }) => {
  await openWithTexts(page, [['DUPONT', 150, 250], ['Marie', 450, 250]]);
  await page.click('.tool[data-tool="check"]');
  await page.locator('.placed', { hasText: 'Marie' }).dblclick();
  await expect(page.locator('#popover-text')).toHaveValue('Marie');
  await page.click('#overlay', { position: { x: 150, y: 700 } });
  await expect(page.locator('.entry')).toHaveCount(3);
  await saveIfOpen(page);

  const dupont = page.locator('.entry', { hasText: 'DUPONT' });
  const marie = page.locator('.entry', { hasText: 'Marie' });
  await expect(dupont).toHaveCount(1);
  await expect(marie).toHaveCount(1);
  await expect(dupont.locator('.entry-coords')).toHaveText('p1 · 100,166.7');
  await expect(marie.locator('.entry-coords')).toHaveText('p1 · 300,166.7');
  expect(await exportedTexts(page, 'edit-target-tick')).toEqual([
    { page: 1, x: 100, y: 166.7, text: 'DUPONT' },
    { page: 1, x: 300, y: 166.7, text: 'Marie' },
  ]);
});

// Edit kept.
// Given the same (DUPONT and Marie placed, the Check tool chosen),
// When I double-click Marie, click inside the "Mr" square, change Marie
//   to Maria in the box and press Save,
// Then the first name reads Maria and the last name DUPONT.
// If the click closes the box (an allowed outcome), the box is opened
// again on Marie by a double-click before the change, as a person would.
// Clauses:
//  - the check placed while editing: three entries.
//  - the change typed into Marie's box: its field read Marie first.
//  - the first name reads Maria: one Maria row, at Marie's place
//    p1 · 300,166.7, and no Marie row left.
//  - the last name reads DUPONT: one DUPONT row at p1 · 100,166.7.
//  - in the file: exactly DUPONT at 100,166.7 and Maria at 300,166.7.
// Cheapest cheat: writing the edit into the shifted index turns DUPONT
// into Maria and keeps Marie, so the DUPONT row count fails.
test('an edit saved after a check is placed lands on the entry edited', async ({ page }) => {
  await openWithTexts(page, [['DUPONT', 150, 250], ['Marie', 450, 250]]);
  await page.click('.tool[data-tool="check"]');
  await page.locator('.placed', { hasText: 'Marie' }).dblclick();
  await expect(page.locator('#popover-text')).toHaveValue('Marie');
  await page.click('#overlay', { position: { x: 150, y: 700 } });
  await expect(page.locator('.entry')).toHaveCount(3);
  if (!(await page.locator('#popover').isVisible())) {
    await page.locator('.placed', { hasText: 'Marie' }).dblclick();
  }
  await expect(page.locator('#popover-text')).toHaveValue('Marie');
  await page.fill('#popover-text', 'Maria');
  await page.click('#popover-place');
  await expect(page.locator('#popover')).toBeHidden();

  const dupont = page.locator('.entry', { hasText: 'DUPONT' });
  const maria = page.locator('.entry', { hasText: 'Maria' });
  await expect(dupont).toHaveCount(1);
  await expect(maria).toHaveCount(1);
  await expect(page.locator('.entry', { hasText: 'Marie' })).toHaveCount(0);
  await expect(dupont.locator('.entry-coords')).toHaveText('p1 · 100,166.7');
  await expect(maria.locator('.entry-coords')).toHaveText('p1 · 300,166.7');
  expect(await exportedTexts(page, 'edit-target-kept')).toEqual([
    { page: 1, x: 100, y: 166.7, text: 'DUPONT' },
    { page: 1, x: 300, y: 166.7, text: 'Maria' },
  ]);
});

// Row deleted while editing.
// Given DUPONT (p1 100,166.7), Marie (p1 300,166.7) and Paris
//   (p1 100,266.7) placed,
// When I double-click Marie, delete the DUPONT row with its × and press Save,
// Then Marie and Paris are still listed, each at its place.
// Clauses:
//  - three texts placed: openWithTexts checks three entries.
//  - the box opened on Marie: its field reads Marie.
//  - the DUPONT row deleted: two entries, no DUPONT row.
//  - Marie still listed at its place: one Marie row, p1 · 300,166.7.
//  - Paris still listed at its place: one Paris row, p1 · 100,266.7.
//  - in the file: exactly Marie at 300,166.7 and Paris at 100,266.7.
// Cheapest cheat: saving into the old index writes Marie over Paris,
// so the Paris row count fails.
test('a row deleted while a text is edited leaves the other texts alone', async ({ page }) => {
  await openWithTexts(page, [['DUPONT', 150, 250], ['Marie', 450, 250], ['Paris', 150, 400]]);
  await page.locator('.placed', { hasText: 'Marie' }).dblclick();
  await expect(page.locator('#popover-text')).toHaveValue('Marie');
  const dupontRow = page.locator('.entry', { hasText: 'DUPONT' });
  await dupontRow.hover();
  await dupontRow.locator('.entry-delete').click();
  await expect(page.locator('.entry')).toHaveCount(2);
  await expect(page.locator('.entry', { hasText: 'DUPONT' })).toHaveCount(0);
  await saveIfOpen(page);

  const marie = page.locator('.entry', { hasText: 'Marie' });
  const paris = page.locator('.entry', { hasText: 'Paris' });
  await expect(paris).toHaveCount(1);
  await expect(marie).toHaveCount(1);
  await expect(marie.locator('.entry-coords')).toHaveText('p1 · 300,166.7');
  await expect(paris.locator('.entry-coords')).toHaveText('p1 · 100,266.7');
  expect(await exportedTexts(page, 'edit-target-deleted')).toEqual([
    { page: 1, x: 300, y: 166.7, text: 'Marie' },
    { page: 1, x: 100, y: 266.7, text: 'Paris' },
  ]);
});

// Plain edit, kept as today.
// Given one text placed (DUPONT at p1 100,166.7),
// When I double-click it, change it to DURAND and press Save,
// Then it is changed.
// Clauses:
//  - one text placed: one entry.
//  - the box opened on it: its field reads DUPONT.
//  - it is changed: one entry, reading DURAND, at p1 · 100,166.7, no
//    DUPONT left; the file holds DURAND alone at 100,166.7.
// Cheapest cheat: a fix that refuses every Save would leave DUPONT.
test('a plain edit of a lone text still saves', async ({ page }) => {
  await openWithTexts(page, [['DUPONT', 150, 250]]);
  await page.locator('.placed', { hasText: 'DUPONT' }).dblclick();
  await expect(page.locator('#popover-text')).toHaveValue('DUPONT');
  await page.fill('#popover-text', 'DURAND');
  await page.click('#popover-place');
  await expect(page.locator('#popover')).toBeHidden();

  await expect(page.locator('.entry')).toHaveCount(1);
  await expect(page.locator('.entry-text')).toHaveText('DURAND');
  await expect(page.locator('.entry-coords')).toHaveText('p1 · 100,166.7');
  await expect(page.locator('.placed')).toHaveText('DURAND');
  expect(await exportedTexts(page, 'edit-target-plain')).toEqual([
    { page: 1, x: 100, y: 166.7, text: 'DURAND' },
  ]);
});
