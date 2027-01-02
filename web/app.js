// pdf-flatfill web — an editing front-end over the same TOML format as the CLI.
//
// Conventions inherited from the Python engine, to preserve exactly:
//   - coordinates in PDF points, origin at the TOP left;
//   - `y` is the text baseline, not its top;
//   - `page` is 1-indexed;
//   - [[image]] has a `rect` [x0, y0, x1, y1] and keeps proportions by default;
//   - [[mask]] has the same `rect` and a `color`, and paints under everything;
//   - `size` and `font` are [style] defaults, overridable per entry.
// Everything is local: no byte ever leaves the browser.

import * as pdfjsLib from 'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.min.mjs';
import { parse as parseToml } from 'https://cdn.jsdelivr.net/npm/smol-toml@1.3.1/+esm';
import { t, tn, lang, setLang, applyStatic } from './i18n.js';

pdfjsLib.GlobalWorkerOptions.workerSrc =
  'https://cdn.jsdelivr.net/npm/pdfjs-dist@4.10.38/build/pdf.worker.min.mjs';

const DEFAULT_INK = [0.05, 0.15, 0.7];
const DEFAULT_FONT = 'helv';
const DEFAULT_SIZE = 10;
const IMAGE_DEFAULT_WIDTH = 130; // pt — width placed on click, adjustable afterwards
const DRAG_THRESHOLD = 3;        // px before a click becomes a drag
const MASK_DEFAULT_COLOR = [1, 1, 1];  // white, when nothing better is known
const MASK_DEFAULT_BOX = [110, 15];    // pt — the box a click drops where no text was found
const MASK_PADDING = 1;                // pt of margin around a detected text run

// PyMuPDF font names -> pdf-lib standard fonts (the same strings as its
// StandardFonts enum, accepted as-is by embedFont).
const FONT_MAP = {
  helv: 'Helvetica', hebo: 'Helvetica-Bold', heit: 'Helvetica-Oblique', hebi: 'Helvetica-BoldOblique',
  cour: 'Courier', cobo: 'Courier-Bold', coit: 'Courier-Oblique', cobi: 'Courier-BoldOblique',
  tiro: 'Times-Roman', tibo: 'Times-Bold', tiit: 'Times-Italic', tibi: 'Times-BoldItalic',
  symb: 'Symbol', zadb: 'ZapfDingbats',
};

// What each built-in font can write, asked from pdf-lib itself: its standard
// fonts encode one fixed table each (WinAnsi for Helvetica, Times, Courier)
// and drawText throws on anything else. Each one, embedded in a scratch
// document, lists its code points; nothing is copied into the app.
const builtinCharsets = (async () => {
  const scratch = await PDFLib.PDFDocument.create();
  const sets = new Map();
  for (const [code, name] of Object.entries(FONT_MAP)) {
    sets.set(code, new Set((await scratch.embedFont(name)).getCharacterSet()));
  }
  return sets;
})();

// What a font the person added (Google Font, file, system font) can write:
// the code points its own character map gives a glyph, read by the fontkit
// pdf-lib embeds it with — a letter missing there is drawn as an empty box.
// One reading per font file; null when fontkit cannot read it (generation
// then says so itself).
const customCharsets = new WeakMap();
function customCharset(bytes) {
  if (!customCharsets.has(bytes)) {
    let charset = null;
    try {
      charset = new Set(fontkit.create(bytes).characterSet);
    } catch { /* unreadable: left to generation */ }
    customCharsets.set(bytes, charset);
  }
  return customCharsets.get(bytes);
}

// The first character of `text` the font `code` cannot write, or null. A
// custom font whose file has not come yet is not checked here: generation
// asks for the file first.
async function unwritableChar(text, code) {
  let charset;
  if (customFonts.has(code)) {
    const { bytes } = customFonts.get(code);
    charset = bytes ? customCharset(bytes) : null;
    if (!charset) return null;
  } else {
    charset = (await builtinCharsets).get(FONT_MAP[code] ? code : DEFAULT_FONT);
  }
  // What drawText hands the font: pdf-lib first turns tabs (and U+0085,
  // U+2028, U+2029) into spaces, drops \b and \v, and splits the lines on
  // \n, \f, \r and \v; asked with pdf-lib's own functions.
  const drawn = PDFLib.lineSplit(PDFLib.cleanText(text)).join('');
  for (const char of drawn) {
    if (!charset.has(char.codePointAt(0))) return char;
  }
  return null;
}

// The font as the font menu names it; a built-in one the menu does not
// list goes by its code.
function fontLabel(code) {
  const listed = [...BASE_POPOVER_FONTS, ...BASE_STYLE_FONTS].find(([value]) => value === code);
  return listed ? listed[1] : code;
}

// The alert's sentence when `text` holds a character its font cannot
// write, or null when it can all be written.
async function unwritableMessage(text, code) {
  const char = await unwritableChar(text, code);
  return char === null ? null : t('charUnwritable', { text, char, font: fontLabel(code) });
}

// Check mark styles: ZapfDingbats ("zadb", one of the 14 standard fonts)
// provides real glyphs — the TOML carries the source character, the screen
// shows its Unicode equivalent.
const MARK_PRESETS = {
  x: {},
  check: { mark: '3', font: 'zadb' },
  cross: { mark: '7', font: 'zadb' },
  bullet: { mark: 'l', font: 'zadb' },
};
const ZAPF_DISPLAY = {
  3: '✓', 4: '✔', 5: '✕', 6: '✖', 7: '✗', 8: '✘', l: '●', n: '■',
};

function markDisplay(entry) {
  const raw = entry.mark ?? 'X';
  return entry.font === 'zadb' ? (ZAPF_DISPLAY[raw] ?? raw) : raw;
}

function markPresetOf(entry) {
  if (entry.font === 'zadb') {
    for (const [key, preset] of Object.entries(MARK_PRESETS)) {
      if (preset.mark === entry.mark) return key;
    }
    return 'custom';
  }
  return (entry.mark === undefined || entry.mark === 'X') ? 'x' : 'custom';
}

// Approximate rendering of those same fonts for the editing overlay.
const FONT_CSS = {
  helv: ['Helvetica, Arial, sans-serif', 400, 'normal'],
  hebo: ['Helvetica, Arial, sans-serif', 700, 'normal'],
  heit: ['Helvetica, Arial, sans-serif', 400, 'italic'],
  hebi: ['Helvetica, Arial, sans-serif', 700, 'italic'],
  cour: ['"Courier New", Courier, monospace', 400, 'normal'],
  cobo: ['"Courier New", Courier, monospace', 700, 'normal'],
  coit: ['"Courier New", Courier, monospace', 400, 'italic'],
  cobi: ['"Courier New", Courier, monospace', 700, 'italic'],
  tiro: ['"Times New Roman", Times, serif', 400, 'normal'],
  tibo: ['"Times New Roman", Times, serif', 700, 'normal'],
  tiit: ['"Times New Roman", Times, serif', 400, 'italic'],
  tibi: ['"Times New Roman", Times, serif', 700, 'italic'],
};

// Custom fonts, beyond the base-14: family name -> {bytes|null, file}.
// `bytes` null means the description references the font but its file has
// not been provided yet (same situation as a missing image). `file` is the
// name the font travels under, next to the PDF and the TOML.
const customFonts = new Map();

const state = {
  pdfBytes: null,      // Uint8Array of the source PDF
  pdfDoc: null,        // pdf.js document
  sourceName: 'document.pdf',
  outputName: null,    // kept when resumed from a .toml
  page: 1,
  scale: 1,
  tool: 'text',
  style: { ink: [...DEFAULT_INK], font: DEFAULT_FONT, size: DEFAULT_SIZE },
  entries: [],         // {kind, page, x, y, text?, mark?, size?, font?, rect?, color?, file?, note?, image?}
  selected: null,      // index into entries
  pendingImage: null,  // {bytes, mime, width, height, url, name} awaiting a placement click
  attachTarget: null,  // index of an image entry whose file is missing
  picking: null,       // index of the mask whose colour the next click samples
};

// Two kinds live on a rectangle rather than on a point: they move, resize
// and report their position the same way.
const hasRect = (entry) => entry.kind === 'image' || entry.kind === 'mask';

const $ = (id) => document.getElementById(id);
const els = {
  home: $('home'), editor: $('editor'),
  dropzone: $('dropzone'), fileInput: $('file-input'), imageInput: $('image-input'),
  fileName: $('file-name'), filePages: $('file-pages'),
  canvas: $('page-canvas'), overlay: $('overlay'), sheet: $('sheet'), viewer: $('viewer'),
  pageCurrent: $('page-current'), pageCount: $('page-count'),
  zoomLabel: $('zoom-label'),
  entryList: $('entry-list'), entryCount: $('entry-count'),
  popover: $('popover'), popoverTitle: $('popover-title'), popoverCoords: $('popover-coords'),
  popoverText: $('popover-text'), popoverNote: $('popover-note'),
  popoverSize: $('popover-size'), popoverFont: $('popover-font'), popoverInk: $('popover-ink'),
  popoverSizeLabel: $('popover-size-label'), popoverPick: $('popover-pick'),
  popoverStyleRow: $('popover-style-row'), popoverDelete: $('popover-delete'),
  popoverPlace: $('popover-place'),
  popoverMarkRow: $('popover-mark-row'), popoverMark: $('popover-mark'),
  fontInput: $('font-input'), styleFont: $('style-font'),
  styleInk: $('style-ink'), styleInkHex: $('style-ink-hex'),
  fontPicker: $('font-picker'), fontPickerFilter: $('font-picker-filter'),
  fontPickerList: $('font-picker-list'), fontPickerCancel: $('font-picker-cancel'),
  doneFonts: $('done-fonts'),
  help: $('help'),
  embedDesc: $('embed-desc'),
  done: $('done'), doneSummary: $('done-summary'), doneHint: $('done-hint'),
  doneMaskWarn: $('done-mask-warn'),
  donePdf: $('done-pdf'), donePdfName: $('done-pdf-name'), donePdfSize: $('done-pdf-size'),
  doneToml: $('done-toml'), doneTomlName: $('done-toml-name'),
};

// ---------------------------------------------------------------- custom fonts

function slugify(family) {
  return family.toLowerCase().replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '');
}

// Registers a font for both sides at once: a FontFace so the overlay shows
// the real glyphs, and bytes for pdf-lib to embed at generation time.
async function registerFont(family, bytes, fileName) {
  customFonts.set(family, { bytes, file: fileName });
  if (bytes) {
    try {
      const face = new FontFace(family, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      await face.load();
      document.fonts.add(face);
    } catch { /* the overlay falls back; the PDF still embeds the bytes */ }
  }
  refreshFontSelects();
  metricsCache.clear(); // measurements made with the fallback face are stale
  if (state.pdfDoc) renderOverlay();
  return family;
}

// Google Fonts by name, without installing anything. The google/fonts
// repository, served by jsDelivr, holds each family whole: one TTF with
// every script it covers (Latin and its accents, Cyrillic, Greek,
// Japanese…). Fontsource cuts the same family into parts by script, so its
// `latin` file alone would write Ł or П as empty boxes; it stays the fallback
// for a family the repository does not hold under its usual folder, and the
// person is told only its Latin letters came. Either way the font travels
// as a WOFF v1 file, which both pdf-lib's fontkit and PyMuPDF read as-is.
const GOOGLE_FONTS_REPO = 'https://cdn.jsdelivr.net/gh/google/fonts@main';

// The regular face of `family` from the google/fonts repository, or null.
// Each family lives in <license>/<name, lower case, letters and digits>,
// its METADATA.pb listing its files by style and weight.
async function fetchGoogleFontsFile(family) {
  const folder = family.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!folder) return null;
  for (const license of ['ofl', 'apache', 'ufl']) {
    const base = `${GOOGLE_FONTS_REPO}/${license}/${folder}`;
    const meta = await fetch(`${base}/METADATA.pb`);
    if (!meta.ok) continue;
    const text = await meta.text();
    const faces = [...text.matchAll(/^fonts\s*\{([^}]*)\}/gm)].map(([, body]) => ({
      style: body.match(/\bstyle:\s*"([^"]*)"/)?.[1],
      weight: Number(body.match(/\bweight:\s*(\d+)/)?.[1]),
      filename: body.match(/\bfilename:\s*"([^"]*)"/)?.[1],
    })).filter((face) => face.filename);
    const face = faces.find((f) => f.style === 'normal' && f.weight === 400)
      ?? faces.find((f) => f.style === 'normal') ?? faces[0];
    if (!face) return null;
    const res = await fetch(`${base}/${encodeURIComponent(face.filename)}`);
    if (!res.ok) return null;
    let sfnt;
    try {
      sfnt = staticFont(new Uint8Array(await res.arrayBuffer()), googleDefaults(text));
    } catch { return null; } // a file fontkit cannot read is no font
    if (!sfnt) return null;
    const bytes = await sfntToWoff(sfnt);
    return customCharset(bytes) ? bytes : null;
  }
  return null;
}

