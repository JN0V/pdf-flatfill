// bin/fill-pdf given a file it cannot use: a source PDF locked by a
// password, an image it cannot read, an image `file` that is no path.
// Each must end in one line naming what is wrong, never a traceback.
// The PDFs are made with PyMuPDF, which can write one with a password.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;
const UTF8 = { PYTHONIOENCODING: 'utf-8' };

// A one-page PDF written by PyMuPDF at `path`; with `userPw` it needs
// that password to open, with `restrict` it opens with none but
// forbids editing (an owner password and print-only permissions).
// Returns "True" when the PDF written needs a password to open, else
// "False" (needs_pass is an integer in PyMuPDF: printed as a bool).
function makePdf(path, { userPw = null, restrict = false } = {}) {
  const script = [
    'import sys, pymupdf',
    'doc = pymupdf.open()',
    'doc.new_page(width=595, height=842)',
    'mode, user = sys.argv[2], sys.argv[3]',
    'if mode == "plain":',
    '    doc.save(sys.argv[1])',
    'else:',
    '    doc.save(sys.argv[1], encryption=pymupdf.PDF_ENCRYPT_AES_256,',
    '             owner_pw="owner-secret", user_pw=user,',
    '             permissions=pymupdf.PDF_PERM_PRINT | pymupdf.PDF_PERM_ACCESSIBILITY)',
    'check = pymupdf.open(sys.argv[1])',
    'print(bool(check.needs_pass))',
  ].join('\n');
  const mode = userPw !== null || restrict ? 'encrypted' : 'plain';
  const run = spawnSync('python3', ['-c', script, path, mode, userPw ?? ''],
    { encoding: 'utf8', env: { ...process.env, ...UTF8 } });
  expect(run.status, run.stderr).toBe(0);
  return run.stdout.trim();
}

function writeForm(dir, source, entries) {
  writeFileSync(join(dir, 'form.toml'), [
    `source = "${source}"`, 'output = "form-filled.pdf"', '', ...entries, '',
  ].join('\n'), 'utf8');
}

function fillPdf(dir, flags = []) {
  return spawnSync('python3', [FILL_PDF, ...flags, join(dir, 'form.toml')], {
    encoding: 'utf8',
    env: { ...process.env, ...UTF8 },
  });
}

// One `fill-pdf: ` line on stderr holding each of `words`, exit status
// 1, and no traceback anywhere in the output.
function expectRefused(run, ...words) {
  const lines = run.stderr.split('\n').filter((line) => line.startsWith('fill-pdf: '));
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  for (const word of words) expect(lines[0]).toContain(word);
  expect(run.stderr + run.stdout).not.toContain('Traceback');
  expect(run.status).toBe(1);
  return lines[0];
}

const TEXT = ['[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DUPONT"'];

// Locked PDF
// Given a source PDF that needs a password to open,
// When I run fill-pdf with and without --dry-run,
// Then one line names that PDF and says it needs a password, with no
// traceback, and the exit status is 1.
// Clauses:
// - the PDF needs a password: setup made with a user password, and
//   PyMuPDF's needs_pass checked true;
// - one line: exactly one `fill-pdf: ` line, in each run;
// - names that PDF: the line holds its file name `locked-form.pdf`;
// - says it needs a password: the line matches /password/i;
// - no traceback: no `Traceback` in stdout nor stderr;
// - exit status 1: in the dry run and the real run;
// - the real run writes nothing.
// Cheapest wrong change: a line naming the PDF as unreadable with no
// word of a password, refused by the /password/i check.
test('a source PDF locked by a password is refused in one line naming it, in the dry and the real run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-locked-'));
  expect(makePdf(join(dir, 'locked-form.pdf'), { userPw: 'user-secret' })).toBe('True');
  writeForm(dir, 'locked-form.pdf', TEXT);
  for (const flags of [['--dry-run'], []]) {
    const line = expectRefused(fillPdf(dir, flags), 'locked-form.pdf');
    expect(line).toMatch(/password/i);
  }
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(false);
});

