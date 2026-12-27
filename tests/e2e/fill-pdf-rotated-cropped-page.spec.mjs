// bin/fill-pdf on a page both stored turned (/Rotate 90, 180, 270) and
// cropped, or turned with a MediaBox that does not start at 0,0: the
// description's coordinates are those of the page as a viewer shows it,
// the visible area counted from its top left corner after the turn. The
// text, the mark, the cover and the picture all land there, as the web
// app places them. (PyMuPDF places a rectangle on a turned page without
// the CropBox's offset; text it places with it: only the cover and the
// picture went astray, by the offset.) Each test writes its blank page
// with PyMuPDF, fills it with all four entries in four colours, renders
// the output with get_pixmap(dpi=72) (the page as shown, one pixel a
// point) and reads the bounding box of each colour.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;
const ENV = { ...process.env, PYTHONIOENCODING: 'utf-8' };

// The two pages of the review: a CropBox inside a larger MediaBox, and
// a MediaBox that does not start at 0,0 (no CropBox). Either shows a
// visible area of 595 x 742 or 595 x 842 points before the turn.
const PAGES = [
  { name: 'CropBox [50 100 645 842] in MediaBox [0 0 695 942]',
    mediabox: [0, 0, 695, 942], cropbox: [50, 100, 645, 842], size: [595, 742] },
  { name: 'MediaBox [30 40 625 882]',
    mediabox: [30, 40, 625, 882], cropbox: null, size: [595, 842] },
];

const ENTRIES = [
  '[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DOE"', '',
  '[[check]]', 'page = 1', 'x = 100', 'y = 150', 'ink = [0, 0.7, 0.7]', '',
  '[[mask]]', 'page = 1', 'rect = [100, 200, 200, 220]', 'color = [1, 0, 0]', '',
  '[[image]]', 'page = 1', 'rect = [100, 300, 400, 400]', 'file = "picture.png"',
];

function setup(rotation, { mediabox, cropbox }) {
  const dir = mkdtempSync(join(tmpdir(), `fill-pdf-rotate${rotation}-boxes-`));
  const script = [
    'import sys, json, pymupdf',
    'mb = json.loads(sys.argv[3]); cb = json.loads(sys.argv[4])',
    'doc = pymupdf.open()',
    'page = doc.new_page(width=mb[2] - mb[0], height=mb[3] - mb[1])',
    'page.set_mediabox(pymupdf.Rect(*mb))',
    'if cb: page.set_cropbox(pymupdf.Rect(*cb))',
    'page.set_rotation(int(sys.argv[2]))',
    'doc.save(sys.argv[1])',
    // 300 x 100, green with a black bar along its top 10 rows.
    'pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 300, 100), False)',
    'pix.set_rect(pix.irect, (0, 200, 0))',
    'pix.set_rect(pymupdf.IRect(0, 0, 300, 10), (0, 0, 0))',
    'pix.save(sys.argv[5])',
    'p = pymupdf.open(sys.argv[1])[0]',
    'print(json.dumps([p.rotation, list(p.mediabox)]))',
  ].join('\n');
  const made = spawnSync('python3', ['-c', script, join(dir, 'form.pdf'),
    String(rotation), JSON.stringify(mediabox), JSON.stringify(cropbox),
    join(dir, 'picture.png')], { encoding: 'utf8', env: ENV });
  expect(made.status, made.stderr).toBe(0);
  const [rot, mb] = JSON.parse(made.stdout);
  expect(rot).toBe(rotation);
  expect(mb).toEqual(mediabox);
  writeFileSync(join(dir, 'form.toml'), [
    'source = "form.pdf"', 'output = "form-filled.pdf"', '', ...ENTRIES, '',
  ].join('\n'), 'utf8');
  return dir;
}

// Boxes [x0, y0, x1, y1] on the page as shown of the ink (blue text),
// cyan (the mark), red (the cover), green and black (the picture).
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

function expectNear(box, [x0, y0, x1, y1], what, slack = 1) {
  expect(box, `no pixel of ${what} on the page as shown`).not.toBeNull();
  for (const [i, want] of [x0, y0, x1, y1].entries()) {
    expect(Math.abs(box[i] - want), `${what}: box ${box}`).toBeLessThanOrEqual(slack);
  }
}

function expectWithin(box, [x0, y0, x1, y1], what) {
  expect(box, `no pixel of ${what} on the page as shown`).not.toBeNull();
  expect(box[0], `${what}: box ${box}`).toBeGreaterThanOrEqual(x0);
  expect(box[1], `${what}: box ${box}`).toBeGreaterThanOrEqual(y0);
  expect(box[2], `${what}: box ${box}`).toBeLessThanOrEqual(x1);
  expect(box[3], `${what}: box ${box}`).toBeLessThanOrEqual(y1);
}

for (const pageBoxes of PAGES) {
  for (const rotation of [90, 180, 270, 0]) {
    test(`fill-pdf places text, mark, cover and picture where the page shows them, stored with /Rotate ${rotation}, ${pageBoxes.name}`, () => {
      const shown = fillAndRender(setup(rotation, pageBoxes));
      const [w, h] = pageBoxes.size;
      expect([shown.width, shown.height])
        .toEqual(rotation % 180 === 0 ? [w, h] : [h, w]);
      const { ink, cyan, red, green, black } = shown.boxes;
      // DOE upright: about 21 x 7, never the reverse.
      expectWithin(ink, [100, 91, 122, 101], 'DOE');
      expect(ink[2] - ink[0], `DOE: box ${ink}`).toBeGreaterThanOrEqual(18);
      expect(ink[3] - ink[1], `DOE: box ${ink}`).toBeLessThanOrEqual(10);
      expectWithin(cyan, [100, 141, 108, 151], 'the X');
      expectNear(red, [100, 200, 200, 220], 'the cover');
      expect(green, 'no green pixel on the page as shown').not.toBeNull();
      const picture = [Math.min(green[0], black[0]), Math.min(green[1], black[1]),
        Math.max(green[2], black[2]), Math.max(green[3], black[3])];
      expectNear(picture, [100, 300, 400, 400], 'the picture');
      // Upright: the black bar along its top.
      expectNear(black, [100, 300, 400, 310], 'the bar of the picture');
    });
  }
}
