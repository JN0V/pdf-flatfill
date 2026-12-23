// The command-line engine, bin/fill-pdf, run as a person runs it in a
// terminal. These tests start it with python3 (PyMuPDF installed, as in
// CI) and read what it prints and how it exits.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;

// Missing output folder
// Given a description whose `output` is in a folder that does not exist
//   (a real one-page source PDF next to it, one text to paint, so every
//   check before the save passes and only the folder is wrong),
// When I run `fill-pdf` on it,
// Then it prints one `fill-pdf:` line naming that folder, exits 1, and
//   prints no traceback.
//
// Clauses, and what fails if a change gets each wrong:
// - Given, the folder does not exist: a fresh temporary directory, the
//   folder name never created (asserted before the run).
// - Given, nothing else is wrong: valid source PDF, valid [[text]].
// - one `fill-pdf:` line: exactly one stderr line starts with
//   "fill-pdf: " (today none: PyMuPDF's exception is printed instead).
// - naming that folder: once the output file's full path is taken out
//   of that line, the folder's path, <description dir>/no-such-folder,
//   must still stand in it. A line that names only the output file
//   (or repeats PyMuPDF's message about the file) fails here.
// - exits 1: the exit status is 1, not 0 nor 2.
// - no traceback: neither stdout nor stderr holds "Traceback".
// Cheapest wrong change: wrapping doc.save in a catch-all that prints
// "fill-pdf: cannot write <output>: <exc>"; the folder check, with the
// output path removed, refuses it.
test('fill-pdf names the missing output folder in one line and exits 1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-outdir-'));
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  writeFileSync(join(dir, 'form.pdf'), await doc.save());
  writeFileSync(join(dir, 'form.toml'), [
    'source = "form.pdf"',
    'output = "no-such-folder/form-filled.pdf"',
    '',
    '[[text]]',
    'page = 1',
    'x = 100',
    'y = 100',
    'text = "DUPONT"',
    '',
  ].join('\n'));
  const folder = join(dir, 'no-such-folder');
  const outputPath = join(folder, 'form-filled.pdf');
  expect(existsSync(folder)).toBe(false);

  const run = spawnSync('python3', [FILL_PDF, join(dir, 'form.toml')], {
    encoding: 'utf8',
  });

  const errorLines = run.stderr.split('\n').filter((line) => line.startsWith('fill-pdf: '));
  expect(errorLines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  const withoutOutputPath = errorLines[0].split(outputPath).join('');
  expect(withoutOutputPath, `the line was:\n${errorLines[0]}`).toContain(folder);
  expect(run.status).toBe(1);
  expect(run.stderr).not.toContain('Traceback');
  expect(run.stdout).not.toContain('Traceback');
});

// A description in a fresh temporary folder: `source` and `output` as
// given, one [[text]] on page 1, so nothing else in it is wrong.
function writeDescription(dir, source, output) {
  writeFileSync(join(dir, 'form.toml'), [
    `source = "${source}"`,
    `output = "${output}"`,
    '',
    '[[text]]',
    'page = 1',
    'x = 100',
    'y = 100',
    'text = "DUPONT"',
    '',
  ].join('\n'));
}

// The stderr lines that start with "fill-pdf: ".
function errorLinesOf(run) {
  return run.stderr.split('\n').filter((line) => line.startsWith('fill-pdf: '));
}

// Output is the source
// Given a description whose `output` and `source` are the same file
//   (a real one-page PDF, form.pdf, named by both keys),
// When I run `fill-pdf --force` on it,
// Then it prints one `fill-pdf:` line saying so, exits 1, prints no
//   traceback, and the source is unchanged.
//
// Clauses, and what fails if a change gets each wrong:
// - Given, same file: both keys read "form.pdf"; --force so the
//   "already exists" refusal is not what stops it.
// - one `fill-pdf:` line: exactly one stderr line starts with it
//   (today PyMuPDF's save-to-original error is printed as a traceback).
// - saying so: that line names the file's path, and, once that path is
//   taken out of it, still says the output is the source or the same
//   file (the word "source" or "same", any case). A line that only says
//   it cannot write the output, or repeats PyMuPDF's "save to original
//   must be incremental", fails here.
// - exits 1: status is 1.
// - no traceback: neither stream holds "Traceback".
// - source unchanged: its bytes after the run equal those before.
// Cheapest wrong change: a catch-all around doc.save printing
// "fill-pdf: cannot write <output>: <exc>"; refused by the check that
// the line says the output is the source.
test('fill-pdf refuses an output that is the source in one line and exits 1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-same-'));
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  const before = Buffer.from(await doc.save());
  const sourcePath = join(dir, 'form.pdf');
  writeFileSync(sourcePath, before);
  writeDescription(dir, 'form.pdf', 'form.pdf');

  const run = spawnSync('python3', [FILL_PDF, '--force', join(dir, 'form.toml')], {
    encoding: 'utf8',
  });

  const errorLines = errorLinesOf(run);
  expect(errorLines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(errorLines[0]).toContain(sourcePath);
  const withoutPath = errorLines[0].split(sourcePath).join('');
  expect(withoutPath, `the line was:\n${errorLines[0]}`).toMatch(/source|same/i);
  expect(run.status).toBe(1);
  expect(run.stderr).not.toContain('Traceback');
  expect(run.stdout).not.toContain('Traceback');
  const { readFileSync } = await import('node:fs');
  expect(Buffer.compare(readFileSync(sourcePath), before)).toBe(0);
});

