// bin/fill-pdf and a `fontfile` on a page that already holds fonts of
// its own. fill-pdf names each font file it embeds F0, F1…; a page whose
// own fonts already go by those names must still get the text written
// with the font file given, never with the page's font. These tests run
// bin/fill-pdf with python3 (PyMuPDF installed, as in CI), with DejaVu
// Serif and DejaVu Sans found on the machine as the other specs find
// them, and read the fonts of page 1 of what it writes with PyMuPDF:
// get_fonts() for the fonts the page lists, get_text("dict") for the
// font each span of text is drawn in. PyMuPDF may report a DejaVu font
// as "DejaVuSans", "DejaVu Sans Book" or with a subset prefix: each
// name is read as its family, "DejaVu Sans" or "DejaVu Serif".
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;
const UTF8 = { PYTHONIOENCODING: 'utf-8' };
const SANS = 'DejaVu Sans';
const SERIF = 'DejaVu Serif';

const FONT_DIRS = [
  '/usr/share/fonts/truetype/dejavu',
  '/usr/share/fonts/dejavu',
  '/usr/share/fonts/TTF',
  '/usr/share/fonts/dejavu-sans-fonts',
  '/usr/share/fonts/dejavu-serif-fonts',
];

// Copies DejaVu <family>.ttf (DejaVuSans or DejaVuSerif) from the
// machine to <dir>/<name>.
function copyDejaVu(family, dir, name) {
  const found = FONT_DIRS.map((d) => join(d, `${family}.ttf`)).find((p) => existsSync(p));
  expect(found, `${family} not found on this machine`).toBeTruthy();
  copyFileSync(found, join(dir, name));
}

// Runs bin/fill-pdf on the description at `toml`.
function fillPdf(toml) {
  return spawnSync('python3', [FILL_PDF, toml], {
    encoding: 'utf8',
    env: { ...process.env, ...UTF8 },
  });
}

// Writes a description at <dir>/<file> from its lines.
function writeToml(dir, file, lines) {
  writeFileSync(join(dir, file), [...lines, ''].join('\n'), 'utf8');
  return join(dir, file);
}

// A blank one-page form.pdf in `dir`, no font of its own.
async function writeBlankPdf(dir) {
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  writeFileSync(join(dir, 'form.pdf'), await doc.save());
}

// A one-page form.pdf in `dir` whose printed label "Name:" uses
// Times-Roman, a font the page names `resource` (F0, F1…).
function writeLabelledPdf(dir, resource) {
  const made = spawnSync('python3', ['-c', [
    'import sys, pymupdf',
    'name = sys.argv[2]',
    'doc = pymupdf.open()',
    'page = doc.new_page(width=595, height=842)',
    'fx = doc.get_new_xref()',
    'doc.update_object(fx, "<</Type/Font/Subtype/Type1/BaseFont/Times-Roman/Encoding/WinAnsiEncoding>>")',
    'cx = doc.get_new_xref()',
    'doc.update_object(cx, "<<>>")',
    'doc.update_stream(cx, ("BT /%s 12 Tf 72 770 Td (Name:) Tj ET" % name).encode())',
    'doc.xref_set_key(page.xref, "Resources", "<</Font<</%s %d 0 R>>>>" % (name, fx))',
    'doc.xref_set_key(page.xref, "Contents", "%d 0 R" % cx)',
    'doc.save(sys.argv[1])',
  ].join('\n'), join(dir, 'form.pdf'), resource], { encoding: 'utf8' });
  expect(made.status, made.stderr).toBe(0);
}

// Page 1 of the PDF at `path`: `fonts`, [family, resource name] for
// each font it lists, and `spans`, {text, font} for each span of text.
// A font's family is "DejaVu Sans" or "DejaVu Serif" for any name
// PyMuPDF gives those (subset prefix, spaces and style words aside),
// else its name without subset prefix.
function pageFonts(path) {
  const read = spawnSync('python3', ['-c', [
    'import sys, json, re, pymupdf',
    'def family(n):',
    '    n = re.sub(r"^[A-Z]{6}\\+", "", n)',
    '    k = re.sub(r"[^a-z]", "", n.lower())',
    '    if k.startswith("dejavuserif"): return "DejaVu Serif"',
    '    if k.startswith("dejavusans"): return "DejaVu Sans"',
    '    return n',
    'page = pymupdf.open(sys.argv[1])[0]',
    'fonts = [[family(f[3]), f[4]] for f in page.get_fonts()]',
    'spans = [{"text": s["text"], "font": family(s["font"])}',
    '         for b in page.get_text("dict")["blocks"]',
    '         for l in b.get("lines", []) for s in l["spans"]]',
    'print(json.dumps({"fonts": fonts, "spans": spans}))',
  ].join('\n'), path], { encoding: 'utf8', env: { ...process.env, ...UTF8 } });
  expect(read.status, read.stderr).toBe(0);
  return JSON.parse(read.stdout);
}

