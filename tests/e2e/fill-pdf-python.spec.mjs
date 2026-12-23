// The Python version bin/fill-pdf needs, as the README tells a person
// before they install it.
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';

const README = new URL('../../README.md', import.meta.url).pathname;

// Said in the README
// Given the README,
// When I read "Dependency: PyMuPDF",
// Then it names the Python version `fill-pdf` needs.
test('the README Dependency part names Python 3.11 or newer', () => {
  const text = readFileSync(README, 'utf8');
  const start = text.indexOf('### Dependency: PyMuPDF');
  expect(start).toBeGreaterThanOrEqual(0);
  const next = text.slice(start + 1).search(/\n#{1,3} /) + start + 1;
  const part = text.slice(start, next === start ? undefined : next);
  expect(part).toMatch(/Python 3\.11 or newer/);
});