// The width and optical size Google Fonts serves when only a family's name
// is asked: those of Google's axis registry (width 100, optical size 14),
// unless the family's METADATA.pb names its own in a
// `registry_default_overrides` (Newsreader: optical size 16). The file's
// own default may be another: Georama's file is extra-condensed (62.5),
// Bricolage Grotesque's drawn for size 96. Each is brought into the
// font's range in `staticFont`.
const GOOGLE_AXIS_DEFAULTS = { wdth: 100, opsz: 14 };
function googleDefaults(metadata) {
  const axes = { ...GOOGLE_AXIS_DEFAULTS };
  for (const [, body] of metadata.matchAll(/^registry_default_overrides\s*\{([^}]*)\}/gm)) {
    const tag = body.match(/\bkey:\s*"([^"]*)"/)?.[1];
    const value = Number(body.match(/\bvalue:\s*(-?[\d.]+)/)?.[1]);
    if (tag in axes && Number.isFinite(value)) axes[tag] = value;
  }
  return axes;
}

// The repository's TrueType file made into one pdf-lib embeds as it is
// drawn on screen. Two of its habits break the PDF, not the browser:
// - Most families are variable fonts, whose outlines are those of their
//   default instance: Montserrat's or Noto Sans JP's is the thinnest weight,
//   while the editor shows the regular one (CSS asks weight 400). Each glyph
//   is taken at weight 400 (the closest the font has), its width and
//   optical size at those of `axes` (Google's, from `googleDefaults`: the
//   closest the font has), its other axes at their default, and the
//   variation tables go: a plain font of one weight. The editor shows this
//   same file, so both draw the letters Google Fonts shows for the name.
// - Many store glyphs of odd byte length, unpadded. pdf-lib's fontkit
//   copies them as they are into its subset and then halves their offsets
//   (the short `loca` format), so every glyph after an odd one is read at
//   the wrong place: letters vanish, or come out as others (Caveat,
//   Noto Sans JP…). Each glyph is written again on four-byte bounds, with
//   long offsets.
// Returns the new TrueType file, the same file when it has no TrueType
// outlines (CFF: pdf-lib embeds it whole), null for a CFF2 variable font,
// which cannot be pinned to one weight here.
function staticFont(sfnt, axes = GOOGLE_AXIS_DEFAULTS) {
  const font = fontkit.create(sfnt);
  const dir = font.directory.tables;
  if (!dir.glyf || !dir.loca) return dir.CFF2 ? null : sfnt;
  const variable = Boolean(dir.fvar && dir.gvar);
  const source = variable ? font.getVariation(instanceAt(font, { ...axes, wght: 400 })) : font;
  const count = font.numGlyphs;
  const glyphs = [];
  const metrics = [];
  let maxPoints = 0, maxContours = 0;
  const glyf = sfnt.subarray(dir.glyf.offset, dir.glyf.offset + dir.glyf.length);
  for (let gid = 0; gid < count; gid += 1) {
    if (!variable) {
      glyphs.push(glyf.subarray(font.loca.offsets[gid], font.loca.offsets[gid + 1]));
      continue;
    }
    // At weight 400: composites resolved into their contours, points rounded.
    const glyph = source.getGlyph(gid);
    const advance = Math.max(0, Math.round(glyph.advanceWidth));
    const contours = glyph._getContours().map((contour) => contour.map((p) => ({
      x: Math.round(p.x), y: Math.round(p.y), on: p.onCurve,
    }))).filter((contour) => contour.length);
    const { data, xMin, points } = encodeSimpleGlyph(contours);
    maxPoints = Math.max(maxPoints, points);
    maxContours = Math.max(maxContours, contours.length);
    glyphs.push(data);
    metrics.push([advance, xMin]);
  }
  const offsets = [0];
  for (const data of glyphs) offsets.push(offsets[offsets.length - 1] + ((data.length + 3) & ~3));
  const newGlyf = new Uint8Array(offsets[count]);
  glyphs.forEach((data, gid) => newGlyf.set(data, offsets[gid]));
  const newLoca = new Uint8Array(4 * (count + 1));
  const locaView = new DataView(newLoca.buffer);
  offsets.forEach((offset, i) => locaView.setUint32(4 * i, offset));

  const table = (tag) => sfnt.slice(dir[tag].offset, dir[tag].offset + dir[tag].length);
  const tables = new Map();
  const dropped = variable ? ['fvar', 'gvar', 'avar', 'cvar', 'HVAR', 'VVAR', 'MVAR', 'STAT'] : [];
  for (const tag of Object.keys(dir)) {
    if (!dropped.includes(tag)) tables.set(tag, table(tag));
  }
  tables.set('glyf', newGlyf);
  tables.set('loca', newLoca);
  const head = tables.get('head');
  new DataView(head.buffer).setInt16(50, 1); // indexToLocFormat: long offsets
  if (variable) {
    const hmtx = new Uint8Array(4 * count);
    const hmtxView = new DataView(hmtx.buffer);
    metrics.forEach(([advance, lsb], gid) => {
      hmtxView.setUint16(4 * gid, Math.min(advance, 0xFFFF));
      hmtxView.setInt16(4 * gid + 2, lsb);
    });
    tables.set('hmtx', hmtx);
    const hhea = new DataView(tables.get('hhea').buffer);
    hhea.setUint16(10, Math.min(0xFFFF, Math.max(...metrics.map(([advance]) => advance)))); // advanceWidthMax
    hhea.setUint16(34, count); // numberOfHMetrics
    const maxp = new DataView(tables.get('maxp').buffer);
    if (maxp.byteLength >= 32) {
      maxp.setUint16(6, Math.max(maxp.getUint16(6), maxPoints));
      maxp.setUint16(8, Math.max(maxp.getUint16(8), maxContours));
    }
  }
  return buildSfnt(0x00010000, tables);
}

// The `wanted` value of each axis the font has, brought into its range;
// an axis the font lacks is left out, one not asked keeps its default.
function instanceAt(font, wanted) {
  const settings = {};
  for (const [tag, { min, max }] of Object.entries(font.variationAxes)) {
    if (tag in wanted) settings[tag] = Math.min(max, Math.max(min, wanted[tag]));
  }
  return settings;
}

// One simple TrueType glyph (OpenType `glyf`): its bounding box, the last
// point of each contour, no instructions, then the flags and the x and y
// steps, a byte each when they fit. Empty when there is no contour.
function encodeSimpleGlyph(contours) {
  const points = contours.flat();
  if (!points.length) return { data: new Uint8Array(0), xMin: 0, points: 0 };
  const xs = points.map((p) => p.x), ys = points.map((p) => p.y);
  const box = [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
  const flags = [], xBytes = [], yBytes = [];
  let lastX = 0, lastY = 0;
  for (const p of points) {
    let flag = p.on ? 0x01 : 0;
    for (const [d, short, positive, bytes] of [[p.x - lastX, 0x02, 0x10, xBytes], [p.y - lastY, 0x04, 0x20, yBytes]]) {
      if (d === 0) flag |= positive; // not short and "same": no byte
      else if (Math.abs(d) < 256) {
        flag |= short | (d > 0 ? positive : 0);
        bytes.push(Math.abs(d));
      } else bytes.push((d >> 8) & 0xFF, d & 0xFF);
    }
    flags.push(flag);
    lastX = p.x; lastY = p.y;
  }
  const data = new Uint8Array(10 + 2 * contours.length + 2 + flags.length + xBytes.length + yBytes.length);
  const view = new DataView(data.buffer);
  view.setInt16(0, contours.length);
  box.forEach((v, i) => view.setInt16(2 + 2 * i, v));
  let at = 10, end = -1;
  for (const contour of contours) {
    end += contour.length;
    view.setUint16(at, end);
    at += 2;
  }
  view.setUint16(at, 0); // instructionLength
  at += 2;
  data.set(flags, at); at += flags.length;
  data.set(xBytes, at); at += xBytes.length;
  data.set(yBytes, at);
  return { data, xMin: box[0], points: points.length };
}

// An sfnt file from its tables (tag -> bytes): the table directory sorted
// by tag, each table on four-byte bounds with its checksum, and head's
// checkSumAdjustment set over the whole file.
function buildSfnt(version, tables) {
  const tags = [...tables.keys()].sort();
  const numTables = tags.length;
  const checksum = (bytes) => {
    const padded = new Uint8Array((bytes.length + 3) & ~3);
    padded.set(bytes);
    const view = new DataView(padded.buffer);
    let sum = 0;
    for (let i = 0; i < padded.length; i += 4) sum = (sum + view.getUint32(i)) >>> 0;
    return sum;
  };
  const head = tables.get('head');
  if (head) new DataView(head.buffer, head.byteOffset).setUint32(8, 0);
  let offset = 12 + 16 * numTables;
  const placed = tags.map((tag) => {
    const at = offset;
    offset += (tables.get(tag).length + 3) & ~3;
    return at;
  });
  const out = new Uint8Array(offset);
  const view = new DataView(out.buffer);
  let power = 1;
  while (power * 2 <= numTables) power *= 2;
  view.setUint32(0, version);
  view.setUint16(4, numTables);
  view.setUint16(6, power * 16);
  view.setUint16(8, Math.log2(power));
  view.setUint16(10, numTables * 16 - power * 16);
  tags.forEach((tag, i) => {
    const bytes = tables.get(tag);
    const at = 12 + 16 * i;
    for (let k = 0; k < 4; k += 1) view.setUint8(at + k, tag.charCodeAt(k));
    view.setUint32(at + 4, checksum(bytes));
    view.setUint32(at + 8, placed[i]);
    view.setUint32(at + 12, bytes.length);
    out.set(bytes, placed[i]);
  });
  if (head) {
    const headAt = placed[tags.indexOf('head')];
    view.setUint32(headAt + 8, (0xB1B0AFBA - checksum(out)) >>> 0);
  }
  return out;
}

// A TrueType or OpenType file wrapped as WOFF v1 (W3C WOFF 1.0): the same
// tables, each zlib-compressed when that makes it smaller, behind a WOFF
// header and directory. Nothing in a table changes, so the glyphs, their
// metrics and the checksums are the source file's.
async function sfntToWoff(sfnt) {
  const view = new DataView(sfnt.buffer, sfnt.byteOffset, sfnt.byteLength);
  if (view.getUint32(0) === 0x774F4646) return sfnt; // already 'wOFF'
  const numTables = view.getUint16(4);
  const tables = [];
  let sfntSize = 12 + 16 * numTables;
  for (let i = 0; i < numTables; i += 1) {
    const at = 12 + 16 * i;
    const [tag, checksum, offset, length] = [0, 4, 8, 12].map((k) => view.getUint32(at + k));
    const data = sfnt.subarray(offset, offset + length);
    const zipped = new Uint8Array(await new Response(
      new Blob([data]).stream().pipeThrough(new CompressionStream('deflate')),
    ).arrayBuffer());
    tables.push({ tag, checksum, length, data: zipped.length < length ? zipped : data });
    sfntSize += (length + 3) & ~3;
  }
  tables.sort((a, b) => a.tag - b.tag);
  let offset = 44 + 20 * numTables;
  for (const table of tables) {
    table.offset = offset;
    offset += (table.data.length + 3) & ~3;
  }
  const woff = new Uint8Array(offset);
  const out = new DataView(woff.buffer);
  out.setUint32(0, 0x774F4646);          // 'wOFF'
  out.setUint32(4, view.getUint32(0));   // flavor: the sfnt version
  out.setUint32(8, offset);              // length
  out.setUint16(12, numTables);
  out.setUint32(16, sfntSize);           // totalSfntSize
  tables.forEach((table, i) => {
    const at = 44 + 20 * i;
    out.setUint32(at, table.tag);
    out.setUint32(at + 4, table.offset);
    out.setUint32(at + 8, table.data.length);
    out.setUint32(at + 12, table.length);
    out.setUint32(at + 16, table.checksum);
    woff.set(table.data, table.offset);
  });
  return woff;
}

// The sfnt file inside a WOFF v1 one, each table inflated once; any other
// file as it is. pdf-lib's fontkit reads a WOFF's tables again, inflating
// them, for each glyph it copies: with the whole glyf table of a Japanese
// font, seconds per letter. One unwrapping per font file.
const unwrapped = new WeakMap();
async function woffToSfnt(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 44 || view.getUint32(0) !== 0x774F4646) return bytes; // not 'wOFF'
  if (unwrapped.has(bytes)) return unwrapped.get(bytes);
  const numTables = view.getUint16(12);
  const tables = new Map();
  for (let i = 0; i < numTables; i += 1) {
    const at = 44 + 20 * i;
    const tag = String.fromCharCode(...bytes.subarray(at, at + 4));
    const [offset, compLength, origLength] = [4, 8, 12].map((k) => view.getUint32(at + k));
    const data = bytes.subarray(offset, offset + compLength);
    tables.set(tag, compLength < origLength
      ? new Uint8Array(await new Response(
        new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate')),
      ).arrayBuffer())
      : data.slice());
  }
  const sfnt = buildSfnt(view.getUint32(4), tables);
  unwrapped.set(bytes, sfnt);
  return sfnt;
}

async function addGoogleFont() {
  const name = window.prompt(t('googlePrompt'));
  if (!name) return null;
  const family = name.trim();
  const slug = slugify(family);
  let whole = null;
  try {
    whole = await fetchGoogleFontsFile(family);
  } catch { /* unreachable: Fontsource below */ }
  if (whole) return registerFont(family, whole, `${slug}.woff`);
  try {
    const res = await fetch(`https://cdn.jsdelivr.net/npm/@fontsource/${slug}/files/${slug}-latin-400-normal.woff`);
    if (!res.ok) throw new Error(String(res.status));
    const added = await registerFont(family, new Uint8Array(await res.arrayBuffer()), `${slug}.woff`);
    // Only the Latin part came: said now, not when a PDF comes out short.
    alert(t('fontLatinOnly', { name: family }));
    return added;
  } catch {
    alert(t('fontFailed', { name: family }));
    return null;
  }
}

