// A font added by "+ Google Fonts…" (or "+ Font file…") must write, in
// the generated PDF, the letters outside the Western alphabet a person
// types — or say which one it cannot write, before any PDF is made.
import { test, expect } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { makeFixtures, extractPageText, ARTIFACTS } from './fixtures.mjs';

// The app's own static files, served from the repository to the page
// at the suite's base URL, as app-unusable-pdf.spec.mjs does: the
// tests never hang on the shared HTTP server, and the page runs the
// very files the server would give. Font requests go to the network.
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

// A font file with Latin letters only, and no Ł: Fontsource's latin
// subset of Caveat (its Ł lives in the latin-ext file). Saved as
// caveat-latin.woff, so the app names the family "caveat-latin".
// Returns null when the file cannot be fetched.
async function fetchLatinOnlyFont() {
  const path = `${ARTIFACTS}caveat-latin.woff`;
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

test.beforeAll(async () => {
  ({ pdfPath } = await makeFixtures());
});

// Opens the blank form and records every alert; a prompt (the
// "+ Google Fonts…" family name) is answered with `family`.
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

// Places one text at an overlay point, in the current style font.
async function placeText(page, x, y, text) {
  await page.click('#overlay', { position: { x, y } });
  await expect(page.locator('#popover')).toBeVisible();
  await page.fill('#popover-text', text);
  await page.click('#popover-place');
}

// Generates, downloads the filled PDF and returns the text of page 1.
async function generateAndRead(page, name) {
  await page.click('#generate');
  await expect(page.locator('#done')).toBeVisible();
  const [pdf] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#done-pdf'),
  ]);
  await pdf.saveAs(`${ARTIFACTS}${name}`);
  return extractPageText(readFileSync(`${ARTIFACTS}${name}`), 1);
}

// Given Roboto added by "+ Google Fonts…" (the style font menu, the
// prompt answered "Roboto").
async function addRoboto(page) {
  await page.selectOption('#style-font', '+google');
  await expect(page.locator('#style-font')).toHaveValue('Roboto');
}

// The refusal, wherever the app chooses to give it (on placing, or on
// generating): an alert naming the letter and the font, no PDF made,
// and the text still in the editor (placed, or kept in the popover).
// Whenever the text was placed (even after an alert on placing), the
// person generates: no PDF may be made with it.
async function expectRefused(page, alerts, text, letter, font) {
  await expect.poll(async () => alerts.length + await page.locator('.placed').count(),
    { timeout: 15_000 }).toBeGreaterThan(0);
  const placed = await page.locator('.placed').count();
  if (placed) await page.click('#generate');
  const both = new RegExp(`${letter}[\\s\\S]*${font}|${font}[\\s\\S]*${letter}`);
  await expect.poll(() => alerts, { timeout: 15_000 }).toContainEqual(expect.stringMatching(both));
  if (placed) {
    // Leave the generation time to finish, had it gone on anyway.
    await page.waitForTimeout(5_000);
  }
  await expect(page.locator('#done')).toBeHidden();
  if (await page.locator('#popover').isVisible()) {
    await expect(page.locator('#popover-text')).toHaveValue(text);
  } else {
    await expect(page.locator('.placed')).toHaveText(text);
  }
}

// Polish and Czech
// Given Roboto added by "+ Google Fonts…",
// When a person places "Łukasz Żółć" and "Dvořák" and generates,
// Then the text read back from the PDF is "Łukasz Żółć" and "Dvořák".
// Clauses:
// - Given Roboto from Google Fonts: addRoboto, the menu lands on Roboto.
// - the PDF is made: #done visible (generateAndRead).
// - Ł, Ż, ł, ć read back in their place: toContain('Łukasz Żółć').
// - ř reads back in its place: toContain('Dvořák').
// Cheapest wrong change: fetching only one more letter range; several
// missing letters share one empty glyph, so both reads fail.
test('Polish and Czech letters in a Google Font read back from the PDF', async ({ page }) => {
  const alerts = await openForm(page, 'Roboto');
  await addRoboto(page);
  await placeText(page, 150, 250, 'Łukasz Żółć');
  await placeText(page, 150, 350, 'Dvořák');
  await expect(page.locator('.placed')).toHaveCount(2);
  const text = await generateAndRead(page, 'google-polish-czech.pdf');
  expect(text).toContain('Łukasz Żółć');
  expect(text).toContain('Dvořák');
  expect(alerts).toEqual([]);
});

