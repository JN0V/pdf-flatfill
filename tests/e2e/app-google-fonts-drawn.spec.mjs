// What a Google Font draws on the PDF page, not only the text read back:
// every letter typed is there, in the weight the editor shows. The page is
// rendered by pdf.js (a real viewer, with the font embedded in the PDF) and
// set beside the same text drawn by the browser with the font the editor
// uses: the ink and the width of both must match. A letter missing from the
// page, or a hairline weight where the editor shows the regular one, takes
// ink away; read-back text sees neither.
import { test, expect } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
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

let pdfPath;
test.beforeAll(async () => {
  ({ pdfPath } = await makeFixtures());
});

async function openForm(page, family) {
  const alerts = [];
  page.on('dialog', async (d) => {
    if (d.type() === 'prompt') { await d.accept(family); return; }
    alerts.push(d.message());
    await d.dismiss();
  });
  await serveApp(page);
  await page.goto('/');
  await page.setInputFiles('#file-input', pdfPath);
  await expect(page.locator('#editor')).toBeVisible();
  return alerts;
}

const SIZE = 40; // points; rendered at scale 1, so pixels too

// The ink of `text` on page 1 of `pdf` as pdf.js draws it, and of the same
// text drawn by the browser in `family` (the editor's own face) at the
// same size and colour: coverage summed over the red channel, and the
// width from the first inked column to the last.
async function measure(page, pdf, text, family) {
  return page.evaluate(async ({ b64, text, family, size }) => {
    const pdfjs = await import('https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';
    const ink = (ctx, w, h) => {
      const { data } = ctx.getImageData(0, 0, w, h);
      let sum = 0, left = w, right = -1;
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const cover = (255 - data[4 * (y * w + x)]) / (255 - 13);
          if (cover > 0.02) {
            sum += Math.min(1, cover);
            left = Math.min(left, x);
            right = Math.max(right, x);
          }
        }
      }
      return { ink: sum, width: right < 0 ? 0 : right - left + 1 };
    };
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const doc = await pdfjs.getDocument({ data: bytes }).promise;
    const pdfPage = await doc.getPage(1);
    const viewport = pdfPage.getViewport({ scale: 1 });
    const drawn = document.createElement('canvas');
    drawn.width = Math.ceil(viewport.width);
    drawn.height = Math.ceil(viewport.height);
    const drawnCtx = drawn.getContext('2d', { willReadFrequently: true });
    await pdfPage.render({ canvasContext: drawnCtx, viewport }).promise;

    await document.fonts.load(`${size}px "${family}"`, text);
    const shown = document.createElement('canvas');
    shown.width = 4 * size * text.length;
    shown.height = 3 * size;
    const shownCtx = shown.getContext('2d', { willReadFrequently: true });
    shownCtx.fillStyle = '#fff';
    shownCtx.fillRect(0, 0, shown.width, shown.height);
    shownCtx.font = `${size}px "${family}"`;
    shownCtx.fillStyle = 'rgb(13, 38, 179)'; // the default ink
    shownCtx.fillText(text, size, 2 * size);
    return {
      pdf: ink(drawnCtx, drawn.width, drawn.height),
      editor: ink(shownCtx, shown.width, shown.height),
    };
  }, { b64: pdf.toString('base64'), text, family, size: SIZE });
}

// Caveat is the family the app suggests; Montserrat and Noto Sans JP are
// variable fonts whose file defaults to their thinnest weight; Noto Sans
// JP draws Japanese and Latin from one file.
for (const [family, text] of [
  ['Caveat', 'Zoë Müller 100 €'],
  ['Montserrat', 'Zoë Müller 100 €'],
  ['Noto Sans JP', '山田太郎 Yamada Taro 100 €'],
]) {
  test(`${family}: every letter is drawn on the PDF page, in the editor's weight`, async ({ page }) => {
    test.setTimeout(120_000);
    const alerts = await openForm(page, family);
    await page.selectOption('#style-font', '+google');
    await expect(page.locator('#style-font')).toHaveValue(family, { timeout: 60_000 });
    await page.click('#overlay', { position: { x: 60, y: 200 } });
    await expect(page.locator('#popover')).toBeVisible();
    await page.fill('#popover-text', text);
    await page.fill('#popover-size', String(SIZE));
    await page.click('#popover-place');
    await expect(page.locator('.placed')).toHaveCount(1);
    await page.click('#generate');
    await expect(page.locator('#done')).toBeVisible({ timeout: 30_000 });
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#done-pdf')]);
    const file = `${ARTIFACTS}google-drawn-${family.replace(/\W/g, '')}.pdf`;
    await download.saveAs(file);
    const pdf = readFileSync(file);
    expect(await extractPageText(pdf, 1)).toContain(text);
    const { pdf: drawn, editor } = await measure(page, pdf, text, family);
    expect(editor.ink, 'the browser drew the text').toBeGreaterThan(100);
    // A letter missing, or a thinner weight, takes a third of the ink or
    // more; hinting and kerning stay well within these bounds.
    expect(drawn.ink / editor.ink, `ink ${JSON.stringify({ drawn, editor })}`).toBeGreaterThan(0.85);
    expect(drawn.ink / editor.ink, `ink ${JSON.stringify({ drawn, editor })}`).toBeLessThan(1.18);
    expect(drawn.width / editor.width, `width ${JSON.stringify({ drawn, editor })}`).toBeGreaterThan(0.93);
    expect(drawn.width / editor.width, `width ${JSON.stringify({ drawn, editor })}`).toBeLessThan(1.07);
    expect(alerts).toEqual([]);
  });
}

// When the google/fonts repository cannot give the whole font, the
// Fontsource Latin part still comes, and the person is told so then;
// a letter beyond it is refused by name.
test('a Google Font that came only in its Latin part is said so', async ({ page }) => {
  await page.route((url) => url.href.startsWith('https://cdn.jsdelivr.net/gh/google/fonts'),
    (route) => route.fulfill({ status: 404, body: '' }));
  const alerts = await openForm(page, 'Roboto');
  await page.selectOption('#style-font', '+google');
  await expect(page.locator('#style-font')).toHaveValue('Roboto');
  await expect.poll(() => alerts).toEqual([expect.stringMatching(/latine[\s\S]*Roboto/)]);
  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', 'Łukasz');
  await page.click('#popover-place');
  await expect.poll(() => alerts.length).toBe(2);
  expect(alerts[1]).toMatch(/Ł[\s\S]*Roboto/);
});
