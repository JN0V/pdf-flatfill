// bin/fill-pdf refuses a description whose [style] or entry lists have
// the wrong brackets, or are values where tables are expected, with
// one fill-pdf: line, never a Python traceback, nor a line blaming
// fields that are written.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;

// A folder holding a one-page form.pdf and form.toml naming it, followed
// by the lines given (top-level keys first, then tables).
async function writeForm(prefix, lines) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const doc = await PDFDocument.create();
  doc.addPage([595, 842]);
  writeFileSync(join(dir, 'form.pdf'), await doc.save());
  writeFileSync(join(dir, 'form.toml'),
    ['source = "form.pdf"', 'output = "form-filled.pdf"', '', ...lines, ''].join('\n'));
  return dir;
}

function fillPdf(dir, flags = []) {
  return spawnSync('python3', [FILL_PDF, ...flags, join(dir, 'form.toml')], {
    encoding: 'utf8',
    env: { ...process.env },
  });
}

// One fill-pdf: line, exit 1, no Traceback anywhere; the line returned.
// A warning (fill-pdf: warning: ...) is no refusal and is not counted.
function expectRefused(run) {
  const lines = run.stderr.split('\n')
    .filter((line) => line.startsWith('fill-pdf: ') && !line.startsWith('fill-pdf: warning: '));
  expect(lines, `stderr was:\n${run.stderr}\nstdout was:\n${run.stdout}`).toHaveLength(1);
  expect(run.status).toBe(1);
  expect(run.stderr + run.stdout).not.toContain('Traceback');
  return lines[0];
}

const TEXT_ENTRY = ['[[text]]', 'page = 1', 'x = 100', 'y = 100', 'text = "DUPONT"'];

const STYLE_TWO_BRACKETS = ['[[style]]', 'ink = [0, 0, 1]', '', ...TEXT_ENTRY];
const STYLE_VALUE = ['style = 5', '', ...TEXT_ENTRY];
const TEXT_ONE_BRACKET = ['[text]', 'page = 1', 'x = 100', 'y = 100', 'text = "DUPONT"'];
const TEXT_VALUE = ['text = 5'];
const TEXT_LIST_OF_VALUES = ['text = [5]'];

// Style in two brackets.
// Given a description with [[style]] (and a valid [[text]]),
// When I run fill-pdf form.toml --dry-run,
// Then one line names [style] and says it takes one bracket, exit 1.
// Clauses: [[style]] in the description (the setup); one line (one
// fill-pdf: line); names [style] (contains '[style]'); says one bracket
// (mentions a bracket); exit 1 (status); no traceback (no Traceback —
// today's AttributeError exits 1 too, so status alone would not catch it).
// Cheapest wrong change: catching the error with a generic line — caught
// by '[style]' and the bracket being required in it.
test('a [[style]] in two brackets is refused by the dry run with one line naming [style]', async () => {
  const dir = await writeForm('fill-pdf-style-two-', STYLE_TWO_BRACKETS);
  const line = expectRefused(fillPdf(dir, ['--dry-run']));
  expect(line).toContain('[style]');
  expect(line).toMatch(/bracket/i);
});

// Style that is a value.
// Given style = 5 (and a valid [[text]]),
// When I run the dry run,
// Then one line names style, with no traceback, and the exit code is 1.
// Clauses: style = 5 top-level (the setup); one line, exit 1, no
// traceback (expectRefused); names style (contains 'style').
// Cheapest wrong change: ignoring a non-table style (exit 0) — caught by
// the status and the line count.
test('a style given as a value is refused by the dry run with one line naming style', async () => {
  const dir = await writeForm('fill-pdf-style-value-', STYLE_VALUE);
  const line = expectRefused(fillPdf(dir, ['--dry-run']));
  expect(line).toContain('style');
});

// Entry in one bracket.
// Given [text] holding page, x, y and text,
// When I run the dry run,
// Then one line says [[text]] takes two brackets, and no field is called
// missing.
// Clauses: [text] with all four fields (the setup); one line (one
// fill-pdf: line); says [[text]] (contains '[[text]]'); two brackets
// (mentions a bracket); no field called missing (no 'missing' in the
// output) — today's line is "[[text]] #1: missing field(s): x, y, text".
// Cheapest wrong change: none short of naming the brackets — today's line
// already names [[text]], and is caught by 'missing' and 'bracket'.
test('a [text] in one bracket is refused by the dry run saying [[text]] takes two brackets', async () => {
  const dir = await writeForm('fill-pdf-text-one-', TEXT_ONE_BRACKET);
  const run = fillPdf(dir, ['--dry-run']);
  const line = expectRefused(run);
  expect(line).toContain('[[text]]');
  expect(line).toMatch(/bracket/i);
  expect(run.stderr + run.stdout).not.toMatch(/missing/i);
});

