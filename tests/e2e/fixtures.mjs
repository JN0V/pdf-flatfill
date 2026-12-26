// Fixtures generated on the fly: the repository refuses *.pdf and *.toml on
// principle (personal data), so nothing is stored in-tree.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { degrees } from 'pdf-lib';

export const ARTIFACTS = new URL('./.artifacts/', import.meta.url).pathname;

// 1×1 red PNG, the smallest valid image file there is.
export const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

export async function makeFixtures() {
  mkdirSync(ARTIFACTS, { recursive: true });
  const doc = await PDFDocument.create();
  for (let i = 0; i < 4; i += 1) doc.addPage([595, 842]); // A4 in points
  const pdfBytes = await doc.save();
  writeFileSync(`${ARTIFACTS}formulaire.pdf`, pdfBytes);
  writeFileSync(`${ARTIFACTS}signature.png`, PNG_BYTES);
  return { pdfPath: `${ARTIFACTS}formulaire.pdf`, pngPath: `${ARTIFACTS}signature.png` };
}

// A form that arrives ALREADY FILLED IN, and wrong, over a tinted band: the
// case the cover tool exists for, and the one where a white rectangle would
// show. Coordinates are the description's — points, origin top left.
export const PREFILLED = {
  page: [595, 842],
  band: [60, 200, 300, 224],
  bandColor: [0.93, 0.9, 0.82],
  text: 'DUPOND',
  x: 70, baseline: 218, size: 12,
};

export async function makePrefilledFixture() {
  mkdirSync(ARTIFACTS, { recursive: true });
  const doc = await PDFDocument.create();
  const [width, height] = PREFILLED.page;
  const page = doc.addPage([width, height]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const [x0, y0, x1, y1] = PREFILLED.band;
  page.drawRectangle({
    x: x0, y: height - y1, width: x1 - x0, height: y1 - y0,
    color: rgb(...PREFILLED.bandColor),
  });
  page.drawText(PREFILLED.text, {
    x: PREFILLED.x, y: height - PREFILLED.baseline,
    size: PREFILLED.size, font, color: rgb(0, 0, 0),
  });
  const path = `${ARTIFACTS}prefilled.pdf`;
  writeFileSync(path, await doc.save());
  return path;
}

// A real handwriting font for the signature scenario, fetched once from the
// same Fontsource mirror the app uses. Returns null when offline: the tests
// that need it skip rather than fail.
export async function fetchSignatureFont() {
  const path = `${ARTIFACTS}homemade-apple.woff`;
  try {
    if (!existsSync(path)) {
      mkdirSync(ARTIFACTS, { recursive: true });
      const res = await fetch('https://cdn.jsdelivr.net/npm/@fontsource/homemade-apple/files/homemade-apple-latin-400-normal.woff');
      if (!res.ok) throw new Error(String(res.status));
      writeFileSync(path, Buffer.from(await res.arrayBuffer()));
    }
    return path;
  } catch {
    return null;
  }
}

// The embedded files of a generated PDF, as {filename: bytes} — what a
// "carry the description" output must hold, and a plain output must not.
export async function extractAttachments(bytes) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const attachments = (await doc.getAttachments()) ?? {};
  return Object.fromEntries(Object.values(attachments)
    .map((att) => [att.filename, att.content]));
}

// Text extraction from a generated PDF, to verify what actually got
// painted (pdf.js on the node side, no worker).
export async function extractPageText(bytes, pageNumber) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  // verbosity 0: errors only. Extraction does not need the substitute
  // fonts, whose absence is reported as a warning.
  const doc = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const page = await doc.getPage(pageNumber);
  const content = await page.getTextContent();
  return content.items.map((item) => item.str).join(' ');
}