let fontPickResolve = null;
function pickFontFile() {
  return new Promise((resolve) => {
    fontPickResolve = resolve;
    els.fontInput.click();
  });
}

// A font file from anywhere — a .ttf downloaded from fonts.google.com, a
// handwriting font bought online. If a description is waiting for this very
// file, it slots in; otherwise it becomes a new family named after the file.
async function attachFontFile(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  for (const [family, rec] of customFonts) {
    if (!rec.bytes && rec.file === file.name) return registerFont(family, bytes, rec.file);
  }
  const family = file.name.replace(/\.(ttf|otf|woff)$/i, '');
  return registerFont(family, bytes, file.name);
}

// System fonts through the Local Font Access API (Chromium; permission
// prompted by the browser). The picked face's bytes are embedded like any
// other custom font, so the output is identical on machines without it.
async function addSystemFont() {
  try {
    const fonts = await window.queryLocalFonts();
    const families = [...new Set(fonts.map((f) => f.family))].sort();
    const family = await pickFamily(families);
    if (!family) return null;
    const face = fonts.find((f) => f.family === family && /^(regular|normal|book)$/i.test(f.style))
      ?? fonts.find((f) => f.family === family);
    const bytes = new Uint8Array(await (await face.blob()).arrayBuffer());
    return await registerFont(family, bytes, `${slugify(family)}.ttf`);
  } catch {
    alert(t('fontFailed', { name: 'system' }));
    return null;
  }
}

function pickFamily(families) {
  return new Promise((resolve) => {
    const done = (value) => {
      els.fontPicker.hidden = true;
      els.fontPickerFilter.removeEventListener('input', renderList);
      document.removeEventListener('keydown', onKey, true);
      resolve(value);
    };
    const renderList = () => {
      const query = els.fontPickerFilter.value.toLowerCase();
      els.fontPickerList.textContent = '';
      families.filter((f) => f.toLowerCase().includes(query)).slice(0, 200).forEach((f) => {
        const li = document.createElement('li');
        li.textContent = f;
        li.style.fontFamily = `"${f}"`;
        li.addEventListener('click', () => done(f));
        els.fontPickerList.appendChild(li);
      });
    };
    const onKey = (e) => { if (e.key === 'Escape') done(null); };
    els.fontPickerFilter.value = '';
    renderList();
    els.fontPickerFilter.addEventListener('input', renderList);
    document.addEventListener('keydown', onKey, true);
    els.fontPickerCancel.onclick = () => done(null);
    els.fontPicker.hidden = false;
    els.fontPickerFilter.focus();
  });
}

const BASE_STYLE_FONTS = [['helv', 'Helvetica'], ['tiro', 'Times'], ['cour', 'Courier']];
const BASE_POPOVER_FONTS = [
  ['helv', 'Helvetica'], ['hebo', 'Helvetica Bold'], ['heit', 'Helvetica Italic'],
  ['tiro', 'Times'], ['tibo', 'Times Bold'], ['tiit', 'Times Italic'], ['cour', 'Courier'],
];

function buildFontSelect(select, base, withDefault) {
  const previous = select.value;
  select.textContent = '';
  if (withDefault) select.add(new Option(t('fontDefault'), ''));
  for (const [value, label] of base) select.add(new Option(label, value));
  for (const family of customFonts.keys()) select.add(new Option(family, family));
  const separator = new Option('────────', '~sep');
  separator.disabled = true;
  select.add(separator);
  select.add(new Option(t('fontGoogle'), '+google'));
  select.add(new Option(t('fontFile'), '+file'));
  if (window.queryLocalFonts) select.add(new Option(t('fontSystem'), '+system'));
  select.value = previous;
  if (select.value !== previous) select.value = withDefault ? '' : DEFAULT_FONT;
}

function refreshFontSelects() {
  buildFontSelect(els.styleFont, BASE_STYLE_FONTS, false);
  buildFontSelect(els.popoverFont, BASE_POPOVER_FONTS, true);
}

// The "+ …" entries of a font select are actions, not values: run the flow,
// then land on the new family (or back on the previous value).
async function onFontAction(select, value, fallback, apply) {
  select.value = fallback;
  let family = null;
  if (value === '+google') family = await addGoogleFont();
  else if (value === '+file') family = await pickFontFile();
  else if (value === '+system') family = await addSystemFont();
  if (family) {
    select.value = family;
    apply(family);
  }
}

// ---------------------------------------------------------------- loading

async function handleFiles(files) {
  let pdf = null, toml = null;
  let loaded = false; // a description read from a file the person holds
  const images = [];
  const fonts = [];
  for (const file of files) {
    const name = file.name.toLowerCase();
    if (name.endsWith('.pdf')) pdf = file;
    else if (name.endsWith('.toml')) toml = file;
    else if (/\.(ttf|otf|woff)$/.test(name)) fonts.push(file);
    else if (file.type === 'image/png' || file.type === 'image/jpeg') images.push(file);
  }

  // A .toml dropped with a PDF on the open editor replaces the entries:
  // asked first, before anything is read, when work would be lost.
  if (pdf && toml && !confirmReplace()) return;
  if (pdf) {
    // Everything is checked before the state is touched: a refused file
    // leaves the form already open, its entries and its bytes, as it was.
    const opened = await openPdf(pdf);
    if (!opened) return;
    // A filled PDF that carries its description restores by itself — unless
    // a .toml was dropped alongside, which stays the explicit reference.
    const embedded = toml ? null : await findEmbedded(opened.doc);
    // Its description replaces the entries: asked first, as a late .toml
    // is; Cancel leaves the open form, its entries and its bytes, as it was.
    if (embedded && !confirmReplace()) {
      embedded.working.doc.destroy();
      opened.doc.destroy();
      return;
    }
    const working = embedded ? embedded.working : opened;
    if (await isProtected(working.bytes)) {
      if (working !== opened) working.doc.destroy();
      opened.doc.destroy();
      alert(t('pdfProtected', { name: pdf.name }));
      return;
    }
    state.pdfBytes = working.bytes;
    state.sourceName = working.name;
    state.pdfDoc = working.doc;
    if (working !== opened) opened.doc.destroy();
    state.page = 1;
    state.scale = 0; // recomputed on first render (fit to width)
    if (embedded) await restoreEmbedded(embedded);
    loaded = Boolean(embedded);
  }
  if (toml) {
    try {
      loadDescription(await toml.text());
      loaded = true;
    } catch (err) {
      alert(t('badToml', { msg: err.message }));
    }
  }
  for (const file of fonts) await attachFontFile(file);
  for (const file of images) await attachImageFile(file);
  if (loaded) markSaved();

  if (!state.pdfDoc) {
    if (toml || images.length || fonts.length) alert(t('needPdf'));
    return;
  }
  els.home.hidden = true;
  els.editor.hidden = false;
  els.fileName.textContent = state.sourceName;
  els.filePages.textContent = tn(state.pdfDoc.numPages, 'page');
  els.pageCount.textContent = state.pdfDoc.numPages;
  await render();
  renderPanel();
}

// Mirrors the CLI's shape checks: a TOML that parses can still describe
// nothing usable. Ran before any state is touched, so a bad file leaves the
// session exactly as it was — the thrown message lands in the badToml alert.
function validateDescription(form) {
  const fail = (kind, index, what) => {
    throw new Error(`[[${kind}]] #${index}: ${what}`);
  };
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const checkCommon = (e, kind, i, needXY) => {
    if (!Number.isInteger(e.page) || e.page < 1) fail(kind, i, "'page' must be an integer >= 1");
    if (needXY && (!isNum(e.x) || !isNum(e.y))) fail(kind, i, "'x' and 'y' must be numbers");
  };
  (form.text ?? []).forEach((e, i) => {
    checkCommon(e, 'text', i + 1, true);
    if (e.text === undefined) fail('text', i + 1, "missing 'text'");
  });
  (form.check ?? []).forEach((e, i) => checkCommon(e, 'check', i + 1, true));
  (form.image ?? []).forEach((e, i) => {
    checkCommon(e, 'image', i + 1, false);
    if (!Array.isArray(e.rect) || e.rect.length !== 4 || !e.rect.every(isNum)) {
      fail('image', i + 1, "'rect' expects 4 numbers");
    }
    if (typeof e.file !== 'string') fail('image', i + 1, "missing 'file'");
  });
  (form.mask ?? []).forEach((e, i) => {
    checkCommon(e, 'mask', i + 1, false);
    if (!Array.isArray(e.rect) || e.rect.length !== 4 || !e.rect.every(isNum)) {
      fail('mask', i + 1, "'rect' expects 4 numbers");
    }
    if (e.color !== undefined
        && (!Array.isArray(e.color) || e.color.length !== 3 || !e.color.every(isNum))) {
      fail('mask', i + 1, "'color' expects 3 numbers");
    }
  });
}

function loadDescription(text) {
  const form = parseToml(text);
  validateDescription(form);
  if (form.output) state.outputName = String(form.output);
  const style = form.style ?? {};
  if (Array.isArray(style.ink) && style.ink.length === 3) state.style.ink = style.ink.map(Number);
  if (style.font) state.style.font = String(style.font);
  if (style.size) state.style.size = Number(style.size);

  // A fontfile references a file next to the description; until that file
  // is provided the family is registered without bytes (like a missing
  // image) and the overlay falls back.
  const placeholderFont = (name, file) => {
    if (!file) return name;
    const family = String(name ?? file.replace(/\.(ttf|otf|woff)$/i, ''));
    if (!customFonts.get(family)?.bytes) customFonts.set(family, { bytes: null, file: String(file) });
    return family;
  };
  if (style.fontfile) state.style.font = placeholderFont(style.font, style.fontfile);

  state.entries = [];
  for (const entry of form.mask ?? []) {
    state.entries.push({
      kind: 'mask', page: entry.page, rect: entry.rect.map(Number), z: entry.z,
      color: Array.isArray(entry.color) ? entry.color.map(Number) : [...MASK_DEFAULT_COLOR],
      note: entry.note,
    });
  }
  for (const entry of form.text ?? []) {
    state.entries.push({
      kind: 'text', page: entry.page, x: entry.x, y: entry.y,
      text: String(entry.text ?? ''), size: entry.size, z: entry.z,
      ink: Array.isArray(entry.ink) ? entry.ink.map(Number) : undefined,
      font: entry.fontfile ? placeholderFont(entry.font, entry.fontfile) : entry.font,
      note: entry.note,
    });
  }
  for (const entry of form.check ?? []) {
    state.entries.push({
      kind: 'check', page: entry.page, x: entry.x, y: entry.y,
      mark: entry.mark, size: entry.size, z: entry.z,
      ink: Array.isArray(entry.ink) ? entry.ink.map(Number) : undefined,
      font: entry.fontfile ? placeholderFont(entry.font, entry.fontfile) : entry.font,
      note: entry.note,
    });
  }
  for (const entry of form.image ?? []) {
    state.entries.push({
      kind: 'image', page: entry.page, rect: entry.rect.map(Number),
      z: entry.z, file: entry.file, note: entry.note, image: null, // bytes to re-attach
    });
  }
  // Rebuild the paint order the description encodes: explicit z first,
  // then the default layers (masks, images, checks, texts), then file order.
  state.entries = state.entries.map((e, i) => ({ e, i }))
    .sort((a, b) => (a.e.z ?? 0) - (b.e.z ?? 0)
      || KIND_RANK[a.e.kind] - KIND_RANK[b.e.kind] || a.i - b.i)
    .map((x) => x.e);
  normalizeZ();
  refreshFontSelects();
  syncStyleInputs();
}

// A PDF generated with "carry the description" holds everything as PDF
// embedded files: the TOML, the blank source and its assets. The embedded
// SOURCE becomes the working PDF — the dropped file is flattened, and
// painting over it again would double every mark. A PDF whose attachments
// don't form that pair (no .toml, or no source) opens as a plain PDF.
const ASSET_MIME = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf',
};

// The bytes, name and pdf.js document of a chosen PDF, or null once an
// alert said why it cannot be opened: pdf.js asks a password (locked), or
// fails to read it at all (not a PDF).
async function openPdf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    // pdf.js detaches the buffer it is given: it needs its own copy.
    const doc = await pdfjsLib.getDocument({ data: bytes.slice() }).promise;
    return { bytes, name: file.name, doc };
  } catch (err) {
    const locked = err?.name === 'PasswordException';
    alert(t(locked ? 'pdfLocked' : 'pdfUnreadable', { name: file.name }));
    return null;
  }
}

// True when pdf-lib refuses the bytes as encrypted, the load buildPdf does:
// nothing can be written into such a file. Any other failure is left to
// generation, which reports it as today.
async function isProtected(bytes) {
  try {
    await PDFLib.PDFDocument.load(withoutDeadObjectStreams(bytes));
    return false;
  } catch (err) {
    return err instanceof PDFLib.EncryptedPDFError || /is encrypted/.test(err?.message ?? '');
  }
}