// Cyrillic
// Given Roboto added by "+ Google Fonts…",
// When a person places "Привет" and generates,
// Then the text read back from the PDF is "Привет".
// Clauses:
// - Given Roboto from Google Fonts: addRoboto.
// - the PDF is made: #done visible.
// - six Cyrillic letters read back, in order: toContain('Привет').
// Cheapest wrong change: adding latin-ext only; Cyrillic stays boxes.
test('Cyrillic in a Google Font reads back from the PDF', async ({ page }) => {
  const alerts = await openForm(page, 'Roboto');
  await addRoboto(page);
  await placeText(page, 150, 250, 'Привет');
  const text = await generateAndRead(page, 'google-cyrillic.pdf');
  expect(text).toContain('Привет');
  expect(alerts).toEqual([]);
});

// A letter the font does not have
// Given Roboto added by "+ Google Fonts…",
// When a person places "山田" in it,
// Then an alert names the first letter it cannot write and the font,
// no PDF is made with an empty box, and the text stays in the editor.
// Clauses:
// - Given Roboto from Google Fonts: addRoboto.
// - an alert comes: poll on the recorded alerts.
// - it names the first letter (山) and the font (Roboto): one message
//   matching both.
// - no PDF: whenever the text was placed, even after an alert on
//   placing, the person generates and #done stays hidden.
// - the text stays: the placed text, or the popover, still holds 山田.
// Cheapest wrong change: an alert naming no letter, or a PDF made
// anyway after the alert — both fail.
test('a letter Roboto lacks is named in an alert, with no PDF made', async ({ page }) => {
  const alerts = await openForm(page, 'Roboto');
  await addRoboto(page);
  await placeText(page, 150, 250, '山田');
  await expectRefused(page, alerts, '山田', '山', 'Roboto');
});

// A font file that lacks a letter
// Given a font added by "+ Font file…" that has no Ł (Caveat's
// latin-only file, named caveat-latin.woff: its Ł is in latin-ext),
// When a person places "Łukasz" in it,
// Then the same alert comes: it names Ł and the font, no PDF is made,
// the text stays in the editor.
// Clauses:
// - Given the font file without Ł: Caveat's latin subset, chosen
//   through "+ Font file…", the menu lands on caveat-latin.
// - the alert names Ł and the font (caveat-latin): one message.
// - no PDF: once placed, generating leaves #done hidden; the text
//   stays: 'Łukasz' in the editor.
// Cheapest wrong change: checking only Google fonts — no alert here.
test('a font file lacking Ł is refused with the same alert', async ({ page }) => {
  const fontPath = await fetchLatinOnlyFont();
  expect(fontPath, 'Fontsource unreachable: the font file could not be fetched').toBeTruthy();
  const alerts = await openForm(page);
  const chooser = page.waitForEvent('filechooser');
  await page.selectOption('#style-font', '+file');
  await (await chooser).setFiles(fontPath);
  await expect(page.locator('#style-font')).toHaveValue('caveat-latin');
  await placeText(page, 150, 250, 'Łukasz');
  await expectRefused(page, alerts, 'Łukasz', 'Ł', 'caveat-latin');
});

// As today
// Given Roboto added by "+ Google Fonts…",
// When a person places "Zoë Müller 100 €" and generates,
// Then the PDF reads the same as today: "Zoë Müller 100 €", no alert.
// Clauses:
// - Given Roboto from Google Fonts: addRoboto.
// - the PDF is made, without alert: #done visible, alerts empty.
// - ë, ü, the digits and € read back: toContain('Zoë Müller 100 €').
// Cheapest wrong change: a check refusing € or ë — the PDF is not made.
test('Western letters and € in a Google Font read back as today', async ({ page }) => {
  const alerts = await openForm(page, 'Roboto');
  await addRoboto(page);
  await placeText(page, 150, 250, 'Zoë Müller 100 €');
  const text = await generateAndRead(page, 'google-western.pdf');
  expect(text).toContain('Zoë Müller 100 €');
  expect(alerts).toEqual([]);
});
