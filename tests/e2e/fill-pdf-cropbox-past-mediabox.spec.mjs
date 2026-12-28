// bin/fill-pdf on a page whose CropBox goes past its MediaBox. The page a
// viewer shows is the part of the CropBox inside the MediaBox, and the
// description's coordinates are counted from that page's top left
// corner, after its /Rotate. The text, the mark, the cover and the
// picture must land there.
//
// PyMuPDF will not set a CropBox that goes past the MediaBox, so each
// test writes its blank one-page PDF as raw PDF. The test then runs
// bin/fill-pdf on it and renders the output with get_pixmap(dpi=72). That
// render is the page as shown, one pixel per point, and MuPDF clips it
// to the CropBox inside the MediaBox. Last, the test reads the box of
// each colour.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;
const ENV = { ...process.env, PYTHONIOENCODING: 'utf-8' };

const TEXT_ONLY = ['[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DOE"'];

const FOUR_KINDS = [
  '[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DOE"', '',
  '[[check]]', 'page = 1', 'x = 100', 'y = 150', 'ink = [0, 0.7, 0.7]', '',
  '[[mask]]', 'page = 1', 'rect = [100, 200, 200, 220]', 'color = [1, 0, 0]', '',
  '[[image]]', 'page = 1', 'rect = [100, 300, 400, 400]', 'file = "picture.png"',
];

// A folder holding form.pdf, which is one blank page with exactly these
// boxes written as raw PDF, plus picture.png and form.toml with the given
// entries.
function setup({ mediabox, cropbox = null, rotate = 0 }, entries) {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-cropbox-past-'));
  let page = `<< /Type /Page /Parent 2 0 R /MediaBox [${mediabox.join(' ')}]`;
  if (cropbox) page += ` /CropBox [${cropbox.join(' ')}]`;
  if (rotate) page += ` /Rotate ${rotate}`;
  page += ' /Resources << >> /Contents 4 0 R >>';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    page,
    '<< /Length 0 >>\nstream\n\nendstream',
  ];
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
  // 300 x 100, green with a black bar along its top 10 rows.
  const picture = spawnSync('python3', ['-c', [
    'import sys, pymupdf',
    'pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 300, 100), False)',
    'pix.set_rect(pix.irect, (0, 200, 0))',
    'pix.set_rect(pymupdf.IRect(0, 0, 300, 10), (0, 0, 0))',
    'pix.save(sys.argv[1])',
  ].join('\n'), join(dir, 'picture.png')], { encoding: 'utf8', env: ENV });
  expect(picture.status, picture.stderr).toBe(0);
  writeFileSync(join(dir, 'form.toml'), [
    'source = "form.pdf"', 'output = "form-filled.pdf"', '', ...entries, '',
  ].join('\n'), 'utf8');
  return dir;
}

// Runs bin/fill-pdf, renders the page as shown and returns the boxes
// [x0, y0, x1, y1] of the ink (blue text), cyan (the mark), red (the
// cover), and green and black (the picture).
function fillAndRender(dir) {
  const run = spawnSync('python3', [FILL_PDF, join(dir, 'form.toml')],
    { encoding: 'utf8', env: ENV });
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  const script = [
    'import sys, json, pymupdf',
    'page = pymupdf.open(sys.argv[1])[0]',
    'pix = page.get_pixmap(dpi=72, alpha=False)',
    'w, h, n, st, s = pix.width, pix.height, pix.n, pix.stride, pix.samples',
    'boxes = {k: None for k in ("ink", "cyan", "red", "green", "black")}',
    'def add(k, x, y):',
    '    b = boxes[k]',
    '    if b is None:',
    '        boxes[k] = [x, y, x + 1, y + 1]',
    '    else:',
    '        b[0] = min(b[0], x); b[1] = min(b[1], y)',
    '        b[2] = max(b[2], x + 1); b[3] = max(b[3], y + 1)',
    'for y in range(h):',
    '    row = y * st',
    '    for x in range(w):',
    '        i = row + x * n',
    '        r, g, b = s[i], s[i + 1], s[i + 2]',
    '        if r > 240 and g > 240 and b > 240:',
    '            continue',
    '        if r < 80 and g < 80 and b < 80:',
    '            add("black", x, y)',
    '        elif g - r > 60 and b - r > 60 and abs(g - b) < 60:',
    '            add("cyan", x, y)',
    '        elif b - r > 60 and b - g > 60:',
    '            add("ink", x, y)',
    '        elif r - g > 60 and r - b > 60:',
    '            add("red", x, y)',
    '        elif g - r > 60 and g - b > 60:',
    '            add("green", x, y)',
    'print(json.dumps({"width": w, "height": h, "boxes": boxes}))',
  ].join('\n');
  const read = spawnSync('python3', ['-c', script, join(dir, 'form-filled.pdf')],
    { encoding: 'utf8', env: ENV });
  expect(read.status, read.stderr).toBe(0);
  return JSON.parse(read.stdout);
}

