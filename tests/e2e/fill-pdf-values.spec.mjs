// bin/fill-pdf checks each value PyMuPDF would trip on while painting
// before it paints, so a dry run refuses what the real run would: the
// cases beside those of fill-pdf.spec.mjs — the dry run without PyMuPDF,
// values given entry by entry, and font names the page itself holds.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { PNG_BYTES } from './fixtures.mjs';
import { degrees } from 'pdf-lib';
import { readFileSync } from 'node:fs';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;

// A folder holding form.pdf (one page, or `pdf` as given) and form.toml
// naming it, with the [style] lines and the entry lines given.
async function writeForm(prefix, { style = [], entry, pdf } = {}) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  if (!pdf) {
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    pdf = await doc.save();
  }
  writeFileSync(join(dir, 'form.pdf'), pdf);
  const lines = ['source = "form.pdf"', 'output = "form-filled.pdf"', ''];
  if (style.length) lines.push('[style]', ...style, '');
  lines.push(...(entry ?? ['[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DUPONT"']), '');
  writeFileSync(join(dir, 'form.toml'), lines.join('\n'));
  return dir;
}

// PyMuPDF hidden: both of its module names fail to import.
function hiddenPyMuPDF() {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-nopymupdf-'));
  mkdirSync(join(dir, 'mods'));
  for (const name of ['pymupdf', 'fitz']) {
    writeFileSync(join(dir, 'mods', `${name}.py`), 'raise ImportError("hidden by the test")\n');
  }
  return join(dir, 'mods');
}

function fillPdf(dir, flags = [], env = {}) {
  return spawnSync('python3', [FILL_PDF, ...flags, join(dir, 'form.toml')], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
  });
}

function errorLinesOf(run) {
  return run.stderr.split('\n').filter((line) => line.startsWith('fill-pdf: '));
}

function expectRefused(run, ...words) {
  const lines = errorLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  for (const word of words) expect(lines[0]).toContain(word);
  expect(run.status).toBe(1);
  expect(run.stderr + run.stdout).not.toContain('Traceback');
  return lines[0];
}

test('the dry run without PyMuPDF still passes a valid description, built-in fonts in any case', async () => {
  const mods = hiddenPyMuPDF();
  for (const font of ['helv', 'HeBo', 'TIRO', 'china-s']) {
    const dir = await writeForm('fill-pdf-nopy-ok-', { style: ['ink = [0, 0, 1]', `font = "${font}"`] });
    const run = fillPdf(dir, ['--dry-run'], { PYTHONPATH: mods });
    expect(run.stdout).toContain('PyMuPDF missing');
    expect(run.status, `${font}, stderr was:\n${run.stderr}`).toBe(0);
  }
});

test('the dry run without PyMuPDF refuses a wrong value with the line PyMuPDF gives', async () => {
  const mods = hiddenPyMuPDF();
  const cases = [
    { style: [], entry: ['[[text]]', 'page = 1', 'x = "ten"', 'y = 100', 'text = "a"'], words: ["'x'", '#1'] },
    { style: ['ink = [2, 0, 0]'], words: ['ink'] },
    { style: ['size = "big"'], words: ['size'] },
  ];
  for (const c of cases) {
    const dir = await writeForm('fill-pdf-nopy-bad-', c);
    const without = expectRefused(fillPdf(dir, ['--dry-run'], { PYTHONPATH: mods }), ...c.words);
    const withIt = expectRefused(fillPdf(dir, ['--dry-run']), ...c.words);
    expect(without).toBe(withIt);
  }
});

