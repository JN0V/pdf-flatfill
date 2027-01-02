// The README's paragraph on editing placed entries in the web app: it must
// name the gesture the app takes. In the app, one click on an entry selects
// it and a double click opens it, both on the page and in the side panel
// (the click / dblclick listeners in web/app.js, helpSelect in web/i18n.js).
import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const README = fileURLToPath(new URL('../../README-web.md', import.meta.url));

// The paragraph "Entries stay editable after the fact", whitespace folded.
function editingParagraph() {
  const paragraphs = readFileSync(README, 'utf8').split(/\n\s*\n/);
  const found = paragraphs.find((p) => p.includes('Entries stay editable after the fact'));
  expect(found, 'README paragraph "Entries stay editable after the fact"').toBeDefined();
  return found.replace(/\s+/g, ' ').trim();
}

// Given the README's section on the web app
// When I follow it to change an entry I placed on the page
// Then it tells me to double-click the entry, on the page or in the side panel
//
// Clauses and their checks:
// - the clause on changing an entry (from the start of the paragraph up to
//   "drag it to move it") is read, not the whole file;
// - on the page, the gesture is a double click: a double-click word stands
//   before "on the page" in the same clause, no ";" or ")" between them.
//   Today's "click one on the page (or double-click it ...)" fails, and so
//   does "select one on the page (or double-click it in the side panel)";
// - in the side panel, the gesture is a double click: a double-click word
//   stands before "side panel" in the same clause, no ";" or ")" between.
// A sentence that also says what one click does ("one click selects an
// entry; double-click it, on the page or in the side panel, to change ...")
// passes: a plain "click" is not refused.
// Cheapest wrong change: keep "click one on the page" and add a double
// click for the side panel alone: the page check refuses it.
test('the README says the gesture the app takes', () => {
  const paragraph = editingParagraph();
  const end = paragraph.indexOf('drag it to move it');
  const gesture = end >= 0 ? paragraph.slice(0, end) : paragraph;
  expect(gesture, 'a double click on the page').toMatch(/double[- ]?click[^;)]*on the page/i);
  expect(gesture, 'a double click in the side panel').toMatch(/double[- ]?click[^;)]*side panel/i);
});

// Given the same paragraph
// When I read how to move, resize, copy and paste an entry
// Then it says what it says today
//
// Clauses and their checks: drag to move, the corner handle to resize an
// image, Ctrl+C / Ctrl+V to copy and paste, and the signature pasted twice
// staying one file: all in the one sentence, worded as today.
// Kept as today: green on the base, and must stay green.
test('the README keeps how to move, resize, copy and paste an entry', () => {
  expect(editingParagraph()).toContain(
    'drag it to move it; resize an image by its corner handle; copy and paste a selected entry with Ctrl+C / Ctrl+V — a signature pasted at two spots stays one file.',
  );
});
