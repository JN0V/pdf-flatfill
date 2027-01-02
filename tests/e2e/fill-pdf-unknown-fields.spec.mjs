// bin/fill-pdf and the names it does not know: a field of an entry or
// of [style], a value or a table at the top of the description that
// fill-pdf never reads is reported by one warning line on stderr
// ("fill-pdf: warning: ..."), and the run goes on: the exit status does
// not change and the real run still writes the PDF.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { ARTIFACTS, PNG_BYTES } from './fixtures.mjs';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;
const README_CLI = new URL('../../README-cli-usage.md', import.meta.url).pathname;
const WARNING = 'fill-pdf: warning: ';
const TOP_KNOWN = '(known: source, output, style, text, check, image, mask)';

// A folder holding a one-page form.pdf and form.toml naming it (output
// form-filled.pdf, never created beforehand), followed by the lines
// given (top-level keys first, then tables).
async function writeForm(prefix, lines) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  writeFileSync(join(dir, 'form.pdf'), await doc.save());
  writeFileSync(join(dir, 'form.toml'),
    ['source = "form.pdf"', 'output = "form-filled.pdf"', ...lines, ''].join('\n'));
  return dir;
}

function fillPdf(dir, flags = [], file = 'form.toml') {
  return spawnSync('python3', [FILL_PDF, ...flags, join(dir, file)], {
    encoding: 'utf8',
    env: { ...process.env, PYTHONIOENCODING: 'utf-8' },
  });
}

// The stderr lines that are warnings.
function warningsOf(run) {
  return run.stderr.split('\n').filter((line) => line.startsWith(WARNING));
}

const TEXT_ENTRY = ['', '[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DUPONT"'];

// Misspelled field of an entry
// Given a description whose [[mask]] says colour where color is meant,
// When I run fill-pdf form.toml --dry-run,
// Then stderr holds the line
//   fill-pdf: warning: [[mask]] #1: unknown field 'colour' is ignored (known: page, rect, color, z, note)
//   and the exit status is 0.
// Clauses:
// - Given, colour in the first [[mask]] (the setup; a valid [[text]] too).
// - the line, whole: one stderr line equal to it, character for
//   character (entry name and number, the field, the known list in order).
// - exit status 0: status (a refusal fails here).
// Cheapest wrong change: refusing the unknown field (exit 1), or a
//   warning without the entry or the list; refused by the exact line
//   and the status.
test('the dry run warns of an unknown field colour in a [[mask]] and exits 0', async () => {
  const dir = await writeForm('fill-pdf-unknown-mask-', [...TEXT_ENTRY,
    '', '[[mask]]', 'page = 1', 'rect = [60, 200, 300, 224]', 'colour = [1, 1, 1]']);
  const run = fillPdf(dir, ['--dry-run']);
  expect(warningsOf(run), `stderr was:\n${run.stderr}`).toContain(
    "fill-pdf: warning: [[mask]] #1: unknown field 'colour' is ignored (known: page, rect, color, z, note)");
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
});

// Misspelled field of an entry, the other kinds of entry
// Given a description whose first [[check]] says marks where mark is
//   meant and whose first [[image]] says keep_ratio where
//   keep_proportion is meant,
// When I run fill-pdf form.toml --dry-run,
// Then stderr holds, each with its own kind's known list,
//   fill-pdf: warning: [[check]] #1: unknown field 'marks' is ignored (known: page, x, y, mark, size, ink, font, fontfile, z, note)
//   fill-pdf: warning: [[image]] #1: unknown field 'keep_ratio' is ignored (known: page, rect, file, keep_proportion, z, note)
//   and the exit status is 0.
// Clauses:
// - Given, marks in the first [[check]], keep_ratio in the first
//   [[image]] (a real PNG beside it).
// - the [[check]] line, whole: its kind, #1, the field, its list.
// - the [[image]] line, whole: its kind, #1, the field, its list.
// - exit status 0: status.
// Cheapest wrong change: checking only [[mask]] and [[text]]; neither
//   line is printed.
test('the dry run warns of an unknown field in a [[check]] and in an [[image]] and exits 0', async () => {
  const dir = await writeForm('fill-pdf-unknown-check-image-', [...TEXT_ENTRY,
    '', '[[check]]', 'page = 1', 'x = 50', 'y = 50', 'marks = "X"',
    '', '[[image]]', 'page = 1', 'rect = [400, 200, 550, 350]', 'file = "sign.png"',
    'keep_ratio = true']);
  writeFileSync(join(dir, 'sign.png'), PNG_BYTES);
  const run = fillPdf(dir, ['--dry-run']);
  const warnings = warningsOf(run);
  expect(warnings, `stderr was:\n${run.stderr}`).toContain(
    "fill-pdf: warning: [[check]] #1: unknown field 'marks' is ignored (known: page, x, y, mark, size, ink, font, fontfile, z, note)");
  expect(warnings, `stderr was:\n${run.stderr}`).toContain(
    "fill-pdf: warning: [[image]] #1: unknown field 'keep_ratio' is ignored (known: page, rect, file, keep_proportion, z, note)");
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
});