test('a wrong value given entry by entry is named with its entry, in the dry and the real run', async () => {
  const cases = [
    { entry: ['[[text]]', 'page = 1', 'x = 1', 'y = 1', 'text = "a"',
      '[[check]]', 'page = 1', 'x = 1', 'y = 1', 'ink = [0, 0, 1.5]'], words: ['[[check]] #1', 'ink'] },
    { entry: ['[[check]]', 'page = 1', 'x = 1', 'y = 1', 'font = "Nope"'], words: ['[[check]] #1', 'Nope'] },
    { entry: ['[[text]]', 'page = 1', 'x = 1', 'y = [2]', 'text = "a"'], words: ['[[text]] #1', "'y'"] },
    { entry: ['[[text]]', 'page = 1', 'x = 1', 'y = 1', 'size = "11"', 'text = "a"'], words: ['[[text]] #1', "'size'"] },
    { entry: ['[[mask]]', 'page = 1', 'rect = [1, 1, 9, 9]', 'color = [1, 1, 300]'], words: ['[[mask]] #1', 'color'] },
    { entry: ['[[mask]]', 'page = 1', 'rect = [1, 1, 9, "x"]'], words: ['[[mask]] #1', 'rect'] },
    { entry: ['[[mask]]', 'page = 1', 'rect = [1, 1, 9, 9]', 'z = "top"'], words: ['[[mask]] #1', "'z'"] },
  ];
  for (const c of cases) {
    const dir = await writeForm('fill-pdf-entry-bad-', c);
    const dry = expectRefused(fillPdf(dir, ['--dry-run']), ...c.words);
    const real = expectRefused(fillPdf(dir), ...c.words);
    expect(real).toBe(dry);
    expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(false);
  }
});

test('valid values entry by entry still write the PDF: 1 and 4 ink components, a float size', async () => {
  const dir = await writeForm('fill-pdf-entry-ok-', {
    entry: ['[[text]]', 'page = 1', 'x = 10.5', 'y = 20', 'size = 9.5', 'ink = [0.5]', 'text = "a"',
      '[[check]]', 'page = 1', 'x = 1', 'y = 1', 'ink = [0, 1, 0, 0]', 'font = "zadb"', 'mark = "3"',
      '[[mask]]', 'page = 1', 'rect = [1, 1, 9, 9]', 'color = [0, 0.5, 1]', 'z = -1'],
  });
  const run = fillPdf(dir);
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(true);
});

test('a font named as one the page already holds still writes the PDF', async () => {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  page.drawText('hi', { x: 10, y: 10, font: await doc.embedFont(StandardFonts.Courier) });
  const dir = await writeForm('fill-pdf-pagefont-', { pdf: await doc.save() });
  const probe = spawnSync('python3', ['-c',
    'import sys, pymupdf; print(pymupdf.open(sys.argv[1])[0].get_fonts()[0][4])',
    join(dir, 'form.pdf')], { encoding: 'utf8' });
  const name = probe.stdout.trim();
  expect(name, probe.stderr).toMatch(/^Courier-/);
  writeFileSync(join(dir, 'form.toml'), [
    'source = "form.pdf"', 'output = "form-filled.pdf"', '',
    '[style]', `font = "${name}"`, '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "a"', '',
  ].join('\n'));
  const run = fillPdf(dir);
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(true);
});

// A description with one [[image]] of a real PNG (sig.png beside it) at `rect`.
async function writeImageForm(prefix, rect, more = []) {
  const dir = await writeForm(prefix, {
    entry: [...more, '[[image]]', 'page = 1', `rect = [${rect.join(', ')}]`, 'file = "sig.png"'],
  });
  writeFileSync(join(dir, 'sig.png'), PNG_BYTES);
  return dir;
}

// Image rects whose second corner is not right of and below the first:
// the issue's width and height (both reversed), a second corner only
// left of the first (y in order), and a flat one (x0 == x1), since the
// check is strictly x0 < x1 and y0 < y1.
const BAD_IMAGE_RECTS = [
  [395, 395, 130, 40],
  [395, 395, 130, 435],
  [395, 395, 395, 435],
];

