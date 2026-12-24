// bin/fill-pdf and the characters a built-in font cannot write, beside the
// acceptance tests of fill-pdf-characters.spec.mjs: the check without
// PyMuPDF, a `·` the person wrote, the CJK fonts, other built-in fonts and
// a mark given as a list.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;
const UTF8 = { PYTHONIOENCODING: 'utf-8' };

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

// PyMuPDF hidden: both of its module names fail to import.
function hiddenPyMuPDF() {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-chars-nopy-'));
  mkdirSync(join(dir, 'mods'));
  for (const name of ['pymupdf', 'fitz']) {
    writeFileSync(join(dir, 'mods', `${name}.py`), 'raise ImportError("hidden by the test")\n');
  }
  return join(dir, 'mods');
}

function fillPdf(dir, flags = [], env = {}) {
  return spawnSync('python3', [FILL_PDF, ...flags, join(dir, 'form.toml')], {
    encoding: 'utf8',
    env: { ...process.env, ...UTF8, ...env },
  });
}

function errorLinesOf(run) {
  return run.stderr.split('\n').filter((line) => line.startsWith('fill-pdf: '));
}

function pdfText(path) {
  const read = spawnSync('python3', ['-c',
    'import sys, pymupdf; sys.stdout.write(pymupdf.open(sys.argv[1])[0].get_text())',
    path], { encoding: 'utf8', env: { ...process.env, ...UTF8 } });
  expect(read.status, read.stderr).toBe(0);
  return read.stdout;
}

const text = (value, extra = []) =>
  ['[[text]]', 'page = 1', 'x = 100', 'y = 100', ...extra, `text = "${value}"`, ''];

