// A Google Font added by name comes in the same letters Google Fonts
// shows for that name: the same width, and the same optical size. Each
// family's regular face from Fontsource (the one the app falls back to)
// is the face Google serves when only the name is asked. It is the
// reference here. The text is placed in the editor and the PDF is
// generated. Then the PDF page as pdf.js draws it, the text as the
// browser draws it in the editor's face, and the reference face are
// all measured at the same size.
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

// These three scenarios share one test body.
//
// Condensed family:
//   Given Georama added by name (its file defaults to a condensed width),
//   When `Hamburg 100` is placed at size 40 and the PDF generated,
//   Then its width in the editor and in the PDF is within 3% of Google's
//   regular face (about 242 px). Red today: about 0.54 of it.
// Widened family:
//   Given Martian Mono, When the same, Then the width is within 3% of
//   the regular face (about 308 px).
// Optical size:
//   Given Bricolage Grotesque, When the same, Then the width is within
//   3% of the regular face (about 246 px).
//
// Clauses, and the check that fails when each one goes wrong:
// - which family: the prompt answers its name, and the family is checked
//   as selected in #style-font.
// - added from the whole repository file, not the Fontsource fallback:
//   no alert. The fallback alerts "Latin only", and the fallback is
//   itself the reference, so it would pass the width checks for nothing.
// - the editor's width: editor.width / reference.width in [0.97, 1.03].
// - the PDF's width: pdf.width / reference.width in [0.97, 1.03].
// - the reference is Google's regular face: Fontsource's
//   latin-400-normal file, measured live, never a stub.
// Cheapest wrong change: fixing the width in the PDF only, or in the
// editor only. Each of the two width checks then fails.
for (const [family, slug] of [
  ['Georama', 'georama'],
  ['Martian Mono', 'martian-mono'],
  ['Bricolage Grotesque', 'bricolage-grotesque'],
]) {
  test(`${family}: Hamburg 100 is as wide in the editor and the PDF as Google's regular face`, async ({ page }) => {
    test.setTimeout(120_000);
    const text = 'Hamburg 100';
    const { pdf, alerts } = await placeAndGenerate(page, family, text);
    const m = await measure(page, pdf, text, family, fontsource(slug));
    const said = JSON.stringify(m);
    expect(m.editor.width / m.reference.width, `editor width ${said}`).toBeGreaterThan(0.97);
    expect(m.editor.width / m.reference.width, `editor width ${said}`).toBeLessThan(1.03);
    expect(m.pdf.width / m.reference.width, `PDF width ${said}`).toBeGreaterThan(0.97);
    expect(m.pdf.width / m.reference.width, `PDF width ${said}`).toBeLessThan(1.03);
    expect(alerts).toEqual([]);
  });
}

// Weight kept (kept as today):
//   Given Montserrat (a variable font whose file defaults to its thinnest
//   weight), When `Hamburg 100` is placed at size 40 and the PDF
//   generated, Then it is the regular weight and about 271 px wide, in
//   the editor and in the PDF.
// Clauses, and the check that fails when each one goes wrong:
// - the regular weight: the ink of the PDF and of the editor is within
//   0.85 to 1.18 of the regular face's ink. A thin or bold weight falls
//   far outside.
// - the width: within 3% of the regular face's width, in both places.
// - the repository file, not the fallback: no alert.
// Cheapest wrong change: pinning width or size and losing weight 400.
// The ink checks then fail.
test('Montserrat: Hamburg 100 keeps the regular weight and width', async ({ page }) => {
  test.setTimeout(120_000);
  const family = 'Montserrat';
  const text = 'Hamburg 100';
  const { pdf, alerts } = await placeAndGenerate(page, family, text);
  const m = await measure(page, pdf, text, family, fontsource('montserrat'));
  const said = JSON.stringify(m);
  expect(m.pdf.ink / m.reference.ink, `PDF ink ${said}`).toBeGreaterThan(0.85);
  expect(m.pdf.ink / m.reference.ink, `PDF ink ${said}`).toBeLessThan(1.18);
  expect(m.editor.ink / m.reference.ink, `editor ink ${said}`).toBeGreaterThan(0.85);
  expect(m.editor.ink / m.reference.ink, `editor ink ${said}`).toBeLessThan(1.18);
  expect(m.pdf.width / m.reference.width, `PDF width ${said}`).toBeGreaterThan(0.97);
  expect(m.pdf.width / m.reference.width, `PDF width ${said}`).toBeLessThan(1.03);
  expect(m.editor.width / m.reference.width, `editor width ${said}`).toBeGreaterThan(0.97);
  expect(m.editor.width / m.reference.width, `editor width ${said}`).toBeLessThan(1.03);
  expect(alerts).toEqual([]);
});

// Letters kept (kept as today):
//   Given Encode Sans (a variable font with a width axis), When
//   `Łukasz Dvořák` is written, Then every letter is drawn and can be
//   read back from the PDF.
// Clauses, and the check that fails when each one goes wrong:
// - read back: the PDF's page text contains the whole text.
// - every letter drawn: the PDF's ink and width match the editor's
//   drawing of the same face. A letter missing takes a large share of
//   both. Fontsource's Latin part has no Ł or ř, so it cannot be the
//   reference here.
// - from the whole file, not the Latin part: no alert.
// Cheapest wrong change: rebuilding the glyphs at a new width and
//   dropping composites such as ř. The ink then falls short.
test('Encode Sans: every letter of Łukasz Dvořák is drawn and read back', async ({ page }) => {
  test.setTimeout(120_000);
  const family = 'Encode Sans';
  const text = 'Łukasz Dvořák';
  const { pdf, alerts } = await placeAndGenerate(page, family, text);
  expect(await extractPageText(pdf, 1)).toContain(text);
  const m = await measure(page, pdf, text, family, null);
  const said = JSON.stringify(m);
  expect(m.editor.ink, 'the browser drew the text').toBeGreaterThan(100);
  expect(m.pdf.ink / m.editor.ink, `ink ${said}`).toBeGreaterThan(0.85);
  expect(m.pdf.ink / m.editor.ink, `ink ${said}`).toBeLessThan(1.18);
  expect(m.pdf.width / m.editor.width, `width ${said}`).toBeGreaterThan(0.93);
  expect(m.pdf.width / m.editor.width, `width ${said}`).toBeLessThan(1.07);
  expect(alerts).toEqual([]);
});
