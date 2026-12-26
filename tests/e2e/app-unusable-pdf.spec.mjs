// The web app given a PDF it cannot fill: protected against changes,
// locked by a password, or no PDF at all. Each is refused with one
// alert naming the file, the moment it is chosen or dropped, and the
// session stays as it was. The PDFs are made with PyMuPDF, which can
// write one with a password.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { makeFixtures, extractPageText, ARTIFACTS } from './fixtures.mjs';

const UTF8 = { PYTHONIOENCODING: 'utf-8' };

// The app's own static files, served from the repository to the page
// at the suite's base URL: the tests never hang on the shared HTTP
// server, and the page runs the very files the server would give.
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

// A one-page PDF written by PyMuPDF at `path`; with `userPw` it needs
// that password to open, with `restrict` it opens with none but
// forbids editing (an owner password and print-only permissions).
// Returns "True" when the PDF needs a password to open, else "False".
function makePdf(path, { userPw = null, restrict = false } = {}) {
  const script = [
    'import sys, pymupdf',
    'doc = pymupdf.open()',
    'doc.new_page(width=595, height=842)',
    'mode, user = sys.argv[2], sys.argv[3]',
    'if mode == "plain":',
    '    doc.save(sys.argv[1])',
    'else:',
    '    doc.save(sys.argv[1], encryption=pymupdf.PDF_ENCRYPT_AES_256,',
    '             owner_pw="owner-secret", user_pw=user,',
    '             permissions=pymupdf.PDF_PERM_PRINT | pymupdf.PDF_PERM_ACCESSIBILITY)',
    'check = pymupdf.open(sys.argv[1])',
    'print(bool(check.needs_pass))',
  ].join('\n');
  const mode = userPw !== null || restrict ? 'encrypted' : 'plain';
  const run = spawnSync('python3', ['-c', script, path, mode, userPw ?? ''],
    { encoding: 'utf8', env: { ...process.env, ...UTF8 } });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
}

const PROTECTED_EN = '“owner.pdf” is protected against changes, so nothing can be written on it here. Save an unprotected copy — printing it to a new PDF from a PDF viewer does it — or fill it with the fill-pdf command.';
const LOCKED_EN = '“userpw.pdf” needs a password to open. Save a copy without its password, then open that copy.';
const FAKE_EN = '“fake.pdf” cannot be opened as a PDF.';
const LOCKED_FR = '« userpw.pdf » demande un mot de passe à l’ouverture. Enregistrez-en une copie sans mot de passe, puis ouvrez cette copie.';

// French typography may put a no-break space inside « »: counted as a space.
const spaces = (s) => s.replace(/[\u00a0\u202f]/g, ' ');

let dir, ownerPath, lockedPath, fakePath, pdfPath;

test.beforeAll(async () => {
  ({ pdfPath } = await makeFixtures());
  dir = mkdtempSync(join(tmpdir(), 'app-unusable-'));
  ownerPath = join(dir, 'owner.pdf');
  lockedPath = join(dir, 'userpw.pdf');
  fakePath = join(dir, 'fake.pdf');
  expect(makePdf(ownerPath, { restrict: true })).toBe('False');
  expect(makePdf(lockedPath, { userPw: 'user-secret' })).toBe('True');
  writeFileSync(fakePath, 'this is plain text, not a PDF\n', 'utf8');
});

// A page of an en-US context, the app served to it.
async function englishPage(browser) {
  const context = await browser.newContext({ locale: 'en-US' });
  await serveApp(context);
  return { context, page: await context.newPage() };
}

// The message of the next alert, dismissed as soon as it pops.
function nextAlert(page) {
  return page.waitForEvent('dialog', { timeout: 10_000 })
    .then(async (d) => { const m = d.message(); await d.dismiss(); return m; });
}

async function chooseOnHome(page, path) {
  await page.goto('/');
  await expect(page.locator('#dropzone')).toBeVisible();
  const message = nextAlert(page);
  await page.setInputFiles('#file-input', path);
  return message;
}