test('the dry run without PyMuPDF refuses ř in the default font with the same line', async () => {
  const dir = await writeForm('fill-pdf-chars-nopy-', { entries: text('Dvořák, 12 €') });
  const withPy = fillPdf(dir, ['--dry-run']);
  const without = fillPdf(dir, ['--dry-run'], { PYTHONPATH: hiddenPyMuPDF() });
  expect(without.stdout).toContain('PyMuPDF missing');
  const lines = errorLinesOf(without);
  expect(lines, `stderr was:\n${without.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[text]] #1');
  expect(lines[0]).toContain('ř');
  expect(lines[0]).toContain('€');
  expect(lines[0]).toContain('fontfile');
  expect(lines[0]).toBe(errorLinesOf(withPy)[0]);
  expect(without.status).toBe(1);
});

test('a · the person wrote, and Latin-1 accents, are written in the default font', async () => {
  const dir = await writeForm('fill-pdf-chars-dot-', { entries: text('Jean·Luc Straße') });
  const run = fillPdf(dir);
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(pdfText(join(dir, 'form-filled.pdf'))).toContain('Jean·Luc Straße');
});

test('a built-in CJK font refuses the letters its collection lacks', async () => {
  const dir = await writeForm('fill-pdf-chars-cjk-', {
    style: ['font = "china-s"'], entries: text('Dvořák, 12 €'),
  });
  const run = fillPdf(dir, ['--dry-run']);
  const lines = errorLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[text]] #1');
  expect(lines[0]).toContain('ř');
  expect(lines[0]).not.toContain('€');
  expect(run.status).toBe(1);
});

test('a CJK font writes what reads back as a look-alike: 〜 – in japan, … • in china-s', async () => {
  const dir = await writeForm('fill-pdf-chars-cjk-alike-', {
    entries: [
      ...text('受付 9:00〜17:00（土日–祝）', ['font = "japan"']),
      ...text('等等…•', ['font = "china-s"']),
    ],
  });
  const dry = fillPdf(dir, ['--dry-run']);
  expect(dry.status, `stderr was:\n${dry.stderr}`).toBe(0);
  const run = fillPdf(dir);
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(errorLinesOf(run)).toHaveLength(0);
  expect(pdfText(join(dir, 'form-filled.pdf'))).toContain('受付 9:00');
});

test('a long text of common characters in china-s is written whole', async () => {
  // The first 650 characters of GB2312, its most common ones.
  const codes = [];
  for (let row = 0xB0; row <= 0xB6; row += 1) {
    for (let cell = 0xA1; cell <= 0xFE; cell += 1) codes.push(row, cell);
  }
  const long = [...new TextDecoder('gbk').decode(Buffer.from(codes))].slice(0, 650).join('');
  expect(new Set(long).size).toBe(650);
  const dir = await writeForm('fill-pdf-chars-cjk-long-', {
    entries: text(long, ['font = "china-s"', 'size = 4']),
  });
  const run = fillPdf(dir);
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(errorLinesOf(run)).toHaveLength(0);
  expect(pdfText(join(dir, 'form-filled.pdf')).replace(/\s/g, '')).toContain(long.slice(0, 100));
});

test('korea refuses both ë and ü in Zoë Müller, and writes no PDF', async () => {
  const dir = await writeForm('fill-pdf-chars-korea-', {
    style: ['font = "korea"'], entries: text('Zoë Müller'),
  });
  const run = fillPdf(dir);
  const lines = errorLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[text]] #1');
  expect(lines[0]).toContain('ë');
  expect(lines[0]).toContain('ü');
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(false);
  expect(run.status).toBe(1);
});

test('a mark in a CJK font is checked too', async () => {
  const dir = await writeForm('fill-pdf-chars-cjk-mark-', {
    entries: ['[[check]]', 'page = 1', 'x = 50', 'y = 50', 'font = "china-t"', 'mark = "ß"', ''],
  });
  const run = fillPdf(dir, ['--dry-run']);
  const lines = errorLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[check]] #1');
  expect(lines[0]).toContain('ß');
  expect(run.status).toBe(1);
});

test('the dry run without PyMuPDF leaves a CJK font unchecked, as before', async () => {
  const dir = await writeForm('fill-pdf-chars-cjk-nopy-', {
    style: ['font = "china-s"'], entries: text('François'),
  });
  const run = fillPdf(dir, ['--dry-run'], { PYTHONPATH: hiddenPyMuPDF() });
  expect(run.stdout).toContain('PyMuPDF missing');
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(errorLinesOf(run)).toHaveLength(0);
});

// A PyMuPDF that cannot load MuPDF's CMaps, as an older one: its call fails.
// `broken` breaks the read-back too, so that nothing can check the font.
function oldPyMuPDF({ broken = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-chars-oldpy-'));
  mkdirSync(join(dir, 'mods'));
  const lines = [
    'import pymupdf',
    'def _missing(name):',
    '    raise RuntimeError("no CMaps in this PyMuPDF")',
    'pymupdf.mupdf.pdf_load_system_cmap = _missing',
  ];
  if (broken) {
    lines.push(
      '_get_text = pymupdf.Page.get_text',
      'def _no_rawdict(self, option="text", *args, **kwargs):',
      '    if option == "rawdict":',
      '        raise RuntimeError("no rawdict in this PyMuPDF")',
      '    return _get_text(self, option, *args, **kwargs)',
      'pymupdf.Page.get_text = _no_rawdict',
    );
  }
  writeFileSync(join(dir, 'mods', 'sitecustomize.py'), [...lines, ''].join('\n'));
  return join(dir, 'mods');
}

test('a PyMuPDF without MuPDF\'s CMaps still refuses ç in china-s, as a newer one', async () => {
  const dir = await writeForm('fill-pdf-chars-cjk-oldpy-', {
    style: ['font = "china-s"'], entries: [...text('François'), ...text('中文 é …')],
  });
  for (const flags of [['--dry-run'], []]) {
    const newer = fillPdf(dir, flags);
    const run = fillPdf(dir, flags, { PYTHONPATH: oldPyMuPDF() });
    const lines = errorLinesOf(run);
    expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
    expect(lines[0]).toContain('[[text]] #1');
    expect(lines[0]).toContain('ç');
    expect(lines[0]).not.toContain('warning');
    expect(lines[0]).toBe(errorLinesOf(newer)[0]);
    expect(run.status, `stderr was:\n${run.stderr}`).toBe(1);
  }
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(false);
});

test('a PyMuPDF without MuPDF\'s CMaps writes 中文 é and Zoë Müller where the font holds them', async () => {
  const dir = await writeForm('fill-pdf-chars-cjk-oldpy-ok-', {
    entries: [...text('中文 é', ['font = "china-s"']), ...text('Zoë Müller 〜', ['font = "japan"'])],
  });
  const run = fillPdf(dir, [], { PYTHONPATH: oldPyMuPDF() });
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(errorLinesOf(run)).toHaveLength(0);
  const read = pdfText(join(dir, 'form-filled.pdf'));
  expect(read).toContain('中文 é');
  expect(read).toContain('Zoë Müller');
});

test('a PyMuPDF that cannot check a CJK font at all says so, naming the entry and ç', async () => {
  const dir = await writeForm('fill-pdf-chars-cjk-nocheck-', {
    style: ['font = "china-s"'], entries: [...text('François'), ...text('中文 ABC')],
  });
  for (const flags of [['--dry-run'], []]) {
    const run = fillPdf(dir, flags, { PYTHONPATH: oldPyMuPDF({ broken: true }) });
    const warnings = run.stderr.split('\n').filter((l) => l.startsWith('fill-pdf: warning: '));
    expect(warnings, `stderr was:\n${run.stderr}`).toHaveLength(2);
    expect(warnings[0]).toContain('[[text]] #1');
    expect(warnings[0]).toContain('ç');
    expect(warnings[0]).toContain('cannot check');
    expect(warnings[1]).toContain('[[text]] #2');
    expect(warnings[1]).toContain('中');
    expect(warnings[1]).not.toContain('A (U+0041)');
    expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  }
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(true);
});

test('another built-in font, given on the entry, refuses Ł and names it', async () => {
  const dir = await writeForm('fill-pdf-chars-tiro-', { entries: text('Łódź', ['font = "TiRo"']) });
  const run = fillPdf(dir);
  const lines = errorLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[text]] #1');
  expect(lines[0]).toContain('Ł');
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(false);
  expect(run.status).toBe(1);
});

test('a mark given as a list is checked line by line', async () => {
  const dir = await writeForm('fill-pdf-chars-marks-', {
    entries: ['[[check]]', 'page = 1', 'x = 50', 'y = 50', 'mark = ["X", "–"]', ''],
  });
  const run = fillPdf(dir, ['--dry-run']);
  const lines = errorLinesOf(run);
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  expect(lines[0]).toContain('[[check]] #1');
  expect(lines[0]).toContain('–');
  expect(run.status).toBe(1);
});
