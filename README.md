<!-- workline
sources: [bin/fill-pdf, web/app.js, web/i18n.js, example.toml, install.sh, .github/workflows/pages.yml, tests/e2e/app.spec.mjs]
checked: 8bdaa80
judged: 392f5fb
judged-in-parts: 4513752
-->
<img src="web/favicon.svg" width="64" alt="" align="left">

# pdf-flatfill

Fill in **non-interactive** PDF forms: lay text, check marks and images onto the
page at coordinates described in a TOML file — and cover, where the form
arrives prefilled with the wrong answer. Two front-ends share that format:
a [web app](README-web.md) that runs entirely in the browser — open, click,
download — and a [CLI](#the-cli) for the terminal and scripts.

## The problem

Plenty of administrative forms are distributed as PDFs that carry a "please fill
in electronically" notice and contain no form fields whatsoever:

```
$ pdfinfo some-form.pdf | grep Form
Form:            none
```

There is nothing to "fill" in the PDF sense of the word: the only way through is
to **paint** the text over the page, in the right place. That is what this tool
does.

It is deliberately not a PDF form filler. If your PDF has real AcroForm fields,
use `pdftk`, `pypdf` or any other proper form library — they will do a better job
than painting coordinates by hand.

## The web app

Open it at <https://jn0v.github.io/pdf-flatfill/>. It runs entirely in the
browser: open the PDF, click where an answer goes, download the filled PDF.
Using it, serving it and testing it are on [the web app page](README-web.md).

## The CLI

`fill-pdf` fills a PDF from its description. Install it from a clone, copy the
template (`example.toml`) next to the PDF you want to fill, edit it, then run it:

```bash
git clone https://github.com/JN0V/pdf-flatfill.git
cd pdf-flatfill
./install.sh
fill-pdf my-form.toml --dry-run      # check without writing
fill-pdf my-form.toml                # write
```

### Dependency: PyMuPDF

`fill-pdf` needs **Python 3.11 or newer**: it reads descriptions with the
standard `tomllib` module, which Python 3.10 (Ubuntu 22.04's) lacks. Started by
an older Python, it says so in one line and exits 1.

On Debian and Ubuntu it is packaged, which is the friction-free route:

```bash
sudo apt install python3-pymupdf
```

On Debian 12 and Ubuntu 24.04 the package is named `python3-fitz`; `fill-pdf`
works with it too.

Where it installs, other ways to get PyMuPDF and the other options (`--force`,
`--embed`, `--unpack`) are on [the CLI page](README-cli.md). What the dry run
checks is on [its own page](README-cli-usage.md).

## Where descriptions live: next to their PDF

A description's `source`, `output` and image paths are **relative to the
description file itself**, not to the directory you happen to be standing in.
So a folder like this works from anywhere:

```
tax-return-2026/
├── blank-form.pdf
├── signature.png
└── return.toml          <- source = "blank-form.pdf"
```

```bash
fill-pdf ~/papers/tax-return-2026/return.toml     # no other argument needed
```

This is the one design decision worth arguing for. The description and its PDF
are meaningless apart: the description names a source file and addresses
coordinates on its pages, down to the millimetre. Keeping them in one folder
means the folder is reproducible on its own, it survives being moved or backed
up as a unit, and the same command means the same thing no matter where it is
typed. A central store of descriptions, by contrast, is a set of pointers that
break silently the day you rename a folder.

It also keeps the personal data where it belongs. A description carries a name,
a date and place of birth, a national ID number, an address, a phone number.
**Never commit one to a repository** — git engraves all of that into a history
that stays recoverable long after deletion. That is why this repository holds
only the engine and an empty template (`example.toml`), and why its `.gitignore`
refuses `*.toml` and `*.pdf` outright.

`-C` overrides the frame of reference for the rare case where the description
cannot sit with its PDF:

```bash
fill-pdf ~/descriptions/return.toml -C ~/papers/tax-return-2026
```

## Description format

```toml
source = "blank-form.pdf"          # relative to this file's directory
output = "filled-form.pdf"

[style]
ink  = [0.05, 0.15, 0.7]   # RGB from 0 to 1 — ink blue
font = "helv"              # defaults, all three overridable entry by entry
size = 10                  # (font takes PyMuPDF base-14 names: helv, tiro, cour, tibo…)
# font = "Homemade Apple"  # any font, from a file living next to this
# fontfile = "homemade-apple.woff"  # description — TTF, OTF or WOFF

[[text]]
page = 1
x = 75
y = 230
size = 11
text = "DOE"
note = "Last name"         # ignored by the tool, there to re-read yourself
# ink = [0.8, 0, 0]                 # this one entry in red
# font = "Homemade Apple"           # a signature wants a handwriting font;
# fontfile = "homemade-apple.woff"  # fontfile works per entry too

[[check]]
page = 1
x = 96
y = 332
note = "Ms. checkbox"
# mark = "X"               # another mark if needed
# mark = "3"               # with font = "zadb" (ZapfDingbats): a real check
# font = "zadb"            # glyph — "3" ✓, "7" ✗, "l" a filled dot

[[image]]
page = 4
rect = [395, 395, 525, 435]
file = "signature.png"
# z = 9                    # stacking override: higher paints later (on top)

[[mask]]
page = 1
rect = [75, 218, 240, 236]
color = [1, 1, 1]          # the background it impersonates; white by default
note = "Wrong last name, prefilled"
```

Entries paint in layers: masks at the very bottom, then images, then check
marks, then text — so a signature scan with an opaque white background cannot
eat the name written next to it, and a mask cannot eat what it was drawn to
make room for. Within a layer, file order is paint order. The optional `z`
overrides all of it when a description needs an unusual stacking; the web app
writes it for you when you reorder the side panel by drag and drop.

A phone photo — a JPEG whose EXIF Orientation tag says how to turn its pixels
— is laid upright, as every viewer shows it: `fill-pdf`, like the web app,
turns it and saves it again as a JPEG of quality 92 without the tag.

### Covering what the form got wrong

Forms do not always arrive blank. A `[[mask]]` is an opaque rectangle painted
under everything else, to cover a value that came prefilled and wrong; the
right one goes on top as an ordinary `[[text]]`.

The whole difficulty is `color`, because **the background is rarely white**:
forms come on tinted paper, in shaded cells, over ruled tables. The web app
settles it without asking — it reads the pixels the page is already rendered
into and takes the dominant colour under the rectangle, which is the
background by construction, since what is being covered is a minority of the
pixels covering it. The resolved value is written into the description, so the
CLI has nothing to sample: it applies. Where the guess is off — a gradient, a
texture, a colour space the screen renders a shade beside — the eyedropper in
the entry's editor takes the colour from wherever you point.

In the app the gesture is one click: click a wrong value and it goes under the
colour of its background, snapped to the text pdf.js reports there — including
when the PDF drew that value in pieces, since runs that sit closer together
than half an em are taken as one. Drag instead to draw the area by hand: that is
what a scan, a stamp, or a value set at an angle needs — rotated runs are
deliberately not snapped to, because the box around them would be a lie.

**A mask covers, it does not delete.** The text underneath stays in the PDF and
`pdftotext` still finds it. That is harmless for a wrong date and it is not
harmless for someone's ID number, so the app says so next to the download. The
tool corrects a wrong value; it does not redact a secret one. Neither engine
pretends otherwise: pdf-lib cannot rewrite a content stream at all, and making
the CLI truly redact would mean the same description producing two different
files depending on which front-end read it.

### Two pitfalls of the coordinate system

- **`page` is 1-indexed**, unlike the PyMuPDF API where `doc[2]` is the third
  page. You write a description while looking at the PDF in a viewer, and a
  viewer numbers from 1; making the two agree avoids the off-by-one you only
  notice once it is printed. The conversion happens in `get_page()`, in one
  place.
- **`y` is the text baseline**, not its top, and the origin is the **top** left
  corner. A `y` that is too small therefore makes the text bite into the label
  above it. On a page stored turned (`/Rotate`) or cropped (a CropBox
  inside its MediaBox, or one going past it), coordinates are counted **on
  the page as a viewer shows it**: from the top left corner of the visible
  area (the part of the CropBox inside the MediaBox), after the turn, and
  what is placed there reads upright.

Finding coordinates by hand is a matter of successive approximation: put down a
value, `--dry-run` to check the shape, then generate and look. The `note = "..."`
fields exist for exactly that — finding your way on the third pass. The web app
removes that chore: you click on the page, it writes the numbers.

## One file that carries everything

The filled PDF can **carry its own description**: the TOML, the blank source
PDF and every image and font ride along inside it as PDF embedded files
(attachments — the mechanism both PyMuPDF and pdf-lib support, and that
`pdfdetach -list` sees; XMP metadata is not made for arbitrary payloads).
Re-editing then needs only that one file: drop it on the web app alone, or
`fill-pdf --unpack` it, and everything is back in place — no second file to
keep track of, no description lost because it was never saved next to its PDF.

Two decisions shape the feature:

- **The blank source is embedded alongside the TOML.** The output is
  flattened; repainting over it would double every mark. Both front-ends
  therefore restore onto the embedded source, never onto the filled page. The
  file size roughly doubles, and in exchange the file is fully self-contained.
- **The description travels with the PDF — as an explicit choice.** Whoever
  receives the filled form also receives the TOML: mostly the same data that
  is painted on the page, but including notes and structure, plus the blank
  source. Images add less than it seems: a painted image is extractable from
  any flattened PDF at full resolution anyway (`pdfimages` does it) — what
  the attachment adds is the original file verbatim, metadata included. The
  web app says so next to a checkbox in the download dialog (on by default,
  toggling regenerates the file with its size in view); the CLI only embeds
  when asked with `--embed`.

This complements the TOML-next-to-the-PDF convention, it does not replace it:
the standalone file remains the diffable, hand-editable reference.

## Built on

pdf-flatfill is a thin layer over tools that do the heavy lifting; they deserve
the credit:

- [PyMuPDF](https://pymupdf.readthedocs.io/) (AGPL-3.0, commercial licences
  from Artifex) — the CLI's engine: rendering-grade PDF manipulation from
  Python. Not shipped here; you install it yourself.
- [pdf.js](https://mozilla.github.io/pdf.js/) (Apache-2.0, Mozilla) — renders
  the pages in the web app.
- [pdf-lib](https://pdf-lib.js.org/) (MIT) — paints the filled PDF in the
  browser.
- [smol-toml](https://github.com/squirrelchat/smol-toml) (BSD-3-Clause) —
  parses descriptions in the web app.
- [Playwright](https://playwright.dev/) (Apache-2.0, Microsoft) — drives the
  end-to-end tests.
- [Instrument Sans](https://fonts.google.com/specimen/Instrument+Sans) and
  [JetBrains Mono](https://www.jetbrains.com/lp/mono/) (both SIL OFL 1.1) —
  the interface typefaces.

The web app loads its dependencies from [jsDelivr](https://www.jsdelivr.com/),
pinned to exact versions.

## License

MIT