// Drops one file on the open editor, as a person drags it there.
async function dropOnEditor(page, path) {
  const name = path.split('/').pop();
  const b64 = readFileSync(path).toString('base64');
  const dataTransfer = await page.evaluateHandle(({ name, b64 }) => {
    const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([bytes], name, { type: 'application/pdf' }));
    return dt;
  }, { name, b64 });
  await page.dispatchEvent('#editor', 'drop', { dataTransfer });
}

// Protected against changes
// Given a PDF with an owner password and no password to open,
// When I choose it on the home screen,
// Then an alert gives the protected sentence naming “owner.pdf”, and
// the editor does not open.
// Clauses:
// - owner password, none to open: PyMuPDF writes it with restrict and
//   reports needs_pass False;
// - the alert's sentence, whole, in English: toBe on the message, in
//   an en-US context;
// - names owner.pdf: inside the exact sentence;
// - editor does not open: #editor hidden after the alert.
// Cheapest wrong change: refusing it as "not a PDF" or as locked,
// refused by the exact sentence.
test('a PDF protected against changes is refused when chosen, naming it', async ({ browser }) => {
  const { context, page } = await englishPage(browser);
  expect(await chooseOnHome(page, ownerPath)).toBe(PROTECTED_EN);
  await expect(page.locator('#editor')).toBeHidden();
  await context.close();
});

// Locked
// Given a PDF that needs a password to open,
// When I choose it,
// Then an alert gives the locked sentence naming “userpw.pdf”, and the
// editor does not open.
// Clauses:
// - needs a password: PyMuPDF writes a user password, needs_pass True;
// - the sentence whole, in English: toBe in an en-US context;
// - editor does not open: #editor hidden.
// Cheapest wrong change: a generic "cannot be opened" alert for every
// failure, refused by the exact sentence.
test('a PDF that needs a password is refused when chosen, naming it', async ({ browser }) => {
  const { context, page } = await englishPage(browser);
  expect(await chooseOnHome(page, lockedPath)).toBe(LOCKED_EN);
  await expect(page.locator('#editor')).toBeHidden();
  await context.close();
});

// Not a PDF
// Given a text file named fake.pdf,
// When I choose it,
// Then an alert says “fake.pdf” cannot be opened as a PDF, and the
// editor does not open.
// Clauses:
// - a text file named .pdf: a plain text written as fake.pdf;
// - the sentence whole, in English: toBe in an en-US context;
// - editor does not open: #editor hidden.
// Cheapest wrong change: calling it locked, refused by the sentence.
test('a file that is no PDF is refused when chosen, naming it', async ({ browser }) => {
  const { context, page } = await englishPage(browser);
  expect(await chooseOnHome(page, fakePath)).toBe(FAKE_EN);
  await expect(page.locator('#editor')).toBeHidden();
  await context.close();
});