function expectNear(box, want, what, slack = 1) {
  expect(box, `no pixel of ${what} on the page as shown`).not.toBeNull();
  for (const [i, w] of want.entries()) {
    expect(Math.abs(box[i] - w), `${what}: box ${box}, wanted ${want}`)
      .toBeLessThanOrEqual(slack);
  }
}

// The four kinds of FOUR_KINDS where the description puts them on a plain
// page and upright: DOE wide and low at baseline 100, the X at baseline
// 150, the red cover on [100 200 200 220], and the picture on
// [100 300 400 400] with its black bar along its top.
function expectFourKindsAsDescribed({ ink, cyan, red, green, black }) {
  expectNear(ink, [101, 93, 121, 100], 'DOE', 2);
  expect(ink[2] - ink[0], `DOE upright: box ${ink}`).toBeGreaterThanOrEqual(18);
  expect(ink[3] - ink[1], `DOE upright: box ${ink}`).toBeLessThanOrEqual(10);
  expect(cyan, 'no pixel of the X on the page as shown').not.toBeNull();
  expect(cyan[0], `the X: box ${cyan}`).toBeGreaterThanOrEqual(100);
  expect(cyan[1], `the X: box ${cyan}`).toBeGreaterThanOrEqual(141);
  expect(cyan[2], `the X: box ${cyan}`).toBeLessThanOrEqual(108);
  expect(cyan[3], `the X: box ${cyan}`).toBeLessThanOrEqual(151);
  expectNear(red, [100, 200, 200, 220], 'the cover');
  expect(green, 'no green pixel of the picture on the page as shown').not.toBeNull();
  expect(black, 'no black pixel of the picture on the page as shown').not.toBeNull();
  const picture = [Math.min(green[0], black[0]), Math.min(green[1], black[1]),
    Math.max(green[2], black[2]), Math.max(green[3], black[3])];
  expectNear(picture, [100, 300, 400, 400], 'the picture');
  expectNear(black, [100, 300, 400, 310], 'the bar along the top of the picture');
}

// Too tall
// Given a page with MediaBox 0 0 612 792 and CropBox 0 0 595 842, so the
//   shown page is 0 0 595 792 and the CropBox is 50 pt taller than it.
// When fill-pdf runs with DOE at 100, 100.
// Then the ink of DOE spans x 101 to 121 and y 93 to 100 of the page as
//   shown.
// Clauses:
// - The CropBox goes past the MediaBox at the top: the raw boxes above
//   set this up.
// - The text is DOE in default blue ink: the "ink" colour box.
// - x 101 to 121: box[0] and box[2] within 2 pixels.
// - y 93 to 100, measured from the top of the shown page rather than of
//   the CropBox: box[1] and box[3] within 2 pixels. Counting from the
//   CropBox's top puts it 50 pt higher.
// Cheapest wrong change: shifting by a fixed amount fixes only one height
// and fails the next test. Dropping the text leaves the box null, and
// expectNear fails first.
test('fill-pdf places DOE on the page as shown when the CropBox is taller than the MediaBox', () => {
  const shown = fillAndRender(setup(
    { mediabox: [0, 0, 612, 792], cropbox: [0, 0, 595, 842] }, TEXT_ONLY));
  expectNear(shown.boxes.ink, [101, 93, 121, 100], 'DOE', 2);
});

