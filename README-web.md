<!-- workline
sources: [web/app.js, web/i18n.js, bin/fill-pdf, .github/workflows/pages.yml, tests/e2e/app.spec.mjs]
checked: 8bdaa80
-->
# The web app

Part of [pdf-flatfill](README.md).

`web/` is a browser front-end over the same TOML format, made for the person who
just wants the form filled: open the PDF, click where an answer goes, type it,
download the filled PDF together with its `.toml` description. Everything runs
client-side — pdf.js renders the page, pdf-lib paints the output — so no byte
ever leaves the browser, which is the point for forms full of personal data.

Entries stay editable after the fact: double-click one on the page or in the side
panel to change its content, note, size or font; drag it to move
it; resize an image by its corner handle; copy and paste a selected entry with
Ctrl+C / Ctrl+V — a signature pasted at two spots stays one file. Check marks come in several styles —
a plain X, real ✓ ✗ ● glyphs (ZapfDingbats, one of the standard PDF fonts), or
any character. A fourth tool covers rather than adds: click a value the form
arrived prefilled with, and it disappears under the colour of its own
background — the README says
[how covering works](README.md#covering-what-the-form-got-wrong), including what
it does not do. Dropping the PDF together with its description puts everything
back in place for another pass — and a description can also arrive late: the
“Load a .toml” button (or a drop onto the editor) brings a `.toml`, an image
or a font into the open session, asking before it replaces existing entries,
and refusing — with the CLI's shape checks — a file that parses but does not
describe anything usable.

Nothing you enter is kept between visits — not even in the browser's storage
(which only remembers the interface language), since the answers are personal
data. So leaving the page (a reload, a closed tab, “back”)
with entries changed since the last download of the `.toml` or the filled PDF
gets the browser's own “Leave site?” question first.

By default the generated PDF also
[carries its own description](README.md#one-file-that-carries-everything): the TOML,
the blank source and every image and font travel inside it as PDF
attachments, so dropping the filled PDF back on the app — alone — restores
the whole session, editing on the embedded blank source. Dropped on the open
editor over entries not yet downloaded, it asks first, as a late `.toml` does
(and so does a PDF dropped with its `.toml`); Cancel leaves the form as it was. A checkbox in the
download dialog turns this off — the PDF regenerates on the spot, its real
size shown next to it — because it cuts both ways: the file is roughly twice
as heavy, and whoever receives the filled form also receives the
description, notes included.

Fonts go beyond the built-in ones — a signature wants a handwriting face. The
font menu adds a Google Font by name (its whole file, every script it covers —
Latin and its accents, Cyrillic, Greek, Japanese… — fetched from the
google/fonts repository and kept as WOFF, nothing to install; a variable
family is pinned to its regular weight, the one the editor shows; Fontsource's
Latin part when the repository has no such family, and the app then says only
Latin letters came), a font file you provide
(TTF, OTF, WOFF), or, on Chromium, any font installed on your system (Local
Font Access, with your permission). Whatever the source, the font is
**embedded** in the generated PDF, so the output is identical on machines that
don't have it; the font file is offered next to the filled PDF and the
`.toml`, travels with them, and is asked for again — like a missing image —
when a description that uses it is reopened without it. A text holding a
letter the added font has no glyph for is refused like one in a built-in font,
below.

The built-in fonts (Helvetica, Times, Courier) write Western European letters
only. A text holding another one — Ł, ř, Cyrillic, Chinese… — is refused when
it is placed or saved, and again before generation for what a `.toml` brought
in: an alert names the letter and the font, and the text waits for a font that
holds it, added from the font menu.

The interface speaks the fifteen most spoken languages in the world — English,
Chinese, Hindi, Spanish, French, Arabic (right-to-left), Bengali, Portuguese,
Russian, Urdu (right-to-left), Indonesian, German, Japanese, Turkish,
Vietnamese — plus Italian. Detected from the browser, switchable in the app.
Only the interface: the TOML format stays language-neutral.

The TOML stays the storage format — this matters. A description remains
diffable, reviewable and editable by hand, the CLI keeps working headless and in
scripts, and the web app is only an authoring front-end over the same file.
Anything that made it the sole way in would trade those properties away for
nothing. The coordinate conventions (points, top-left origin, baseline `y`,
1-indexed pages) are identical in both by construction.

It is plain static files with pinned CDN dependencies, no build step. Serve it
any way you like:

```bash
python3 -m http.server -d web       # http://localhost:8000
```

or through GitHub Pages: the provided workflow deploys `web/` when you start it (Actions → Deploy web
app to GitHub Pages → Run workflow), once Pages is enabled in the repository settings (Settings → Pages → Source:
GitHub Actions). It then serves at <https://jn0v.github.io/pdf-flatfill/>.

## Tests

`tests/e2e/` covers the whole journey in a real browser (Playwright): load,
place, edit, move, resize, delete, navigate, zoom, export, generate, resume,
cover a prefilled value on a tinted background — including a byte-for-byte
export → reload → export round trip, the self-contained cycle (generate with
the description inside, restore everything from that one file), and one test
per language checking that every screen still fits. The suite also feeds its
exported TOML back to `fill-pdf --dry-run`, so the two front-ends cannot drift
apart silently. CI runs all of it on every pull request and on every push to
`main`.

To run it locally, `python3` must be 3.11 or newer and have PyMuPDF under its
current name, the module `pymupdf`: the tests start `fill-pdf` with it.

- **Debian 13, Ubuntu 26.04 and later**: install the
  [package](README.md#dependency-pymupdf).
- **Elsewhere, Debian 12 and Ubuntu 24.04 included** (their package only has the
  old name, `fitz`): activate a [virtualenv](README-cli.md#dependency-pymupdf).

Then:

```bash
cd tests/e2e && npm install && npx playwright install chromium && npm test
```