// Work in progress is kept
// Given a plain form open in the editor with one text placed,
// When I drop any of the three files on the editor,
// Then the same alert shows, the first form and its text are still
// there, and "Generate the PDF" still gives the first form filled.
// Clauses:
// - plain form open, one text: the 4-page fixture, "GARDE" placed;
// - any of the three: each dropped in turn on #editor;
// - the same alert: one alert a drop, its message the very sentence
//   the home screen gives for that file;
// - first form still there: #editor visible, #file-name
//   formulaire.pdf, #page-count 4; and the document the editor
//   works on is still the 4-page one: paging forward three times
//   reaches page 4 (a 1-page document left in state stops at 1);
// - its text still there: one entry, the placed text reads GARDE;
// - generate gives the first form filled: no alert on generating
//   (no "empty", no build failure from refused bytes), #done shows,
//   the PDF is offered as formulaire-rempli.pdf (a refused file's
//   name left in state would rename it), and it has GARDE on
//   page 1 and a page 4.
// Cheapest wrong change: restoring only the bytes after a refusal,
// refused by the paging and the output's name.
test('dropping an unusable PDF on the editor keeps the form and its text', async ({ browser }) => {
  const { context, page } = await englishPage(browser);
  await page.goto('/');
  await page.setInputFiles('#file-input', pdfPath);
  await expect(page.locator('#editor')).toBeVisible();
  await page.click('#overlay', { position: { x: 150, y: 250 } });
  await page.fill('#popover-text', 'GARDE');
  await page.click('#popover-place');
  await expect(page.locator('.entry')).toHaveCount(1);

  const dialogs = [];
  page.on('dialog', async (d) => { dialogs.push(d.message()); await d.dismiss(); });
  const cases = [[ownerPath, PROTECTED_EN], [lockedPath, LOCKED_EN], [fakePath, FAKE_EN]];
  for (const [i, [path, sentence]] of cases.entries()) {
    await dropOnEditor(page, path);
    await expect.poll(() => dialogs.length, { timeout: 10_000 }).toBe(i + 1);
    expect(dialogs[i]).toBe(sentence);
    await expect(page.locator('#editor')).toBeVisible();
    await expect(page.locator('#file-name')).toHaveText('formulaire.pdf');
    await expect(page.locator('#page-count')).toHaveText('4');
    await expect(page.locator('.entry')).toHaveCount(1);
    await expect(page.locator('.placed')).toHaveText('GARDE');
  }

  // The editor still works on the 4-page form, not on a refused file.
  for (let n = 2; n <= 4; n++) {
    await page.click('#page-next');
    await expect(page.locator('#page-current')).toHaveText(String(n));
  }
  for (let n = 3; n >= 1; n--) {
    await page.click('#page-prev');
    await expect(page.locator('#page-current')).toHaveText(String(n));
  }

  await page.click('#generate');
  await expect(page.locator('#done')).toBeVisible();
  expect(dialogs).toHaveLength(3);
  const [pdf] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#done-pdf'),
  ]);
  expect(pdf.suggestedFilename()).toBe('formulaire-rempli.pdf');
  await pdf.saveAs(`${ARTIFACTS}unusable-kept.pdf`);
  const bytes = readFileSync(`${ARTIFACTS}unusable-kept.pdf`);
  expect(await extractPageText(bytes, 1)).toContain('GARDE');
  expect(typeof await extractPageText(bytes, 4)).toBe('string');
  await context.close();
});

// In French
// Given the interface in French,
// When I choose the locked PDF,
// Then the alert reads the French locked sentence naming userpw.pdf.
// Clauses:
// - in French: the suite's fr-FR locale, the page's lang checked fr;
// - the sentence whole: toBe, no-break spaces counted as spaces;
// - the editor stays closed.
// Cheapest wrong change: the English sentence in every language,
// refused by the French sentence.
test('in French, the locked PDF is refused in French', async ({ page }) => {
  await serveApp(page);
  await page.goto('/');
  await expect(page.locator('html')).toHaveAttribute('lang', 'fr');
  const message = nextAlert(page);
  await page.setInputFiles('#file-input', lockedPath);
  expect(spaces(await message)).toBe(LOCKED_FR);
  await expect(page.locator('#editor')).toBeHidden();
});

// A plain PDF (kept as today)
// Given a PDF with no protection,
// When I choose it,
// Then the editor opens with no alert.
// Clauses:
// - no protection: PyMuPDF writes it plain, needs_pass False;
// - editor opens: #editor visible, #file-name plain.pdf, 1 page;
// - no alert: no dialog recorded once the page has rendered.
// Cheapest wrong change: refusing every PDF pdf-lib is handed,
// refused by the editor and the empty dialog list.
test('a plain PDF opens in the editor with no alert', async ({ browser }) => {
  const plainPath = join(dir, 'plain.pdf');
  expect(makePdf(plainPath)).toBe('False');
  const { context, page } = await englishPage(browser);
  const dialogs = [];
  page.on('dialog', async (d) => { dialogs.push(d.message()); await d.dismiss(); });
  await page.goto('/');
  await page.setInputFiles('#file-input', plainPath);
  await expect(page.locator('#editor')).toBeVisible();
  await expect(page.locator('#file-name')).toHaveText('plain.pdf');
  await expect(page.locator('#page-count')).toHaveText('1');
  await page.waitForTimeout(500);
  expect(dialogs).toEqual([]);
  await context.close();
});
