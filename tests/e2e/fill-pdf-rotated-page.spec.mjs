// bin/fill-pdf on a page stored turned (/Rotate 90, 180, 270): the
// description's coordinates are those of the page as a viewer shows
// it, and what is written reads upright there. Each test writes its
// blank page with PyMuPDF, fills it with one entry, renders the output
// with get_pixmap(dpi=72) (the page as shown, one pixel a point), and
// reads the bounding box of the pixels of the entry's colour.
// Places are never read from get_text("dict"): PyMuPDF gives them in
// the page's unrotated space.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;
const README = new URL('../../README.md', import.meta.url).pathname;
const ENV = { ...process.env, PYTHONIOENCODING: 'utf-8' };

// A folder holding form.pdf, one 595 x 842 page stored with
// `/Rotate rotation`, picture.png (300 x 100, green with a black bar
// along its top 10 rows) and form.toml holding `entry`.
function setup(rotation, entry) {
  const dir = mkdtempSync(join(tmpdir(), `fill-pdf-rotate${rotation}-`));
  const script = [
    'import sys, pymupdf',
    'doc = pymupdf.open()',
    'page = doc.new_page(width=595, height=842)',
    'page.set_rotation(int(sys.argv[2]))',
    'doc.save(sys.argv[1])',
    'pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 300, 100), False)',
    'pix.set_rect(pix.irect, (0, 200, 0))',
    'pix.set_rect(pymupdf.IRect(0, 0, 300, 10), (0, 0, 0))',
    'pix.save(sys.argv[3])',
    'print(pymupdf.open(sys.argv[1])[0].rotation)',
  ].join('\n');
  const made = spawnSync('python3', ['-c', script, join(dir, 'form.pdf'),
    String(rotation), join(dir, 'picture.png')], { encoding: 'utf8', env: ENV });
  expect(made.status, made.stderr).toBe(0);
  expect(made.stdout.trim()).toBe(String(rotation));
  writeFileSync(join(dir, 'form.toml'), [
    'source = "form.pdf"', 'output = "form-filled.pdf"', '', ...entry, '',
  ].join('\n'), 'utf8');
  return dir;
}

