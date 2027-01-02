// A filled PDF dropped on the open editor asks only when entries would be
// lost: once they are downloaded, it opens with no question; a change
// placed after that download brings the question back (the issue's example).
import { test, expect } from '@playwright/test';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { makeFixtures, makeShownPageFixture } from './fixtures.mjs';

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

let pdfPath, otherPath, filledPath;

test.beforeAll(async ({ browser }) => {
  ({ pdfPath } = await makeFixtures());
  otherPath = await makeShownPageFixture('autre-formulaire');
  filledPath = join(mkdtempSync(join(tmpdir(), 'app-drop-saved-')), 'ancien-rempli.pdf');
  const context = await browser.newContext();
  await serveApp(context);
  const page = await context.newPage();
  await page.goto('/');
  await page.setInputFiles('#file-input', pdfPath);
  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', 'ANCIEN');
  await page.click('#popover-place');
  await page.click('#generate');
  await expect(page.locator('#embed-desc')).toBeChecked();
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.click('#done-pdf')]);
  await pdf.saveAs(filledPath);
  await context.close();
});

test.beforeEach(async ({ page }) => { await serveApp(page); });

async function place(page, y, text) {
  await page.click('#overlay', { position: { x: 150, y } });
  await page.fill('#popover-text', text);
  await page.click('#popover-place');
}

async function dropOnEditor(page, path) {
  const b64 = readFileSync(path).toString('base64');
  const dataTransfer = await page.evaluateHandle(({ name, b64 }) => {
    const dt = new DataTransfer();
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    dt.items.add(new File([bytes], name, { type: 'application/pdf' }));
    return dt;
  }, { name: path.split('/').pop(), b64 });
  await page.dispatchEvent('#editor', 'drop', { dataTransfer });
}

async function openAndDownloadOne(page) {
  await page.goto('/');
  await page.setInputFiles('#file-input', otherPath);
  await expect(page.locator('#editor')).toBeVisible();
  await place(page, 250, 'DOE');
  await expect(page.locator('.entry')).toHaveCount(1);
  await Promise.all([page.waitForEvent('download'), page.click('#export-toml')]);
}

test('a filled PDF dropped over entries all downloaded opens with no question', async ({ page }) => {
  await openAndDownloadOne(page);
  const dialogs = [];
  page.on('dialog', (d) => { dialogs.push(d.type()); d.dismiss(); });
  await dropOnEditor(page, filledPath);
  await expect(page.locator('#file-name')).toHaveText('formulaire.pdf');
  await expect(page.locator('.placed')).toHaveText('ANCIEN');
  await page.waitForTimeout(500);
  expect(dialogs).toEqual([]);
});

test('entries placed after the last download are asked for, and Cancel keeps them all', async ({ page }) => {
  await openAndDownloadOne(page);
  await place(page, 320, 'JANE');
  await expect(page.locator('.entry')).toHaveCount(2);
  const dialogs = [];
  page.on('dialog', (d) => { dialogs.push(d.type()); d.dismiss(); });
  await dropOnEditor(page, filledPath);
  await expect.poll(() => dialogs.length, { timeout: 10_000 }).toBe(1);
  await page.waitForTimeout(500);
  expect(dialogs).toEqual(['confirm']);
  await expect(page.locator('#file-name')).toHaveText('autre-formulaire.pdf');
  await expect(page.locator('.placed')).toHaveText(['DOE', 'JANE']);
});
