// The rest of #57, beside the acceptance tests of
// app-google-fonts-scripts.spec.mjs: the Google Font is fetched whole and
// travels as one WOFF file the editor shows; a font file that truly lacks
// Ł (Caveat's latin part) is refused when the text is placed, and again
// on generating for a text left to it by a change of the default font.
import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { makeFixtures, extractPageText, ARTIFACTS } from './fixtures.mjs';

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

// Caveat's latin part from Fontsource: no Ł in its character map.
async function fetchLatinOnlyFont() {
  const path = `${ARTIFACTS}caveat.woff`;
  try {
    if (!existsSync(path)) {
      mkdirSync(ARTIFACTS, { recursive: true });
      const res = await fetch('https://cdn.jsdelivr.net/npm/@fontsource/caveat/files/caveat-latin-400-normal.woff');
      if (!res.ok) throw new Error(String(res.status));
      writeFileSync(path, Buffer.from(await res.arrayBuffer()));
    }
    return path;
  } catch {
    return null;
  }
}

let pdfPath;
let caveatPath;

test.beforeAll(async () => {
  ({ pdfPath } = await makeFixtures());
  caveatPath = await fetchLatinOnlyFont();
});

async function openForm(page, family = null) {
  const alerts = [];
  page.on('dialog', async (d) => {
    if (d.type() === 'prompt') { await d.accept(family ?? ''); return; }
    alerts.push(d.message());
    await d.dismiss();
  });
  await serveApp(page);
  await page.goto('/');
  await page.setInputFiles('#file-input', pdfPath);
  await expect(page.locator('#editor')).toBeVisible();
  return alerts;
}

async function placeText(page, x, y, text) {
  await page.click('#overlay', { position: { x, y } });
  await expect(page.locator('#popover')).toBeVisible();
  await page.fill('#popover-text', text);
  await page.click('#popover-place');
}

async function addCaveatFile(page) {
  const chooser = page.waitForEvent('filechooser');
  await page.selectOption('#style-font', '+file');
  await (await chooser).setFiles(caveatPath);
  await expect(page.locator('#style-font')).toHaveValue('caveat');
}

test('the whole Google Font is shown in the editor and travels as one WOFF', async ({ page }) => {
  const alerts = await openForm(page, 'Roboto');
  await page.selectOption('#style-font', '+google');
  await expect(page.locator('#style-font')).toHaveValue('Roboto');
  // The editor draws with the very file: the browser loaded it.
  expect(await page.evaluate(() => [...document.fonts]
    .some((f) => f.family.replace(/"/g, '') === 'Roboto' && f.status === 'loaded'))).toBe(true);
  await placeText(page, 150, 250, 'Привет Łukasz');
  await page.click('#generate');
  await expect(page.locator('#done')).toBeVisible();
  await expect(page.locator('#done-fonts .download-name')).toHaveText('roboto.woff');
  const head = await page.evaluate(async () => {
    const bytes = new Uint8Array(await (await fetch(document.querySelector('#done-fonts a').href)).arrayBuffer());
    return String.fromCharCode(...bytes.slice(0, 4));
  });
  expect(head).toBe('wOFF');
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.click('#done-pdf')]);
  await pdf.saveAs(`${ARTIFACTS}google-whole.pdf`);
  expect(await extractPageText(readFileSync(`${ARTIFACTS}google-whole.pdf`), 1)).toContain('Привет Łukasz');
  expect(alerts).toEqual([]);
});

test('a font file lacking Ł is refused when the text is placed', async ({ page }) => {
  expect(caveatPath, 'Fontsource unreachable: the font file could not be fetched').toBeTruthy();
  const alerts = await openForm(page);
  await addCaveatFile(page);
  await placeText(page, 150, 250, 'Łukasz');
  await expect.poll(() => alerts).toEqual([expect.stringMatching(/Ł[\s\S]*caveat/)]);
  await expect(page.locator('#popover')).toBeVisible();
  await expect(page.locator('#popover-text')).toHaveValue('Łukasz');
  await expect(page.locator('.placed')).toHaveCount(0);
});

test('a text left to a font file lacking Ł is refused on generating', async ({ page }) => {
  expect(caveatPath, 'Fontsource unreachable: the font file could not be fetched').toBeTruthy();
  const alerts = await openForm(page, 'Roboto');
  await page.selectOption('#style-font', '+google');
  await expect(page.locator('#style-font')).toHaveValue('Roboto');
  await placeText(page, 150, 250, 'Łukasz');
  await expect(page.locator('.placed')).toHaveCount(1);
  // The default font changes under the placed text.
  await addCaveatFile(page);
  await page.click('#generate');
  await expect.poll(() => alerts).toEqual([expect.stringMatching(/Ł[\s\S]*caveat/)]);
  await expect(page.locator('#done')).toBeHidden();
  await expect(page.locator('.placed')).toHaveText('Łukasz');
});