// Entry list that is a value.
// Given text = 5 above any table,
// When I run the dry run,
// Then one line names text, with no traceback.
// Clauses: text = 5 top-level (the setup, no table before it); one line,
// no traceback (expectRefused); names text (contains 'text').
// Cheapest wrong change: treating 5 as no entry and saying the
// description describes nothing — that line names [[text]] too, but is
// still one clean line; the Then allows it so long as text is named.
test('a text given as a value is refused by the dry run with one line naming text', async () => {
  const dir = await writeForm('fill-pdf-text-value-', TEXT_VALUE);
  const line = expectRefused(fillPdf(dir, ['--dry-run']));
  expect(line).toContain('text');
});

// Entry list of values.
// Given text = [5],
// When I run the dry run,
// Then one line names text and says each entry is a table, no traceback.
// Clauses: text = [5] (the setup); one line, no traceback (expectRefused);
// names text (contains 'text'); says an entry is a table (mentions
// 'table').
// Cheapest wrong change: a generic "invalid text" line — caught by 'table'.
test('a text given as a list of values is refused by the dry run saying each entry is a table', async () => {
  const dir = await writeForm('fill-pdf-text-values-', TEXT_LIST_OF_VALUES);
  const line = expectRefused(fillPdf(dir, ['--dry-run']));
  expect(line).toContain('text');
  expect(line).toMatch(/table/i);
});

// Real run.
// Given each description above,
// When I run fill-pdf form.toml,
// Then the same line prints and no PDF is written.
// Clauses: each of the five descriptions (the loop); the same line
// (equal to the dry run's line); one line, exit 1, no traceback
// (expectRefused on both); no PDF (form-filled.pdf absent).
// Cheapest wrong change: checking only in the dry run — the real run
// then tracebacks or writes, caught by expectRefused and the PDF check.
test('each wrong bracket or value is refused by the real run with the dry run line, and no PDF is written', async () => {
  for (const lines of [STYLE_TWO_BRACKETS, STYLE_VALUE, TEXT_ONE_BRACKET, TEXT_VALUE, TEXT_LIST_OF_VALUES]) {
    const dir = await writeForm('fill-pdf-brackets-real-', lines);
    const dry = expectRefused(fillPdf(dir, ['--dry-run']));
    const real = expectRefused(fillPdf(dir));
    expect(real, lines.join(' / ')).toBe(dry);
    expect(existsSync(join(dir, 'form-filled.pdf'))).toBe(false);
  }
});

// Valid description (kept as today).
// Given a description the dry run accepts today ([style] in one bracket,
// one [[text]]),
// When I run the dry run,
// Then it still ends "Dry run: nothing was written."
// Clauses: exit 0 (status); the last line printed is that sentence.
// Cheapest wrong change: refusing every [style] table — caught by status.
test('a valid description still ends the dry run with nothing was written', async () => {
  const dir = await writeForm('fill-pdf-brackets-ok-', ['[style]', 'ink = [0, 0, 1]', '', ...TEXT_ENTRY]);
  const run = fillPdf(dir, ['--dry-run']);
  expect(run.status, `stderr was:\n${run.stderr}`).toBe(0);
  expect(run.stdout.trimEnd().endsWith('Dry run: nothing was written.'), run.stdout).toBe(true);
});

// A refused description holding an unknown field too prints its one
// refusal line, and no warning: the warnings come once the shape checks
// have passed.
test('a refused description prints its one refusal line and no unknown-field warning', async () => {
  const dir = await writeForm('fill-pdf-brackets-unknown-', ['title = "Tax form"', '', ...TEXT_ONE_BRACKET]);
  for (const flags of [['--dry-run'], []]) {
    const run = fillPdf(dir, flags);
    const lines = run.stderr.split('\n').filter((line) => line.startsWith('fill-pdf: '));
    expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
    expect(lines[0]).toContain('bracket');
    expect(run.status).toBe(1);
  }
});