// Text that vanished
// Given MediaBox 0 0 612 792 and CropBox 0 0 612 1008, so the CropBox
//   runs 216 pt above the MediaBox.
// When the same description runs: DOE at 100, 100.
// Then DOE is on the page, at x 101 to 121 and y 93 to 100.
// Clauses:
// - DOE is on the page at all: the ink box is not null (inside
//   expectNear). Today the text lands above the MediaBox and is lost.
// - It is at the same place: all four edges within 2 pixels.
// Cheapest wrong change: clamping the text inside the page puts it at the
//   wrong y and fails.
test('fill-pdf keeps DOE on the page as shown when the CropBox runs far above the MediaBox', () => {
  const shown = fillAndRender(setup(
    { mediabox: [0, 0, 612, 792], cropbox: [0, 0, 612, 1008] }, TEXT_ONLY));
  expectNear(shown.boxes.ink, [101, 93, 121, 100], 'DOE', 2);
});

// Past every side
// Given MediaBox 0 0 595 842 and CropBox -20 -30 615 872, so the shown
//   page is the whole MediaBox and the CropBox goes past it on all four
//   sides.
// When fill-pdf places a text, a check mark, a cover and a picture.
// Then each one is where the same description puts it on a plain page.
// Clauses:
// - The text: DOE's box near [101 93 121 100].
// - The mark: the X inside [100 141 108 151].
// - The cover: red within 1 pixel of [100 200 200 220].
// - The picture: green and black together within 1 pixel of
//   [100 300 400 400], with the black bar on top.
// - All four sides count: a fix for x alone, or for y alone, moves one
//   edge by 20 or 30 pt and fails.
// Cheapest wrong change: fixing text alone leaves the cover and the
//   picture off by the CropBox's offset, which the red and picture
//   checks catch.
test('fill-pdf places text, mark, cover and picture as on a plain page when the CropBox goes past every side', () => {
  const shown = fillAndRender(setup(
    { mediabox: [0, 0, 595, 842], cropbox: [-20, -30, 615, 872] }, FOUR_KINDS));
  expectFourKindsAsDescribed(shown.boxes);
});

// Turned
// Given the past-every-side page (MediaBox 0 0 595 842, CropBox
//   -20 -30 615 872), stored with /Rotate 90, 180 or 270.
// When fill-pdf places the four kinds.
// Then each one is upright and where the description says on the page as
//   shown.
// Clauses:
// - The rotation is each of the three: one test for each.
// - Upright: DOE is at least 18 wide and at most 10 tall, and the black
//   bar is along the top of the picture.
// - The place: each box is checked as in the test above, in the shown
//   page's own coordinates.
// Cheapest wrong change: undoing the CropBox offset without turning it
//   moves the cover and the picture on the turned page, which the
//   checks catch.
for (const rotation of [90, 180, 270]) {
  test(`fill-pdf places text, mark, cover and picture upright on a page turned by ${rotation} whose CropBox goes past every side`, () => {
    const shown = fillAndRender(setup(
      { mediabox: [0, 0, 595, 842], cropbox: [-20, -30, 615, 872], rotate: rotation },
      FOUR_KINDS));
    expectFourKindsAsDescribed(shown.boxes);
  });
}

// Pages right today (a guard: these pass today and must keep passing)
// Given a plain page, a page cropped inside its MediaBox, or a turned
//   page.
// When fill-pdf places the four kinds.
// Then the result is as before: each one is where the description puts
//   it, upright.
// Clauses:
// - Each page kind: one test for each.
// - The result: the same checks as above, which these pages already
//   pass.
// Cheapest wrong change: a fix that also shifts pages without a CropBox,
//   or with one inside the MediaBox, fails here.
const RIGHT_TODAY = [
  { name: 'a plain page', boxes: { mediabox: [0, 0, 595, 842] } },
  { name: 'a page cropped inside its MediaBox',
    boxes: { mediabox: [0, 0, 695, 942], cropbox: [50, 100, 645, 842] } },
  { name: 'a page turned by 90', boxes: { mediabox: [0, 0, 595, 842], rotate: 90 } },
];
for (const { name, boxes } of RIGHT_TODAY) {
  test(`fill-pdf still places text, mark, cover and picture as described on ${name}`, () => {
    const shown = fillAndRender(setup(boxes, FOUR_KINDS));
    expectFourKindsAsDescribed(shown.boxes);
  });
}