// A form saved over an older version of itself (seen in the wild from
// PDFCreator): the final xref is a classic table, but the file still holds
// an object stream from the earlier save that redefines page 3 with fonts
// pointing at an image. Readers that follow the xref never see it; pdf-lib,
// which reads every object in file order, did — and drawing failed.
export function makeStaleObjStmFixture() {
  mkdirSync(ARTIFACTS, { recursive: true });
  const stale = '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font 6 0 R >> >>';
  const header = '3 0 ';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font 4 0 R >> /Contents 5 0 R >>',
    '<< /F1 7 0 R >>',
    '<< /Length 0 >>\nstream\n\nendstream',
    '<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length 1 >>\nstream\n\0\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Type /ObjStm /N 1 /First ${header.length} /Length ${header.length + stale.length} >>\nstream\n${header}${stale}\nendstream`,
  ];
  let body = '%PDF-1.6\n';
  const offsets = [];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const path = `${ARTIFACTS}stale-objstm.pdf`;
  writeFileSync(path, Buffer.from(body, 'latin1'));
  return path;
}

// A one-page form stored turned (/Rotate) or cropped (a CropBox inside a
// larger MediaBox): the page a viewer shows is not the page's own space.
// crop: { media: [x, y, width, height], crop: [x, y, width, height] }.
export async function makeShownPageFixture(name, { rotate = 0, crop = null } = {}) {
  mkdirSync(ARTIFACTS, { recursive: true });
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  if (rotate) page.setRotation(degrees(rotate));
  if (crop) {
    page.setMediaBox(...crop.media);
    page.setCropBox(...crop.crop);
  }
  const path = `${ARTIFACTS}${name}.pdf`;
  writeFileSync(path, await doc.save());
  return path;
}

// The text runs of a generated PDF, each with its start point on the page
// AS SHOWN (points, origin top left of the visible area, after /Rotate)
// and its matrix in that space: m[1], m[2] are the skew, m[0] > 0 and
// m[3] < 0 when it reads upright. Same reading as textRuns in web/app.js.
export async function extractShownTextRuns(bytes, pageNumber) {
  const { getDocument, Util } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  return content.items.filter((item) => item.str?.trim()).map((item) => {
    const m = Util.transform(viewport.transform, item.transform);
    return { str: item.str, x: m[4], y: m[5], m };
  });
}

// The images and filled paths of a generated PDF, on the page AS SHOWN:
// images as their unit-square matrix in that space, fills as their
// bounding box [x0, y0, x1, y1] (points, origin top left).
export async function extractShownPaints(bytes, pageNumber) {
  const { getDocument, Util, OPS } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const doc = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const page = await doc.getPage(pageNumber);
  const viewport = page.getViewport({ scale: 1 });
  const { fnArray, argsArray } = await page.getOperatorList();
  const images = [];
  const fills = [];
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  let points = [];
  const FILLS = [OPS.fill, OPS.eoFill, OPS.fillStroke, OPS.eoFillStroke,
    OPS.closeFillStroke, OPS.closeEOFillStroke];
  const DROPS = [OPS.stroke, OPS.closeStroke, OPS.endPath];
  fnArray.forEach((fn, i) => {
    const args = argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.transform) ctm = Util.transform(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (Array.isArray(args?.[0]) || ArrayBuffer.isView(args?.[0])) ctm = Util.transform(ctm, args[0]);
    } else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() ?? ctm;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
      images.push(Util.transform(viewport.transform, ctm));
    } else if (fn === OPS.constructPath) {
      const shown = Util.transform(viewport.transform, ctm);
      const [ops, coords] = args;
      let j = 0;
      for (const op of ops) {
        const raw = [];
        if (op === OPS.rectangle) {
          const [x, y, w, h] = coords.slice(j, j + 4);
          raw.push([x, y], [x + w, y], [x, y + h], [x + w, y + h]);
          j += 4;
        } else {
          const n = { [OPS.moveTo]: 2, [OPS.lineTo]: 2, [OPS.curveTo]: 6,
            [OPS.curveTo2]: 4, [OPS.curveTo3]: 4 }[op] ?? 0;
          for (let k = 0; k < n; k += 2) raw.push([coords[j + k], coords[j + k + 1]]);
          j += n;
        }
        for (const p of raw) points.push(Util.applyTransform(p, shown));
      }
    } else if (FILLS.includes(fn)) {
      if (points.length) {
        const xs = points.map((p) => p[0]);
        const ys = points.map((p) => p[1]);
        fills.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]);
      }
      points = [];
    } else if (DROPS.includes(fn)) {
      points = [];
    }
  });
  return { images, fills };
}
