// Leaving the page with work not saved: the browser asks first. Nothing
// is kept between visits, so a reload, a closed tab or "back" would
// otherwise throw away every placed answer without a word.
import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { makeFixtures } from './fixtures.mjs';

// The app's own static files, served from the repository to the page
// at the suite's base URL, as the other app specs do: the tests never
// hang on the shared HTTP server, and the page runs the very files the
// server would give, on the first load and on each reload.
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

// Opens the form and places one text, DUPONT, at p1 100,166.7. The clicks
// are the user activation Chromium needs before it may ask at all.
async function openWithOneText(page) {
  await page.goto('/');
  await page.setInputFiles('#file-input', pdfPath);
  await expect(page.locator('#editor')).toBeVisible();
  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', 'DUPONT');
  await page.click('#popover-place');
  await expect(page.locator('.entry')).toHaveCount(1);
  await expect(page.locator('.placed')).toHaveText('DUPONT');
}

// Reloads and returns the type of each dialog shown on the way. Each is
// dismissed (stay) or accepted (leave). A dismissed beforeunload
// cancels the navigation, so the reload's own outcome does not matter.
async function reloadAnswering(page, answer) {
  const dialogs = [];
  const handler = async (d) => {
    dialogs.push(d.type());
    if (answer === 'stay') await d.dismiss(); else await d.accept();
  };
  page.on('dialog', handler);
  await page.reload({ timeout: 5_000 }).catch(() => {});
  page.off('dialog', handler);
  return dialogs;
}

test.describe('asked before leaving with unsaved work', () => {
  // Asked before a reload.
  // Given a form open with one text placed and nothing downloaded,
  // When I reload the page,
  // Then the browser asks whether to leave; staying keeps the form and the text.
  // Clauses:
  //  - one text placed: openWithOneText checks the one entry.
  //  - nothing downloaded: no export and no dialog download in the setup.
  //  - the browser asks: exactly one dialog, of type beforeunload.
  //  - staying keeps the form: #editor still visible after dismissing.
  //  - and the text: the DUPONT entry is still there, still placed.
  // Cheapest cheat: a window.confirm on reload would be type 'confirm', so it fails.
  test('a reload with a text placed asks, and staying keeps the form', async ({ page }) => {
    await openWithOneText(page);
    const dialogs = await reloadAnswering(page, 'stay');
    expect(dialogs).toEqual(['beforeunload']);
    await expect(page.locator('#editor')).toBeVisible();
    await expect(page.locator('.entry')).toHaveCount(1);
    await expect(page.locator('.placed')).toHaveText('DUPONT');
  });

  // Asked before closing.
  // Given a form open with one text placed and nothing downloaded,
  // When I close the tab,
  // Then the browser asks the same question.
  // Clauses:
  //  - the same question: one dialog, of type beforeunload.
  //  - asked, so the tab stays when dismissed: the page is not closed and
  //    the form still shows.
  // Cheapest cheat: listening to reload alone (keydown F5) would not fire on close.
  test('closing the tab with a text placed asks the same question', async ({ page }) => {
    await openWithOneText(page);
    const dialogs = [];
    page.on('dialog', async (d) => { dialogs.push(d.type()); await d.dismiss(); });
    await page.close({ runBeforeUnload: true });
    await expect.poll(() => dialogs).toEqual(['beforeunload']);
    expect(page.isClosed()).toBe(false);
    await expect(page.locator('#editor')).toBeVisible();
    await expect(page.locator('.placed')).toHaveText('DUPONT');
  });

  // Asked again after a change.
  // Given the .toml exported,
  // When I move the text and then reload,
  // Then the browser asks again.
  // Clauses:
  //  - the .toml exported: the download of #export-toml is awaited.
  //  - the text moved: its coordinates read p1 · 120,176.7 after the drag.
  //  - asked again: one beforeunload dialog on the reload.
  // Cheapest cheat: "saved forever once exported" passes no reload here.
  test('moving the text after the export asks again', async ({ page }) => {
    await openWithOneText(page);
    await Promise.all([page.waitForEvent('download'), page.click('#export-toml')]);

    const placed = page.locator('.placed', { hasText: 'DUPONT' });
    const box = await placed.boundingBox();
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    await page.mouse.move(cx, cy);
    await page.mouse.down();
    await page.mouse.move(cx + 30, cy + 15, { steps: 4 });
    await page.mouse.up();
    await expect(page.locator('.entry-coords')).toHaveText('p1 · 120,176.7');

    const dialogs = await reloadAnswering(page, 'stay');
    expect(dialogs).toEqual(['beforeunload']);
    await expect(page.locator('#editor')).toBeVisible();
  });
});

