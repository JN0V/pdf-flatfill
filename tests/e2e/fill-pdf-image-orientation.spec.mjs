// bin/fill-pdf given a phone photo of a signature: a JPEG whose pixels
// are stored turned or flipped, with an EXIF Orientation tag saying
// how to show them. Every viewer shows it upright; the filled PDF
// must too, in the description's rectangle, on a plain page and on a
// page stored turned, as the web app's own PDF shows it. Each test
// renders the page as shown (get_pixmap, dpi 72, one pixel a point)
// and reads where the picture's black bar and red square land; on an
// unturned page the picture's box is read with get_image_info() too.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { makeFixtures, ARTIFACTS } from './fixtures.mjs';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;
const ENV = { ...process.env, PYTHONIOENCODING: 'utf-8' };

// The upright picture is 300 x 100: a black bar along its top 20 rows
// and a red square (x 0-60, y 30-90) at its left end, so that every
// turn and flip shows. The stored files hold its pixels as a camera
// would for each tag, as app-image-orientation.spec.mjs builds them:
// up = upright, 2 = mirrored left to right, 3 = upside down,
// 4 = mirrored top to bottom, 5 = transposed, 6 = to turn a quarter
// clockwise, 7 = transversed, 8 = to turn a quarter the other way.
// up.png is the upright PNG.
const MAKE_PICTURES = [
  'import sys, pymupdf',
  'W, H = 300, 100',
  'def up(x, y):',
  '    if y < 20: return (0, 0, 0)',
  '    if x < 60 and 30 <= y < 90: return (220, 0, 0)',
  '    return (255, 255, 255)',
  'stored = {',
  "    'up': (W, H, lambda i, j: up(i, j)),",
  "    '2': (W, H, lambda i, j: up(W - 1 - i, j)),",
  "    '3': (W, H, lambda i, j: up(W - 1 - i, H - 1 - j)),",
  "    '4': (W, H, lambda i, j: up(i, H - 1 - j)),",
  "    '5': (H, W, lambda i, j: up(j, i)),",
  "    '6': (H, W, lambda i, j: up(W - 1 - j, i)),",
  "    '7': (H, W, lambda i, j: up(W - 1 - j, H - 1 - i)),",
  "    '8': (H, W, lambda i, j: up(j, H - 1 - i)),",
  '}',
  'for name, (w, h, f) in stored.items():',
  '    buf = bytearray()',
  '    for j in range(h):',
  '        for i in range(w):',
  '            buf.extend(f(i, j))',
  '    pix = pymupdf.Pixmap(pymupdf.csRGB, w, h, bytes(buf), False)',
  "    pix.save(sys.argv[1] + '/' + name + '.jpg')",
  "    if name == 'up':",
  "        pix.save(sys.argv[1] + '/up.png')",
].join('\n');

// The EXIF segment a phone writes, put in right after FF D8: one
// Orientation tag in a big-endian TIFF header.
function withOrientation(jpeg, value) {
  const tiff = Buffer.from([
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    0x00, 0x01,
    0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, value, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00,
  ]);
  const body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]);
  const length = body.length + 2;
  return Buffer.concat([
    jpeg.subarray(0, 2), Buffer.from([0xff, 0xe1, length >> 8, length & 0xff]), body, jpeg.subarray(2),
  ]);
}

const pictures = {};

test.beforeAll(() => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-orientation-'));
  const made = spawnSync('python3', ['-c', MAKE_PICTURES, dir], { encoding: 'utf8', env: ENV });
  expect(made.status, made.stderr).toBe(0);
  const read = (name) => readFileSync(join(dir, name));
  pictures.untagged = read('up.jpg');
  pictures.png = read('up.png');
  for (const tag of [2, 3, 4, 5, 6, 7, 8]) {
    pictures[`tag${tag}`] = withOrientation(read(`${tag}.jpg`), tag);
  }
});