// The fonts of the spans holding `text`, one per span; [] when none does.
function fontsOfSpansHolding(page, text) {
  return page.spans.filter((s) => s.text.includes(text)).map((s) => s.font);
}

// Second pass on a filled PDF
// Given step1.pdf written by fill-pdf with fontfile = "serif.ttf"
//   (DejaVu Serif; on a blank page, so it now holds a font fill-pdf
//   named F0),
// When I fill it with a text and a ✓ mark using fontfile = "sans.ttf"
//   (DejaVu Sans),
// Then the page shows the text in DejaVu Sans and a ✓, as on a blank
//   page.
//
// Clauses, and what fails if a change gets each wrong:
// - Given, step1.pdf written by fill-pdf with serif.ttf: the first run
//   exits 0 and its page lists DejaVu Serif.
// - Then, the Sans file is used: page 1 of step2.pdf lists DejaVu Sans
//   beside DejaVu Serif (today only DejaVu Serif: F0 is reused).
// - the text in DejaVu Sans: every span holding "DUPONT" is drawn in
//   DejaVu Sans, and there is one (today DejaVu Serif).
// - a ✓: a span holds ✓, drawn in DejaVu Sans (today the Serif F0).
// - as on a blank page: the same second description on the blank
//   form gives the same fonts for the text and the mark.
// Cheapest wrong change: embedding sans.ttf under a new name but still
//   drawing with F0; refused by the span fonts.
test('fill-pdf on its own output writes the text and the ✓ mark with the new font file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-second-pass-'));
  await writeBlankPdf(dir);
  copyDejaVu('DejaVuSerif', dir, 'serif.ttf');
  copyDejaVu('DejaVuSans', dir, 'sans.ttf');
  const step1 = fillPdf(writeToml(dir, 'step1.toml', [
    'source = "form.pdf"', 'output = "step1.pdf"', '',
    '[style]', 'fontfile = "serif.ttf"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "Dvořák"',
  ]));
  expect(step1.status, `stderr was:\n${step1.stderr}`).toBe(0);
  expect(pageFonts(join(dir, 'step1.pdf')).fonts.map((f) => f[0])).toContain(SERIF);
  const second = [
    '[style]', 'fontfile = "sans.ttf"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 200', 'text = "DUPONT"', '',
    '[[check]]', 'page = 1', 'x = 100', 'y = 300', 'mark = "✓"',
  ];
  const blank = fillPdf(writeToml(dir, 'blank.toml', [
    'source = "form.pdf"', 'output = "blank.pdf"', '', ...second]));
  expect(blank.status, `stderr was:\n${blank.stderr}`).toBe(0);

  const step2 = fillPdf(writeToml(dir, 'step2.toml', [
    'source = "step1.pdf"', 'output = "step2.pdf"', '', ...second]));

  expect(step2.status, `stderr was:\n${step2.stderr}`).toBe(0);
  const page = pageFonts(join(dir, 'step2.pdf'));
  const listed = page.fonts.map((f) => f[0]);
  expect(listed, JSON.stringify(page.fonts)).toContain(SANS);
  expect(listed, JSON.stringify(page.fonts)).toContain(SERIF);
  const textFonts = fontsOfSpansHolding(page, 'DUPONT');
  expect(textFonts, JSON.stringify(page.spans)).not.toHaveLength(0);
  expect(new Set(textFonts)).toEqual(new Set([SANS]));
  const markFonts = fontsOfSpansHolding(page, '✓');
  expect(markFonts, JSON.stringify(page.spans)).not.toHaveLength(0);
  expect(new Set(markFonts)).toEqual(new Set([SANS]));
  const onBlank = pageFonts(join(dir, 'blank.pdf'));
  expect(textFonts).toEqual(fontsOfSpansHolding(onBlank, 'DUPONT'));
  expect(markFonts).toEqual(fontsOfSpansHolding(onBlank, '✓'));
});

