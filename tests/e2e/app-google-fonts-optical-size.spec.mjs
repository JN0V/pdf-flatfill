// A family's METADATA.pb may name the optical size Google Fonts serves for
// it, when it is not the registry's 14: Newsreader's says 16
// (`registry_default_overrides`). The app draws that size, in the editor
// and the PDF, so the width matches Google's regular face of that name;
// and it is the metadata that sets it: the same file, its metadata naming
// the smallest size (6) instead, comes out in another width.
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

const SIZE = 40; // points; rendered at scale 1, so pixels too

// The family is added by name through "+ Google Fonts…". Then `text` is
// placed at SIZE and the PDF generated. Returns the PDF's bytes and the
// alerts shown.
async function placeAndGenerate(page, family, text) {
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
  const file = `${ARTIFACTS}google-width-${family.replace(/\W/g, '')}.pdf`;
  await download.saveAs(file);
  return { pdf: readFileSync(file), alerts };
}

// Measures the ink (coverage summed over the red channel) and the width
// (first inked column to last) of `text` in three places:
// - page 1 of `pdf`, as pdf.js draws it;
// - the browser's drawing of it in `family`, the editor's own face;
// - when `refUrl` is given, the face at that URL, drawn the same way.
async function measure(page, pdf, text, family, refUrl) {
  return page.evaluate(async ({ b64, text, family, size, refUrl }) => {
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

    const draw = async (face) => {
      await document.fonts.load(`${size}px "${face}"`, text);
      const shown = document.createElement('canvas');
      shown.width = 4 * size * text.length;
      shown.height = 3 * size;
      const ctx = shown.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, shown.width, shown.height);
      ctx.font = `${size}px "${face}"`;
      ctx.fillStyle = 'rgb(13, 38, 179)'; // the default ink
      ctx.fillText(text, size, 2 * size);
      return ink(ctx, shown.width, shown.height);
    };
    let reference = null;
    if (refUrl) {
      const res = await fetch(refUrl);
      if (!res.ok) throw new Error(`reference face ${refUrl}: ${res.status}`);
      const face = new FontFace('Reference Face', await res.arrayBuffer());
      await face.load();
      document.fonts.add(face);
      reference = await draw('Reference Face');
    }
    return {
      pdf: ink(drawnCtx, drawn.width, drawn.height),
      editor: await draw(family),
      reference,
    };
  }, { b64: pdf.toString('base64'), text, family, size: SIZE, refUrl });
}

const fontsource = (slug) => `https://cdn.jsdelivr.net/npm/@fontsource/${slug}/files/${slug}-latin-400-normal.woff`;


// Newsreader's METADATA.pb, its override set to `opsz` when given.
async function rewriteMetadata(page, opsz) {
  await page.route('https://cdn.jsdelivr.net/gh/google/fonts@main/ofl/newsreader/METADATA.pb', async (route) => {
    const res = await route.fetch();
    let text = await res.text();
    if (!/registry_default_overrides\s*\{[^}]*"opsz"/.test(text)) throw new Error('Newsreader names no opsz override');
    if (opsz != null) {
      text = text.replace(/(registry_default_overrides\s*\{[^}]*"opsz"[^}]*value:\s*)[\d.]+/, `$1${opsz}`);
    }
    await route.fulfill({ response: res, body: text });
  });
}

test('Newsreader: the optical size its metadata names is drawn, as Google serves it', async ({ page }) => {
  test.setTimeout(120_000);
  const text = 'Hamburg 100';
  await rewriteMetadata(page, null);
  const { pdf, alerts } = await placeAndGenerate(page, 'Newsreader', text);
  const m = await measure(page, pdf, text, 'Newsreader', fontsource('newsreader'));
  const said = JSON.stringify(m);
  expect(m.editor.width / m.reference.width, `editor width ${said}`).toBeGreaterThan(0.97);
  expect(m.editor.width / m.reference.width, `editor width ${said}`).toBeLessThan(1.03);
  expect(m.pdf.width / m.reference.width, `PDF width ${said}`).toBeGreaterThan(0.97);
  expect(m.pdf.width / m.reference.width, `PDF width ${said}`).toBeLessThan(1.03);
  expect(alerts).toEqual([]);
});

test('Newsreader: another optical size in its metadata gives another width', async ({ page }) => {
  test.setTimeout(120_000);
  const text = 'Hamburg 100';
  await rewriteMetadata(page, 6);
  const { pdf, alerts } = await placeAndGenerate(page, 'Newsreader', text);
  const m = await measure(page, pdf, text, 'Newsreader', fontsource('newsreader'));
  const said = JSON.stringify(m);
  expect(Math.abs(m.editor.width / m.reference.width - 1), `editor width ${said}`).toBeGreaterThan(0.05);
  expect(Math.abs(m.pdf.width / m.reference.width - 1), `PDF width ${said}`).toBeGreaterThan(0.05);
  expect(alerts).toEqual([]);
});
