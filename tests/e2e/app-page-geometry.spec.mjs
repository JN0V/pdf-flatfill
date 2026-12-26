// A page stored turned (/Rotate) or cropped (a CropBox inside its
// MediaBox): what the web app generates must sit where its editor, built
// on pdf.js, showed it — on the page as a viewer shows it.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { parse as parseToml } from 'smol-toml';
import {
  makeFixtures, makeShownPageFixture, extractShownTextRuns, extractShownPaints,
  ARTIFACTS,
} from './fixtures.mjs';

let pngPath;

test.beforeAll(async () => {
  ({ pngPath } = await makeFixtures());
});

// Opens a form and returns the editor's scale (px per pt), read from the
// overlay against the width of the page as shown.
async function openForm(page, path, shownWidth) {
  await page.goto('/');
  await page.setInputFiles('#file-input', path);
  await expect(page.locator('#editor')).toBeVisible();
  const box = await page.locator('#overlay').boundingBox();
  return box.width / shownWidth;
}

const at = (scale, x, y) => ({ position: { x: Math.round(x * scale), y: Math.round(y * scale) } });

async function placeText(page, scale, x, y, text) {
  await page.click('#overlay', at(scale, x, y));
  await page.fill('#popover-text', text);
  await page.click('#popover-place');
  await expect(page.locator('#popover')).toBeHidden();
}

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

// The run reading `str`, its start within 1 pt of (x, y) on the page as
// shown, and upright: no skew, left to right, top up.
function expectUprightAt(runs, str, x, y) {
  const run = runs.find((r) => r.str === str);
  expect(run, `"${str}" among ${JSON.stringify(runs.map((r) => r.str))}`).toBeDefined();
  expect(Math.abs(run.x - x), `start x ${run.x} vs ${x}`).toBeLessThan(1);
  expect(Math.abs(run.y - y), `start y ${run.y} vs ${y}`).toBeLessThan(1);
  expect(Math.abs(run.m[1])).toBeLessThan(0.01);
  expect(Math.abs(run.m[2])).toBeLessThan(0.01);
  expect(run.m[0]).toBeGreaterThan(0);
  expect(run.m[3]).toBeLessThan(0);
}

// The journey every text scenario shares: open, place DOE 100 pt from the
// left and the top of the page as shown, read where the editor put it,
// generate, and check DOE starts there, upright.
async function textJourney(page, path, shownWidth, name) {
  const scale = await openForm(page, path, shownWidth);
  await placeText(page, scale, 100, 100, 'DOE');
  const form = await exportToml(page, name);
  const [entry] = form.text;
  // Given: the editor shows DOE at about 100, 100 of the page as shown.
  expect(Math.abs(entry.x - 100)).toBeLessThan(0.5);
  expect(Math.abs(entry.y - 100)).toBeLessThan(0.5);
  const runs = await extractShownTextRuns(await generate(page, name), 1);
  expectUprightAt(runs, 'DOE', entry.x, entry.y);
}

// Quarter turn
// Given a PDF whose only page is stored with /Rotate 90 (shown 842 × 595).
// When DOE is placed 100 pt from the left and the top of the page as
// shown, and the PDF generated.
// Then a viewer (pdf.js) shows DOE upright, starting within 1 pt of the
// point the editor gave it.
// Clauses: the page turned 90 (fixture /Rotate 90); placed at 100, 100
// shown (the description's x, y near 100); where it starts (x and y within
// 1 pt, read through the page's viewport); upright (skew below 0.01,
// m[0] > 0, m[3] < 0); which text (the run reading DOE).
// Cheapest wrong change: painting at x, height - y unturned keeps the
// text but turned on its side and elsewhere: the start point fails.
test('a text on a page stored with /Rotate 90 lands upright where the editor showed it', async ({ page }) => {
  const path = await makeShownPageFixture('turned-90', { rotate: 90 });
  await textJourney(page, path, 842, 'turned-90');
});

// Other turns
// Given the same page stored with /Rotate 180, then with /Rotate 270.
// When DOE is placed as above and the PDF generated.
// Then DOE is upright and starts within 1 pt of where the editor showed it.
// Clauses: each angle (one test each, its own fixture); start point (x, y
// within 1 pt); upright (no skew, and not upside down: m[0] > 0, m[3] < 0
// — a 180° page painted unturned has no skew but reads upside down).
for (const [angle, shownWidth] of [[180, 595], [270, 842]]) {
  test(`a text on a page stored with /Rotate ${angle} lands upright where the editor showed it`, async ({ page }) => {
    const path = await makeShownPageFixture(`turned-${angle}`, { rotate: angle });
    await textJourney(page, path, shownWidth, `turned-${angle}`);
  });
}

// Cropped page
// Given a page whose visible area (CropBox 100 0 595 842) starts 100 pt
// inside its media box (0 0 695 942), on the left and at the top.
// When DOE is placed 100 pt from the left and the top of the visible area
// and the PDF generated.
// Then DOE is visible and starts within 1 pt of that point.
// Clauses: the crop (fixture boxes); the point counted on the visible area
// (start x, y within 1 pt on the viewport, which is the crop box, so a
// start there is also inside what is visible); upright.
// Cheapest wrong change: painting on the media box puts DOE 100 pt up and
// left of where it was shown: the start point fails.
test('a text on a cropped page lands where the editor showed it', async ({ page }) => {
  const path = await makeShownPageFixture('cropped', {
    crop: { media: [0, 0, 695, 942], crop: [100, 0, 595, 842] },
  });
  await textJourney(page, path, 595, 'cropped');
});