// The description a PDF carries with its blank source, or null when its
// attachments don't form that pair. Nothing of the state is touched: the
// source still has to pass the checks before it becomes the working PDF.
async function findEmbedded(doc) {
  const raw = await doc.getAttachments();
  if (!raw) return null;
  const files = Object.entries(raw)
    .map(([key, att]) => ({ name: att.filename ?? key, bytes: att.content }))
    .filter((f) => f.bytes);
  const toml = files.find((f) => /\.toml$/i.test(f.name));
  if (!toml) return null;
  let text, form;
  try {
    text = new TextDecoder().decode(toml.bytes);
    form = parseToml(text);
    // Checked before the working PDF is swapped: a broken embedded
    // description must leave the dropped file to open as a plain PDF.
    validateDescription(form);
  } catch { return null; }
  const source = files.find((f) => f.name === form.source);
  if (!source) return null;
  let sourceDoc;
  try {
    sourceDoc = await pdfjsLib.getDocument({ data: source.bytes.slice() }).promise;
  } catch { return null; }
  return {
    text, files, toml, source,
    working: { bytes: source.bytes, name: source.name, doc: sourceDoc },
  };
}

async function restoreEmbedded({ text, files, toml, source }) {
  loadDescription(text);
  for (const f of files) {
    if (f === toml || f === source) continue;
    const type = ASSET_MIME[f.name.split('.').pop().toLowerCase()];
    if (type?.startsWith('font/')) await attachFontFile(new File([f.bytes], f.name));
    else if (type) await attachImageFile(new File([f.bytes], f.name, { type }));
  }
}

// The EXIF orientation tag (0x0112) of a JPEG, read from its bytes: 1 to
// 8, or 1 when the file carries none (or is not a JPEG).
function jpegOrientation(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 4 || view.getUint16(0) !== 0xffd8) return 1;
  let pos = 2;
  while (pos + 4 <= bytes.length) {
    if (bytes[pos] !== 0xff) return 1;
    const marker = bytes[pos + 1];
    if (marker === 0xff) { pos += 1; continue; }        // fill byte
    if (marker === 0xd9 || marker === 0xda) return 1;   // end of image, start of scan
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { pos += 2; continue; }
    const length = view.getUint16(pos + 2);
    const start = pos + 4;
    const end = pos + 2 + length;
    if (length < 2 || end > bytes.length) return 1;
    if (marker === 0xe1 && length >= 16
        && String.fromCharCode(...bytes.subarray(start, start + 6)) === 'Exif\0\0') {
      const found = exifOrientation(view, start + 6, end);
      if (found) return found;
    }
    pos = end;
  }
  return 1;
}

// The orientation in the IFD0 of the TIFF block at `tiff`, or 0.
function exifOrientation(view, tiff, end) {
  if (tiff + 8 > end) return 0;
  const order = view.getUint16(tiff);
  if (order !== 0x4949 && order !== 0x4d4d) return 0;
  const little = order === 0x4949;
  if (view.getUint16(tiff + 2, little) !== 42) return 0;
  const ifd = tiff + view.getUint32(tiff + 4, little);
  if (ifd + 2 > end) return 0;
  const count = view.getUint16(ifd, little);
  for (let i = 0; i < count; i++) {
    const at = ifd + 2 + i * 12;
    if (at + 12 > end) return 0;
    if (view.getUint16(at, little) !== 0x0112) continue;
    if (view.getUint16(at + 2, little) !== 3) return 0; // SHORT
    const value = view.getUint16(at + 8, little);
    return value >= 1 && value <= 8 ? value : 0;
  }
  return 0;
}

function decodeImage(url, name) {
  const img = new Image();
  return new Promise((resolve, reject) => {
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`image illisible : ${name}`));
    img.src = url;
  });
}

// A picture the app keeps: its bytes, as given, except a JPEG tagged with
// an orientation of 2 to 8, redrawn upright once (the canvas applies the
// tag) and saved again as a JPEG of quality 0.92, so that the preview, the
// PDF (pdf-lib ignores EXIF) and the attachment all hold the same picture.
async function loadImage(file) {
  let bytes = new Uint8Array(await file.arrayBuffer());
  let url = URL.createObjectURL(new Blob([bytes], { type: file.type }));
  let img = await decodeImage(url, file.name);
  if (file.type === 'image/jpeg' && jpegOrientation(bytes) !== 1) {
    const canvas = document.createElement('canvas');
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    canvas.getContext('2d').drawImage(img, 0, 0);
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.92));
    if (!blob) throw new Error(`image illisible : ${file.name}`);
    URL.revokeObjectURL(url);
    bytes = new Uint8Array(await blob.arrayBuffer());
    url = URL.createObjectURL(new Blob([bytes], { type: 'image/jpeg' }));
    img = await decodeImage(url, file.name);
  }
  return { bytes, mime: file.type, width: img.naturalWidth, height: img.naturalHeight, url, name: file.name };
}

// A dropped/picked image joins EVERY entry waiting for it by name — a
// signature placed at two spots references one file, one attachment.
// With nothing waiting, it waits for a placement click.
async function attachImageFile(file) {
  const image = await loadImage(file);
  const targets = state.entries.filter((e) => e.kind === 'image' && !e.image && e.file === file.name);
  if (state.attachTarget !== null) {
    const chosen = state.entries[state.attachTarget];
    state.attachTarget = null;
    if (!targets.includes(chosen)) targets.push(chosen);
  }
  if (targets.length) {
    for (const entry of targets) {
      entry.image = image;
      entry.file = file.name;
    }
    renderPanel();
    renderOverlay();
  } else {
    state.pendingImage = image;
  }
}

// ---------------------------------------------------------------- rendering

let renderTask = null;

async function render() {
  const pdfPage = await state.pdfDoc.getPage(state.page);
  if (!state.scale) {
    const available = els.viewer.clientWidth - 48;
    state.scale = Math.min(1.5, Math.max(0.5, available / pdfPage.getViewport({ scale: 1 }).width));
  }
  const viewport = pdfPage.getViewport({ scale: state.scale });
  const dpr = window.devicePixelRatio || 1;

  els.canvas.width = Math.floor(viewport.width * dpr);
  els.canvas.height = Math.floor(viewport.height * dpr);
  els.canvas.style.width = `${Math.floor(viewport.width)}px`;
  els.canvas.style.height = `${Math.floor(viewport.height)}px`;

  const ctx = els.canvas.getContext('2d');
  if (renderTask) renderTask.cancel();
  renderTask = pdfPage.render({
    canvasContext: ctx,
    viewport,
    transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined,
  });
  try {
    await renderTask.promise;
  } catch (err) {
    if (err?.name !== 'RenderingCancelledException') throw err;
    return;
  }
  renderTask = null;

  els.pageCurrent.textContent = state.page;
  els.zoomLabel.textContent = `${Math.round(state.scale * 100)} %`;
  renderOverlay();
}

function renderOverlay() {
  els.overlay.textContent = '';
  const s = state.scale;
  state.entries.forEach((entry, index) => {
    if (entry.page !== state.page) return;
    let el;
    if (hasRect(entry)) {
      el = document.createElement('div');
      el.className = entry.kind === 'mask' ? 'placed-mask' : 'placed-image';
      const [x0, y0, x1, y1] = entry.rect;
      Object.assign(el.style, {
        left: `${x0 * s}px`, top: `${y0 * s}px`,
        width: `${(x1 - x0) * s}px`, height: `${(y1 - y0) * s}px`,
      });
      // A mask is shown as what it will be — a patch of the colour it
      // paints. Invisible against the background it impersonates, which is
      // the point: the preview tells the truth. Hovering reveals it.
      if (entry.kind === 'mask') {
        el.style.background = cssInk(entry.color ?? MASK_DEFAULT_COLOR);
      } else if (entry.image) {
        const img = document.createElement('img');
        img.src = entry.image.url;
        img.alt = entry.note ?? entry.file ?? 'image';
        el.appendChild(img);
      } else {
        el.classList.add('is-missing');
      }
      if (index === state.selected) attachHandle(el, index);
    } else {
      el = document.createElement('div');
      el.className = 'placed';
      el.textContent = entry.kind === 'check' ? markDisplay(entry) : entry.text;
      const size = entry.size ?? state.style.size;
      const [family, weight, fontStyle] = fontStyleOf(entry.font ?? state.style.font);
      const sizePx = size * s;
      const { ascent, descent } = fontMetrics(sizePx, family, weight, fontStyle);
      Object.assign(el.style, {
        left: `${entry.x * s}px`,
        top: `${entry.y * s - ascent}px`,
        fontSize: `${sizePx}px`,
        // Zero half-leading: the baseline sits exactly `ascent` below the top.
        lineHeight: `${ascent + descent}px`,
        fontFamily: family, fontWeight: weight, fontStyle,
        color: cssInk(entry.ink ?? state.style.ink),
      });
    }
    if (index === state.selected) el.classList.add('is-selected');
    el.dataset.index = index;
    el.addEventListener('pointerdown', (event) => startDrag(event, index, 'move'));
    // Drawing-app convention: one click selects (arrows then nudge it),
    // a double click opens the editor.
    el.addEventListener('click', (event) => {
      event.stopPropagation();
      if (suppressClick) { suppressClick = false; return; }
      select(index);
    });
    el.addEventListener('dblclick', (event) => {
      event.stopPropagation();
      openEditPopover(index);
    });
    els.overlay.appendChild(el);
  });
}

function fontStyleOf(code) {
  if (FONT_CSS[code]) return FONT_CSS[code];
  if (customFonts.has(code)) return [`"${code}", Helvetica, sans-serif`, 400, 'normal'];
  return FONT_CSS[DEFAULT_FONT];
}

// Real font metrics, so the overlay puts the BASELINE exactly at y — the
// same anchor both PDF engines use. An approximation here made generated
// text land higher than the preview showed it.
const measureCtx = document.createElement('canvas').getContext('2d');
const metricsCache = new Map();
function fontMetrics(sizePx, family, weight, fontStyle) {
  const key = `${fontStyle} ${weight} ${sizePx}px ${family}`;
  if (!metricsCache.has(key)) {
    measureCtx.font = key;
    const m = measureCtx.measureText('Hg');
    metricsCache.set(key, {
      ascent: m.fontBoundingBoxAscent ?? sizePx * 0.8,
      descent: m.fontBoundingBoxDescent ?? sizePx * 0.2,
    });
  }
  return metricsCache.get(key);
}

function cssInk([r, g, b]) {
  return `rgb(${Math.round(r * 255)}, ${Math.round(g * 255)}, ${Math.round(b * 255)})`;
}

function attachHandle(el, index) {
  const handle = document.createElement('div');
  handle.className = 'resize-handle';
  handle.addEventListener('pointerdown', (event) => {
    event.stopPropagation();
    startDrag(event, index, 'resize');
  });
  el.appendChild(handle);
}

function select(index) {
  state.selected = index;
  const entry = state.entries[index];
  if (entry && entry.page !== state.page) {
    state.page = entry.page;
    render().then(updatePanelSelection);
    return;
  }
  // Never rebuild the overlay or the list here: a double-click in progress
  // would lose its node between the two clicks and editing would never
  // open. Selection only toggles classes on the existing elements.
  updateOverlaySelection();
  updatePanelSelection();
}

function updateOverlaySelection() {
  for (const el of els.overlay.children) {
    const index = Number(el.dataset.index);
    const selected = index === state.selected;
    el.classList.toggle('is-selected', selected);
    if (hasRect(state.entries[index])) {
      const handle = el.querySelector('.resize-handle');
      if (selected && !handle) attachHandle(el, index);
      if (!selected && handle) handle.remove();
    }
  }
}

function updatePanelSelection() {
  for (const li of els.entryList.children) {
    li.classList.toggle('is-selected', Number(li.dataset.index) === state.selected);
  }
}

// ---------------------------------------------------------------- dragging

let dragging = null;      // {index, mode: 'move'|'resize', startX, startY, orig, moved}
let suppressClick = false; // the click following a drag must neither edit nor place

function startDrag(event, index, mode) {
  if (event.button !== 0) return;
  event.preventDefault();
  const entry = state.entries[index];
  const el = mode === 'resize' ? event.currentTarget.parentElement : event.currentTarget;
  dragging = {
    index, mode,
    // The dragged element: updated in place during the gesture (no rebuild,
    // which would destroy the node and lose the final click).
    el,
    startX: event.clientX, startY: event.clientY,
    orig: hasRect(entry) ? { rect: [...entry.rect] } : { x: entry.x, y: entry.y },
    // Text sits `ascent` above its baseline anchor; keep that offset stable.
    topOffset: hasRect(entry) ? 0 : entry.y * state.scale - parseFloat(el.style.top),
    moved: false,
  };
  window.addEventListener('pointermove', onDragMove);
  window.addEventListener('pointerup', onDragEnd);
}

function onDragMove(event) {
  const cdx = event.clientX - dragging.startX;
  const cdy = event.clientY - dragging.startY;
  if (!dragging.moved && Math.abs(cdx) < DRAG_THRESHOLD && Math.abs(cdy) < DRAG_THRESHOLD) return;
  dragging.moved = true;

  const s = state.scale;
  const dx = cdx / s;
  const dy = cdy / s;
  const entry = state.entries[dragging.index];
  const el = dragging.el;
  if (hasRect(entry)) {
    const [x0, y0, x1, y1] = dragging.orig.rect;
    if (dragging.mode === 'resize') {
      entry.rect = [x0, y0, Math.max(x0 + 8, x1 + dx), Math.max(y0 + 8, y1 + dy)];
      el.style.width = `${(entry.rect[2] - x0) * s}px`;
      el.style.height = `${(entry.rect[3] - y0) * s}px`;
    } else {
      entry.rect = [x0 + dx, y0 + dy, x1 + dx, y1 + dy];
      el.style.left = `${entry.rect[0] * s}px`;
      el.style.top = `${entry.rect[1] * s}px`;
    }
  } else {
    entry.x = dragging.orig.x + dx;
    entry.y = dragging.orig.y + dy;
    el.style.left = `${entry.x * s}px`;
    el.style.top = `${entry.y * s - dragging.topOffset}px`;
  }
}

