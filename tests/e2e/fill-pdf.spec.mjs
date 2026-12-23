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

// A fresh folder holding a real one-page form.pdf and form.toml naming
// it, output form-filled.pdf (never created beforehand), one [[text]]
// on page 1 whose `x` is the TOML literal given, and the [style] lines
// given. Returns the folder.
async function writeStyledForm(prefix, { style = [], x = '100' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  writeFileSync(join(dir, 'form.pdf'), await doc.save());
  const lines = ['source = "form.pdf"', 'output = "form-filled.pdf"', ''];
  if (style.length) lines.push('[style]', ...style, '');
  lines.push('[[text]]', 'page = 1', `x = ${x}`, 'y = 100', 'text = "DUPONT"', '');
  writeFileSync(join(dir, 'form.toml'), lines.join('\n'));
  return dir;
}

// Runs bin/fill-pdf on <dir>/form.toml, with the flags given first.
function fillPdf(dir, flags = []) {
  return spawnSync('python3', [FILL_PDF, ...flags, join(dir, 'form.toml')], {
    encoding: 'utf8',
  });
}

// Text where a number goes
// Given a [[text]] entry with x = "ten" (a real one-page source PDF,
//   nothing else wrong),
// When I run `fill-pdf --dry-run` on it,
// Then it prints one `fill-pdf:` line naming entry 1 and the field `x`,
//   exits 1, and prints no traceback.
//
// Clauses, and what fails if a change gets each wrong:
// - Given, x is a string: the description writes x = "ten"; y, page and
//   text are valid, so only x is wrong.
// - one `fill-pdf:` line: exactly one stderr line starts with it (today
//   none: the dry run never looks at x and exits 0).
// - naming entry 1: once the folder's path is taken out, the line holds
//   a 1 standing alone (as in "#1"), not inside 100 or another number.
// - naming the field x: the same line holds x as a word of its own (as
//   in 'x'), not the x of "text".
// - exits 1: status is 1.
// - no traceback: neither stream holds "Traceback".
// Cheapest wrong change: a check printing "fill-pdf: invalid [[text]]"
// with neither the entry nor the field; refused by the two naming checks.
test('fill-pdf --dry-run names entry 1 and its field x when x is text, and exits 1', async () => {
  const dir = await writeStyledForm('fill-pdf-textx-', { x: '"ten"' });

  const run = fillPdf(dir, ['--dry-run']);

  const errorLines = errorLinesOf(run);
  expect(errorLines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  const line = errorLines[0].split(dir).join('');
  expect(line, `the line was:\n${errorLines[0]}`).toMatch(/(^|[^0-9])1([^0-9]|$)/);
  expect(line, `the line was:\n${errorLines[0]}`).toMatch(/(^|[^A-Za-z0-9_])x([^A-Za-z0-9_]|$)/);
  expect(run.status).toBe(1);
  expect(run.stderr).not.toContain('Traceback');
  expect(run.stdout).not.toContain('Traceback');
});

// Colour out of range
// Given ink = [2, 0, 0] under [style] (a real source PDF, one valid
//   [[text]]),
// When I run `fill-pdf --dry-run`,
// Then it prints one `fill-pdf:` line naming `ink`, exits 1, and prints
//   no traceback.
//
// Clauses:
// - Given, a component above 1: ink = [2, 0, 0]; three values, so only
//   the range is wrong.
// - one `fill-pdf:` line: exactly one stderr line starts with it (today
//   none: the dry run exits 0).
// - naming ink: once the folder's path is taken out, the line holds
//   the word ink.
// - exits 1; no traceback in either stream.
// Cheapest wrong change: a line "fill-pdf: invalid style" without the
// key; refused by the ink check.
test('fill-pdf --dry-run names ink when a colour is out of range, and exits 1', async () => {
  const dir = await writeStyledForm('fill-pdf-ink-', { style: ['ink = [2, 0, 0]'] });

  const run = fillPdf(dir, ['--dry-run']);

  const errorLines = errorLinesOf(run);
  expect(errorLines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  const line = errorLines[0].split(dir).join('');
  expect(line, `the line was:\n${errorLines[0]}`).toMatch(/\bink\b/);
  expect(run.status).toBe(1);
  expect(run.stderr).not.toContain('Traceback');
  expect(run.stdout).not.toContain('Traceback');
});

// Font with no file
// Given font = "nosuchfont" under [style] and no fontfile (a real
//   source PDF, one valid [[text]]),
// When I run `fill-pdf --dry-run`,
// Then it prints one `fill-pdf:` line naming the font, exits 1, and
//   prints no traceback.
//
// Clauses:
// - Given, no fontfile anywhere: the description has none, so the
//   name alone is what is wrong.
// - one `fill-pdf:` line: exactly one stderr line starts with it (today
//   none: the dry run exits 0).
// - naming the font: the line holds nosuchfont.
// - exits 1; no traceback in either stream.
// Cheapest wrong change: a line "fill-pdf: unknown font" without the
// name; refused by the name check.
test('fill-pdf --dry-run names a font that has no file, and exits 1', async () => {
  const dir = await writeStyledForm('fill-pdf-font-', { style: ['font = "nosuchfont"'] });

  const run = fillPdf(dir, ['--dry-run']);

  const errorLines = errorLinesOf(run);
  expect(errorLines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(errorLines[0]).toContain('nosuchfont');
  expect(run.status).toBe(1);
  expect(run.stderr).not.toContain('Traceback');
  expect(run.stdout).not.toContain('Traceback');
});

// Same answer from the real run
// Given each of the three descriptions above (x = "ten"; ink =
//   [2, 0, 0]; font = "nosuchfont" with no fontfile),
// When I run `fill-pdf` without --dry-run,
// Then it prints the same line, exits 1, and writes no PDF.
//
// Clauses, for each description:
// - the same line: the dry run on that description prints exactly one
//   `fill-pdf:` line, and the real run prints exactly one, equal to it
//   character for character (today the dry run prints none, and the
//   real run a traceback or a written PDF).
// - exits 1: the real run's status is 1.
// - writes no PDF: form-filled.pdf does not exist after the real run.
// - no traceback in either stream of the real run.
// Cheapest wrong change: checking in the real run only; refused, the
// dry run then prints no line to compare.
test('fill-pdf without --dry-run prints the dry run line for each wrong value, exits 1 and writes no PDF', async () => {
  const cases = [
    { name: 'text where a number goes', prefix: 'fill-pdf-same-x-', x: '"ten"' },
    { name: 'colour out of range', prefix: 'fill-pdf-same-ink-', style: ['ink = [2, 0, 0]'] },
    { name: 'font with no file', prefix: 'fill-pdf-same-font-', style: ['font = "nosuchfont"'] },
  ];
  for (const c of cases) {
    const dir = await writeStyledForm(c.prefix, { style: c.style, x: c.x });

    const dry = fillPdf(dir, ['--dry-run']);
    const real = fillPdf(dir);

    const dryLines = errorLinesOf(dry);
    const realLines = errorLinesOf(real);
    expect(dryLines, `${c.name}, dry run stderr was:\n${dry.stderr}`).toHaveLength(1);
    expect(realLines, `${c.name}, real run stderr was:\n${real.stderr}`).toHaveLength(1);
    expect(realLines[0], c.name).toBe(dryLines[0]);
    expect(real.status, c.name).toBe(1);
    expect(existsSync(join(dir, 'form-filled.pdf')), c.name).toBe(false);
    expect(real.stderr, c.name).not.toContain('Traceback');
    expect(real.stdout, c.name).not.toContain('Traceback');
  }
});

// Built-in fonts still work
// Given font set in turn to helv, Helvetica, HeBo, tibo, zadb, symb and
//   china-s under [style], with no fontfile (a real source PDF, one
//   valid [[text]]); and, since no name that works today may be
//   refused, the other names seen working: TIRO (in capitals), cour,
//   hebo, zapfdingbats, china-t, japan and korea,
// When I run `fill-pdf`,
// Then the PDF is written, as today.
//
// Clauses, for each name:
// - Given, no fontfile: the description has none.
// - Given, any case: Helvetica, HeBo and TIRO in capitals beside
//   lower-case names, so a check that compares case-sensitively, or
//   against a short list of names, fails on one of them.
// - the PDF is written: status 0, and form-filled.pdf exists and opens
//   with "%PDF". A change refusing any of these names fails here.
// Cheapest wrong change: refusing every name outside the scenario's
// seven; refused by tiro, cour, korea and the others.
// Guard: passes today and must keep passing.
test('fill-pdf writes the PDF with each built-in font name and no fontfile', async () => {
  const { readFileSync } = await import('node:fs');
  const fonts = [
    'helv', 'Helvetica', 'HeBo', 'tibo', 'zadb', 'symb', 'china-s',
    'TIRO', 'cour', 'hebo', 'zapfdingbats', 'china-t', 'japan', 'korea',
  ];
  for (const font of fonts) {
    const dir = await writeStyledForm('fill-pdf-builtin-', { style: [`font = "${font}"`] });

    const run = fillPdf(dir);

    expect(run.status, `${font}, stderr was:\n${run.stderr}`).toBe(0);
    const output = join(dir, 'form-filled.pdf');
    expect(existsSync(output), font).toBe(true);
    expect(readFileSync(output).subarray(0, 4).toString('latin1'), font).toBe('%PDF');
  }
});

// A valid description
// Given a valid description of a real PDF (one-page form.pdf, one
//   [[text]] on page 1, and under [style] an ink the person set,
//   ink = [0, 0, 1]: whole numbers, on both bounds of the range),
// When I run `fill-pdf --dry-run`,
// Then it exits 0 as today.
//
// Clauses:
// - Given, a valid ink on the bounds: a range check that refuses 0 or
//   1, or integer components, refuses this description and fails here.
// - exits 0: status is 0; a change refusing a valid description fails.
// - no `fill-pdf:` line on stderr, and nothing is written (the dry run
//   leaves form-filled.pdf absent).
// Cheapest wrong change: checking 0 < c < 1; refused by the 0 and 1.
// Guard: passes today and must keep passing.
test('fill-pdf --dry-run exits 0 on a valid description', async () => {
  const dir = await writeStyledForm('fill-pdf-valid-', { style: ['ink = [0, 0, 1]'] });

  const run = fillPdf(dir, ['--dry-run']);

  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(errorLinesOf(run)).toHaveLength(0);
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(false);
});

// Older Python
// Given a Python with no `tomllib` module (the runner's python3, with
//   a folder on PYTHONPATH holding a tomllib.py that raises
//   ModuleNotFoundError, so `import tomllib` fails as on Python 3.10),
// When I run `fill-pdf` on any description (a valid one: real one-page
//   form.pdf, one [[text]]),
// Then it prints one `fill-pdf:` line naming Python 3.11 and the
//   version in use, exits 1, and prints no traceback.
//
// Clauses, and what fails if a change gets each wrong:
// - Given, no tomllib: the fake module shadows the standard one; the
//   description is valid, so only the missing module can stop it.
// - one `fill-pdf:` line: exactly one stderr line starts with it
//   (today none: an ImportError traceback).
// - naming Python 3.11: that line holds the word "Python" and a 3.11
//   standing alone (not 3.110 nor 13.11), in any order, so "Python
//   3.11 or newer" and "this is Python 3.12; fill-pdf needs 3.11 or
//   newer" both pass.
// - and the version in use: the same line, with that 3.11 taken out,
//   still holds the running interpreter's major.minor (asked of that
//   same python3), so a line naming only the required version fails.
// - exits 1: status is 1.
// - no traceback: neither stream holds "Traceback".
// Cheapest wrong change: checking sys.version_info only; the runner's
//   Python is new enough, so the import still fails with a traceback.
test('fill-pdf without tomllib names Python 3.11 and the version in use in one line, and exits 1', async () => {
  const dir = await writeStyledForm('fill-pdf-oldpython-');
  const fake = mkdtempSync(join(tmpdir(), 'fill-pdf-no-tomllib-'));
  writeFileSync(join(fake, 'tomllib.py'),
    "raise ModuleNotFoundError(\"No module named 'tomllib'\", name='tomllib')\n");
  const version = spawnSync('python3', ['-c',
    'import sys; print(f"{sys.version_info[0]}.{sys.version_info[1]}")'],
    { encoding: 'utf8' }).stdout.trim();
  expect(version).toMatch(/^\d+\.\d+$/);

  const run = spawnSync('python3', [FILL_PDF, join(dir, 'form.toml')], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONPATH: fake },
  });

  const errorLines = errorLinesOf(run);
  expect(errorLines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  const line = errorLines[0];
  expect(line, `the line was:\n${line}`).toMatch(/\bPython\b/);
  expect(line, `the line was:\n${line}`).toMatch(/(^|[^0-9.])3\.11(?![0-9])/);
  const [major, minor] = version.split('.');
  const rest = line.replace(/(^|[^0-9.])3\.11(?![0-9])/, '$1');
  expect(rest, `the line was:\n${line}`).toMatch(
    new RegExp(`(^|[^0-9.])${major}\\.${minor}(?![0-9])`));
  expect(run.status).toBe(1);
  expect(run.stderr).not.toContain('Traceback');
  expect(run.stdout).not.toContain('Traceback');
});
