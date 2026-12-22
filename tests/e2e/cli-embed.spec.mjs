// fill-pdf --embed names each attachment so that --unpack accepts it: a
// file the description reaches outside its own folder is embedded under its
// own file name, and the embedded description is rewritten to match.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import { parse } from 'smol-toml';
import { PNG_BYTES } from './fixtures.mjs';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;

function fillPdf(...args) {
  const run = spawnSync('python3', [FILL_PDF, ...args], { encoding: 'utf8' });
  return { status: run.status, out: `${run.stdout ?? ''}${run.stderr ?? ''}` };
}

async function blankPdf(pages) {
  const doc = await PDFDocument.create();
  for (let i = 0; i < pages; i += 1) doc.addPage([595, 842]);
  return Buffer.from(await doc.save());
}

test('--embed renames every file from a parent folder, without clashing with a local one', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fill-pdf-assets-'));
  writeFileSync(join(root, 'blank.pdf'), await blankPdf(1));
  writeFileSync(join(root, 'sig.png'), PNG_BYTES);
  mkdirSync(join(root, 'bob'));
  writeFileSync(join(root, 'bob', 'sig.png'), PNG_BYTES);
  writeFileSync(join(root, 'bob', 'bob.toml'), [
    'source = "../blank.pdf" # the shared blank form',
    'output = "bob-filled.pdf"',
    '',
    '[[image]]',
    'page = 1',
    'rect = [10, 10, 40, 40]',
    "file = '../sig.png'",
    '',
    '[[image]]',
    'page = 1',
    'rect = [50, 10, 80, 40]',
    'file = "sig.png"',
    '',
  ].join('\n'));

  const fill = fillPdf(join(root, 'bob', 'bob.toml'), '--embed');
  expect(fill.status, fill.out).toBe(0);

  const target = mkdtempSync(join(tmpdir(), 'fill-pdf-unpacked-'));
  const unpack = fillPdf('--unpack', join(root, 'bob', 'bob-filled.pdf'), '-C', target);
  expect(unpack.status, unpack.out).toBe(0);
  expect(readdirSync(target).sort()).toEqual(['blank.pdf', 'bob.toml', 'sig-2.png', 'sig.png']);

  const text = readFileSync(join(target, 'bob.toml'), 'utf8');
  expect(text).toContain('# the shared blank form');
  const form = parse(text);
  expect(form.source).toBe('blank.pdf');
  expect(form.image.map((i) => i.file)).toEqual(['sig-2.png', 'sig.png']);

  const dry = fillPdf(join(target, 'bob.toml'), '--dry-run');
  expect(dry.status, dry.out).toBe(0);
});

test('--embed never renames a parent file onto a local one spelled ./name', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fill-pdf-dot-'));
  writeFileSync(join(root, 'blank.pdf'), await blankPdf(1));
  writeFileSync(join(root, 'sig.png'), PNG_BYTES);
  mkdirSync(join(root, 'carol'));
  writeFileSync(join(root, 'carol', 'sig.png'), PNG_BYTES);
  writeFileSync(join(root, 'carol', 'carol.toml'), [
    'source = "../blank.pdf"',
    'output = "carol-filled.pdf"',
    '',
    '[[image]]',
    'page = 1',
    'rect = [10, 10, 40, 40]',
    'file = "./sig.png"',
    '',
    '[[image]]',
    'page = 1',
    'rect = [50, 10, 80, 40]',
    'file = "../sig.png"',
    '',
  ].join('\n'));

  const fill = fillPdf(join(root, 'carol', 'carol.toml'), '--embed');
  expect(fill.status, fill.out).toBe(0);

  const target = mkdtempSync(join(tmpdir(), 'fill-pdf-unpacked-'));
  const unpack = fillPdf('--unpack', join(root, 'carol', 'carol-filled.pdf'), '-C', target);
  expect(unpack.status, unpack.out).toBe(0);
  expect(readdirSync(target).sort()).toEqual(['blank.pdf', 'carol.toml', 'sig-2.png', 'sig.png']);
  const form = parse(readFileSync(join(target, 'carol.toml'), 'utf8'));
  expect(form.image.map((i) => i.file)).toEqual(['./sig.png', 'sig-2.png']);
});

test('--embed keeps a description whose files sit beside it byte for byte', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fill-pdf-local-'));
  writeFileSync(join(root, 'blank.pdf'), await blankPdf(1));
  const description = [
    "source = 'blank.pdf'",
    'output = "filled.pdf"',
    '',
    '[[text]]',
    'page = 1',
    'x = 10',
    'y = 20',
    'text = "file = \\"../x\\""',
    '',
  ].join('\n');
  writeFileSync(join(root, 'form.toml'), description);

  const fill = fillPdf(join(root, 'form.toml'), '--embed');
  expect(fill.status, fill.out).toBe(0);

  const target = mkdtempSync(join(tmpdir(), 'fill-pdf-unpacked-'));
  const unpack = fillPdf('--unpack', join(root, 'filled.pdf'), '-C', target);
  expect(unpack.status, unpack.out).toBe(0);
  expect(readFileSync(join(target, 'form.toml'), 'utf8')).toBe(description);
});
