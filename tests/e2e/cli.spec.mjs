// The Python engine (bin/fill-pdf) driven from the command line: a filled
// PDF made with --embed must unpack back into a folder fill-pdf accepts,
// and an unpack must never write outside its target folder.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';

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

// Every .toml under a folder, its subfolders included.
function tomlsUnder(dir) {
  return readdirSync(dir, { recursive: true })
    .map(String)
    .filter((name) => name.endsWith('.toml'))
    .map((name) => join(dir, name));
}

// Source in a parent folder
// Given a description whose source is ../blank.pdf (one blank form shared
//   by several people, each description in its own subfolder),
// When it is filled with --embed and the output unpacked into an empty
//   folder,
// Then fill-pdf --dry-run accepts the unpacked description.
// Clauses:
// - source written as ../blank.pdf, in a parent folder: the setup puts
//   blank.pdf in root/ and the description in root/alice/.
// - filled with --embed: the fill must succeed (asserted, its output shown).
// - unpacked into an EMPTY folder, away from the original files: a fresh
//   folder in another temporary directory, so the dry run cannot lean on
//   the original blank.pdf; and the folder holding the target still holds
//   the target alone after the unpack, so nothing was written beside it
//   (the unpacked files work from the target alone).
// - the dry run accepts it: exit status 0 on the one unpacked .toml; the
//   text sits on page 2, so the source the unpacked description names must
//   be the real two-page form for the dry run to accept its pages.
// Cheapest wrong change: letting unpack write ../blank.pdf beside the
// target folder; the check that the target's parent holds only the
// target fails on it.
test('an --embed output whose source sits in a parent folder unpacks into a folder fill-pdf accepts', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fill-pdf-parent-'));
  writeFileSync(join(root, 'blank.pdf'), await blankPdf(2));
  mkdirSync(join(root, 'alice'));
  writeFileSync(join(root, 'alice', 'form.toml'), [
    'source = "../blank.pdf"',
    'output = "alice-filled.pdf"',
    '',
    '[[text]]',
    'page = 2',
    'x = 100',
    'y = 200',
    'text = "ALICE"',
    '',
  ].join('\n'));

  const fill = fillPdf(join(root, 'alice', 'form.toml'), '--embed');
  expect(fill.status, fill.out).toBe(0);

  const elsewhere = mkdtempSync(join(tmpdir(), 'fill-pdf-unpacked-'));
  const target = join(elsewhere, 'target');
  mkdirSync(target);
  const unpack = fillPdf('--unpack', join(root, 'alice', 'alice-filled.pdf'), '-C', target);

  const [description = join(target, 'form.toml')] = tomlsUnder(target);
  const dry = fillPdf(description, '--dry-run');
  expect(dry.status, `unpack: ${unpack.out}\ndry run: ${dry.out}`).toBe(0);
  expect(readdirSync(elsewhere), `unpack: ${unpack.out}`).toEqual(['target']);
});

// Unsafe names still refused
// Given a PDF whose attachments are named ../evil.toml and ../evil.pdf by
//   another tool (pdf-lib here, not fill-pdf),
// When it is unpacked into a target folder,
// Then nothing is written outside the target folder.
// Clauses:
// - the name holds ..: attachments are added under ../evil.toml, and
//   under ../evil.pdf, so a fix letting .. through for the source PDF
//   alone (by its suffix, or by not being a description) is caught too.
// - nothing outside the target: the folder holding the target has only
//   the target and the PDF's own folder, which still holds the PDF alone,
//   and neither evil.toml nor evil.pdf appears beside the target.
//   Refusing the files or extracting them under safe names inside the
//   target both pass.
// Cheapest wrong change: dropping the .. check in unpack, or for .pdf
// names only, which writes a file beside the target folder and fails the
// first assertions.
test('an attachment named ../evil.toml is never written outside the target folder', async () => {
  const root = mkdtempSync(join(tmpdir(), 'fill-pdf-evil-'));
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  await doc.attach(Buffer.from('source = "x.pdf"\noutput = "y.pdf"\n'), '../evil.toml', {
    mimeType: 'application/toml',
    description: 'a name another tool chose',
  });
  await doc.attach(await blankPdf(1), '../evil.pdf', {
    mimeType: 'application/pdf',
    description: 'a non-description name another tool chose',
  });
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'evil.pdf'), Buffer.from(await doc.save()));
  mkdirSync(join(root, 'target'));

  const unpack = fillPdf('--unpack', join(root, 'src', 'evil.pdf'), '-C', join(root, 'target'));

  expect(existsSync(join(root, 'evil.toml')), unpack.out).toBe(false);
  expect(existsSync(join(root, 'evil.pdf')), unpack.out).toBe(false);
  expect(readdirSync(root).sort(), unpack.out).toEqual(['src', 'target']);
  expect(readdirSync(join(root, 'src')), unpack.out).toEqual(['evil.pdf']);
});
