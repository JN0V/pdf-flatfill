// The rest of "unsaved work", beside the acceptance tests: a description
// loaded from a file starts as saved, the dialog's .toml download saves,
// opening the dialog alone does not, and the default style counts as work.
import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { makeFixtures, ARTIFACTS } from './fixtures.mjs';

let pdfPath;
const TOML = `${ARTIFACTS}leave-warning.toml`;
test.beforeAll(async () => {
  ({ pdfPath } = await makeFixtures());
  writeFileSync(TOML, [
    'source = "formulaire.pdf"', 'output = "formulaire-rempli.pdf"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 166.7', 'text = "DUPONT"', '',
  ].join('\n'));
});

async function reloadDialogs(page) {
  const dialogs = [];
  const handler = async (d) => { dialogs.push(d.type()); await d.dismiss(); };
  page.on('dialog', handler);
  await page.reload({ timeout: 5_000 }).catch(() => {});
  page.off('dialog', handler);
  return dialogs;
}

async function openWithOneText(page) {
  await page.goto('/');
  await page.setInputFiles('#file-input', pdfPath);
  await expect(page.locator('#editor')).toBeVisible();
  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', 'DUPONT');
  await page.click('#popover-place');
  await expect(page.locator('.entry')).toHaveCount(1);
}

test('a description loaded from a .toml starts as saved', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('#file-input', [pdfPath, TOML]);
  await expect(page.locator('.entry')).toHaveCount(1);
  await page.click('#zoom-in'); // a user activation, so Chromium could ask
  expect(await reloadDialogs(page)).toEqual([]);
  await expect(page.locator('#editor')).toBeHidden();
});

test('a change to a loaded description asks', async ({ page }) => {
  await page.goto('/');
  await page.setInputFiles('#file-input', [pdfPath, TOML]);
  await expect(page.locator('.entry')).toHaveCount(1);
  await page.fill('#style-ink-hex', '#000000');
  await page.locator('#style-ink-hex').dispatchEvent('change');
  expect(await reloadDialogs(page)).toEqual(['beforeunload']);
  await expect(page.locator('#editor')).toBeVisible();
});

test('opening the dialog alone saves nothing', async ({ page }) => {
  await openWithOneText(page);
  await page.click('#generate');
  await expect(page.locator('#done')).toBeVisible();
  await page.click('#done-close');
  expect(await reloadDialogs(page)).toEqual(['beforeunload']);
  await expect(page.locator('#editor')).toBeVisible();
});

test("the dialog's .toml download saves", async ({ page }) => {
  await openWithOneText(page);
  await page.click('#generate');
  await expect(page.locator('#done')).toBeVisible();
  await Promise.all([page.waitForEvent('download'), page.click('#done-toml')]);
  expect(await reloadDialogs(page)).toEqual([]);
  await expect(page.locator('#editor')).toBeHidden();
});

test('a change to the default style after the export asks again', async ({ page }) => {
  await openWithOneText(page);
  await Promise.all([page.waitForEvent('download'), page.click('#export-toml')]);
  await page.fill('#style-ink-hex', '#000000');
  await page.locator('#style-ink-hex').dispatchEvent('change');
  expect(await reloadDialogs(page)).toEqual(['beforeunload']);
  await expect(page.locator('#editor')).toBeVisible();
});
