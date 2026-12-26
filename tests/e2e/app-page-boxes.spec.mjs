// Page boxes beyond the issue's own cases (#47, review of PR 54): a crop
// box reaching outside the media box, a page both cropped and turned, a
// crop box whose lower edge is not at 0, and an image whose sides differ.
// Each time, what the web app generates must sit where its editor, built
// on pdf.js, showed it.
import { test, expect } from '@playwright/test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { parse as parseToml } from 'smol-toml';
import {
  makeShownPageFixture, extractShownTextRuns, extractShownPaints, ARTIFACTS,
} from './fixtures.mjs';

async function openForm(page, path, shownWidth) {
  await page.goto('/');
  await page.setInputFiles('#file-input', path);
  await expect(page.locator('#editor')).toBeVisible();
  const box = await page.locator('#overlay').boundingBox();
  return box.width / shownWidth;
}

const at = (scale, x, y) => ({ position: { x: Math.round(x * scale), y: Math.round(y * scale) } });

async function exportToml(page, name) {
  const [toml] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#export-toml'),
  ]);
  await toml.saveAs(`${ARTIFACTS}${name}.toml`);
  return parseToml(readFileSync(`${ARTIFACTS}${name}.toml`, 'utf8'));
}

async function generate(page, name) {
  await page.click('#generate');
  await expect(page.locator('#done')).toBeVisible();
  const [pdf] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#done-pdf'),
  ]);
  await pdf.saveAs(`${ARTIFACTS}${name}-rempli.pdf`);
  return readFileSync(`${ARTIFACTS}${name}-rempli.pdf`);
}

// Places DOE 100 pt from the left and the top of the page as shown,
// generates, and checks DOE starts where the editor put it, upright.
async function textJourney(page, path, shownWidth, name) {
  const scale = await openForm(page, path, shownWidth);
  await page.click('#overlay', at(scale, 100, 100));
  await page.fill('#popover-text', 'DOE');
  await page.click('#popover-place');
  await expect(page.locator('#popover')).toBeHidden();
  const [entry] = (await exportToml(page, name)).text;
  expect(Math.abs(entry.x - 100)).toBeLessThan(0.5);
  expect(Math.abs(entry.y - 100)).toBeLessThan(0.5);
  const runs = await extractShownTextRuns(await generate(page, name), 1);
  const run = runs.find((r) => r.str === 'DOE');
  expect(run, `DOE among ${JSON.stringify(runs.map((r) => r.str))}`).toBeDefined();
  expect(Math.abs(run.x - entry.x), `start x ${run.x} vs ${entry.x}`).toBeLessThan(1);
  expect(Math.abs(run.y - entry.y), `start y ${run.y} vs ${entry.y}`).toBeLessThan(1);
  expect(Math.abs(run.m[1])).toBeLessThan(0.01);
  expect(Math.abs(run.m[2])).toBeLessThan(0.01);
  expect(run.m[0]).toBeGreaterThan(0);
  expect(run.m[3]).toBeLessThan(0);
}

// Each case: its boxes (x, y, width, height, as pdf-lib takes them), its
// turn, and the width of the page as shown, the crop box cut to the media
// box (what the PDF standard, pdf.js and MuPDF show).
const CASES = [
  // A crop box reaching outside the media box on every side: [-20 -30 615 872].
  ['crop beyond the media box', { media: [0, 0, 595, 842], crop: [-20, -30, 635, 902] }, 0, 595],
  ['crop beyond the media box, turned 90', { media: [0, 0, 595, 842], crop: [-20, -30, 635, 902] }, 90, 842],
  // A crop box taller and wider than the page: [0 0 612 1008].
  ['crop taller than the media box', { media: [0, 0, 595, 842], crop: [0, 0, 612, 1008] }, 0, 595],
  ['crop taller than the media box, turned 270', { media: [0, 0, 595, 842], crop: [0, 0, 612, 1008] }, 270, 842],
  // Cropped and turned at once.
  ['cropped and turned 90', { media: [0, 0, 695, 942], crop: [100, 0, 595, 842] }, 90, 842],
  ['cropped and turned 180', { media: [0, 0, 695, 942], crop: [100, 0, 595, 842] }, 180, 595],
  // A crop box whose lower edge is not at 0: [50 100 645 842].
  ['crop whose lower edge is above 0', { media: [0, 0, 695, 942], crop: [50, 100, 595, 742] }, 0, 595],
  ['crop whose lower edge is above 0, turned 90', { media: [0, 0, 695, 942], crop: [50, 100, 595, 742] }, 90, 742],
];

for (const [label, crop, rotate, shownWidth] of CASES) {
  test(`a text on a page with a ${label} lands where the editor showed it`, async ({ page }) => {
    const name = `boxes-${label.replace(/\W+/g, '-')}`;
    const path = await makeShownPageFixture(name, { rotate, crop });
    await textJourney(page, path, shownWidth, name);
  });
}

// A 2×1 PNG: an image whose width and height differ, so a width and a
// height swapped on a turned page show.
function widePng() {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf) => {
    let c = 0xffffffff;
    for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0); // width
  ihdr.writeUInt32BE(1, 4); // height
  ihdr[8] = 8; ihdr[9] = 2; // 8 bits, RGB
  const raw = Buffer.from([0, 255, 0, 0, 0, 0, 255]); // filter 0, red, blue
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

for (const [rotate, shownWidth] of [[90, 842], [270, 842]]) {
  test(`an image wider than tall on a page stored with /Rotate ${rotate} keeps its shape and place`, async ({ page }) => {
    mkdirSync(ARTIFACTS, { recursive: true });
    const pngPath = `${ARTIFACTS}wide.png`;
    writeFileSync(pngPath, widePng());
    const name = `wide-image-${rotate}`;
    const path = await makeShownPageFixture(name, { rotate });
    const scale = await openForm(page, path, shownWidth);
    await page.click('.tool[data-tool="image"]');
    const chooser = page.waitForEvent('filechooser');
    await page.click('#overlay', at(scale, 300, 150));
    await (await chooser).setFiles(pngPath);
    await expect(page.locator('.placed-image')).toBeVisible();
    const form = await exportToml(page, name);
    const { images } = await extractShownPaints(await generate(page, name), 1);

    // Fitted in its rect without distortion, centred, at 2:1.
    const [x0, y0, x1, y1] = form.image[0].rect;
    const ratio = Math.min((x1 - x0) / 2, (y1 - y0) / 1);
    const w = 2 * ratio, h = ratio;
    const fx = x0 + (x1 - x0 - w) / 2, fy = y0 + (y1 - y0 - h) / 2;
    const fitted = [fx, fy, fx + w, fy + h];
    expect(w).toBeGreaterThan(h + 5);
    expect(images).toHaveLength(1);
    const m = images[0];
    const shown = [m[4], m[5] + m[3], m[4] + m[0], m[5]];
    fitted.forEach((v, i) => {
      expect(Math.abs(shown[i] - v), `image ${JSON.stringify(shown)} vs ${JSON.stringify(fitted)}`)
        .toBeLessThan(1);
    });
    expect(Math.abs(m[1])).toBeLessThan(0.01);
    expect(Math.abs(m[2])).toBeLessThan(0.01);
    expect(m[0]).toBeGreaterThan(0);
    expect(m[3]).toBeLessThan(0);
  });
}
