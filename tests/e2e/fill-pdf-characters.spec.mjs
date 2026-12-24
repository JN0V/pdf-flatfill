// bin/fill-pdf and the characters a font cannot write: a built-in Latin
// font (the default, helv) has no glyph for ř, Ł, € or ✓, and PyMuPDF
// paints a dot in its place. These tests run bin/fill-pdf with python3
// (PyMuPDF installed, as in CI), read what it prints and how it exits,
// and read the text of the PDF it writes with PyMuPDF.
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

// Name refused
// Given a text `Dvořák` in the default font (no [style] font, no
//   fontfile; a real one-page source PDF; it is the second [[text]],
//   the first being a plain "DUPONT"),
// When I run `fill-pdf`,
// Then one line names the entry and `ř`, no PDF is written, and the
//   exit status is 1.
//
// Clauses, and what fails if a change gets each wrong:
// - Given, default font: the description names no font and no
//   fontfile, so helv is used.
// - one line: exactly one stderr line starts with "fill-pdf: " (today
//   none: the PDF is written with a dot for ř, exit 0).
// - names the entry: the line holds "[[text]] #2", as every other
//   entry line of fill-pdf does; a line naming #1 (the plain entry) or
//   no entry fails here.
// - and `ř`: the same line holds ř.
// - no PDF written: form-filled.pdf does not exist after the run.
// - exit status 1; no traceback in either stream.
// Cheapest wrong change: refusing any non-ASCII character in the first
//   entry, or naming the text without its entry; refused by "#2". A
//   check that refuses every non-ASCII character is refused by the
//   "Western accents" test.
test('fill-pdf refuses Dvořák in the default font, naming the entry and ř, writes no PDF and exits 1', async () => {
  const dir = await writeForm('fill-pdf-chars-name-', {
    entries: [...PLAIN_TEXT,
      '[[text]]', 'page = 1', 'x = 100', 'y = 130', 'text = "Dvořák"'],
  });

  const run = fillPdf(dir);

  const lines = errorLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[text]] #2');
  expect(lines[0]).toContain('ř');
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(false);
  expect(run.status).toBe(1);
  expect(run.stderr + run.stdout).not.toContain('Traceback');
});

// Dry run too
// Given the same description (Dvořák, second [[text]], default font),
// When I run `fill-pdf --dry-run`,
// Then it prints the same line and exits 1.
//
// Clauses:
// - the same line: the dry run prints exactly one `fill-pdf:` line,
//   naming "[[text]] #2" and ř, equal character for character to the
//   one line of the real run on the same description.
// - exits 1: the dry run's status is 1 (today 0).
// Cheapest wrong change: checking in the real run only; the dry run
//   then prints no line and exits 0.
test('fill-pdf --dry-run prints the same line for Dvořák in the default font and exits 1', async () => {
  const dir = await writeForm('fill-pdf-chars-dry-', {
    entries: [...PLAIN_TEXT,
      '[[text]]', 'page = 1', 'x = 100', 'y = 130', 'text = "Dvořák"'],
  });

  const dry = fillPdf(dir, ['--dry-run']);
  const real = fillPdf(dir);

  const dryLines = errorLinesOf(dry);
  expect(dryLines, `dry run stderr was:\n${dry.stderr}`).toHaveLength(1);
  expect(dryLines[0]).toContain('[[text]] #2');
  expect(dryLines[0]).toContain('ř');
  const realLines = errorLinesOf(real);
  expect(realLines, `real run stderr was:\n${real.stderr}`).toHaveLength(1);
  expect(dryLines[0]).toBe(realLines[0]);
  expect(dry.status).toBe(1);
  expect(dry.stderr + dry.stdout).not.toContain('Traceback');
});