// Source is not a PDF
// Given a description whose `source` is a text file (notes.txt, plain
//   words in it; output a fresh name in the same folder),
// When I run `fill-pdf` on it,
// Then it prints one `fill-pdf:` line naming that file, exits 1, and
//   prints no traceback.
//
// Clauses:
// - Given, a text file: notes.txt holds plain text, nothing else wrong.
// - one `fill-pdf:` line: exactly one stderr line starts with it.
// - naming that file: the line holds the source's full path.
// - exits 1; no traceback in either stream.
// Cheapest wrong change: a catch-all printing "fill-pdf: error" with no
// path; refused by the path check.
test('fill-pdf names a source that is not a PDF in one line and exits 1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-notpdf-'));
  const sourcePath = join(dir, 'notes.txt');
  writeFileSync(sourcePath, 'These are notes, not a PDF.\n');
  writeDescription(dir, 'notes.txt', 'form-filled.pdf');

  const run = spawnSync('python3', [FILL_PDF, join(dir, 'form.toml')], {
    encoding: 'utf8',
  });

  const errorLines = errorLinesOf(run);
  expect(errorLines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(errorLines[0]).toContain(sourcePath);
  expect(run.status).toBe(1);
  expect(run.stderr).not.toContain('Traceback');
  expect(run.stdout).not.toContain('Traceback');
});

// Unpack of a file that is not a PDF
// Given a text file (notes.txt, plain words in it),
// When I run `fill-pdf --unpack` on it,
// Then it prints one `fill-pdf:` line naming that file, exits 1, and
//   prints no traceback.
//
// Clauses:
// - Given, a text file that exists: so "PDF not found" is not the cause.
// - one `fill-pdf:` line; naming that file: the line holds its path.
// - exits 1; no traceback in either stream.
// Cheapest wrong change: a catch-all line without the path; refused.
test('fill-pdf --unpack names a file that is not a PDF in one line and exits 1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-unpack-notpdf-'));
  const filePath = join(dir, 'notes.txt');
  writeFileSync(filePath, 'These are notes, not a PDF.\n');

  const run = spawnSync('python3', [FILL_PDF, '--unpack', filePath], {
    encoding: 'utf8',
  });

  const errorLines = errorLinesOf(run);
  expect(errorLines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(errorLines[0]).toContain(filePath);
  expect(run.status).toBe(1);
  expect(run.stderr).not.toContain('Traceback');
  expect(run.stdout).not.toContain('Traceback');
});

// Output is a folder
// Given a description whose `output` is `.` (a real one-page source PDF
//   beside it, one text to paint),
// When I run `fill-pdf --force` on it,
// Then it prints one `fill-pdf:` line naming the output, exits 1, and
//   prints no traceback.
//
// Clauses:
// - Given, output `.`: the description's own folder; --force so the
//   "already exists" refusal is not what stops it.
// - one `fill-pdf:` line: exactly one stderr line starts with it.
// - naming the output: once the source's and the description's full
//   paths are taken out of the line, the folder's path (the output as
//   resolved, with or without a trailing "/.") must still stand in it.
//   A line naming only the source or the description fails here.
// - exits 1; no traceback in either stream.
// Cheapest wrong change: a catch-all around doc.save printing
// "fill-pdf: cannot fill <source>: <exc>"; refused once the source's
// path is taken out.
test('fill-pdf names an output that is a folder in one line and exits 1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-outfolder-'));
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  writeFileSync(join(dir, 'form.pdf'), await doc.save());
  writeDescription(dir, 'form.pdf', '.');

  const run = spawnSync('python3', [FILL_PDF, '--force', join(dir, 'form.toml')], {
    encoding: 'utf8',
  });

  const errorLines = errorLinesOf(run);
  expect(errorLines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  const withoutOtherPaths = errorLines[0]
    .split(join(dir, 'form.pdf')).join('')
    .split(join(dir, 'form.toml')).join('');
  expect(withoutOtherPaths, `the line was:\n${errorLines[0]}`).toContain(dir);
  expect(run.status).toBe(1);
  expect(run.stderr).not.toContain('Traceback');
  expect(run.stdout).not.toContain('Traceback');
});
