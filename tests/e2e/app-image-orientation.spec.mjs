// A phone photo of a signature carries an EXIF orientation tag: the
// browser shows it upright, the generated PDF must too, in the
// editor's rectangle; inside a self-contained PDF, once reopened, and
// once unpacked for bin/fill-pdf. An untagged picture keeps its bytes.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { makeFixtures, extractAttachments, PNG_BYTES, ARTIFACTS } from './fixtures.mjs';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;
const ENV = { ...process.env, PYTHONIOENCODING: 'utf-8' };

// The app's own static files, served from the repository to the page
// at the suite's base URL, as app-unusable-pdf.spec.mjs does: the
// tests never hang on the shared HTTP server, and the page runs the
// very files the server would give.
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

test.beforeEach(async ({ page }) => {
  await serveApp(page);
});

// The upright picture is 300 x 100: a black bar along the top edge and a
// red square at the left end, so that every turn and flip shows. The
// stored files hold its pixels as a camera would for each tag:
// up = upright, 3 = upside down, 6 = to turn a quarter clockwise,
// 8 = to turn a quarter the other way.
const MAKE_JPEGS = [
  'import sys, pymupdf',
  'W, H = 300, 100',
  'def up(x, y):',
  '    if y < 20: return (0, 0, 0)',
  '    if x < 60 and 30 <= y < 90: return (220, 0, 0)',
  '    return (255, 255, 255)',
  'stored = {',
  "    'up': (W, H, lambda i, j: up(i, j)),",
  "    '3': (W, H, lambda i, j: up(W - 1 - i, H - 1 - j)),",
  "    '6': (H, W, lambda i, j: up(W - 1 - j, i)),",
  "    '8': (H, W, lambda i, j: up(j, H - 1 - i)),",
  '}',
  'for name, (w, h, f) in stored.items():',
  '    buf = bytearray()',
  '    for j in range(h):',
  '        for i in range(w):',
  '            buf.extend(f(i, j))',
  '    pix = pymupdf.Pixmap(pymupdf.csRGB, w, h, bytes(buf), False)',
  "    pix.save(sys.argv[1] + '/' + name + '.jpg')",
].join('\n');

// Every image painted on page 1: its place (points, top left origin),
// its pixel size, the colour rendered near its top, bottom, left and
// right edges, and the sha256 of its raw stream.
const READ_IMAGES = [
  'import sys, json, hashlib, pymupdf',
  'doc = pymupdf.open(sys.argv[1])',
  'page = doc[0]',
  'out = []',
  'for info in page.get_image_info(xrefs=True):',
  "    r = pymupdf.Rect(info['bbox'])",
  '    pix = page.get_pixmap(clip=r, dpi=288)',
  '    def at(fx, fy):',
  '        return list(pix.pixel(min(pix.width - 1, int(fx * pix.width)), min(pix.height - 1, int(fy * pix.height))))',
  "    xref = info.get('xref', 0)",
  '    out.append({',
  "        'bbox': list(r), 'width': info['width'], 'height': info['height'],",
  "        'top': at(0.5, 0.08), 'bottom': at(0.5, 0.92),",
  "        'left': at(0.08, 0.55), 'right': at(0.92, 0.55),",
  "        'sha256': hashlib.sha256(doc.xref_stream_raw(xref)).hexdigest() if xref else None,",
  '    })',
  'print(json.dumps(out))',
].join('\n');

let pdfPath;
const jpegs = {};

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

test.beforeAll(async () => {
  ({ pdfPath } = await makeFixtures());
  const dir = mkdtempSync(join(tmpdir(), 'orientation-'));
  const made = spawnSync('python3', ['-c', MAKE_JPEGS, dir], { encoding: 'utf8', env: ENV });
  expect(made.status, made.stderr).toBe(0);
  const read = (name) => readFileSync(join(dir, `${name}.jpg`));
  jpegs.untagged = read('up');
  jpegs.tag1 = withOrientation(read('up'), 1);
  jpegs.tag3 = withOrientation(read('3'), 3);
  jpegs.tag6 = withOrientation(read('6'), 6);
  jpegs.tag8 = withOrientation(read('8'), 8);
});

function imagesOf(path) {
  const run = spawnSync('python3', ['-c', READ_IMAGES, path], { encoding: 'utf8', env: ENV });
  expect(run.status, run.stderr).toBe(0);
  return JSON.parse(run.stdout);
}