// Mark refused
// Given a box whose mark is `✓` in the default font (the second
//   [[check]], the first marked with the default X; a [[text]] too),
// When I run `fill-pdf --dry-run`,
// Then one line names the entry and `✓`, and the exit status is 1.
//
// Clauses:
// - Given, default font: no font, no fontfile in the description.
// - one line: exactly one `fill-pdf:` line on stderr (today none).
// - names the entry: the line holds "[[check]] #2"; naming the text
//   or the first box fails here.
// - and `✓`: the same line holds ✓.
// - exit status 1 (today 0); no traceback.
// Cheapest wrong change: checking [[text]] only; the mark passes.
test('fill-pdf --dry-run refuses the mark ✓ in the default font, naming the entry and ✓, and exits 1', async () => {
  const dir = await writeForm('fill-pdf-chars-mark-', {
    entries: [...PLAIN_TEXT,
      '[[check]]', 'page = 1', 'x = 50', 'y = 50', '',
      '[[check]]', 'page = 1', 'x = 50', 'y = 80', 'mark = "✓"'],
  });

  const run = fillPdf(dir, ['--dry-run']);

  const lines = errorLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[check]] #2');
  expect(lines[0]).toContain('✓');
  expect(run.status).toBe(1);
  expect(run.stderr + run.stdout).not.toContain('Traceback');
});

// Own font
// Given the text `Dvořák, 12 €` with a font file that holds these
//   characters (DejaVu Sans from the machine when it has it, else the
//   Nimbus Sans PyMuPDF carries; either is checked to hold ř and €
//   before the run), named by `fontfile` under [style],
// When I run `fill-pdf`,
// Then the PDF reads `Dvořák, 12 €`, as today.
//
// Clauses:
// - Given, the file holds ř and €: asserted with PyMuPDF's has_glyph
//   while it is written beside the description.
// - the PDF is written: status 0, no `fill-pdf:` line.
// - reads `Dvořák, 12 €`: page 1's extracted text holds it whole. A
//   change refusing these characters with a fontfile, or painting a
//   dot, fails here.
// Cheapest wrong change: checking the characters against helv even
//   with a fontfile; refused, the run exits 1.
// Guard: passes today and must keep passing.
test('fill-pdf writes Dvořák, 12 € with a font file that holds them', async () => {
  const dir = await writeForm('fill-pdf-chars-own-', {
    style: ['fontfile = "own-font.ttf"'],
    entries: ['[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "Dvořák, 12 €"'],
  });
  const font = spawnSync('python3', ['-c', [
    'import os, sys, pymupdf',
    'paths = ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",',
    '         "/usr/share/fonts/dejavu/DejaVuSans.ttf",',
    '         "/usr/share/fonts/TTF/DejaVuSans.ttf",',
    '         "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans.ttf"]',
    'found = [p for p in paths if os.path.isfile(p)]',
    'data = open(found[0], "rb").read() if found else pymupdf.Font("helv").buffer',
    'f = pymupdf.Font(fontbuffer=data)',
    'assert f.has_glyph(0x159) and f.has_glyph(0x20AC), "font lacks r-caron or euro"',
    'open(sys.argv[1], "wb").write(data)',
  ].join('\n'), join(dir, 'own-font.ttf')], { encoding: 'utf8' });
  expect(font.status, font.stderr).toBe(0);

  const run = fillPdf(dir);

  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(errorLinesOf(run)).toHaveLength(0);
  expect(pdfText(join(dir, 'form-filled.pdf'))).toContain('Dvořák, 12 €');
});

// Western accents
// Given the text `Zoë Müller` in the default font (no font, no
//   fontfile),
// When I run `fill-pdf`,
// Then the PDF reads `Zoë Müller`, as today.
//
// Clauses:
// - Given, default font: the description names none.
// - the PDF is written: status 0, no `fill-pdf:` line.
// - reads `Zoë Müller`: page 1's extracted text holds it whole.
// Cheapest wrong change: refusing every non-ASCII character; refused,
//   the run exits 1 and writes nothing.
// Guard: passes today and must keep passing.
test('fill-pdf writes Zoë Müller in the default font', async () => {
  const dir = await writeForm('fill-pdf-chars-western-', {
    entries: ['[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "Zoë Müller"'],
  });

  const run = fillPdf(dir);

  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(errorLinesOf(run)).toHaveLength(0);
  expect(pdfText(join(dir, 'form-filled.pdf'))).toContain('Zoë Müller');
});