// Image, width and height in place of a corner.
// Given an [[image]] with rect = [395, 395, 130, 40] (a width and a
//   height where the second corner should be), its PNG readable; and
//   so too a rect whose second corner is only left of the first, or at
//   the same x,
// When the person runs the dry run,
// Then it exits 1 with one line naming [[image]] #1 and rect, no traceback.
// Clauses: the rect given so (the setup); exit 1 (status); one line
// (exactly one fill-pdf: line); naming [[image]] #1 and rect (both in
// that line); no traceback (no Traceback in the output); x checked
// as well as y (the x-only case); strictly (the flat case).
// Cheapest wrong change: checking only y0 < y1, or x0 <= x1 — caught
// by the x-only and the flat rects.
test('an image rect giving a width and a height in place of the second corner is refused by the dry run', async () => {
  for (const rect of BAD_IMAGE_RECTS) {
    const dir = await writeImageForm('fill-pdf-image-rect-dry-', rect);
    const run = fillPdf(dir, ['--dry-run']);
    expectRefused(run, '[[image]] #1', 'rect');
  }
});

// Same image, real run.
// Given the same description (and the x-only and flat rects),
// When the person runs fill-pdf without --dry-run,
// Then it prints the same one line as the dry run, exits 1, writes no PDF.
// Clauses: same line (equal to the dry run's line); exit 1 and one line
// naming [[image]] #1 and rect, no traceback (expectRefused); no PDF
// (form-filled.pdf absent).
// Cheapest wrong change: a refusal only at paint time with another
// message — caught by the line compared to the dry run's; a y-only
// check — caught by the x-only rect.
test('the same image rect is refused by the real run with the same line, and no PDF is written', async () => {
  for (const rect of BAD_IMAGE_RECTS) {
    const dir = await writeImageForm('fill-pdf-image-rect-real-', rect);
    const dry = expectRefused(fillPdf(dir, ['--dry-run']), '[[image]] #1', 'rect');
    const real = expectRefused(fillPdf(dir), '[[image]] #1', 'rect');
    expect(real).toBe(dry);
    expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(false);
  }
});

// Mask upside down.
// Given a [[mask]] with rect = [75, 218, 165, 18] (second corner above
//   the first); and so too [240, 218, 75, 236] (second corner only
//   left of the first),
// When the person runs the dry run or the real run,
// Then each exits 1 with one line naming [[mask]] #1 and rect.
// Clauses: dry run refused (first expectRefused); real run refused
// (second expectRefused); each with exit 1, one line, [[mask]] #1 and
// rect, no traceback; x checked as well as y (the x-only rect).
// Cheapest wrong change: reordering the corners silently — exits 0,
// red; a y-only check — caught by the x-only rect.
test('an upside-down mask rect is refused by the dry run and the real run', async () => {
  for (const rect of ['[75, 218, 165, 18]', '[240, 218, 75, 236]']) {
    const dir = await writeForm('fill-pdf-mask-rect-', {
      entry: ['[[mask]]', 'page = 1', `rect = ${rect}`],
    });
    expectRefused(fillPdf(dir, ['--dry-run']), '[[mask]] #1', 'rect');
    expectRefused(fillPdf(dir), '[[mask]] #1', 'rect');
    expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(false);
  }
});

// Correct rect unchanged (kept as today).
// Given a [[mask]] with rect = [75, 218, 240, 236] and an [[image]] with
//   rect = [395, 395, 525, 435],
// When the person runs fill-pdf,
// Then the PDF is written as today.
// Clauses: exit 0 (status); the PDF written (form-filled.pdf exists, and
// the run says Written).
// Cheapest wrong change: refusing every rect — caught by the status.
test('a mask and an image with rects given as two ordered corners still write the PDF', async () => {
  const dir = await writeImageForm('fill-pdf-rect-ok-', [395, 395, 525, 435],
    ['[[mask]]', 'page = 1', 'rect = [75, 218, 240, 236]', '']);
  const run = fillPdf(dir);
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(run.stdout).toContain('Written:');
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(true);
});

// The lines of stderr that are fill-pdf's warnings.
function warningLinesOf(run) {
  return run.stderr.split('\n').filter((line) => line.startsWith('fill-pdf: warning:'));
}