// A folder holding form.pdf (one 595 x 842 page stored with
// /Rotate `rotation`), the picture under `name` and form.toml with
// one [[image]] of it over rect = [100, 300, 400, 400].
function setup(rotation, name, bytes) {
  const dir = mkdtempSync(join(tmpdir(), `fill-pdf-orientation-${rotation}-`));
  const made = spawnSync('python3', ['-c', [
    'import sys, pymupdf',
    'doc = pymupdf.open()',
    'page = doc.new_page(width=595, height=842)',
    'page.set_rotation(int(sys.argv[2]))',
    'doc.save(sys.argv[1])',
    'print(pymupdf.open(sys.argv[1])[0].rotation)',
  ].join('\n'), join(dir, 'form.pdf'), String(rotation)], { encoding: 'utf8', env: ENV });
  expect(made.status, made.stderr).toBe(0);
  expect(made.stdout.trim()).toBe(String(rotation));
  writeFileSync(join(dir, name), bytes);
  writeFileSync(join(dir, 'form.toml'), [
    'source = "form.pdf"', 'output = "form-filled.pdf"', '',
    '[[image]]', 'page = 1', 'rect = [100, 300, 400, 400]', `file = "${name}"`, '',
  ].join('\n'), 'utf8');
  return join(dir, 'form.toml');
}

function fill(description) {
  const run = spawnSync('python3', [FILL_PDF, description], { encoding: 'utf8', env: ENV });
  expect(run.status, `${run.stdout}${run.stderr}`).toBe(0);
  const form = parseToml(readFileSync(description, 'utf8'));
  return join(dirname(description), form.output);
}

// Page `number` of the PDF as shown: its size, the box [x0, y0, x1, y1]
// of its black pixels and of its red ones (points, x1 / y1 past the
// last pixel; null when none), and the bbox of each image
// get_image_info() finds.
const READ_PAGE = [
  'import sys, json, pymupdf',
  'page = pymupdf.open(sys.argv[1])[int(sys.argv[2]) - 1]',
  'pix = page.get_pixmap(dpi=72, alpha=False)',
  'w, h, n, st, s = pix.width, pix.height, pix.n, pix.stride, pix.samples',
  'boxes = {"black": None, "red": None}',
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
  '        elif r - g > 60 and r - b > 60:',
  '            add("red", x, y)',
  'images = [list(pymupdf.Rect(i["bbox"])) for i in page.get_image_info()]',
  'print(json.dumps({"width": w, "height": h, "rotation": page.rotation, "boxes": boxes, "images": images}))',
].join('\n');

function readPage(path, number = 1) {
  const run = spawnSync('python3', ['-c', READ_PAGE, path, String(number)], { encoding: 'utf8', env: ENV });
  expect(run.status, run.stderr).toBe(0);
  return JSON.parse(run.stdout);
}

function expectNear(box, expected, what, slack = 2) {
  expect(box, `no ${what} pixel on the page as shown`).not.toBeNull();
  const off = box.map((v, k) => Math.abs(v - expected[k]));
  expect(Math.max(...off), `${what} box ${box}, expected ${expected}`).toBeLessThanOrEqual(slack);
}

// Upright in rect [x0, y0, x1, y1] (a 3:1 rectangle, so the picture
// fills it): the bar is the top fifth across the whole width, the red
// square at the left end, from 30 % to 90 % of the height.
function expectUprightIn(shown, [x0, y0, x1, y1]) {
  const s = (x1 - x0) / 300;
  expectNear(shown.boxes.black, [x0, y0, x1, y0 + 20 * s], 'black bar');
  expectNear(shown.boxes.red, [x0, y0 + 30 * s, x0 + 60 * s, y0 + 90 * s], 'red square');
}