// Misspelled table
// Given a description with a [[checks]] table,
// When I run the dry run,
// Then stderr holds
//   fill-pdf: warning: unknown table 'checks' is ignored (known: source, output, style, text, check, image, mask)
// Clauses:
// - Given, [[checks]] (a list of tables) beside a valid [[text]].
// - the line, whole: called a table, named checks, the top list.
// Cheapest wrong change: calling every top name a field; refused by
//   the exact line.
test('the dry run warns of an unknown table checks', async () => {
  const dir = await writeForm('fill-pdf-unknown-table-', [...TEXT_ENTRY,
    '', '[[checks]]', 'page = 1', 'x = 50', 'y = 50']);
  const run = fillPdf(dir, ['--dry-run']);
  expect(warningsOf(run), `stderr was:\n${run.stderr}`).toContain(
    `fill-pdf: warning: unknown table 'checks' is ignored ${TOP_KNOWN}`);
});

// Misspelled style field
// Given [style] with fontsize = 14,
// When I run the dry run,
// Then stderr holds
//   fill-pdf: warning: [style]: unknown field 'fontsize' is ignored (known: ink, font, fontfile, size)
// Clauses:
// - Given, fontsize under [style] (a valid [[text]] too).
// - the line, whole: [style] named, fontsize, the style's own list.
// Cheapest wrong change: checking entries only; [style] gives no line.
test('the dry run warns of an unknown field fontsize in [style]', async () => {
  const dir = await writeForm('fill-pdf-unknown-style-', ['', '[style]', 'fontsize = 14', ...TEXT_ENTRY]);
  const run = fillPdf(dir, ['--dry-run']);
  expect(warningsOf(run), `stderr was:\n${run.stderr}`).toContain(
    "fill-pdf: warning: [style]: unknown field 'fontsize' is ignored (known: ink, font, fontfile, size)");
});

// Unknown value at the top
// Given a description with title = "Tax form" above [style],
// When I run the dry run,
// Then stderr holds
//   fill-pdf: warning: unknown field 'title' is ignored (known: source, output, style, text, check, image, mask)
// Clauses:
// - Given, title a plain value at the top, above [style].
// - the line, whole: called a field (not a table), named title.
// Cheapest wrong change: calling every top name a table; refused by
//   the exact line.
test('the dry run warns of an unknown field title at the top', async () => {
  const dir = await writeForm('fill-pdf-unknown-top-',
    ['title = "Tax form"', '', '[style]', 'size = 12', ...TEXT_ENTRY]);
  const run = fillPdf(dir, ['--dry-run']);
  expect(warningsOf(run), `stderr was:\n${run.stderr}`).toContain(
    `fill-pdf: warning: unknown field 'title' is ignored ${TOP_KNOWN}`);
});

// The four misspellings above in one description.
const EXAMPLE = [
  'title = "Tax form"',
  '', '[style]', 'fontsize = 14',
  ...TEXT_ENTRY,
  '', '[[mask]]', 'page = 1', 'rect = [60, 200, 300, 224]', 'colour = [1, 1, 1]',
  '', '[[checks]]', 'page = 1', 'x = 50', 'y = 50',
];
const EXAMPLE_WARNINGS = [
  "fill-pdf: warning: [[mask]] #1: unknown field 'colour' is ignored (known: page, rect, color, z, note)",
  `fill-pdf: warning: unknown table 'checks' is ignored ${TOP_KNOWN}`,
  "fill-pdf: warning: [style]: unknown field 'fontsize' is ignored (known: ink, font, fontfile, size)",
  `fill-pdf: warning: unknown field 'title' is ignored ${TOP_KNOWN}`,
];