// An A4 page (595 x 842 pt) turned 90 degrees, made by pdf-lib.
async function rotatedA4() {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]).setRotation(degrees(90));
  return doc.save();
}

// A one-page PDF of the size given, made by pdf-lib.
async function pageOfSize(width, height) {
  const doc = await PDFDocument.create();
  doc.addPage([width, height]);
  return doc.save();
}

// Text below the page.
// Given a 595 x 842 pt page and a [[text]] at y = 900,
// When the person runs the dry run with PyMuPDF,
// Then a "fill-pdf: warning:" line names the entry, the value and the
//   page size, and the exit code stays 0.
// Clauses: the page 595 x 842 (writeForm's page); y = 900 (the entry);
// a warning line (exactly one line starting fill-pdf: warning:); names
// the entry ([[text]] #1 in it); the value (900 in it); the page size
// (595 and 842 in it; that it is the page's own size, not a constant,
// is checked by the image test on a 300 x 300 page); exit 0 (status),
// no traceback.
// Cheapest wrong change: a warning with no detail — caught by the
// value and the size; a refusal — caught by the prefix and the status.
test('a text below the page is warned about by the dry run, naming the entry, the value and the page size', async () => {
  const dir = await writeForm('fill-pdf-outside-text-', {
    entry: ['[[text]]', 'page = 1', 'x = 100', 'y = 900', 'text = "DUPONT"'],
  });
  const run = fillPdf(dir, ['--dry-run']);
  const lines = warningLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[text]] #1');
  expect(lines[0]).toContain('900');
  expect(lines[0]).toContain('595');
  expect(lines[0]).toContain('842');
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(run.stderr + run.stdout).not.toContain('Traceback');
});

// The point decides for text and check marks.
// Given a [[text]] #1 whose point (500, 100) is inside the page but
//   whose long text runs past the right edge, and a [[check]] #1 at
//   (590, 840), inside near the corner; beside them, as controls that
//   both the text and the check loops check the point, a [[text]] #2
//   at y = 900 and a [[check]] #2 at (100, 900), both below the page,
// When the person runs the dry run,
// Then no warning prints for the text #1 nor the check #1: the only
//   warning lines are the two controls'.
// Clauses: text point inside, text past the edge (x 500, 200 letters);
// check point inside (590, 840); no warning for them (exactly two
// warning lines, one naming [[text]] #2, one [[check]] #2, none
// naming #1 of either); the check's point checked at all (the
// [[check]] #2 line); exit 0.
// Cheapest wrong change: measuring the text's width — a third line,
// caught by the count; no check in the check loop — no [[check]] #2
// line, red.
test('a text or a check mark whose point is inside the page is not warned about, even when the text runs past the edge', async () => {
  const dir = await writeForm('fill-pdf-point-inside-', {
    entry: ['[[text]]', 'page = 1', 'x = 500', 'y = 100', `text = "${'A'.repeat(200)}"`, '',
      '[[check]]', 'page = 1', 'x = 590', 'y = 840', '',
      '[[text]]', 'page = 1', 'x = 100', 'y = 900', 'text = "control"', '',
      '[[check]]', 'page = 1', 'x = 100', 'y = 900'],
  });
  const run = fillPdf(dir, ['--dry-run']);
  const lines = warningLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(2);
  expect(lines.filter((l) => l.includes('[[text]] #2')), run.stderr).toHaveLength(1);
  expect(lines.filter((l) => l.includes('[[check]] #2')), run.stderr).toHaveLength(1);
  for (const line of lines) {
    expect(line).not.toContain('[[text]] #1');
    expect(line).not.toContain('[[check]] #1');
  }
  expect(run.status).toBe(0);
});

