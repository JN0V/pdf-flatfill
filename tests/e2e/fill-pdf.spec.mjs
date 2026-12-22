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