// A form whose own font is named F0
// Given a PDF whose printed label uses a font the page names F0
//   (Times-Roman), and a description with a fontfile holding ř and €
//   (DejaVu Sans, under [style]),
// When I fill `Dvořák, 12 €`,
// Then the page reads `Dvořák, 12 €` in the font file's typeface.
//
// Clauses:
// - Given, the page's font named F0: the source's page lists exactly
//   [Times-Roman, F0] before the run.
// - Given, the file holds ř and €: DejaVu Sans does; the run exits 0.
// - reads `Dvořák, 12 €`: page 1's spans hold it whole.
// - in the font file's typeface: each span holding it is drawn in
//   DejaVu Sans (today Times-Roman, the page's F0, reused).
// Cheapest wrong change: embedding the file and drawing with the page's
//   F0; refused by the span's font.
test('fill-pdf writes Dvořák, 12 € with the font file on a page whose own font is named F0', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-page-f0-'));
  writeLabelledPdf(dir, 'F0');
  expect(pageFonts(join(dir, 'form.pdf')).fonts).toEqual([['Times-Roman', 'F0']]);
  copyDejaVu('DejaVuSans', dir, 'sans.ttf');
  const toml = writeToml(dir, 'form.toml', [
    'source = "form.pdf"', 'output = "form-filled.pdf"', '',
    '[style]', 'fontfile = "sans.ttf"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 200', 'text = "Dvořák, 12 €"',
  ]);

  const run = fillPdf(toml);

  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  const page = pageFonts(join(dir, 'form-filled.pdf'));
  const fonts = fontsOfSpansHolding(page, 'Dvořák, 12 €');
  expect(fonts, JSON.stringify(page.spans)).not.toHaveLength(0);
  expect(new Set(fonts)).toEqual(new Set([SANS]));
});

// Two font files
// Given a PDF whose page font is named F1 (Times-Roman, on a label)
//   and a description using two different font files (DejaVu Serif
//   for the first text, DejaVu Sans for the second),
// When I run fill-pdf,
// Then both texts are drawn, each in its own font file.
//
// Clauses:
// - Given, the page's font named F1: the source lists [Times-Roman, F1].
// - Given, two font files: each [[text]] names its own fontfile, the
//   second being the one fill-pdf would name F1.
// - both drawn: a span holds "DUPONT", one holds "Antonín Dvořák".
// - each in its own: DUPONT in DejaVu Serif; Antonín Dvořák in
//   DejaVu Sans (today Times-Roman, the page's F1).
// Cheapest wrong change: renaming only the first file's alias; the
//   second still collides and is refused by its span's font.
test('fill-pdf writes each text with its own font file on a page whose own font is named F1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-page-f1-'));
  writeLabelledPdf(dir, 'F1');
  expect(pageFonts(join(dir, 'form.pdf')).fonts).toEqual([['Times-Roman', 'F1']]);
  copyDejaVu('DejaVuSerif', dir, 'serif.ttf');
  copyDejaVu('DejaVuSans', dir, 'sans.ttf');
  const toml = writeToml(dir, 'form.toml', [
    'source = "form.pdf"', 'output = "form-filled.pdf"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 200', 'fontfile = "serif.ttf"', 'text = "DUPONT"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 300', 'fontfile = "sans.ttf"', 'text = "Antonín Dvořák"',
  ]);

  const run = fillPdf(toml);

  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  const page = pageFonts(join(dir, 'form-filled.pdf'));
  const first = fontsOfSpansHolding(page, 'DUPONT');
  expect(first, JSON.stringify(page.spans)).not.toHaveLength(0);
  expect(new Set(first)).toEqual(new Set([SERIF]));
  const second = fontsOfSpansHolding(page, 'Antonín Dvořák');
  expect(second, JSON.stringify(page.spans)).not.toHaveLength(0);
  expect(new Set(second)).toEqual(new Set([SANS]));
});

// Blank page unchanged
// Given a page with no font of its own,
// When I fill it with a font file (DejaVu Sans, text Dvořák),
// Then the output is as today: the page lists DejaVu Sans as its one
//   font, and Dvořák reads whole, drawn in it.
//
// Clauses:
// - Given, no font of its own: a pdf-lib blank page.
// - as today: exit 0; the page's fonts are exactly [DejaVu Sans] (a
//   change embedding it twice, or adding another, fails); the span
//   holding Dvořák is in DejaVu Sans.
// Cheapest wrong change: always embedding under a new name and a
//   second time; refused by the exact font list.
// Guard: passes today and must keep passing.
test('fill-pdf on a blank page writes with the font file as before', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-blank-fontfile-'));
  await writeBlankPdf(dir);
  copyDejaVu('DejaVuSans', dir, 'sans.ttf');
  const toml = writeToml(dir, 'form.toml', [
    'source = "form.pdf"', 'output = "form-filled.pdf"', '',
    '[style]', 'fontfile = "sans.ttf"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 200', 'text = "Dvořák"',
  ]);

  const run = fillPdf(toml);

  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  const page = pageFonts(join(dir, 'form-filled.pdf'));
  expect(page.fonts.map((f) => f[0])).toEqual([SANS]);
  const fonts = fontsOfSpansHolding(page, 'Dvořák');
  expect(fonts, JSON.stringify(page.spans)).not.toHaveLength(0);
  expect(new Set(fonts)).toEqual(new Set([SANS]));
});