// Image outside.
// Given an [[image]] whose rect [600, 100, 700, 150] lies wholly right
//   of a 595 x 842 page; and, on a page of another size, 300 x 300 pt,
//   an [[image]] at [320, 10, 400, 60], wholly right of that page
//   (inside an A4 page),
// When the person runs the dry run,
// Then a warning names it, with that page's own size.
// Clauses: wholly outside (the rects); a warning (one fill-pdf:
// warning: line each); naming it ([[image]] #1 in that line); the
// page's own size read (the 300 x 300 case warned, 300 in its line).
// Cheapest wrong change: checking text points only — no line, red;
// comparing with A4's constant size — no line on the 300 page, red.
test('an image wholly outside the page is warned about by the dry run', async () => {
  const dir = await writeImageForm('fill-pdf-outside-image-', [600, 100, 700, 150]);
  const run = fillPdf(dir, ['--dry-run']);
  const lines = warningLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[image]] #1');

  const small = await writeForm('fill-pdf-outside-image-small-', {
    pdf: await pageOfSize(300, 300),
    entry: ['[[image]]', 'page = 1', 'rect = [320, 10, 400, 60]', 'file = "sig.png"'],
  });
  writeFileSync(join(small, 'sig.png'), PNG_BYTES);
  const smallRun = fillPdf(small, ['--dry-run']);
  const smallLines = warningLinesOf(smallRun);
  expect(smallLines, `stderr was:\n${smallRun.stderr}`).toHaveLength(1);
  expect(smallLines[0]).toContain('[[image]] #1');
  expect(smallLines[0]).toContain('300');
  expect(smallRun.status).toBe(0);
});

// Partly outside.
// Given a [[mask]] #1 with rect [500, 800, 700, 900] crossing the
//   bottom-right corner of the page, and a [[mask]] #2 with rect
//   [-50, -50, 50, 50] crossing the top-left corner (its first corner
//   outside); beside them, as a control that the check runs, a
//   [[mask]] #3 wholly outside, [600, 100, 700, 150],
// When the person runs the dry run,
// Then no warning prints for the masks crossing the edge.
// Clauses: crossing (the rects, partly in, partly out, by either
// corner); no warning for them (one warning line only, naming
// [[mask]] #3, not #1 nor #2); exit 0.
// Cheapest wrong change: warning on any corner outside — a line for
// #1, caught by the count; testing the first corner alone — a line
// for #2, caught by the count.
test('a mask crossing the page edge is not warned about', async () => {
  const dir = await writeForm('fill-pdf-partly-outside-', {
    entry: ['[[mask]]', 'page = 1', 'rect = [500, 800, 700, 900]', '',
      '[[mask]]', 'page = 1', 'rect = [-50, -50, 50, 50]', '',
      '[[mask]]', 'page = 1', 'rect = [600, 100, 700, 150]'],
  });
  const run = fillPdf(dir, ['--dry-run']);
  const lines = warningLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[mask]] #3');
  expect(lines[0]).not.toContain('[[mask]] #1');
  expect(lines[0]).not.toContain('[[mask]] #2');
  expect(run.status).toBe(0);
});

// Rotated page.
// Given an A4 page turned 90 degrees (/Rotate 90) and a [[text]] #1 at
//   (100, 700), which shows on the page; beside it, as a control that
//   the check runs on that page, a [[text]] #2 at (100, 900), outside
//   whichever way the page is read,
// When the person runs the dry run,
// Then no warning prints for the text at (100, 700).
// Clauses: the page turned (setRotation 90 on 595 x 842); the point
// (100, 700); no warning for it (one warning line only, naming
// [[text]] #2, not #1); exit 0.
// Cheapest wrong change: comparing against the turned size 842 x 595
// (y 700 > 595) — a line for #1, caught by the count.
test('a text inside an A4 page turned 90 degrees is not warned about', async () => {
  const dir = await writeForm('fill-pdf-rotated-', {
    pdf: await rotatedA4(),
    entry: ['[[text]]', 'page = 1', 'x = 100', 'y = 700', 'text = "DUPONT"', '',
      '[[text]]', 'page = 1', 'x = 100', 'y = 900', 'text = "control"'],
  });
  const run = fillPdf(dir, ['--dry-run']);
  const lines = warningLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[text]] #2');
  expect(lines[0]).not.toContain('[[text]] #1');
  expect(run.status).toBe(0);
});