function onDragEnd() {
  window.removeEventListener('pointermove', onDragMove);
  window.removeEventListener('pointerup', onDragEnd);
  if (dragging.moved) {
    const entry = state.entries[dragging.index];
    if (hasRect(entry)) entry.rect = entry.rect.map(round1);
    else { entry.x = round1(entry.x); entry.y = round1(entry.y); }
    // The release click lands right after pointerup; if it never does (the
    // target died in between), the flag disarms itself.
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    state.selected = dragging.index;
    renderOverlay();
    renderPanel();
  }
  dragging = null;
}

// ---------------------------------------------------------------- panel

const ICONS = {
  text: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none"><path d="M5 5h14M12 5v14" stroke="currentColor" stroke-width="2" stroke-linecap="round"/></svg>',
  check: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none"><path d="M5 12.5 10 17 19 6.5" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  image: '<svg width="12" height="12" viewBox="0 0 24 24" fill="none"><rect x="4" y="4" width="16" height="16" rx="2" stroke="currentColor" stroke-width="1.8"/><path d="M4.5 17.5 9.5 13l4 3.5 3-2.5 3 2.8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  // The mask icon carries the colour it paints, so several masks stay
  // tellable apart in the list.
  mask: '<svg width="12" height="12" viewBox="0 0 24 24"><rect x="3.5" y="7" width="17" height="10" rx="1.5" fill="var(--swatch)" stroke="currentColor" stroke-width="1.8"/></svg>',
};