// Quarter turn (tag 6) and Other tags (3, 8, and the flipping tags
// 2, 4, 5 and 7 the Scope names with them, "Orientation 2 to 8"):
// Given a JPEG of 100 x 300 pixels tagged Orientation = 6 (the same
// picture stored upside down tagged 3, a quarter the other way tagged
// 8, mirrored tagged 2 or 4, transposed tagged 5 or 7) and an
// [[image]] with rect = [100, 300, 400, 400],
// When I run fill-pdf and render the page,
// Then the picture is upright (bar on top, red square at the left)
// and covers x 100-400, y 300-400.
// Clauses and their checks:
// - the tagged JPEG: the stored turned or flipped pixels plus the
//   EXIF tag;
// - on an unturned page: the fixture's rotation read back 0;
// - covers x 100-400, y 300-400: the one image's get_image_info()
//   bbox, each side within 1 pt (fails on the sideways sliver fitted
//   inside the rect today);
// - bar on top: the black pixels' box x 100-400, y 300-320 (fails on
//   a half turn, tag 3, on a top-bottom mirror, tag 4, and on the
//   column a quarter turn makes);
// - red square at the left: the red box x 100-160, y 330-390 (fails
//   on a mirror: tag 2 painted unflipped, or tags 5 and 7 only
//   turned, the square then at the right).
// Cheapest wrong change: turning by a table {3: 180, 6: 270, 8: 90}
// through insert_image's rotate, which cannot flip — tags 2, 4, 5
// and 7 stay mirrored and their red or black box fails.
for (const tag of [6, 3, 8, 2, 4, 5, 7]) {
  test(`fill-pdf lays a JPEG tagged Orientation = ${tag} upright over x 100-400, y 300-400`, () => {
    const out = fill(setup(0, 'signature.jpg', pictures[`tag${tag}`]));
    const shown = readPage(out);
    expect(shown.images, 'one picture on page 1').toHaveLength(1);
    const off = shown.images[0].map((v, k) => Math.abs(v - [100, 300, 400, 400][k]));
    expect(Math.max(...off), `picture bbox ${shown.images[0]}`).toBeLessThanOrEqual(1);
    expectUprightIn(shown, [100, 300, 400, 400]);
  });
}

// Turned page:
// Given a page stored with /Rotate 90 and the JPEG tagged
// Orientation = 6 in an [[image]] with rect = [100, 300, 400, 400],
// When I run fill-pdf,
// Then the picture is upright on the page as shown, in its rectangle.
// Clauses and their checks:
// - stored with /Rotate 90: the fixture's rotation read back 90, and
//   the page rendered as shown is 842 x 595;
// - upright and in its rectangle: the bar's box x 100-400, y 300-320
//   and the red square's x 100-160, y 330-390 on the page as shown
//   (the bar's full width pins the scale, its top and left the place;
//   the sideways sliver of today fails both).
// Cheapest wrong change: turning the picture by its tag but no longer
// by the page's /Rotate — the bar lands as a column.
test('fill-pdf lays a JPEG tagged Orientation = 6 upright in its rectangle of a page stored with /Rotate 90', () => {
  const out = fill(setup(90, 'signature.jpg', pictures.tag6));
  const shown = readPage(out);
  expect([shown.rotation, shown.width, shown.height]).toEqual([90, 842, 595]);
  expectUprightIn(shown, [100, 300, 400, 400]);
});

// No tag (kept as today):
// Given a JPEG with no orientation tag, and a PNG, of the upright
// picture, in an [[image]] with rect = [100, 300, 400, 400],
// When I run fill-pdf,
// Then each lands as today: upright, over x 100-400, y 300-400.
// Clauses and their checks:
// - no tag / PNG: one test each, the same upright pixels;
// - over the rect: the get_image_info() bbox within 1 pt;
// - upright: the bar's and red square's boxes as above (fails when a
//   fix turns an untagged picture too).
// Cheapest wrong change: turning every JPEG a quarter — the bar fails.
for (const [what, name, key] of [
  ['a JPEG with no orientation tag', 'signature.jpg', 'untagged'],
  ['a PNG', 'signature.png', 'png'],
]) {
  test(`fill-pdf lays ${what} upright over x 100-400, y 300-400, as today`, () => {
    const out = fill(setup(0, name, pictures[key]));
    const shown = readPage(out);
    expect(shown.images, 'one picture on page 1').toHaveLength(1);
    const off = shown.images[0].map((v, k) => Math.abs(v - [100, 300, 400, 400][k]));
    expect(Math.max(...off), `picture bbox ${shown.images[0]}`).toBeLessThanOrEqual(1);
    expectUprightIn(shown, [100, 300, 400, 400]);
  });
}