const isBlack = ([r, g, b]) => r < 90 && g < 90 && b < 90;
const isWhite = ([r, g, b]) => r > 170 && g > 170 && b > 170;
const isRed = ([r, g, b]) => r > 150 && g < 100 && b < 100;

// Upright: pixel size 300 x 100, the bar on top (not at the bottom),
// the red square at the left end (not the right).
function expectUpright(image) {
  expect([image.width, image.height], 'pixel size of the painted picture').toEqual([300, 100]);
  expect({
    top: isBlack(image.top), bottom: isWhite(image.bottom),
    left: isRed(image.left), right: isWhite(image.right),
  }, JSON.stringify(image)).toEqual({ top: true, bottom: true, left: true, right: true });
}

async function openForm(page, path) {
  await page.goto('/');
  await page.setInputFiles('#file-input', path);
  await expect(page.locator('#editor')).toBeVisible();
}

async function placeImage(page, name, mimeType, buffer) {
  await page.click('.tool[data-tool="image"]');
  const chooser = page.waitForEvent('filechooser');
  await page.click('#overlay', { position: { x: 300, y: 300 } });
  await (await chooser).setFiles({ name, mimeType, buffer });
  await expect(page.locator('.placed-image')).toBeVisible();
}

// The editor's rectangle of the one image, as its description says.
async function editorRect(page, label) {
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#export-toml')]);
  const path = `${ARTIFACTS}orientation-${label}.toml`;
  await download.saveAs(path);
  return parseToml(readFileSync(path, 'utf8')).image[0].rect;
}

async function generate(page, label, embed) {
  await page.click('#generate');
  await expect(page.locator('#done')).toBeVisible();
  if (embed) await page.locator('#embed-desc').check();
  else await page.locator('#embed-desc').uncheck();
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#done-pdf')]);
  const path = `${ARTIFACTS}orientation-${label}.pdf`;
  await download.saveAs(path);
  return path;
}

// Quarter turn (tag 6) and Other tags (3 and 8):
// Given a 100 x 300 JPEG tagged Orientation = 6 (or the same picture
// stored upside down with 3, a quarter the other way with 8),
// When it is placed with the Image tool and the PDF generated,
// Then the picture is upright in the PDF and fills the editor's
// rectangle within 1 pt.
// Clauses and their checks:
// - the tagged file: the fixture's stored pixels plus the EXIF tag;
// - placed with the Image tool: the file chooser of a click on the page;
// - upright: pixel size 300 x 100 (fails when the stored 100 x 300 is
//   painted), bar on top (fails on a half turn, tag 3), red square on
//   the left (fails on a mirror);
// - the same rectangle: every bbox side within 1 pt of the exported
//   rect (fails on the sideways sliver fitted inside it).
// Cheapest wrong change: swap width and height only — the colours and
// the bar-on-top check still fail.
for (const tag of [6, 3, 8]) {
  test(`a JPEG tagged Orientation = ${tag} is upright in the PDF, in the editor's rectangle`, async ({ page }) => {
    await openForm(page, pdfPath);
    await placeImage(page, 'signature.jpg', 'image/jpeg', jpegs[`tag${tag}`]);
    const rect = await editorRect(page, `tag${tag}`);
    const out = await generate(page, `tag${tag}`, false);

    const images = imagesOf(out);
    expect(images.map((i) => [i.width, i.height]), 'pixel size of the painted picture').toEqual([[300, 100]]);
    expectUpright(images[0]);
    const off = images[0].bbox.map((v, k) => Math.abs(v - rect[k]));
    expect(Math.max(...off), `bbox ${images[0].bbox} against the editor's rect ${rect}`).toBeLessThanOrEqual(1);
  });
}

async function selfContained(page, label) {
  await openForm(page, pdfPath);
  await placeImage(page, 'signature.jpg', 'image/jpeg', jpegs.tag6);
  return generate(page, label, true);
}