// The real run too
// Given the description of the example (colour in [[mask]], a
//   [[checks]] table, fontsize in [style], title at the top),
// When I run fill-pdf form.toml,
// Then the same four warning lines are printed, the PDF is written and
//   the exit status is 0.
// Clauses:
// - the same four lines: exactly four warning lines, each of the four
//   above, and the same set as the dry run prints on it.
// - the PDF is written: form-filled.pdf exists.
// - exit status 0: status.
// Cheapest wrong change: warning in the dry run only; the real run
//   prints none and fails on the count.
test('the real run prints the same four warnings, writes the PDF and exits 0', async () => {
  const dir = await writeForm('fill-pdf-unknown-real-', EXAMPLE);
  const real = fillPdf(dir);
  const warnings = warningsOf(real);
  expect([...warnings].sort(), `stderr was:\n${real.stderr}`).toEqual([...EXAMPLE_WARNINGS].sort());
  expect(real.status, `stderr was:\n${real.stderr}`).toBe(0);
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(true);
  const dry = fillPdf(dir, ['--dry-run']);
  expect([...warningsOf(dry)].sort()).toEqual([...warnings].sort());
});

// One line each
// Given two unknown fields in one entry (width, then align, in the
//   first [[text]]: not in alphabetical order),
// When I run the dry run,
// Then each gets its own line, in the order of the file.
// Clauses:
// - each its own line: exactly two warning lines, each naming one field
//   (a single line listing both fails).
// - in the order of the file: width's line first, align's second (a
//   sorted list fails).
// Cheapest wrong change: one line for the entry naming both; refused
//   by the two exact lines.
test('the dry run gives two unknown fields of one entry a line each, in the order of the file', async () => {
  const dir = await writeForm('fill-pdf-unknown-two-', [...TEXT_ENTRY, 'width = 50', 'align = "left"']);
  const run = fillPdf(dir, ['--dry-run']);
  const known = '(known: page, x, y, text, size, ink, font, fontfile, z, note)';
  expect(warningsOf(run), `stderr was:\n${run.stderr}`).toEqual([
    `fill-pdf: warning: [[text]] #1: unknown field 'width' is ignored ${known}`,
    `fill-pdf: warning: [[text]] #1: unknown field 'align' is ignored ${known}`,
  ]);
});

// Every documented field (kept as today: nothing warns today)
// Given a description that uses each field the README and example.toml
//   name (ink, font, size, note, mark, z, keep_proportion, color and,
//   with a font file beside it, fontfile),
// When I run the dry run,
// Then no warning names an unknown field or table.
// Clauses:
// - Given, every field: [style] ink, font, size, fontfile (a real font
//   file written beside it); [[text]] with size, ink, font, z, note;
//   [[check]] with mark, size, ink, font, z, note; [[image]] with
//   keep_proportion, z, note (a real PNG); [[mask]] with color, z, note.
// - no warning of an unknown name: no stderr line says unknown field or
//   table; the run passes (status 0).
// Cheapest wrong change: a known list missing keep_proportion or
//   fontfile; its warning fails here.
test('the dry run names no unknown field or table in a description using every documented field', async () => {
  const dir = await writeForm('fill-pdf-unknown-documented-', [
    '', '[style]', 'ink = [0, 0, 0]', 'font = "helv"', 'size = 12', 'fontfile = "own-font.ttf"',
    '', '[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DUPONT"', 'size = 13',
    'ink = [0, 0, 1]', 'font = "tiro"', 'z = 2', 'note = "Name"',
    '', '[[check]]', 'page = 1', 'x = 50', 'y = 50', 'mark = "X"', 'size = 10',
    'ink = [0, 0, 0]', 'font = "helv"', 'z = 1', 'note = "Box"',
    '', '[[image]]', 'page = 1', 'rect = [400, 200, 550, 350]', 'file = "sign.png"',
    'keep_proportion = false', 'z = 0', 'note = "Signature"',
    '', '[[mask]]', 'page = 1', 'rect = [60, 200, 300, 224]', 'color = [1, 1, 1]',
    'z = -1', 'note = "Old name"',
  ]);
  writeFileSync(join(dir, 'sign.png'), PNG_BYTES);
  const font = spawnSync('python3', ['-c', [
    'import sys, pymupdf',
    'open(sys.argv[1], "wb").write(pymupdf.Font("helv").buffer)',
  ].join('\n'), join(dir, 'own-font.ttf')], { encoding: 'utf8' });
  expect(font.status, font.stderr).toBe(0);
  const run = fillPdf(dir, ['--dry-run']);
  const unknown = warningsOf(run).filter((line) => /unknown (field|table)/.test(line));
  expect(unknown, `stderr was:\n${run.stderr}`).toEqual([]);
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
});