// Image, check mark and cover
// Given the page stored with /Rotate 90.
// When a check mark, an image and a cover are placed and the PDF generated.
// Then each sits where the editor showed it: the mark (an X) starts at its
// x, y and reads upright; the image fills its rect (fitted, centred) and
// is upright; the cover's filled area is the same rectangle.
// Clauses: mark position and uprightness (expectUprightAt on "X"); image
// position (each edge of its shown box within 1 pt of the fitted rect)
// and uprightness (no skew, m[0] > 0, m[3] < 0); cover rectangle (each
// edge of the filled box within 1 pt of its rect).
// Cheapest wrong change: turning only the text keeps image and cover in
// the page's unturned space: their boxes fail.
test('an image, a check mark and a cover on a page stored with /Rotate 90 sit where the editor showed them', async ({ page }) => {
  const path = await makeShownPageFixture('turned-90-kinds', { rotate: 90 });
  const scale = await openForm(page, path, 842);

  await page.click('.tool[data-tool="check"]');
  await page.click('#overlay', at(scale, 100, 100));
  await expect(page.locator('.entry')).toHaveCount(1);

  await page.click('.tool[data-tool="image"]');
  const chooser = page.waitForEvent('filechooser');
  await page.click('#overlay', at(scale, 300, 150));
  await (await chooser).setFiles(pngPath);
  await expect(page.locator('.placed-image')).toBeVisible();

  await page.click('.tool[data-tool="mask"]');
  await page.click('#overlay', at(scale, 550, 450));
  await expect(page.locator('.placed-mask')).toHaveCount(1);

  const form = await exportToml(page, 'turned-90-kinds');
  const bytes = await generate(page, 'turned-90-kinds');

  const [check] = form.check;
  expectUprightAt(await extractShownTextRuns(bytes, 1), 'X', check.x, check.y);

  const { images, fills } = await extractShownPaints(bytes, 1);
  // The PNG is 1×1: fitted in its rect, centred, as a square.
  const [x0, y0, x1, y1] = form.image[0].rect;
  const side = Math.min(x1 - x0, y1 - y0);
  const fitted = [x0 + (x1 - x0 - side) / 2, y0 + (y1 - y0 - side) / 2];
  fitted.push(fitted[0] + side, fitted[1] + side);
  expect(images).toHaveLength(1);
  const m = images[0];
  const shownImage = [m[4], m[5] + m[3], m[4] + m[0], m[5]];
  fitted.forEach((v, i) => {
    expect(Math.abs(shownImage[i] - v), `image ${JSON.stringify(shownImage)} vs ${JSON.stringify(fitted)}`)
      .toBeLessThan(1);
  });
  expect(Math.abs(m[1])).toBeLessThan(0.01);
  expect(Math.abs(m[2])).toBeLessThan(0.01);
  expect(m[0]).toBeGreaterThan(0);
  expect(m[3]).toBeLessThan(0);

  const rect = form.mask[0].rect;
  const centre = (b) => [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
  const dist = (b) => Math.hypot(centre(b)[0] - centre(rect)[0], centre(b)[1] - centre(rect)[1]);
  const cover = [...fills].sort((a, b) => dist(a) - dist(b))[0];
  expect(cover, 'a filled area for the cover').toBeDefined();
  rect.forEach((v, i) => {
    expect(Math.abs(cover[i] - v), `cover ${JSON.stringify(cover)} vs ${JSON.stringify(rect)}`)
      .toBeLessThan(1);
  });
});

// Plain page (kept as today)
// Given a page with no rotation and no crop.
// When DOE is placed 100 pt from the left and the top, and the PDF generated.
// Then it lands where it lands today: starting at the editor's x, y,
// upright, as it does on the base.
// Clauses: plain page (fixture without /Rotate or CropBox); start point
// and uprightness (expectUprightAt).
test('a text on a plain page lands where the editor showed it', async ({ page }) => {
  const path = await makeShownPageFixture('plain');
  await textJourney(page, path, 595, 'plain');
});

// Same description (kept as today)
// Given the page stored with /Rotate 90 and DOE placed as above.
// When the .toml is exported.
// Then it still says x = 99.8 and y = 99.8: the coordinates of the page as
// shown, not of its unturned space.
// Clauses: which entry (the text DOE); its x and its y, exactly.
test('the description of a page stored with /Rotate 90 keeps the coordinates as shown', async ({ page }) => {
  const path = await makeShownPageFixture('turned-90-toml', { rotate: 90 });
  const scale = await openForm(page, path, 842);
  await placeText(page, scale, 100, 100, 'DOE');
  const form = await exportToml(page, 'turned-90-toml');
  expect(form.text).toEqual([{ page: 1, x: 99.8, y: 99.8, text: 'DOE' }]);
});