// Inside (kept as today).
// Given a text, a check, an image and a mask, every one inside the page;
//   and, on a larger page of 1000 x 1200 pt, a [[text]] at (100, 900),
//   inside that page though below an A4 one,
// When the person runs the dry run,
// Then the output is as today, with no new line.
// Clauses: every kind inside (the four entries); output as today (stdout
// exactly today's lines); no new line (stderr empty, in both cases);
// the page's own size (the 1000 x 1200 case silent); exit 0.
// Cheapest wrong change: a warning for any entry — stderr not empty;
// comparing with A4's constant size — a line on the large page.
test('a description with every entry inside the page prints as today, with no new line', async () => {
  const dir = await writeImageForm('fill-pdf-all-inside-', [300, 300, 400, 400],
    ['[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DUPONT"', '',
      '[[check]]', 'page = 1', 'x = 200', 'y = 200', '',
      '[[mask]]', 'page = 1', 'rect = [50, 50, 90, 90]', '']);
  const run = fillPdf(dir, ['--dry-run']);
  expect(run.stderr).toBe('');
  expect(run.stdout).toBe([
    `Description : ${join(dir, 'form.toml')}`,
    `Source      : ${join(dir, 'form.pdf')}`,
    `Output      : ${join(dir, 'form-filled.pdf')}`,
    'Contents    : 1 text(s), 1 mark(s), 1 image(s), 1 mask(s)',
    '',
    'Dry run: nothing was written.',
    '',
  ].join('\n'));
  expect(run.status).toBe(0);

  const large = await writeForm('fill-pdf-all-inside-large-', {
    pdf: await pageOfSize(1000, 1200),
    entry: ['[[text]]', 'page = 1', 'x = 100', 'y = 900', 'text = "DUPONT"'],
  });
  const largeRun = fillPdf(large, ['--dry-run']);
  expect(largeRun.stderr).toBe('');
  expect(largeRun.status).toBe(0);
});

// Real run.
// Given the 595 x 842 page and the [[text]] at y = 900,
// When the person runs fill-pdf form.toml (no --dry-run),
// Then the warning prints and the PDF is still written.
// Clauses: the warning (one fill-pdf: warning: line naming [[text]] #1
// and 900); still written (exit 0, Written: said, form-filled.pdf
// exists).
// Cheapest wrong change: warning in the dry run only — no line, red;
// refusing — no PDF, red.
test('the real run warns about a text below the page and still writes the PDF', async () => {
  const dir = await writeForm('fill-pdf-outside-real-', {
    entry: ['[[text]]', 'page = 1', 'x = 100', 'y = 900', 'text = "DUPONT"'],
  });
  const run = fillPdf(dir);
  const lines = warningLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[text]] #1');
  expect(lines[0]).toContain('900');
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(run.stdout).toContain('Written:');
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(true);
});

// Docs.
// Given README-cli.md,
// When a spec reads its part about the dry run,
// Then it names the warning for an entry outside the page and says it
//   needs PyMuPDF.
// Clauses: the dry-run part (a paragraph naming the dry run); the
// warning named (that paragraph speaks of a warning, of outside, and
// of the page); needs PyMuPDF (PyMuPDF named in that same paragraph).
// Cheapest wrong change: the words scattered over the README — caught
// by requiring them in one paragraph about the dry run.
test('the dry-run part of README-cli.md names the outside-the-page warning and that it needs PyMuPDF', () => {
  const readme = readFileSync(new URL('../../README-cli.md', import.meta.url), 'utf8');
  const paragraphs = readme.split(/\n\s*\n/);
  const about = paragraphs.filter((p) =>
    /dry[ -]run/i.test(p) && /warn/i.test(p) && /outside/i.test(p) && /page/i.test(p)
    && /PyMuPDF/.test(p));
  expect(about, 'no dry-run paragraph names the outside-the-page warning and PyMuPDF').not.toHaveLength(0);
});