// The web app's file (kept as today: nothing warns today)
// Given a .toml exported by the web app holding a text, a check mark,
//   an image and a cover (written by hand with the fields the app
//   exports, as app.spec.mjs reads them; and the app's own
//   .artifacts/formulaire.toml too, when app.spec.mjs wrote it),
// When I run the dry run on it,
// Then no warning line is printed.
// Clauses:
// - Given, every kind the app exports: [style] ink, font, size; [[text]]
//   with ink, size, font, note; [[check]] with mark and font; [[image]]
//   with rect and file; [[mask]] with rect, color, z, note.
// - no warning line: no stderr line starts with fill-pdf: warning:;
//   the run passes (status 0).
// Cheapest wrong change: a known list missing note or color; its
//   warning fails here.
test('the dry run prints no warning on a description as the web app exports it', async () => {
  const dir = await writeForm('fill-pdf-unknown-app-', [
    '', '[style]', 'ink = [0, 0, 0]', 'font = "helv"', 'size = 12',
    '', '[[text]]', 'page = 1', 'x = 100', 'y = 166.7', 'ink = [0.753, 0.224, 0.169]',
    'size = 13', 'font = "tibo"', 'text = "DURAND"', 'note = "Nom"',
    '', '[[text]]', 'page = 1', 'x = 320.9', 'y = 186.7', 'text = "Marie"',
    '', '[[check]]', 'page = 1', 'x = 200', 'y = 266.7', 'mark = "3"', 'font = "zadb"',
    '', '[[image]]', 'page = 1', 'rect = [400, 200, 550, 350]', 'file = "signature.png"',
    '', '[[mask]]', 'page = 1', 'rect = [60, 200, 300, 224]', 'color = [0.93, 0.9, 0.82]',
    'z = 0', 'note = "Ancien nom"',
  ]);
  writeFileSync(join(dir, 'signature.png'), PNG_BYTES);
  const run = fillPdf(dir, ['--dry-run']);
  expect(warningsOf(run), `stderr was:\n${run.stderr}`).toEqual([]);
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);

  if (existsSync(join(ARTIFACTS, 'formulaire.toml')) && existsSync(join(ARTIFACTS, 'formulaire.pdf'))) {
    const exported = fillPdf(ARTIFACTS, ['--dry-run'], 'formulaire.toml');
    expect(warningsOf(exported), `stderr was:\n${exported.stderr}`).toEqual([]);
  }
});

// Said on the CLI page
// Given README-cli-usage.md,
// When I read what the dry run checks (the paragraph that opens with
//   "The dry run checks every value", up to the next blank line),
// Then it says an unknown field or table is reported by a warning and
//   ignored.
// Clauses:
// - the place: that paragraph alone, not the whole page (found, or
//   the test fails on finding it).
// - an unknown field or table: the paragraph says "unknown field" or
//   "unknown table".
// - reported by a warning: the paragraph says warn(ing).
// - and ignored: the paragraph says ignored.
// Cheapest wrong change: the sentence put in another paragraph or
//   another page; this paragraph still lacks it.
test('the CLI page says in its dry run paragraph that an unknown field or table is warned of and ignored', () => {
  const text = readFileSync(README_CLI, 'utf8');
  const start = text.indexOf('The dry run checks every value');
  expect(start).toBeGreaterThanOrEqual(0);
  const end = text.indexOf('\n\n', start);
  const paragraph = text.slice(start, end < 0 ? undefined : end).replace(/\s+/g, ' ');
  expect(paragraph).toMatch(/unknown (field|table)/i);
  expect(paragraph).toMatch(/warn/i);
  expect(paragraph).toMatch(/ignored/i);
});