test.describe('not asked with nothing to lose', () => {
  // Not asked once saved.
  // Given a text placed,
  // When I press "Export .toml" and then reload,
  // Then the page reloads with no question.
  // Clauses:
  //  - a text placed: openWithOneText.
  //  - Export .toml pressed: its download is awaited.
  //  - no question: no dialog at all during the reload.
  //  - the page reloads: the home screen is back, #editor hidden.
  // Cheapest cheat: asking always would fail on the dialog list.
  test('after "Export .toml" a reload asks nothing', async ({ page }) => {
    await openWithOneText(page);
    await Promise.all([page.waitForEvent('download'), page.click('#export-toml')]);
    const dialogs = await reloadAnswering(page, 'leave');
    expect(dialogs).toEqual([]);
    await expect(page.locator('#editor')).toBeHidden();
  });

  // Not asked after the PDF is taken.
  // Given a text placed and the PDF generated,
  // When I click the filled PDF's download in the dialog and then reload,
  // Then the page reloads with no question.
  // Clauses:
  //  - the PDF generated: the #done dialog shows.
  //  - the filled PDF's download clicked: the #done-pdf download is awaited.
  //  - no question: no dialog during the reload.
  //  - the page reloads: #editor hidden.
  // Cheapest cheat: counting only the .toml export as a save would ask here.
  test('after the filled PDF is downloaded a reload asks nothing', async ({ page }) => {
    await openWithOneText(page);
    await page.click('#generate');
    await expect(page.locator('#done')).toBeVisible();
    await Promise.all([page.waitForEvent('download'), page.click('#done-pdf')]);
    const dialogs = await reloadAnswering(page, 'leave');
    expect(dialogs).toEqual([]);
    await expect(page.locator('#editor')).toBeHidden();
  });

  // Not asked with nothing to lose, on the home screen.
  // Given the home screen (with a click on it, so Chromium could ask),
  // When I reload,
  // Then the page reloads with no question.
  // Clauses: no dialog; the home screen shows, #editor hidden.
  test('the home screen reloads with no question', async ({ page }) => {
    await page.goto('/');
    await page.click('h1');
    const dialogs = await reloadAnswering(page, 'leave');
    expect(dialogs).toEqual([]);
    await expect(page.locator('#dropzone')).toBeVisible();
    await expect(page.locator('#editor')).toBeHidden();
  });

  // Not asked with nothing to lose, on a form with no entry.
  // Given a form open with no entry (the zoom clicked, so Chromium could ask),
  // When I reload,
  // Then the page reloads with no question.
  // Clauses: no entry (count 0); no dialog; #editor hidden after the reload.
  // Cheapest cheat: asking whenever a form is open would fail on the dialog list.
  test('a form open with no entry reloads with no question', async ({ page }) => {
    await page.goto('/');
    await page.setInputFiles('#file-input', pdfPath);
    await expect(page.locator('#editor')).toBeVisible();
    await page.click('#zoom-in');
    await expect(page.locator('.entry')).toHaveCount(0);
    const dialogs = await reloadAnswering(page, 'leave');
    expect(dialogs).toEqual([]);
    await expect(page.locator('#editor')).toBeHidden();
  });
});