// Runs fill-pdf on the folder, renders its output as shown and returns
// { width, height, boxes }: for each colour class (ink, red, green,
// black) the box [x0, y0, x1, y1] of its pixels, in points of the page
// as shown (x1, y1 past the last pixel), or null when none is found.
function fillAndRender(dir) {
  const run = spawnSync('python3', [FILL_PDF, join(dir, 'form.toml')],
    { encoding: 'utf8', env: ENV });
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  const script = [
    'import sys, json, pymupdf',
    'page = pymupdf.open(sys.argv[1])[0]',
    'pix = page.get_pixmap(dpi=72, alpha=False)',
    'w, h, n, st, s = pix.width, pix.height, pix.n, pix.stride, pix.samples',
    'boxes = {"ink": None, "red": None, "green": None, "black": None}',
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
  const shown = JSON.parse(read.stdout);
  // The page as shown: a quarter turn shows it 842 wide, 595 high.
  const sideways = rotation => rotation % 180 !== 0;
  return shown;
}

function expectNear(box, [x0, y0, x1, y1], slack = 1) {
  expect(box, 'no pixel of the colour on the page as shown').not.toBeNull();
  expect(Math.abs(box[0] - x0), `box ${box}`).toBeLessThanOrEqual(slack);
  expect(Math.abs(box[1] - y0), `box ${box}`).toBeLessThanOrEqual(slack);
  expect(Math.abs(box[2] - x1), `box ${box}`).toBeLessThanOrEqual(slack);
  expect(Math.abs(box[3] - y1), `box ${box}`).toBeLessThanOrEqual(slack);
}

function expectShownSize(shown, rotation) {
  const [w, h] = rotation % 180 === 0 ? [595, 842] : [842, 595];
  expect([shown.width, shown.height]).toEqual([w, h]);
}

// Rotations 90 (Text on a quarter turn, Check mark, Cover, Image),
// 180 and 270 (Other turns) and 0 (Plain page, kept as today: the
// same places, a guard green on the base).
for (const rotation of [90, 180, 270, 0]) {
  // Text
  // Given a page stored with /Rotate `rotation` and a [[text]] DOE at
  // x = 100, y = 100 (10 pt, default ink [0.05, 0.15, 0.7]),
  // When I run fill-pdf and render the output as a viewer shows it,
  // Then DOE is upright and its ink lies within x 100-122, y 91-101.
  // Clauses:
  // - stored with /Rotate: the fixture's page.rotation read back equal;
  // - as shown: the pixmap is 842 x 595 on a quarter turn;
  // - the ink found: the box of ink-blue pixels is not null;
  // - x 100-122: box x0 >= 100 and x1 <= 122;
  // - y 91-101: box y0 >= 91 and y1 <= 101;
  // - upright: box at least 18 wide and 5 to 10 high (about 21 x 7),
  //   never the reverse a sideways DOE gives.
  // Cheapest wrong change: moving the point by the derotation matrix
  // but writing unturned, refused by the width / height check.
  test(`fill-pdf writes DOE upright within x 100-122, y 91-101 of the page as shown, stored with /Rotate ${rotation}`, () => {
    const dir = setup(rotation, ['[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DOE"']);
    const shown = fillAndRender(dir);
    const box = shown.boxes.ink;
    expect(box, 'no ink on the page as shown').not.toBeNull();
    expect(box[0], `box ${box}`).toBeGreaterThanOrEqual(100);
    expect(box[2], `box ${box}`).toBeLessThanOrEqual(122);
    expect(box[1], `box ${box}`).toBeGreaterThanOrEqual(91);
    expect(box[3], `box ${box}`).toBeLessThanOrEqual(101);
    expect(box[2] - box[0], `box ${box}`).toBeGreaterThanOrEqual(18);
    expect(box[3] - box[1], `box ${box}`).toBeGreaterThanOrEqual(5);
    expect(box[3] - box[1], `box ${box}`).toBeLessThanOrEqual(10);
    expectShownSize(shown, rotation);
  });

  // Check mark
  // Given the page stored with /Rotate `rotation` and a [[check]] at
  // x = 100, y = 150 (default mark X, 10 pt),
  // When I run fill-pdf,
  // Then the X is upright with its ink within x 100-108, y 141-151.
  // Clauses:
  // - the ink found: the box of ink-blue pixels is not null;
  // - x 100-108: box x0 >= 100 and x1 <= 108;
  // - y 141-151: box y0 >= 141 and y1 <= 151;
  // - a whole X, not a sliver: box at least 5 wide and 5 high.
  // An X turned a quarter is nearly its own shape (6.7 x 7.2 pt): its
  // uprightness is proven by its place, which a turned glyph written
  // at the moved point leaves (it then lies above or left of it).
  // Cheapest wrong change: the mark left at the unrotated point,
  // refused by the bounds.
  test(`fill-pdf writes the check mark X within x 100-108, y 141-151 of the page as shown, stored with /Rotate ${rotation}`, () => {
    const dir = setup(rotation, ['[[check]]', 'page = 1', 'x = 100', 'y = 150']);
    const shown = fillAndRender(dir);
    const box = shown.boxes.ink;
    expect(box, 'no ink on the page as shown').not.toBeNull();
    expect(box[0], `box ${box}`).toBeGreaterThanOrEqual(100);
    expect(box[2], `box ${box}`).toBeLessThanOrEqual(108);
    expect(box[1], `box ${box}`).toBeGreaterThanOrEqual(141);
    expect(box[3], `box ${box}`).toBeLessThanOrEqual(151);
    expect(box[2] - box[0], `box ${box}`).toBeGreaterThanOrEqual(5);
    expect(box[3] - box[1], `box ${box}`).toBeGreaterThanOrEqual(5);
    expectShownSize(shown, rotation);
  });

  // Cover
  // Given the page stored with /Rotate `rotation` and a red [[mask]]
  // with rect = [100, 200, 200, 220],
  // When I run fill-pdf,
  // Then the rectangle covers x 100-200 and y 200-220 as shown.
  // Clauses:
  // - red found: the box of red pixels is not null;
  // - x 100-200 and y 200-220: each edge of the red box within 1 pt,
  //   so a rectangle turned to 20 x 100 or moved is refused.
  // Cheapest wrong change: the rect drawn unmoved in unrotated space,
  // refused by its edges.
  test(`fill-pdf paints the mask over x 100-200, y 200-220 of the page as shown, stored with /Rotate ${rotation}`, () => {
    const dir = setup(rotation, ['[[mask]]', 'page = 1', 'rect = [100, 200, 200, 220]', 'color = [1, 0, 0]']);
    const shown = fillAndRender(dir);
    expectNear(shown.boxes.red, [100, 200, 200, 220]);
    expectShownSize(shown, rotation);
  });

  // Image
  // Given the page stored with /Rotate `rotation` and an [[image]]
  // with rect = [100, 300, 400, 400] of a 300 x 100 picture, green
  // with a black bar along its top edge (its top 10 rows),
  // When I run fill-pdf,
  // Then the picture is upright and covers x 100-400, y 300-400.
  // Clauses:
  // - covers x 100-400, y 300-400: the box of green and black pixels
  //   together, each edge within 1 pt;
  // - upright: the black bar lies along the top, its box x 100-400,
  //   y 300-310, each edge within 1 pt (a picture turned half sits it
  //   at 390-400, a quarter turn makes it a column).
  // Cheapest wrong change: the rect moved but the picture written
  // unturned, refused by the bar's place.
  test(`fill-pdf lays the picture upright over x 100-400, y 300-400 of the page as shown, stored with /Rotate ${rotation}`, () => {
    const dir = setup(rotation, ['[[image]]', 'page = 1', 'rect = [100, 300, 400, 400]', 'file = "picture.png"']);
    const shown = fillAndRender(dir);
    const { green, black } = shown.boxes;
    expect(green, 'no green pixel on the page as shown').not.toBeNull();
    expect(black, 'no black pixel on the page as shown').not.toBeNull();
    const all = [Math.min(green[0], black[0]), Math.min(green[1], black[1]),
      Math.max(green[2], black[2]), Math.max(green[3], black[3])];
    expectNear(all, [100, 300, 400, 400]);
    expectNear(black, [100, 300, 400, 310]);
    expectShownSize(shown, rotation);
  });
}

// Said in the README
// Given the README part "Two pitfalls of the coordinate system",
// When I read it,
// Then it says that on a page stored turned, coordinates are counted
// on the page as a viewer shows it.
// Clauses:
// - in that part: the text between its "### Two pitfalls of the
//   coordinate system" heading and the next heading, found;
// - a page stored turned tied to the rule: one sentence of it names
//   `/Rotate` and says coordinates are counted on the page as a
//   viewer shows it (emphasis and line breaks ignored);
// - said as what the CLI does, not denied: no sentence of the part
//   that names /Rotate says the CLI does not yet turn its entries
//   (the aside the base still carries, so this is red today).
// Cheapest wrong change: the fix leaving the aside in place, refused
// by the last check; the sentence reworded away, by the second.
test('the README says coordinates on a page stored turned are counted on the page as a viewer shows it', () => {
  const readme = readFileSync(README, 'utf8');
  const start = readme.indexOf('### Two pitfalls of the coordinate system');
  expect(start, 'no "Two pitfalls of the coordinate system" heading').toBeGreaterThanOrEqual(0);
  const rest = readme.slice(start + 3);
  const next = rest.search(/^#{1,6} /m);
  const part = (next < 0 ? rest : rest.slice(0, next))
    .replace(/\*\*/g, '').replace(/\s+/g, ' ');
  const sentences = part.split(/(?<=[.!?])\)?\s+/);
  const turned = sentences.filter(s => s.includes('/Rotate'));
  expect(turned.some(s => /counted on the page as a viewer shows it/i.test(s)),
    `sentences naming /Rotate:\n${turned.join('\n')}`).toBe(true);
  expect(turned.filter(s => /not yet/i.test(s)),
    'the part still says the CLI does not yet turn its entries').toEqual([]);
});