function renderPanel() {
  els.entryCount.textContent = `· ${state.entries.length}`;
  els.entryList.textContent = '';
  // The panel is a layer stack: top of the list paints last, i.e. on top.
  for (let index = state.entries.length - 1; index >= 0; index -= 1) {
    const entry = state.entries[index];
    const li = document.createElement('li');
    li.className = 'entry';
    li.dataset.index = index;
    li.draggable = true;
    if (index === state.selected) li.classList.add('is-selected');

    const icon = document.createElement('span');
    icon.className = 'entry-icon';
    icon.innerHTML = ICONS[entry.kind];
    if (entry.kind === 'mask') {
      icon.style.setProperty('--swatch', cssInk(entry.color ?? MASK_DEFAULT_COLOR));
    }

    const main = document.createElement('span');
    main.className = 'entry-main';
    const label = document.createElement('span');
    label.className = 'entry-text';
    const note = document.createElement('span');
    note.className = 'entry-note';
    if (entry.kind === 'text') {
      label.textContent = entry.text;
      note.textContent = entry.note ?? '';
    } else if (entry.kind === 'check') {
      label.textContent = `${t('checkEntry')} ${markDisplay(entry)}`;
      note.textContent = entry.note ?? '';
    } else if (entry.kind === 'mask') {
      label.textContent = t('maskEntry');
      note.textContent = entry.note ?? '';
    } else {
      label.textContent = entry.file ?? 'image';
      note.textContent = entry.image ? (entry.note ?? '') : t('missingImage');
      if (!entry.image) note.classList.add('entry-missing');
    }
    main.append(label, note);

    const coords = document.createElement('span');
    coords.className = 'entry-coords';
    coords.textContent = hasRect(entry)
      ? `p${entry.page} · rect`
      : `p${entry.page} · ${fmt(entry.x)},${fmt(entry.y)}`;

    const move = (delta, key, path) => {
      const button = document.createElement('button');
      button.className = 'entry-move';
      button.type = 'button';
      button.title = t(key);
      button.setAttribute('aria-label', t(key));
      button.innerHTML = `<svg width="12" height="12" viewBox="0 0 24 24" fill="none"><path d="${path}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
      button.addEventListener('click', (event) => {
        event.stopPropagation();
        moveLayer(index, delta);
      });
      return button;
    };
    const up = move(1, 'layerUp', 'M6 14l6-6 6 6');
    const down = move(-1, 'layerDown', 'M6 10l6 6 6-6');

    const del = document.createElement('button');
    del.className = 'entry-delete';
    del.type = 'button';
    del.textContent = '×';
    del.title = t('delete');
    del.addEventListener('click', (event) => {
      event.stopPropagation();
      removeEntry(index);
    });

    li.append(icon, main, coords, up, down, del);
    li.addEventListener('click', () => {
      if (entry.kind === 'image' && !entry.image) {
        state.attachTarget = index;
        els.imageInput.click();
        return;
      }
      select(index);
    });
    // Double-click: jump to the entry on the page and edit it directly.
    li.addEventListener('dblclick', () => {
      if (entry.kind === 'image' && !entry.image) return;
      openEntry(index);
    });
    // Drag a row to restack: what is higher in the list paints on top.
    li.addEventListener('dragstart', (e) => {
      dragRowFrom = index;
      e.dataTransfer.effectAllowed = 'move';
    });
    li.addEventListener('dragover', (e) => e.preventDefault());
    li.addEventListener('drop', (e) => {
      e.preventDefault();
      reorderEntry(dragRowFrom, index);
      dragRowFrom = null;
    });
    els.entryList.appendChild(li);
  }
}

// Select an entry, switch pages if needed, then open the editor.
async function openEntry(index) {
  const entry = state.entries[index];
  state.selected = index;
  if (entry.page !== state.page) {
    state.page = entry.page;
    await render();
  } else {
    renderOverlay();
  }
  renderPanel();
  openEditPopover(index);
}

function removeEntry(index) {
  const [removed] = state.entries.splice(index, 1);
  // The edit box open on the entry just deleted has nothing left to edit.
  if (popCtx?.mode === 'edit' && popCtx.entry === removed) closePopover();
  if (state.selected === index) state.selected = null;
  else if (state.selected > index) state.selected -= 1;
  normalizeZ();
  renderPanel();
  renderOverlay();
}

// ------------------------------------------------------------- layer order

const KIND_RANK = { mask: 0, image: 1, check: 2, text: 3 };

// New entries slot into their default layer (masks at the bottom, then
// images, then checks, then texts) — unless the user has taken manual
// control of the order, in which case new entries land on top.
function insertEntry(entry) {
  let index = state.entries.length;
  if (!state.entries.some((e) => e.z !== undefined)) {
    while (index > 0 && KIND_RANK[state.entries[index - 1].kind] > KIND_RANK[entry.kind]) index -= 1;
  }
  state.entries.splice(index, 0, entry);
  normalizeZ();
  return state.entries.indexOf(entry);
}

// The entries array IS the paint order (first = bottom). When it matches
// the default layer order no entry carries a z; the moment it deviates,
// every entry gets its explicit position. Deterministic from the flat
// order alone, so export -> import -> export stays byte-stable.
function normalizeZ() {
  const canonical = state.entries.map((e, i) => ({ e, i }))
    .sort((a, b) => KIND_RANK[a.e.kind] - KIND_RANK[b.e.kind] || a.i - b.i)
    .map((x) => x.e);
  const isCanonical = canonical.every((e, i) => e === state.entries[i]);
  state.entries.forEach((e, i) => {
    if (isCanonical) delete e.z; else e.z = i;
  });
}

// "Up" raises the entry one layer (painted later); the panel shows it one
// row higher. Same move as a one-step drag.
function moveLayer(index, delta) {
  const target = index + delta;
  if (target < 0 || target >= state.entries.length) return;
  const [entry] = state.entries.splice(index, 1);
  state.entries.splice(target, 0, entry);
  state.selected = target;
  normalizeZ();
  renderPanel();
  renderOverlay();
}

let dragRowFrom = null;

function reorderEntry(from, to) {
  if (from === null || from === to) return;
  const [entry] = state.entries.splice(from, 1);
  state.entries.splice(from < to ? to - 1 : to, 0, entry);
  state.selected = state.entries.indexOf(entry);
  normalizeZ();
  renderPanel();
  renderOverlay();
}

// ---------------------------------------------------------------- popover

// popCtx: { mode: 'new-text', x, y } for a placement,
//         { mode: 'edit', entry } for an existing entry.
let popCtx = null;

// Where the entry the edit box was opened on sits now, -1 once it is gone
// (its row deleted, another file loaded).
function editedIndex(ctx) {
  return ctx?.mode === 'edit' ? state.entries.indexOf(ctx.entry) : -1;
}

els.overlay.addEventListener('click', (event) => {
  if (suppressClick) { suppressClick = false; return; }
  const rect = els.overlay.getBoundingClientRect();
  const x = (event.clientX - rect.left) / state.scale;
  const y = (event.clientY - rect.top) / state.scale;

  // Eyedropper in progress: this click hands its colour over, and the
  // editor comes back where it left off.
  if (state.picking !== null) {
    const index = state.picking;
    stopPicking();
    state.entries[index].color = sampleColor([x - 1, y - 1, x + 1, y + 1]);
    openEntry(index);
    return;
  }

  if (state.tool === 'mask') {
    placeMask(x, y);
    return;
  }

  if (state.tool === 'check') {
    state.selected = insertEntry({ kind: 'check', page: state.page, x: round1(x), y: round1(y) });
    renderOverlay();
    renderPanel();
    return;
  }

  if (state.tool === 'image') {
    if (!state.pendingImage) {
      popCtx = { mode: 'new-image', x, y };
      els.imageInput.click();
      return;
    }
    placeImage(x, y);
    return;
  }

  popCtx = { mode: 'new-text', x, y };
  fillPopover({
    title: t('newText'), coords: `p.${state.page} · x ${fmt(round1(x))} · y ${fmt(round1(y))}`,
    text: '', textPlaceholder: t('textPh'), showText: true, showStyle: true,
    note: '', size: state.style.size, font: '', ink: state.style.ink,
    deletable: false, action: t('place'),
  });
  positionPopover(event.clientX + 12, event.clientY + 12);
});

function openEditPopover(index) {
  const entry = state.entries[index];
  // origFont: an imported font missing from the selector (e.g. "hebi") must
  // not be lost when the user leaves the field untouched.
  // The box holds the entry itself, not its index: a check placed, a row
  // deleted or moved while it is open shifts the indexes, and Save must
  // still land on the entry it was opened on.
  popCtx = { mode: 'edit', entry, origFont: entry.font };
  const common = {
    note: entry.note ?? '', deletable: true, action: t('save'),
    size: entry.size ?? state.style.size, font: entry.font ?? '',
    ink: entry.ink ?? state.style.ink,
  };
  if (entry.kind === 'text') {
    fillPopover({
      ...common, title: t('editText'),
      coords: `p.${entry.page} · x ${fmt(entry.x)} · y ${fmt(entry.y)}`,
      text: entry.text, textPlaceholder: t('textPh'), showText: true, showStyle: true,
    });
  } else if (entry.kind === 'check') {
    const preset = markPresetOf(entry);
    fillPopover({
      ...common, title: t('editCheck'),
      coords: `p.${entry.page} · x ${fmt(entry.x)} · y ${fmt(entry.y)}`,
      text: preset === 'custom' ? (entry.mark ?? '') : '',
      textPlaceholder: t('markCustomPh'),
      showText: preset === 'custom', showStyle: true, showFont: false,
      markPreset: preset,
    });
  } else if (entry.kind === 'mask') {
    // A mask has one setting that matters: the colour it impersonates. The
    // eyedropper is there for the times sampling guessed wrong.
    fillPopover({
      ...common, title: t('editMask'),
      coords: `p.${entry.page} · rect`,
      text: '', showText: false, showStyle: true, showSize: false, showFont: false,
      showPick: true, inkLabel: 'maskColor', ink: entry.color ?? MASK_DEFAULT_COLOR,
    });
  } else {
    fillPopover({
      ...common, title: t('editImage'),
      coords: `p.${entry.page} · rect`,
      text: '', showText: false, showStyle: false,
    });
  }

  const oRect = els.overlay.getBoundingClientRect();
  const anchorX = hasRect(entry) ? entry.rect[2] : entry.x;
  const anchorY = hasRect(entry) ? entry.rect[1] : entry.y;
  positionPopover(oRect.left + anchorX * state.scale + 14, oRect.top + anchorY * state.scale);
}

function fillPopover(cfg) {
  els.popoverTitle.textContent = cfg.title;
  els.popoverCoords.textContent = cfg.coords;
  els.popoverText.hidden = !cfg.showText;
  els.popoverText.value = cfg.text;
  els.popoverText.placeholder = cfg.textPlaceholder ?? '';
  els.popoverNote.value = cfg.note;
  els.popoverNote.placeholder = t('notePh');
  els.popoverStyleRow.hidden = !cfg.showStyle;
  els.popoverSizeLabel.hidden = cfg.showSize === false;
  els.popoverSize.value = cfg.size;
  els.popoverInk.value = inkToHex(cfg.ink ?? state.style.ink);
  // The colour input means ink for a text, background for a mask: it says so.
  els.popoverInk.setAttribute('aria-label', t(cfg.inkLabel ?? 'ink'));
  els.popoverInk.title = t(cfg.inkLabel ?? 'ink');
  els.popoverPick.hidden = cfg.showPick !== true;
  els.popoverFont.hidden = cfg.showFont === false;
  els.popoverFont.value = cfg.font;
  if (els.popoverFont.value !== cfg.font) els.popoverFont.value = '';
  popoverFontPrev = els.popoverFont.value;
  els.popoverMarkRow.hidden = cfg.markPreset === undefined;
  if (cfg.markPreset !== undefined) els.popoverMark.value = cfg.markPreset;
  els.popoverDelete.hidden = !cfg.deletable;
  els.popoverPlace.textContent = cfg.action;
}

// Check mark style: "Custom…" reveals the free-text field.
els.popoverMark.addEventListener('change', () => {
  const custom = els.popoverMark.value === 'custom';
  els.popoverText.hidden = !custom;
  if (custom) els.popoverText.focus();
});

function positionPopover(clientX, clientY) {
  els.popover.hidden = false;
  const { offsetWidth: w, offsetHeight: h } = els.popover;
  els.popover.style.left = `${Math.max(12, Math.min(clientX, window.innerWidth - w - 12))}px`;
  els.popover.style.top = `${Math.max(12, Math.min(clientY, window.innerHeight - h - 12))}px`;
  (els.popoverText.hidden ? els.popoverNote : els.popoverText).focus();
}

function closePopover() {
  els.popover.hidden = true;
  popCtx = null;
}

async function submitPopover() {
  const ctx = popCtx;
  if (!ctx) return;
  const value = els.popoverText.value;
  const note = els.popoverNote.value.trim();
  const size = Number(els.popoverSize.value) || state.style.size;
  const ink = hexToInk(els.popoverInk.value);
  let font = els.popoverFont.value;
  const listed = [...els.popoverFont.options].some((o) => o.value === ctx.origFont);
  if (!font && ctx.origFont && !listed) font = ctx.origFont;
  const entry = ctx.mode === 'edit' ? ctx.entry : null;
  // Its entry deleted while the box was open: nothing left to save into.
  if (entry && editedIndex(ctx) < 0) {
    closePopover();
    return;
  }

  // A text or a mark its font cannot write is refused where it enters: the
  // box stays open on it, the entry as it was.
  let written = null; // [what is drawn, in which font]
  if (ctx.mode === 'new-text' || entry?.kind === 'text') {
    if (!value) return;
    written = [value, font || state.style.font];
  } else if (entry?.kind === 'check' && els.popoverMark.value === 'custom') {
    const mark = value.trim();
    const markFont = entry.font === 'zadb' ? undefined : entry.font;
    written = [mark || 'X', markFont ?? state.style.font];
  }
  if (written) {
    const message = await unwritableMessage(...written);
    if (popCtx !== ctx) return;
    if (message) {
      alert(message);
      return;
    }
  }

  if (ctx.mode === 'new-text') {
    const added = { kind: 'text', page: state.page, x: round1(ctx.x), y: round1(ctx.y), text: value };
    applyStyleFields(added, { note, size, font, ink });
    state.selected = insertEntry(added);
  } else if (ctx.mode === 'edit') {
    if (entry.kind === 'text') {
      entry.text = value;
      applyStyleFields(entry, { note, size, font, ink });
    } else if (entry.kind === 'check') {
      const preset = els.popoverMark.value;
      if (preset === 'custom') {
        const mark = value.trim();
        if (mark && mark !== 'X') entry.mark = mark; else delete entry.mark;
        if (entry.font === 'zadb') delete entry.font;
      } else if (preset === 'x') {
        delete entry.mark;
        if (entry.font === 'zadb') delete entry.font;
      } else {
        entry.mark = MARK_PRESETS[preset].mark;
        entry.font = 'zadb';
      }
      applyStyleFields(entry, { note, size, ink });
    } else if (entry.kind === 'mask') {
      // Always written out, default or not: a mask without its colour is a
      // white rectangle, which is exactly the bug this feature exists for.
      entry.color = ink;
      if (note) entry.note = note; else delete entry.note;
    } else {
      if (note) entry.note = note; else delete entry.note;
    }
    const index = editedIndex(ctx);
    if (index < 0) { closePopover(); return; }
    state.selected = index;
  }
  closePopover();
  renderOverlay();
  renderPanel();
}

// Fields equal to the default style are not repeated in the TOML.
// `font` absent = leave it alone (checks manage theirs via the preset).
function applyStyleFields(entry, { note, size, font, ink }) {
  if (note) entry.note = note; else delete entry.note;
  if (size !== state.style.size) entry.size = size; else delete entry.size;
  if (ink && inkToHex(ink) !== inkToHex(state.style.ink)) entry.ink = ink;
  else if (ink) delete entry.ink;
  if (font === undefined) return;
  if (font && font !== state.style.font) entry.font = font; else delete entry.font;
}

els.popoverPlace.addEventListener('click', submitPopover);
$('popover-cancel').addEventListener('click', closePopover);
els.popoverPick.addEventListener('click', () => {
  const index = editedIndex(popCtx);
  closePopover();
  if (index >= 0) startPicking(index);
});
els.popoverDelete.addEventListener('click', () => {
  const index = editedIndex(popCtx);
  closePopover();
  if (index >= 0) removeEntry(index);
});
els.popoverText.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitPopover(); });
els.popoverNote.addEventListener('keydown', (e) => { if (e.key === 'Enter') submitPopover(); });
// Keyboard nudging, drawing-app style: arrows move the selected entry by
// 1 pt, Shift+arrow by 10 pt, Ctrl/Cmd+arrow by 0.1 pt.
const NUDGE = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };

// Copy / paste, same convention: Ctrl/Cmd+C takes the selection, each
// Ctrl/Cmd+V drops a copy on the CURRENT page, shifted a bit further so
// successive pastes don't pile up on one spot. An image copy shares its
// file — a signature pasted around stays one file, one attachment.
const clipboard = { entry: null, pastes: 0 };

function cloneEntry(entry) {
  const copy = { ...entry };
  if (copy.rect) copy.rect = [...copy.rect];
  if (copy.ink) copy.ink = [...copy.ink];
  if (copy.color) copy.color = [...copy.color];
  delete copy.z; // the paint order is recomputed on insertion
  return copy;
}

function pasteClipboard() {
  clipboard.pastes += 1;
  const shift = 10 * clipboard.pastes;
  const copy = cloneEntry(clipboard.entry);
  copy.page = state.page;
  if (hasRect(copy)) copy.rect = copy.rect.map((v) => round1(v + shift));
  else {
    copy.x = round1(copy.x + shift);
    copy.y = round1(copy.y + shift);
  }
  state.selected = insertEntry(copy);
  renderOverlay();
  renderPanel();
}

function nudgeSelected(dx, dy) {
  const entry = state.entries[state.selected];
  if (!entry || entry.page !== state.page) return;
  if (hasRect(entry)) {
    entry.rect = [entry.rect[0] + dx, entry.rect[1] + dy,
      entry.rect[2] + dx, entry.rect[3] + dy].map(round1);
  } else {
    entry.x = round1(entry.x + dx);
    entry.y = round1(entry.y + dy);
  }
  renderOverlay();
  updatePanelCoords(state.selected);
}

function updatePanelCoords(index) {
  const entry = state.entries[index];
  for (const li of els.entryList.children) {
    if (Number(li.dataset.index) === index) {
      li.querySelector('.entry-coords').textContent = hasRect(entry)
        ? `p${entry.page} · rect`
        : `p${entry.page} · ${fmt(entry.x)},${fmt(entry.y)}`;
      return;
    }
  }
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (!els.help.hidden) {
      els.help.hidden = true;
    } else if (!els.popover.hidden) {
      closePopover();
    } else if (state.picking !== null) {
      stopPicking();
    } else if (state.selected !== null) {
      state.selected = null;
      updateOverlaySelection();
      updatePanelSelection();
    }
  }
  const editingField = ['INPUT', 'SELECT', 'TEXTAREA'].includes(document.activeElement?.tagName);
  if ((e.key === 'Delete' || e.key === 'Backspace') && state.selected !== null
      && els.popover.hidden && !editingField) {
    removeEntry(state.selected);
  }
  if (NUDGE[e.key] && state.selected !== null && els.popover.hidden && !editingField) {
    e.preventDefault();
    const step = e.shiftKey ? 10 : (e.ctrlKey || e.metaKey) ? 0.1 : 1;
    const [dx, dy] = NUDGE[e.key];
    nudgeSelected(dx * step, dy * step);
  }
  if ((e.ctrlKey || e.metaKey) && els.popover.hidden && !editingField) {
    if (e.key === 'c' && state.selected !== null) {
      clipboard.entry = cloneEntry(state.entries[state.selected]);
      clipboard.pastes = 0;
    } else if (e.key === 'v' && clipboard.entry) {
      e.preventDefault();
      pasteClipboard();
    }
  }
});

function placeImage(x, y) {
  const image = state.pendingImage;
  state.pendingImage = null;
  const width = IMAGE_DEFAULT_WIDTH;
  const height = width * image.height / image.width;
  state.selected = insertEntry({
    kind: 'image', page: state.page,
    rect: [round1(x), round1(y), round1(x + width), round1(y + height)],
    file: image.name, image,
  });
  renderOverlay();
  renderPanel();
}

// ------------------------------------------------------------------ masks

// A mask covers a value the blank form arrives with already filled in — and
// wrong. It covers: whatever is underneath stays in the PDF, extractable
// with pdftotext. The generation dialog says so; this is a correction tool,
// not a redaction one.

// The background a mask has to impersonate is already on screen: pdf.js has
// rendered the page to the canvas. The DOMINANT colour under the rectangle
// IS that background — what is being covered is, by construction, a
// minority of the pixels covering it. So the tinted paper, the shaded cell
// and the ruled table all come out right without asking anything.
function sampleColor(rect) {
  const [x0, y0, x1, y1] = rect;
  const f = state.scale * (window.devicePixelRatio || 1);
  const px = Math.max(0, Math.floor(x0 * f));
  const py = Math.max(0, Math.floor(y0 * f));
  const pw = Math.min(els.canvas.width - px, Math.max(1, Math.ceil((x1 - x0) * f)));
  const ph = Math.min(els.canvas.height - py, Math.max(1, Math.ceil((y1 - y0) * f)));
  if (pw <= 0 || ph <= 0) return [...MASK_DEFAULT_COLOR];
  const { data } = els.canvas.getContext('2d').getImageData(px, py, pw, ph);

  // Vote in coarse buckets, so the anti-aliased fringe of a glyph does not
  // each pixel count as a colour of its own, then average the true pixels
  // of the winning bucket to get the value back at full precision.
  const count = data.length / 4;
  const stride = Math.max(1, Math.round(Math.sqrt(count / 40_000)));
  const buckets = new Map();
  let best = null;
  for (let p = 0; p < count; p += stride) {
    const i = p * 4;
    const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    let acc = buckets.get(key);
    if (!acc) buckets.set(key, acc = [0, 0, 0, 0]);
    acc[0] += data[i]; acc[1] += data[i + 1]; acc[2] += data[i + 2]; acc[3] += 1;
    if (!best || acc[3] > best[3]) best = acc;
  }
  if (!best) return [...MASK_DEFAULT_COLOR];
  return [0, 1, 2].map((c) => channel(best[c] / best[3]));
}

// A 0-255 sample as the 0-1 channel a description carries. The extremes are
// snapped: a 254 patch laid on a 255 page is a visible rectangle.
function channel(v) {
  const unit = v / 255;
  if (unit > 0.99) return 1;
  if (unit < 0.01) return 0;
  return Math.round(unit * 1000) / 1000;
}

// Text boxes of a page, in description points, cached for as long as the
// document lives. pdf.js gives one item per drawn run, anchored on its
// baseline; the box around it is what a click aims at. Rotated runs are
// left out — their box would be a lie, and the drag gesture covers them.
const runsByDoc = new WeakMap();

async function textRuns(pageNumber) {
  let cache = runsByDoc.get(state.pdfDoc);
  if (!cache) runsByDoc.set(state.pdfDoc, cache = new Map());
  if (cache.has(pageNumber)) return cache.get(pageNumber);

  const page = await state.pdfDoc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 }); // 1 unit = 1 pt, origin top left
  const content = await page.getTextContent();
  const runs = [];
  for (const item of content.items) {
    if (!item.str?.trim() || !item.width) continue;
    const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
    if (Math.abs(tx[1]) > 0.01 || Math.abs(tx[2]) > 0.01) continue;
    const em = Math.abs(tx[3]);
    if (!em) continue;
    // Usual proportions of a Latin face around the baseline. Close enough
    // for a box that stays draggable afterwards.
    runs.push({
      x0: tx[4], x1: tx[4] + item.width,
      y0: tx[5] - em * 0.85, y1: tx[5] + em * 0.25, em,
    });
  }
  cache.set(pageNumber, runs);
  return runs;
}

// The run under a click, extended through the neighbours a PDF happened to
// split it into. The glue is wider than a space and far narrower than the
// distance to the next field, so "12 34 56" joins up while the label in
// front of the value stays untouched.
function runAt(runs, x, y) {
  const hits = runs.filter((r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1);
  if (!hits.length) return null;
  const hit = hits.reduce((a, b) =>
    ((a.x1 - a.x0) * (a.y1 - a.y0) <= (b.x1 - b.x0) * (b.y1 - b.y0) ? a : b));
  const line = runs
    .filter((r) => Math.abs(r.y1 - hit.y1) < 1 && Math.abs(r.em - hit.em) < 1)
    .sort((a, b) => a.x0 - b.x0);
  const glue = hit.em * 0.5;
  let lo = line.indexOf(hit);
  let hi = lo;
  while (lo > 0 && line[lo].x0 - line[lo - 1].x1 < glue) lo -= 1;
  while (hi < line.length - 1 && line[hi + 1].x0 - line[hi].x1 < glue) hi += 1;
  const run = line.slice(lo, hi + 1);
  return [
    Math.min(...run.map((r) => r.x0)), Math.min(...run.map((r) => r.y0)),
    Math.max(...run.map((r) => r.x1)), Math.max(...run.map((r) => r.y1)),
  ];
}

// The gesture: clicking a wrong value covers exactly that value, clicking
// blank paper drops a box to size by hand, and dragging draws the area
// outright — for a stamp, a scan, anything that is not real text.
async function placeMask(x, y) {
  let box = null;
  try {
    box = runAt(await textRuns(state.page), x, y);
  } catch { /* no usable text layer: the default box does the job */ }
  addMask(box
    ? [box[0] - MASK_PADDING, box[1] - MASK_PADDING, box[2] + MASK_PADDING, box[3] + MASK_PADDING]
    : [x, y, x + MASK_DEFAULT_BOX[0], y + MASK_DEFAULT_BOX[1]]);
}

function addMask(rect) {
  const box = rect.map(round1);
  state.selected = insertEntry({ kind: 'mask', page: state.page, rect: box, color: sampleColor(box) });
  renderOverlay();
  renderPanel();
}

// Eyedropper: sampling guessed wrong (a gradient, a texture, a colour space
// the screen renders slightly off), so the user points at the right colour
// instead. The overlay lets the click through to the page underneath.
function startPicking(index) {
  state.picking = index;
  els.overlay.classList.add('is-picking');
}

function stopPicking() {
  state.picking = null;
  els.overlay.classList.remove('is-picking');
}

// Drag on empty page with the mask tool: a rubber band, then the area it drew.
let band = null;

els.overlay.addEventListener('pointerdown', (event) => {
  if (event.button !== 0 || state.tool !== 'mask' || state.picking !== null) return;
  if (event.target !== els.overlay) return; // a placed entry starts its own drag
  event.preventDefault();
  const rect = els.overlay.getBoundingClientRect();
  band = {
    x: (event.clientX - rect.left) / state.scale,
    y: (event.clientY - rect.top) / state.scale,
    startX: event.clientX, startY: event.clientY,
    el: null,
  };
  window.addEventListener('pointermove', onBandMove);
  window.addEventListener('pointerup', onBandEnd);
});

function bandRect(event) {
  const rect = els.overlay.getBoundingClientRect();
  const x = (event.clientX - rect.left) / state.scale;
  const y = (event.clientY - rect.top) / state.scale;
  return [Math.min(band.x, x), Math.min(band.y, y), Math.max(band.x, x), Math.max(band.y, y)];
}

function onBandMove(event) {
  if (!band.el) {
    if (Math.abs(event.clientX - band.startX) < DRAG_THRESHOLD
        && Math.abs(event.clientY - band.startY) < DRAG_THRESHOLD) return;
    band.el = document.createElement('div');
    band.el.className = 'band';
    els.overlay.appendChild(band.el);
  }
  const [x0, y0, x1, y1] = bandRect(event);
  const s = state.scale;
  Object.assign(band.el.style, {
    left: `${x0 * s}px`, top: `${y0 * s}px`,
    width: `${(x1 - x0) * s}px`, height: `${(y1 - y0) * s}px`,
  });
}

function onBandEnd(event) {
  window.removeEventListener('pointermove', onBandMove);
  window.removeEventListener('pointerup', onBandEnd);
  if (band.el) {
    // Off the overlay before sampling: the band must not colour its own mask.
    band.el.remove();
    // The click that follows the release must not place a second mask.
    suppressClick = true;
    setTimeout(() => { suppressClick = false; }, 0);
    addMask(bandRect(event));
  }
  band = null;
}

// ---------------------------------------------------------------- toolbar

document.querySelectorAll('.tool').forEach((button) => {
  button.addEventListener('click', () => {
    document.querySelectorAll('.tool').forEach((b) => b.classList.remove('is-active'));
    button.classList.add('is-active');
    state.tool = button.dataset.tool;
    stopPicking();
    closePopover();
  });
});

$('page-prev').addEventListener('click', () => changePage(-1));
$('page-next').addEventListener('click', () => changePage(1));
function changePage(delta) {
  const next = state.page + delta;
  if (next < 1 || next > state.pdfDoc.numPages) return;
  state.page = next;
  closePopover();
  render();
}

$('zoom-in').addEventListener('click', () => changeZoom(0.1));
$('zoom-out').addEventListener('click', () => changeZoom(-0.1));
function changeZoom(delta) {
  state.scale = Math.min(3, Math.max(0.4, Math.round((state.scale + delta) * 10) / 10));
  closePopover();
  render();
}

// The ink travels as 0-1 RGB in the TOML; the pickers speak hex.
function inkToHex([r, g, b]) {
  return `#${[r, g, b].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('')}`;
}

function hexToInk(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  return [0, 2, 4].map((i) => Math.round(parseInt(m[1].slice(i, i + 2), 16) / 255 * 1000) / 1000);
}

function syncStyleInputs() {
  els.styleInk.value = inkToHex(state.style.ink);
  els.styleInkHex.value = inkToHex(state.style.ink).toUpperCase();
  // Custom families have their own option; an imported bold/italic base-14
  // variant has none and is kept as-is in state and on export.
  els.styleFont.value = state.style.font;
  if (els.styleFont.value !== state.style.font) els.styleFont.value = DEFAULT_FONT;
  $('style-size').value = state.style.size;
}

els.styleInk.addEventListener('input', (e) => {
  state.style.ink = hexToInk(e.target.value);
  els.styleInkHex.value = e.target.value.toUpperCase();
  renderOverlay();
});
els.styleInkHex.addEventListener('change', (e) => {
  const ink = hexToInk(e.target.value);
  if (ink) {
    state.style.ink = ink;
    els.styleInk.value = inkToHex(ink);
    renderOverlay();
  }
  e.target.value = inkToHex(state.style.ink).toUpperCase();
});
els.styleFont.addEventListener('change', (e) => {
  const value = e.target.value;
  if (value.startsWith('+')) {
    onFontAction(e.target, value, state.style.font, (family) => {
      state.style.font = family;
      renderOverlay();
    });
    return;
  }
  state.style.font = value;
  renderOverlay();
});

let popoverFontPrev = '';
els.popoverFont.addEventListener('change', (e) => {
  const value = e.target.value;
  if (value.startsWith('+')) {
    onFontAction(e.target, value, popoverFontPrev, (family) => { popoverFontPrev = family; });
    return;
  }
  popoverFontPrev = value;
});
$('style-size').addEventListener('change', (e) => {
  state.style.size = Number(e.target.value) || DEFAULT_SIZE;
  renderOverlay();
});

// ---------------------------------------------------------------- TOML

function round1(v) { return Math.round(v * 10) / 10; }
function fmt(v) { return Number.isInteger(v) ? String(v) : v.toFixed(1); }

// Control characters forbidden in plain form in a TOML basic string
// (all C0 except \n and \t, plus DEL), built without control literals.
const CONTROL_RE = new RegExp(
  '[' + [...Array(32).keys()].filter((i) => i !== 9 && i !== 10).concat(127)
    .map((i) => '\\u' + i.toString(16).padStart(4, '0')).join('') + ']',
  'g',
);

function tomlString(value) {
  return `"${String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"')
    .replace(/\n/g, '\\n').replace(/\t/g, '\\t')
    .replace(CONTROL_RE, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))}"`;
}

function serializeToml() {
  const out = [];
  out.push(`source = ${tomlString(state.sourceName)}`);
  out.push(`output = ${tomlString(outputName())}`);
  out.push('');
  out.push('[style]');
  // No fmt() here: ink keeps its precision (0.05 is not 0.1).
  out.push(`ink  = [${state.style.ink.map(String).join(', ')}]`);
  out.push(`font = ${tomlString(state.style.font)}`);
  if (customFonts.has(state.style.font)) {
    out.push(`fontfile = ${tomlString(customFonts.get(state.style.font).file)}`);
  }
  out.push(`size = ${fmt(state.style.size)}`);

  // Grouped by kind, as parsing does: export -> import -> export yields
  // the same file byte for byte.
  const grouped = ['mask', 'text', 'check', 'image']
    .flatMap((kind) => state.entries.filter((e) => e.kind === kind));
  for (const entry of grouped) {
    out.push('');
    out.push(`[[${entry.kind}]]`);
    out.push(`page = ${entry.page}`);
    if (entry.z !== undefined) out.push(`z = ${entry.z}`);
    if (entry.kind === 'mask') {
      out.push(`rect = [${entry.rect.map(fmt).join(', ')}]`);
      // Like ink, a sampled colour keeps its precision.
      out.push(`color = [${(entry.color ?? MASK_DEFAULT_COLOR).map(String).join(', ')}]`);
    } else if (entry.kind === 'image') {
      out.push(`rect = [${entry.rect.map(fmt).join(', ')}]`);
      out.push(`file = ${tomlString(entry.file ?? 'image.png')}`);
    } else {
      out.push(`x = ${fmt(entry.x)}`);
      out.push(`y = ${fmt(entry.y)}`);
      if (entry.ink !== undefined) out.push(`ink = [${entry.ink.map(String).join(', ')}]`);
      if (entry.size !== undefined) out.push(`size = ${fmt(entry.size)}`);
      if (entry.font !== undefined) {
        out.push(`font = ${tomlString(entry.font)}`);
        if (customFonts.has(entry.font)) {
          out.push(`fontfile = ${tomlString(customFonts.get(entry.font).file)}`);
        }
      }
      if (entry.kind === 'text') out.push(`text = ${tomlString(entry.text)}`);
      else if (entry.mark !== undefined) out.push(`mark = ${tomlString(entry.mark)}`);
    }
    if (entry.note) out.push(`note = ${tomlString(entry.note)}`);
  }
  out.push('');
  return out.join('\n');
}

function fmtBytes(n) {
  const mega = n >= 1024 * 1024;
  return new Intl.NumberFormat(lang, {
    style: 'unit', unit: mega ? 'megabyte' : 'kilobyte', maximumFractionDigits: 1,
  }).format(n / (mega ? 1048576 : 1024));
}

function stem() { return state.sourceName.replace(/\.pdf$/i, ''); }
function outputName() { return state.outputName ?? `${stem()}-rempli.pdf`; }

$('export-toml').addEventListener('click', () => {
  download(new Blob([serializeToml()], { type: 'application/toml' }), `${stem()}.toml`);
  markSaved();
});

// ---------------------------------------------------------------- leaving

// Nothing is kept between visits: leaving with entries changed since the
// last download (or the file they came from) gets the browser's own
// "Leave site?" question. The description as the .toml would write it
// stands for the work: the entries and the default style.
let savedWork = null;
let dialogWork = null; // the work the dialog's downloads were made from
function markSaved(work = serializeToml()) { savedWork = work; }
// True when the entries changed since the last download: what a reload,
// or a dropped file that replaces them, would lose.
function hasUnsavedWork() {
  return state.entries.length > 0 && serializeToml() !== savedWork;
}
window.addEventListener('beforeunload', (event) => {
  if (hasUnsavedWork()) event.preventDefault();
});
// Before a file dropped on the open editor replaces its entries: true to
// go on, at once when the editor is not open or nothing would be lost.
function confirmReplace() {
  if (els.editor.hidden || !hasUnsavedWork()) return true;
  return window.confirm(t('importReplace'));
}

function download(blob, name) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
}

// ---------------------------------------------------------------- generation

$('generate').addEventListener('click', async () => {
  const missing = state.entries.filter((e) => e.kind === 'image' && !e.image);
  if (missing.length) {
    alert(`${t('missingList', { list: missing.map((e) => e.file).join(', ') })}\n${t('missingHelp')}`);
    return;
  }
  if (!state.entries.length) {
    alert(t('empty'));
    return;
  }

  // Fonts used by the description: custom families must have their bytes.
  const usedFonts = fontsInUse();
  const lostFonts = [...usedFonts]
    .filter((code) => customFonts.has(code) && !customFonts.get(code).bytes)
    .map((code) => customFonts.get(code).file);
  if (lostFonts.length) {
    alert(t('missingFonts', { list: lostFonts.join(', ') }));
    return;
  }

  if (!(await refreshDonePdf())) return;
  dialogWork = serializeToml();

  els.doneToml.href = URL.createObjectURL(new Blob([serializeToml()], { type: 'application/toml' }));
  els.doneToml.download = `${stem()}.toml`;
  els.doneTomlName.textContent = `${stem()}.toml`;

  // Custom font files travel with the description, like the .toml itself.
  els.doneFonts.textContent = '';
  for (const code of usedFonts) {
    const rec = customFonts.get(code);
    if (!rec?.bytes) continue;
    const link = document.createElement('a');
    link.className = 'download';
    link.download = rec.file;
    link.href = URL.createObjectURL(new Blob([rec.bytes], { type: ASSET_MIME[rec.file.split('.').pop().toLowerCase()] ?? 'font/woff' }));
    const name = document.createElement('span');
    name.className = 'download-name';
    name.textContent = rec.file;
    const sub = document.createElement('span');
    sub.className = 'download-sub';
    sub.textContent = t('doneFontSub');
    link.append(name, sub);
    els.doneFonts.appendChild(link);
  }

  const counts = { text: 0, check: 0, image: 0, mask: 0 };
  for (const entry of state.entries) counts[entry.kind] += 1;
  els.doneSummary.textContent =
    `${tn(counts.text, 'text')} · ${tn(counts.check, 'check')} · ${tn(counts.image, 'image')}`
    + (counts.mask ? ` · ${tn(counts.mask, 'mask')}` : '')
    + `, ${t('across')} ${tn(state.pdfDoc.numPages, 'page')}`;
  // Said where the file leaves the app, because that is where it matters:
  // a mask hides a value from the eye, not from pdftotext.
  els.doneMaskWarn.hidden = !counts.mask;
  els.done.hidden = false;
});

function fontsInUse() {
  return new Set(state.entries
    .filter((e) => e.kind === 'text' || e.kind === 'check')
    .map((e) => e.font ?? state.style.font));
}

// pdf-lib ignores the cross-reference table: it reads every object in file
// order, the last definition winning, and unpacks every object stream it
// meets. A file rewritten in place can keep object streams from an earlier
// save that its final xref no longer reaches; pdf-lib then lets those stale
// objects replace the live ones (a wrong page tree, resources pointing at
// images) and drawing fails. When the final xref is a classic table with no
// /Prev and no /XRefStm, no object stream can be live — nothing in such a
// table can point into one — so their type is renamed, same length, offsets
// untouched, and pdf-lib leaves them packed. Readers that follow the xref
// (pdf.js, MuPDF) never saw them anyway.
function withoutDeadObjectStreams(bytes) {
  const text = new TextDecoder('latin1').decode(bytes); // one char per byte
  const at = text.lastIndexOf('startxref');
  const offset = at < 0 ? NaN : parseInt(text.slice(at + 9, at + 40).trim(), 10);
  if (!(offset >= 0) || !/^\s*xref\b/.test(text.slice(offset, offset + 16))) return bytes;
  const trailer = text.slice(text.indexOf('trailer', offset), at);
  if (/\/(Prev|XRefStm)\b/.test(trailer)) return bytes;
  const hits = [...text.matchAll(/\/Type\s*\/ObjStm\b/g)];
  if (!hits.length) return bytes;
  const out = bytes.slice();
  const dead = new TextEncoder().encode('Orphan'); // as long as "ObjStm"
  for (const hit of hits) out.set(dead, hit.index + hit[0].length - 6);
  return out;
}

// The description counts on the page as a viewer shows it: origin at the
// top left of the visible area (CropBox), after the page's own /Rotate.
// `at` takes such a point to the page's own space; `rotate` turns what is
// drawn there so it reads upright on the shown page. A rectangle or an image
// is anchored at its bottom-left corner as shown.
// The visible area is the part of the CropBox inside the MediaBox, as the
// PDF standard says and pdf.js (the editor) shows it; with no overlap at
// all, pdf.js falls back on the MediaBox, and so does this.
function shownPageSpace(page) {
  const box = ({ x, y, width, height }) => [
    Math.min(x, x + width), Math.min(y, y + height),
    Math.max(x, x + width), Math.max(y, y + height),
  ];
  const media = box(page.getMediaBox());
  const crop = box(page.getCropBox());
  const x0 = Math.max(media[0], crop[0]), y0 = Math.max(media[1], crop[1]);
  const x1 = Math.min(media[2], crop[2]), y1 = Math.min(media[3], crop[3]);
  const [vx0, vy0, vx1, vy1] = x0 < x1 && y0 < y1 ? [x0, y0, x1, y1] : media;
  const bx = vx0, by = vy0, bw = vx1 - vx0, bh = vy1 - vy0;
  const angle = ((page.getRotation().angle % 360) + 360) % 360;
  const at = {
    0: (x, y) => ({ x: bx + x, y: by + bh - y }),
    90: (x, y) => ({ x: bx + y, y: by + x }),
    180: (x, y) => ({ x: bx + bw - x, y: by + y }),
    270: (x, y) => ({ x: bx + bw - y, y: by + bh - x }),
  }[angle] ?? ((x, y) => ({ x: bx + x, y: by + bh - y })); // not valid PDF
  return { at, rotate: PDFLib.degrees(angle in { 90: 1, 180: 1, 270: 1 } ? angle : 0) };
}

// Builds the output from the current state; null when an entry aims outside
// the document (only a resumed description can do that) or holds a character
// its font cannot write, after saying so.
async function buildPdf(embed) {
  // What a .toml brought in, or a later change of the default font left
  // behind: the first entry its font cannot write is shown and named, and
  // nothing is built.
  for (const [index, entry] of state.entries.entries()) {
    if (entry.kind !== 'text' && entry.kind !== 'check') continue;
    if (!(entry.page >= 1 && entry.page <= state.pdfDoc.numPages)) continue; // said below
    const text = entry.kind === 'check' ? markDisplay(entry) : entry.text;
    const message = await unwritableMessage(text, entry.font ?? state.style.font);
    if (!message) continue;
    state.selected = index;
    if (entry.page !== state.page) {
      state.page = entry.page;
      await render();
    } else {
      renderOverlay();
    }
    renderPanel();
    alert(message);
    return null;
  }

  const { PDFDocument, rgb } = PDFLib;
  const doc = await PDFDocument.load(withoutDeadObjectStreams(state.pdfBytes));
  const pages = doc.getPages();
  const fonts = new Map();
  const images = new Map(); // one XObject per shared file, however many placements
  let fontkitReady = false;
  const getFont = async (code) => {
    if (customFonts.get(code)?.bytes) {
      if (!fonts.has(code)) {
        if (!fontkitReady) {
          doc.registerFontkit(fontkit);
          fontkitReady = true;
        }
        fonts.set(code, await doc.embedFont(await woffToSfnt(customFonts.get(code).bytes), { subset: true }));
      }
      return fonts.get(code);
    }
    const name = FONT_MAP[code] ?? FONT_MAP[DEFAULT_FONT];
    if (!fonts.has(name)) fonts.set(name, await doc.embedFont(name));
    return fonts.get(name);
  };

  for (const entry of state.entries) {
    const page = pages[entry.page - 1];
    if (!page) {
      alert(t('pageRange', { page: entry.page, count: pages.length }));
      return null;
    }
    const { at, rotate } = shownPageSpace(page);
    if (entry.kind === 'mask') {
      const [x0, y0, x1, y1] = entry.rect;
      page.drawRectangle({
        ...at(x0, y1), rotate, width: x1 - x0, height: y1 - y0,
        color: rgb(...(entry.color ?? MASK_DEFAULT_COLOR)),
      });
    } else if (entry.kind === 'image') {
      const [x0, y0, x1, y1] = entry.rect;
      if (!images.has(entry.image)) {
        images.set(entry.image, entry.image.mime === 'image/png'
          ? await doc.embedPng(entry.image.bytes)
          : await doc.embedJpg(entry.image.bytes));
      }
      const image = images.get(entry.image);
      // keep_proportion (PyMuPDF default): the image is fitted inside the
      // rect without distortion, centred.
      const rectW = x1 - x0, rectH = y1 - y0;
      const ratio = Math.min(rectW / image.width, rectH / image.height);
      const w = image.width * ratio, h = image.height * ratio;
      page.drawImage(image, {
        ...at(x0 + (rectW - w) / 2, y1 - (rectH - h) / 2), rotate,
        width: w, height: h,
      });
    } else {
      // For ZapfDingbats, pdf-lib encodes from Unicode ("✓" -> byte 0x33)
      // where PyMuPDF takes the raw byte ("3"): the TOML keeps the engine's
      // raw byte, the translation happens here.
      page.drawText(entry.kind === 'check' ? markDisplay(entry) : entry.text, {
        ...at(entry.x, entry.y), rotate, // TOML y: baseline from the TOP
        size: entry.size ?? state.style.size,
        font: await getFont(entry.font ?? state.style.font),
        color: rgb(...(entry.ink ?? state.style.ink)),
      });
    }
  }

  // "Carry the description inside the PDF": the TOML, the blank source and
  // every asset ride along as PDF embedded files (attachments), so the
  // filled PDF alone reopens here fully editable. The source must come too:
  // the output is flattened, repainting over it would double every mark.
  if (embed) {
    const attached = new Set();
    const attach = async (data, name, mimeType) => {
      if (attached.has(name)) return;
      attached.add(name);
      await doc.attach(data, name, { mimeType, description: 'pdf-flatfill' });
    };
    await attach(new TextEncoder().encode(serializeToml()), `${stem()}.toml`, 'application/toml');
    await attach(state.pdfBytes, state.sourceName, 'application/pdf');
    for (const code of fontsInUse()) {
      const rec = customFonts.get(code);
      if (rec?.bytes) await attach(rec.bytes, rec.file, ASSET_MIME[rec.file.split('.').pop().toLowerCase()] ?? 'font/woff');
    }
    for (const entry of state.entries) {
      if (entry.kind === 'image') await attach(entry.image.bytes, entry.file, entry.image.mime);
    }
  }

  return doc.save();
}

// The dialog's filled PDF, rebuilt to match the embed checkbox — the choice
// lives where the file is picked up, so toggling it regenerates the
// download, its visible size and the closing advice on the spot.
async function refreshDonePdf() {
  let bytes;
  try {
    bytes = await buildPdf(els.embedDesc.checked);
  } catch (err) {
    // A PDF pdf-lib cannot rewrite must say so, not leave the button dead.
    console.error(err);
    alert(t('buildFailed', { msg: err.message }));
    return false;
  }
  if (!bytes) return false;
  if (els.donePdf.href) URL.revokeObjectURL(els.donePdf.href);
  els.donePdf.href = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
  els.donePdf.download = outputName();
  els.donePdfName.textContent = outputName();
  els.donePdfSize.textContent = `· ${fmtBytes(bytes.length)}`;
  els.doneHint.dataset.i18n = els.embedDesc.checked ? 'doneHintEmbedded' : 'doneHint';
  els.doneHint.textContent = t(els.doneHint.dataset.i18n);
  return true;
}

els.embedDesc.addEventListener('change', refreshDonePdf);

// Taking either file of the dialog saves the work it was made from;
// opening the dialog alone saves nothing.
for (const link of [els.donePdf, els.doneToml]) {
  link.addEventListener('click', () => markSaved(dialogWork));
}

$('done-close').addEventListener('click', () => { els.done.hidden = true; });
els.done.addEventListener('click', (e) => { if (e.target === els.done) els.done.hidden = true; });

$('help-open').addEventListener('click', () => { els.help.hidden = false; });
$('help-close').addEventListener('click', () => { els.help.hidden = true; });
els.help.addEventListener('click', (e) => { if (e.target === els.help) els.help.hidden = true; });

// ---------------------------------------------------------------- late imports

// A description — or an image or font it references — can arrive after the
// PDF: the topbar import button and any drop on the editor land here.
// Loading a .toml replaces the current entries, confirmed when any exist.
async function importFiles(files) {
  const toml = files.find((f) => f.name.toLowerCase().endsWith('.toml'));
  let loaded = false;
  if (toml && (!state.entries.length || window.confirm(t('importReplace')))) {
    try {
      loadDescription(await toml.text());
      loaded = true;
    } catch (err) {
      alert(t('badToml', { msg: err.message }));
    }
  }
  for (const file of files) {
    const name = file.name.toLowerCase();
    if (/\.(ttf|otf|woff)$/.test(name)) await attachFontFile(file);
    else if (file.type === 'image/png' || file.type === 'image/jpeg') await attachImageFile(file);
  }
  if (loaded) markSaved();
  closePopover();
  renderOverlay();
  renderPanel();
}

$('import-toml').addEventListener('click', () => $('import-input').click());
$('import-input').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (files.length) await importFiles(files);
});

