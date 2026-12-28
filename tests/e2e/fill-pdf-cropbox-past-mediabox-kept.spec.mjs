// bin/fill-pdf on a page whose CropBox goes past its MediaBox: beside
// placing the text where the page as shown puts it (see
// fill-pdf-cropbox-past-mediabox.spec.mjs), the output keeps the page's
// boxes as the source wrote them, and a CropBox the page inherits from its
// page tree counts the same as its own and is kept, as the page's own copy.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;
const ENV = { ...process.env, PYTHONIOENCODING: 'utf-8' };

// A folder with form.pdf, one blank page written as raw PDF with the given
// keys on its page tree node and on its page, and form.toml placing DOE
// at 100, 100.
function setup(pagesKeys, pageKeys) {
  return setupObjects([
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [3 0 R] /Count 1 ${pagesKeys} >>`,
    `<< /Type /Page /Parent 2 0 R ${pageKeys} /Resources << >> /Contents 4 0 R >>`,
    '<< /Length 0 >>\nstream\n\nendstream',
  ]);
}

// The same with the PDF's objects as given, object 1 its catalog; with
// objstm, form.pdf is saved again by PyMuPDF with its objects (the pages
// among them) kept in object streams, as most PDFs of today keep them.
function setupObjects(objects, { objstm = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-cropbox-kept-'));
  let body = '%PDF-1.7\n';
  const offsets = [];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  writeFileSync(join(dir, 'form.pdf'), Buffer.from(body, 'latin1'));
  if (objstm) {
    const save = spawnSync('python3', ['-c', [
      'import sys, pymupdf',
      'doc = pymupdf.open(sys.argv[1])',
      'doc.save(sys.argv[2], use_objstms=1)',
    ].join('\n'), join(dir, 'form.pdf'), join(dir, 'form-objstm.pdf')],
    { encoding: 'utf8', env: ENV });
    expect(save.status, save.stderr).toBe(0);
    renameSync(join(dir, 'form-objstm.pdf'), join(dir, 'form.pdf'));
    const saved = readFileSync(join(dir, 'form.pdf'), 'latin1');
    expect(saved, 'the page is not in an object stream').not.toMatch(/\d+ \d+ obj\s*<<\s*\/Type\s*\/Page\b/);
  }
  writeFileSync(join(dir, 'form.toml'), [
    'source = "form.pdf"', 'output = "form-filled.pdf"', '',
    '[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DOE"', '',
  ].join('\n'), 'utf8');
  return dir;
}

// Runs bin/fill-pdf, then returns the page's own CropBox entry in the
// output, the size of the page as shown, and the box of DOE's blue ink on
// it.
function fill(dir) {
  const run = spawnSync('python3', [FILL_PDF, join(dir, 'form.toml')],
    { encoding: 'utf8', env: ENV });
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  const read = spawnSync('python3', ['-c', [
    'import sys, json, pymupdf',
    'doc = pymupdf.open(sys.argv[1])',
    'page = doc[0]',
    // Rendered as shown, one pixel a point: PyMuPDF's rotation_matrix
    // has the same CropBox offset as its insert_text, so the words'
    // boxes cannot be trusted here.
    'pix = page.get_pixmap(dpi=72, alpha=False)',
    'box = None',
    'for y in range(pix.height):',
    '    for x in range(pix.width):',
    '        r, g, b = pix.pixel(x, y)',
    '        if b - r > 60 and b - g > 60:',
    '            box = [x, y, x + 1, y + 1] if box is None else [min(box[0], x),',
    '                   min(box[1], y), max(box[2], x + 1), max(box[3], y + 1)]',
    'print(json.dumps({"cropbox": doc.xref_get_key(page.xref, "CropBox"),',
    '                  "size": [pix.width, pix.height], "doe": box}))',
  ].join('\n'), join(dir, 'form-filled.pdf')], { encoding: 'utf8', env: ENV });
  expect(read.status, read.stderr).toBe(0);
  return JSON.parse(read.stdout);
}

// DOE's ink at baseline 100 from x 100, upright: x 101 to 121, y 93 to
// 100, as on a plain page.
function expectDoeAsDescribed(doe) {
  expect(doe, 'DOE is not on the page as shown').not.toBeNull();
  for (const [i, want] of [101, 93, 121, 100].entries()) {
    expect(Math.abs(doe[i] - want), `DOE: box ${doe}`).toBeLessThanOrEqual(2);
  }
}

test('fill-pdf keeps the CropBox the source gave a page that goes past its MediaBox', () => {
  const out = fill(setup('', '/MediaBox [0 0 612 792] /CropBox [0 0 595 842]'));
  expect(out.cropbox).toEqual(['array', '[0 0 595 842]']);
  expectDoeAsDescribed(out.doe);
});

test('fill-pdf counts from the page as shown when the CropBox past the MediaBox is inherited', () => {
  const out = fill(setup('/MediaBox [0 0 595 842] /CropBox [-20 -30 615 872]', '/Rotate 90'));
  // The page had no CropBox of its own: it gets a copy of the inherited
  // one, never /CropBox null, which PDFium and pdf.js read as no CropBox.
  expect(out.cropbox).toEqual(['array', '[-20 -30 615 872]']);
  expect(out.size).toEqual([842, 595]);
  expectDoeAsDescribed(out.doe);
});

test('fill-pdf keeps an inherited CropBox that goes past the MediaBox on some sides only', () => {
  const out = fill(setup('/CropBox [50 50 700 700]', '/MediaBox [0 0 612 792]'));
  expect(out.cropbox).toEqual(['array', '[50 50 700 700]']);
  // Shown: 50 50 612 700, as in the source.
  expect(out.size).toEqual([562, 650]);
  expectDoeAsDescribed(out.doe);
});

test('fill-pdf counts from the shown top when the CropBox goes past the top only', () => {
  // Past the MediaBox's top by 108, 100 inside its bottom: shown 0 100 612
  // 792. Mixing top and bottom up would put DOE 108 or 100 pt off.
  const out = fill(setup('', '/MediaBox [0 0 612 792] /CropBox [0 100 612 900]'));
  expect(out.cropbox).toEqual(['array', '[0 100 612 900]']);
  expect(out.size).toEqual([612, 692]);
  expectDoeAsDescribed(out.doe);
});

test('fill-pdf counts from the shown top when the CropBox goes past the bottom only', () => {
  // Inside the MediaBox's top by 92, past its bottom by 40: shown 0 0 612
  // 700.
  const out = fill(setup('', '/MediaBox [0 0 612 792] /CropBox [0 -40 612 700]'));
  expect(out.cropbox).toEqual(['array', '[0 -40 612 700]']);
  expect(out.size).toEqual([612, 700]);
  expectDoeAsDescribed(out.doe);
});

test('fill-pdf places DOE upright on a turned page whose CropBox goes past one side only', () => {
  const out = fill(setup('', '/MediaBox [0 0 612 792] /CropBox [0 100 612 900] /Rotate 90'));
  expect(out.cropbox).toEqual(['array', '[0 100 612 900]']);
  expect(out.size).toEqual([692, 612]);
  expectDoeAsDescribed(out.doe);
});

test('fill-pdf counts from the nearest page tree node holding the CropBox', () => {
  // The root says 0 0 612 1008, the node under it -20 -30 615 872: the
  // page inherits the nearer one, and is shown as 0 0 595 842.
  const out = fill(setupObjects([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [5 0 R] /Count 1 /CropBox [0 0 612 1008] >>',
    '<< /Type /Page /Parent 5 0 R /MediaBox [0 0 595 842] /Resources << >> /Contents 4 0 R >>',
    '<< /Length 0 >>\nstream\n\nendstream',
    '<< /Type /Pages /Parent 2 0 R /Kids [3 0 R] /Count 1 /CropBox [-20 -30 615 872] >>',
  ]));
  expect(out.cropbox).toEqual(['array', '[-20 -30 615 872]']);
  expect(out.size).toEqual([595, 842]);
  expectDoeAsDescribed(out.doe);
});

test('fill-pdf keeps a page saying /CropBox null as the source wrote it', () => {
  // PDFium and pdf.js read /CropBox null as no CropBox: the page shows its
  // whole MediaBox, never the page tree's box, before and after.
  const dir = setup('/CropBox [-20 -30 615 872]', '/MediaBox [0 0 595 842] /CropBox null');
  const out = fill(dir);
  const filled = readFileSync(join(dir, 'form-filled.pdf'), 'latin1');
  expect(filled).toMatch(/\/CropBox\s*null/);
  expect(out.size).toEqual([595, 842]);
  expectDoeAsDescribed(out.doe);
});

test('fill-pdf writes a page kept in an object stream so that pdf.js reads it', async () => {
  // PyMuPDF 1.23 wrote such a page, once its CropBox was set, as "3 1 obj"
  // while the page tree still said "3 0 R"; pdf.js then drew nothing.
  const dir = setupObjects([
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /CropBox [0 0 595 842] /Resources << >> /Contents 4 0 R >>',
    '<< /Length 0 >>\nstream\n\nendstream',
  ], { objstm: true });
  const out = fill(dir);
  expect(out.cropbox).toEqual(['array', '[0 0 595 842]']);
  expectDoeAsDescribed(out.doe);

  const data = new Uint8Array(readFileSync(join(dir, 'form-filled.pdf')));
  // Every page the page tree names is written under the generation it is
  // named by.
  const text = Buffer.from(data).toString('latin1');
  const kids = [...text.matchAll(/\/Kids\s*\[([^\]]*)\]/g)]
    .flatMap((m) => [...m[1].matchAll(/(\d+)\s+(\d+)\s+R/g)]);
  expect(kids.length).toBeGreaterThan(0);
  for (const [, num, gen] of kids) {
    const header = text.match(new RegExp(`(?:^|[^0-9])${num} (\\d+) obj`));
    expect(header, `object ${num} is not written on its own`).toBeTruthy();
    expect(header[1], `object ${num}`).toBe(gen);
  }

  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const pdf = await pdfjs.getDocument({ data, verbosity: 1, stopAtErrors: true }).promise;
  const page = await pdf.getPage(1);
  const viewport = page.getViewport({ scale: 1 });
  expect([viewport.width, viewport.height]).toEqual([595, 792]);
  const content = await page.getTextContent();
  const item = content.items.find((i) => i.str.includes('DOE'));
  expect(item, 'pdf.js finds no DOE on the page').toBeTruthy();
  // The baseline's start, on the page as shown: 100, 100.
  const [x, y] = viewport.convertToViewportPoint(item.transform[4], item.transform[5]);
  expect(Math.abs(x - 100)).toBeLessThanOrEqual(1);
  expect(Math.abs(y - 100)).toBeLessThanOrEqual(1);
  await pdf.destroy();
});