// Inside the PDF:
// Given "Carry the description inside the PDF" ticked and the tagged
// JPEG (Orientation = 6) placed,
// When the PDF is generated, the filled PDF alone dropped on the app
// and generated again,
// Then the picture is upright in both outputs.
// Clauses and their checks:
// - ticked: the dialog's checkbox checked before the download;
// - the filled PDF alone: only that file given to the app, its image
//   restored from inside it (no entry missing);
// - upright in the first output: expectUpright on it;
// - upright in the second: expectUpright on it (fails when the
//   attachment still holds the tagged bytes and is painted sideways).
// Cheapest wrong change: fix the first output's painting but attach the
// original file — the second output fails.
test('a tagged JPEG stays upright when the self-contained PDF is reopened and generated again', async ({ page }) => {
  const first = await selfContained(page, 'embedded');
  const firstImages = imagesOf(first);
  expect(firstImages.map((i) => [i.width, i.height]), 'first output').toEqual([[300, 100]]);
  expectUpright(firstImages[0]);

  await openForm(page, first);
  await expect(page.locator('.placed-image')).toBeVisible();
  await expect(page.locator('.entry-missing')).toHaveCount(0);
  const second = await generate(page, 'embedded-again', false);
  const secondImages = imagesOf(second);
  expect(secondImages.map((i) => [i.width, i.height]), 'second output').toEqual([[300, 100]]);
  expectUpright(secondImages[0]);
});

// Unpacked:
// Given the self-contained PDF made with the tagged JPEG,
// When `fill-pdf --unpack` runs on it and `fill-pdf` on the unpacked
// description,
// Then the picture is upright in that output.
// Clauses and their checks:
// - unpacked: --unpack exits 0 into an empty folder;
// - fill-pdf on that description: exits 0, its output read where the
//   description's `output` puts it;
// - upright: expectUpright on that output (fails when the unpacked file
//   is the tagged original, which fill-pdf paints sideways).
// Cheapest wrong change: paint the app's PDF upright but keep the tagged
// bytes as the attachment — this output fails.
test('a tagged JPEG is upright in fill-pdf output from the unpacked self-contained PDF', async ({ page }) => {
  const embedded = await selfContained(page, 'embedded-unpack');
  const target = mkdtempSync(join(tmpdir(), 'orientation-unpacked-'));
  const unpack = spawnSync('python3', [FILL_PDF, '--unpack', embedded, '-C', target], { encoding: 'utf8', env: ENV });
  expect(unpack.status, `${unpack.stdout}${unpack.stderr}`).toBe(0);
  const description = join(target, 'formulaire.toml');
  const fill = spawnSync('python3', [FILL_PDF, description], { encoding: 'utf8', env: ENV });
  expect(fill.status, `${fill.stdout}${fill.stderr}`).toBe(0);
  const form = parseToml(readFileSync(description, 'utf8'));
  const out = join(dirname(description), form.output);

  const images = imagesOf(out);
  expect(images.map((i) => [i.width, i.height]), 'fill-pdf output').toEqual([[300, 100]]);
  expectUpright(images[0]);
});

// No tag (kept as today):
// Given a JPEG with no orientation tag, one tagged Orientation = 1, and
// a PNG,
// When each is placed and the PDF generated (description carried),
// Then the file's bytes are used as they are.
// Clauses and their checks:
// - no tag / tag 1 / PNG: one test each, the same upright picture for
//   the JPEGs, the project's PNG for the PNG;
// - bytes as they are: the attachment equals the file byte for byte,
//   and for a JPEG the painted image's raw stream equals it too (fails
//   when the file is redrawn and saved again).
// Cheapest wrong change: redraw every JPEG — both checks fail.
const untouched = [
  ['a JPEG with no orientation tag', 'signature.jpg', 'image/jpeg', () => jpegs.untagged, true],
  ['a JPEG tagged Orientation = 1', 'signature.jpg', 'image/jpeg', () => jpegs.tag1, true],
  ['a PNG', 'signature.png', 'image/png', () => PNG_BYTES, false],
];
for (const [what, name, mimeType, bytesOf, jpeg] of untouched) {
  test(`${what} keeps its bytes in the PDF`, async ({ page }) => {
    const bytes = bytesOf();
    await openForm(page, pdfPath);
    await placeImage(page, name, mimeType, bytes);
    const out = await generate(page, `untouched-${name}-${what.length}`, true);

    const attachments = await extractAttachments(readFileSync(out));
    expect(Buffer.from(attachments[name]).equals(bytes), `attachment ${name} is the file as given`).toBe(true);
    if (jpeg) {
      const images = imagesOf(out);
      expect(images.map((i) => i.sha256)).toEqual([createHash('sha256').update(bytes).digest('hex')]);
    }
  });
}
