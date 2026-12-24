// bin/fill-pdf and the characters a built-in CJK font or a font file
// cannot write: china-s has no glyph for ç, DejaVu Sans none for 中, and
// the PDF went out with the letter missing. These tests run bin/fill-pdf
// with python3 (PyMuPDF installed, as in CI), read what it prints and how
// it exits, and read the text of the PDF it writes with PyMuPDF.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;
const UTF8 = { PYTHONIOENCODING: 'utf-8' };

// A fresh folder holding a real one-page form.pdf and form.toml naming
// it, output form-filled.pdf (never created beforehand), the [style]
// lines given and the entry lines given. Returns the folder.
async function writeForm(prefix, { style = [], entries }) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  writeFileSync(join(dir, 'form.pdf'), await doc.save());
  const lines = ['source = "form.pdf"', 'output = "form-filled.pdf"', ''];
  if (style.length) lines.push('[style]', ...style, '');
  lines.push(...entries, '');
  writeFileSync(join(dir, 'form.toml'), lines.join('\n'), 'utf8');
  return dir;
}

// Runs bin/fill-pdf on <dir>/form.toml, with the flags given first.
function fillPdf(dir, flags = []) {
  return spawnSync('python3', [FILL_PDF, ...flags, join(dir, 'form.toml')], {
    encoding: 'utf8',
    env: { ...process.env, ...UTF8 },
  });
}

// The stderr lines that start with "fill-pdf: ".
function errorLinesOf(run) {
  return run.stderr.split('\n').filter((line) => line.startsWith('fill-pdf: '));
}

// The text of page 1 of the PDF at `path`, as PyMuPDF extracts it.
function pdfText(path) {
  const read = spawnSync('python3', ['-c',
    'import sys, pymupdf; sys.stdout.write(pymupdf.open(sys.argv[1])[0].get_text())',
    path], { encoding: 'utf8', env: { ...process.env, ...UTF8 } });
  expect(read.status, read.stderr).toBe(0);
  return read.stdout;
}

// A first entry with nothing wrong in it, so the refused one is #2.
const PLAIN_TEXT = ['[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DUPONT"', ''];

// The description of the Chinese font scenario: François, second
// [[text]], china-s under [style].
const francoisInChinaS = () => writeForm('fill-pdf-cjk-francois-', {
  style: ['font = "china-s"'],
  entries: [...PLAIN_TEXT,
    '[[text]]', 'page = 1', 'x = 100', 'y = 130', 'text = "François"'],
});

// Chinese font
// Given the text `François` in `china-s` (font under [style]; a real
//   one-page source PDF; the second [[text]], the first a plain
//   "DUPONT"),
// When I run `fill-pdf`,
// Then one line names the entry and `ç`, no PDF is written, and the
//   exit status is 1.
//
// Clauses, and what fails if a change gets each wrong:
// - Given, china-s: the description names it under [style], no fontfile.
// - one line: exactly one stderr line starts with "fill-pdf: " (today
//   none: the PDF is written without ç, exit 0).
// - names the entry: the line holds "[[text]] #2"; naming the plain
//   first entry, or none, fails here.
// - and `ç`: the same line holds ç.
// - no PDF written: form-filled.pdf does not exist after the run.
// - exit status 1; no traceback.
// Cheapest wrong change: checking the built-in Latin fonts only, as
//   today; no line, exit 0. Refusing every non-ASCII character in a CJK
//   font is refused by the "Letters it holds" and "Japanese font" tests.
test('fill-pdf refuses François in china-s, naming the entry and ç, writes no PDF and exits 1', async () => {
  const dir = await francoisInChinaS();

  const run = fillPdf(dir);

  const lines = errorLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[text]] #2');
  expect(lines[0]).toContain('ç');
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(false);
  expect(run.status).toBe(1);
  expect(run.stderr + run.stdout).not.toContain('Traceback');
});

// Dry run too
// Given the same description (François, second [[text]], china-s),
// When I run `fill-pdf --dry-run`,
// Then it prints the same line and exits 1.
//
// Clauses:
// - the same line: the dry run prints exactly one `fill-pdf:` line,
//   naming "[[text]] #2" and ç, equal character for character to the
//   one line of the real run on the same description.
// - exits 1: the dry run's status is 1 (today 0).
// Cheapest wrong change: checking in the real run only; the dry run
//   then prints no line and exits 0.
test('fill-pdf --dry-run prints the same line for François in china-s and exits 1', async () => {
  const dir = await francoisInChinaS();

  const dry = fillPdf(dir, ['--dry-run']);
  const real = fillPdf(dir);

  const dryLines = errorLinesOf(dry);
  expect(dryLines, `dry run stderr was:\n${dry.stderr}`).toHaveLength(1);
  expect(dryLines[0]).toContain('[[text]] #2');
  expect(dryLines[0]).toContain('ç');
  const realLines = errorLinesOf(real);
  expect(realLines, `real run stderr was:\n${real.stderr}`).toHaveLength(1);
  expect(dryLines[0]).toBe(realLines[0]);
  expect(dry.status).toBe(1);
  expect(dry.stderr + dry.stdout).not.toContain('Traceback');
});

