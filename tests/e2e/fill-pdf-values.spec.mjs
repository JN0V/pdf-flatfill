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