// ---------------------------------------------------------------- file inputs

$('pick-files').addEventListener('click', () => els.fileInput.click());
els.fileInput.addEventListener('change', (e) => handleFiles([...e.target.files]));
els.fontInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  const family = file ? await attachFontFile(file) : null;
  fontPickResolve?.(family);
  fontPickResolve = null;
});

els.imageInput.addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) { popCtx = null; return; }
  await attachImageFile(file);
  if (state.pendingImage && popCtx?.mode === 'new-image') {
    placeImage(popCtx.x, popCtx.y);
    popCtx = null;
  }
});

for (const eventName of ['dragover', 'drop']) {
  document.addEventListener(eventName, (e) => e.preventDefault());
}
// Files dropped on the editor (the home dropzone has its own handler): a
// PDF starts over through the normal path, anything else — description,
// image, font — joins the session in place.
document.addEventListener('drop', (e) => {
  if (els.editor.hidden) return;
  const files = [...e.dataTransfer.files];
  if (!files.length) return;
  if (files.some((f) => f.name.toLowerCase().endsWith('.pdf'))) handleFiles(files);
  else importFiles(files);
});
els.dropzone.addEventListener('dragover', () => els.dropzone.classList.add('is-over'));
els.dropzone.addEventListener('dragleave', () => els.dropzone.classList.remove('is-over'));
els.dropzone.addEventListener('drop', (e) => {
  els.dropzone.classList.remove('is-over');
  handleFiles([...e.dataTransfer.files]);
});

// ---------------------------------------------------------------- language

document.querySelectorAll('.lang-select').forEach((select) => {
  select.addEventListener('change', (e) => {
    setLang(e.target.value);
    closePopover();
    refreshFontSelects();
    if (state.pdfDoc) {
      els.filePages.textContent = tn(state.pdfDoc.numPages, 'page');
      renderPanel();
    }
  });
});

applyStatic();
refreshFontSelects();
