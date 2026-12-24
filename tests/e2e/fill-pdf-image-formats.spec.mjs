// bin/fill-pdf given images it cannot read, beyond the acceptance tests:
// a drawing (SVG) and an empty .png, as the issue saw them, and an image
// `file` that is no path in the real run too. Each is one line, exit 1.
import { test, expect } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const FILL_PDF = new URL('../../bin/fill-pdf', import.meta.url).pathname;
const ENV = { ...process.env, PYTHONIOENCODING: 'utf-8' };

function setup(file) {
  const dir = mkdtempSync(join(tmpdir(), 'fill-pdf-imgfmt-'));
  const made = spawnSync('python3', ['-c',
    'import sys, pymupdf; d = pymupdf.open(); d.new_page(); d.save(sys.argv[1])',
    join(dir, 'blank.pdf')], { encoding: 'utf8', env: ENV });
  expect(made.status, made.stderr).toBe(0);
  writeFileSync(join(dir, 'signature.svg'),
    '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="5" height="5"/></svg>\n');
  writeFileSync(join(dir, 'empty.png'), '');
  writeFileSync(join(dir, 'image.toml'), [
    'source = "blank.pdf"', 'output = "out.pdf"', '',
    '[[image]]', 'page = 1', 'rect = [10, 10, 60, 60]', `file = ${file}`, '',
  ].join('\n'));
  return dir;
}

function expectRefused(dir, flags, ...words) {
  const run = spawnSync('python3', [FILL_PDF, ...flags, join(dir, 'image.toml')],
    { encoding: 'utf8', env: ENV });
  const lines = run.stderr.split('\n').filter((l) => l.startsWith('fill-pdf: '));
  expect(lines, `stderr was:\n${run.stderr}`).toHaveLength(1);
  for (const word of words) expect(lines[0]).toContain(word);
  expect(run.stderr + run.stdout).not.toContain('Traceback');
  expect(run.status).toBe(1);
}

for (const name of ['signature.svg', 'empty.png']) {
  test(`fill-pdf refuses the unreadable image ${name} in one line, dry and real run`, () => {
    const dir = setup(`"${name}"`);
    for (const flags of [['--dry-run'], []]) {
      expectRefused(dir, flags, '[[image]] #1', name);
    }
    expect(existsSync(join(dir, 'out.pdf'))).toBe(false);
  });
}

test('fill-pdf refuses an image file that is no path in the real run too', () => {
  const dir = setup('3');
  expectRefused(dir, [], '[[image]] #1', "'file'");
  expect(existsSync(join(dir, 'out.pdf'))).toBe(false);
});