// The app's own static files, served from the repository to the page
// at the suite's base URL, as app-image-orientation.spec.mjs does.
const WEB = new URL('../../web/', import.meta.url).pathname;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};
async function serveApp(target) {
  await target.route((url) => url.host === '127.0.0.1:8124', (route) => {
    const path = new URL(route.request().url()).pathname;
    const file = join(WEB, path === '/' ? 'index.html' : decodeURIComponent(path.slice(1)));
    if (!existsSync(file)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({
      status: 200,
      contentType: TYPES[extname(file)] ?? 'application/octet-stream',
      body: readFileSync(file),
    });
  });
}

// Same as the web app:
// Given a description exported by the web app (the tagged JPEG,
// Orientation = 6, placed with the Image tool) and the person's
// original tagged JPEG beside it,
// When I run fill-pdf on it,
// Then the picture sits as the web app's own PDF shows it.
// Clauses and their checks:
// - exported by the web app: the description downloaded from
//   #export-toml, its source and image file written beside it, the
//   image file being the original tagged bytes;
// - the web app's PDF: downloaded from the same editor, its bar and
//   red square upright in the editor's rect (so the reference holds);
// - sits as the web app shows it: fill-pdf's bar box and red box each
//   within 2 pt of the web app's on the same page (fail on the
//   sideways sliver of today).
// Cheapest wrong change: fitting the stored picture in the rect
// unturned — its bar is a column, refused.
test('fill-pdf lays the tagged JPEG of a web app description where the web app PDF shows it', async ({ page }) => {
  await serveApp(page);
  const { pdfPath } = await makeFixtures();
  await page.goto('/');
  await page.setInputFiles('#file-input', pdfPath);
  await expect(page.locator('#editor')).toBeVisible();
  await page.click('.tool[data-tool="image"]');
  const chooser = page.waitForEvent('filechooser');
  await page.click('#overlay', { position: { x: 300, y: 300 } });
  await (await chooser).setFiles({ name: 'signature.jpg', mimeType: 'image/jpeg', buffer: pictures.tag6 });
  await expect(page.locator('.placed-image')).toBeVisible();

  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-orientation-app-'));
  const description = join(dir, 'form.toml');
  const [exported] = await Promise.all([page.waitForEvent('download'), page.click('#export-toml')]);
  await exported.saveAs(description);

  await page.click('#generate');
  await expect(page.locator('#done')).toBeVisible();
  await page.locator('#embed-desc').uncheck();
  const [made] = await Promise.all([page.waitForEvent('download'), page.click('#done-pdf')]);
  const appPdf = `${ARTIFACTS}fill-pdf-orientation-app.pdf`;
  await made.saveAs(appPdf);

  const form = parseToml(readFileSync(description, 'utf8'));
  const entry = form.image[0];
  copyFileSync(pdfPath, join(dir, form.source));
  mkdirSync(dirname(join(dir, entry.file)), { recursive: true });
  writeFileSync(join(dir, entry.file), pictures.tag6);

  const app = readPage(appPdf, entry.page);
  expectUprightIn(app, entry.rect);
  const shown = readPage(fill(description), entry.page);
  expectNear(shown.boxes.black, app.boxes.black, 'black bar');
  expectNear(shown.boxes.red, app.boxes.red, 'red square');
});