// Unreadable image
// Given an image file the tool cannot read,
// When I run fill-pdf with and without --dry-run,
// Then one line names the entry and the file, with no traceback, and
// the exit status is 1.
// Clauses:
// - the image cannot be read: a file named .png holding plain text,
//   which exists (so the "file not found" check does not take it);
// - one line: exactly one `fill-pdf: ` line, in each run;
// - names the entry: `[[image]] #1`;
// - names the file: `unreadable-signature.png`;
// - no traceback, exit status 1, in the dry run (exits 0 today) and
//   the real run (traceback today); the real run writes nothing.
// Cheapest wrong change: catching the error at paint time only, which
// leaves the dry run at status 0, refused by the dry-run pass.
test('an image the tool cannot read is refused in one line naming the entry and the file, in the dry and the real run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-badimage-'));
  expect(makePdf(join(dir, 'form.pdf'))).toBe('False');
  writeFileSync(join(dir, 'unreadable-signature.png'), 'this is not an image, only text\n');
  writeForm(dir, 'form.pdf', [
    '[[image]]', 'page = 1', 'rect = [100, 100, 200, 150]', 'file = "unreadable-signature.png"',
  ]);
  for (const flags of [['--dry-run'], []]) {
    expectRefused(fillPdf(dir, flags), '[[image]] #1', 'unreadable-signature.png');
  }
  expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(false);
});

// Image that is no path
// Given `file = 3` on an image,
// When I run fill-pdf --dry-run,
// Then one line names the entry and `file`, with no traceback, and the
// exit status is 1.
// Clauses:
// - file = 3: the image entry's file is the integer 3;
// - one line: exactly one `fill-pdf: ` line;
// - names the entry: `[[image]] #1`;
// - names `file`: the key quoted as the tool quotes every key it
//   refuses, `'file'` (as `'fontfile' must be a path`);
// - no traceback (a TypeError today), exit status 1.
// Cheapest wrong change: a generic catch-all line without the entry,
// refused by the `[[image]] #1` check.
test('an image file that is no path is refused in one line naming the entry and file, in the dry run', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-imagenopath-'));
  expect(makePdf(join(dir, 'form.pdf'))).toBe('False');
  writeForm(dir, 'form.pdf', [
    '[[image]]', 'page = 1', 'rect = [100, 100, 200, 150]', 'file = 3',
  ]);
  expectRefused(fillPdf(dir, ['--dry-run']), '[[image]] #1', "'file'");
});

// Restricted but open
// Given a source PDF that opens without a password but restricts
// editing,
// When I run fill-pdf,
// Then the filled PDF is written, as today.
// Clauses:
// - opens without a password: PyMuPDF's needs_pass checked false on
//   a PDF saved with an owner password and an empty user password;
// - restricts editing: its permissions are print and accessibility
//   only;
// - written: exit status 0, the output exists, and its page 1 holds
//   the text the description writes.
// Cheapest wrong change: refusing every encrypted PDF, refused by the
// status and the output checks.
test('a source PDF that opens without a password but restricts editing is still filled', () => {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-restricted-'));
  expect(makePdf(join(dir, 'restricted-form.pdf'), { restrict: true })).toBe('False');
  writeForm(dir, 'restricted-form.pdf', TEXT);
  const run = fillPdf(dir);
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  const output = join(dir, 'form-filled.pdf');
  expect(existsSync(output)).toBe(true);
  const read = spawnSync('python3', ['-c',
    'import sys, pymupdf; sys.stdout.write(pymupdf.open(sys.argv[1])[0].get_text())',
    output], { encoding: 'utf8', env: { ...process.env, ...UTF8 } });
  expect(read.status, read.stderr).toBe(0);
  expect(read.stdout).toContain('DUPONT');
});