// Font file
// Given the text `Dvořák 中文` with DejaVu Sans as its `fontfile`
//   (taken from the machine, checked to hold ř and to lack 中 before
//   the run; the second [[text]], the first a plain "DUPONT"),
// When I run `fill-pdf`,
// Then one line names the entry and `中`, and the exit status is 1.
//
// Clauses:
// - Given, a font file holding ř but not 中: asserted with PyMuPDF's
//   has_glyph while it is written beside the description.
// - one line: exactly one `fill-pdf:` line on stderr (today none).
// - names the entry: the line holds "[[text]] #2".
// - and `中`: the same line holds 中; and not ř, which the file holds
//   (a check that refuses all past U+00FF, as for helv, fails here).
// - exit status 1 (today 0); no traceback.
// Cheapest wrong change: never checking a fontfile, as today; no line,
//   exit 0.
test('fill-pdf refuses 中 in Dvořák 中文 with DejaVu Sans as fontfile, naming the entry and 中, and exits 1', async () => {
  const dir = await writeForm('fill-pdf-cjk-fontfile-', {
    style: ['fontfile = "own-font.ttf"'],
    entries: [...PLAIN_TEXT,
      '[[text]]', 'page = 1', 'x = 100', 'y = 130', 'text = "Dvořák 中文"'],
  });
  const font = spawnSync('python3', ['-c', [
    'import os, sys, pymupdf',
    'paths = ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",',
    '         "/usr/share/fonts/dejavu/DejaVuSans.ttf",',
    '         "/usr/share/fonts/TTF/DejaVuSans.ttf",',
    '         "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf"]',
    'found = [p for p in paths if os.path.isfile(p)]',
    'assert found, "DejaVu Sans not found on this machine"',
    'data = open(found[0], "rb").read()',
    'f = pymupdf.Font(fontbuffer=data)',
    'assert f.has_glyph(0x159), "font lacks r-caron"',
    'assert not f.has_glyph(0x4E2D), "font holds the CJK character"',
    'open(sys.argv[1], "wb").write(data)',
  ].join('\n'), join(dir, 'own-font.ttf')], { encoding: 'utf8' });
  expect(font.status, font.stderr).toBe(0);

  const run = fillPdf(dir);

  const lines = errorLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[text]] #2');
  expect(lines[0]).toContain('中');
  expect(lines[0]).not.toContain('ř');
  expect(run.status).toBe(1);
  expect(run.stderr + run.stdout).not.toContain('Traceback');
});

// Letters it holds
// Given the text `中文 é` in `china-s` (font under [style]),
// When I run `fill-pdf`,
// Then the PDF reads `中文 é`, as today.
//
// Clauses:
// - the PDF is written: status 0, no `fill-pdf:` line.
// - reads `中文 é`: page 1's extracted text holds it whole.
// Cheapest wrong change: refusing every non-ASCII Latin letter in a CJK
//   font; refused, the run exits 1.
// Guard: passes today and must keep passing.
test('fill-pdf writes 中文 é in china-s', async () => {
  const dir = await writeForm('fill-pdf-cjk-holds-', {
    style: ['font = "china-s"'],
    entries: ['[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "中文 é"'],
  });

  const run = fillPdf(dir);

  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(errorLinesOf(run)).toHaveLength(0);
  expect(pdfText(join(dir, 'form-filled.pdf'))).toContain('中文 é');
});

// Japanese font
// Given the text `Zoë Müller` in `japan` (font under [style]),
// When I run `fill-pdf`,
// Then the PDF reads `Zoë Müller`, as today.
//
// Clauses:
// - the PDF is written: status 0, no `fill-pdf:` line.
// - reads `Zoë Müller`: page 1's extracted text holds it whole.
// Cheapest wrong change: refusing every accented letter in any CJK
//   font, or treating japan as china-s; refused, the run exits 1.
// Guard: passes today and must keep passing.
test('fill-pdf writes Zoë Müller in japan', async () => {
  const dir = await writeForm('fill-pdf-cjk-japan-', {
    style: ['font = "japan"'],
    entries: ['[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "Zoë Müller"'],
  });

  const run = fillPdf(dir);

  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(errorLinesOf(run)).toHaveLength(0);
  expect(pdfText(join(dir, 'form-filled.pdf'))).toContain('Zoë Müller');
});
