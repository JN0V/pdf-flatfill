<!-- workline
sources: [bin/fill-pdf, install.sh]
checked: 8bdaa80
-->
# The pdf-flatfill command line

Part of [pdf-flatfill](README.md). Its [CLI section](README.md#the-cli) gives
the install, the Python and package `fill-pdf` needs, and the two commands of a
first run; this page holds the rest.

## Installation

The real files stay in the clone; installing only drops a symlink into `~/bin`,
so a `git pull` updates the installation. Set `BIN_DIR` to install elsewhere:

```bash
BIN_DIR=~/.local/bin ./install.sh
```

`install.sh` warns you if the target directory is not on your `PATH`. It creates
nothing else — pdf-flatfill owns no directory under `$HOME`.

## Dependency: PyMuPDF

The Python version and the Debian and Ubuntu package are in the
[README](README.md#dependency-pymupdf).

Elsewhere than on Debian and Ubuntu, or if you prefer not to touch the system
Python, use a virtualenv — but note that `fill-pdf` then has to be run by *that*
venv's interpreter, which a symlink in `~/bin` will not do. You would have to
adjust the shebang.

```bash
python3 -m venv ~/.venvs/pdf-flatfill
~/.venvs/pdf-flatfill/bin/pip install pymupdf
```

Two routes that look obvious and do not work, worth knowing before you burn time
on them:

- `pip install --user pymupdf` hits `externally-managed-environment` (PEP 668).
  Since Debian 12 and Ubuntu 24.04, installing Python packages into the system
  environment is refused.
- `pipx install pymupdf` "succeeds" while solving nothing: pipx installs
  **applications** into isolated environments, not libraries. The import would
  stay invisible from `fill-pdf`.

> On Debian and Ubuntu, `python3 -m venv` also produces an environment **without
> `pip`** until `python3-venv` (or `python3-full`) is installed.

Since PyMuPDF 1.24 the module is named `pymupdf`; `fitz` is only a deprecated
alias. `fill-pdf` tries both names, in that order.

`install.sh` reports a missing dependency without failing, and `--dry-run` works
regardless. That is deliberate: you must be able to proof-read a description on a
machine where PyMuPDF is not installed.

The dry run checks every value the real run would trip on — a number written as
text, a colour component outside 0–1, a font that is neither built in nor given
a `fontfile`, a character the font cannot write — and refuses it with the same
one line, exit 1, as the real run. A built-in font (`helv`, `tiro`, `cour`,
`zadb`…) writes only the characters up to U+00FF: `é`, `ü`, `ß` or `·` are
fine, but `ř`, `Ł`, `œ`, `€`, `–`, `’`, `…` or a `✓` would print as a dot, so
the text or mark holding one is refused, naming it. The way out is a `fontfile`
that holds those characters (DejaVu Sans does), under `[style]` or on the
entry.

A built-in CJK font (`china-s`, `china-t`, `korea`…) writes only the letters of
its own language's character set: `ç`, `ß` or `ř` in `china-s`, `ë` or `ü` in
`korea`, would be left out as a gap or a box, so they are refused too (`japan`
holds the Western accents). A character the set holds is written, however long
the text, even where a reader copies it back as a look-alike (`〜` in `japan`,
`…` in `china-s`). A character beyond U+FFFF (`𠮷`, `𠮟`) is refused in every
built-in CJK font, on every PyMuPDF: it would garble the rest of the text too.

A font file is refused a character it has no glyph for (`中` in DejaVu Sans).

A PyMuPDF older than 1.23.9 cannot check the other characters of a CJK font:
`fill-pdf` then writes the text with a `fill-pdf: warning:` line naming the
characters past ASCII it could not check, so look at the PDF.

The dry run, and the real run alike, also warn about an entry that lands
outside the page — a position in millimetres, or taken from a page of another
size — with a line such as `fill-pdf: warning: [[text]] #1: y = 900 is outside
page 1 (595 x 842 pt)`. It is a warning, not a refusal: the exit code stays 0
and the real run still writes the PDF. For a text or a check mark the (x, y)
point decides, even if the text then runs past the edge; an image or a mask is
warned about only when its `rect` lies wholly outside, since covering up to the
edge is a normal use. The page's size is read unrotated, as positions are
given. It needs PyMuPDF to read the page's size: without it, no such warning.

Without PyMuPDF only these things wait for the real run: whether each page
exists in the PDF, a font name outside the built-in ones (it may name a font
the PDF's page already holds), and the characters of a CJK font or a font file.

## Usage

Copy the template next to the PDF you want to fill, edit it, then:

```bash
fill-pdf my-form.toml --dry-run      # check without writing
fill-pdf my-form.toml                # write
fill-pdf my-form.toml --force        # overwrite an existing output
fill-pdf my-form.toml --embed        # the output carries description + assets
                                     # (and roughly doubles in size)
fill-pdf --unpack filled.pdf         # recreate the folder from such a PDF
```

`--embed` and `--unpack` are the two halves of the
[self-contained PDF](README.md#one-file-that-carries-everything): the first
attaches the description, the blank source and every referenced image and font inside
the output; the second, pointed at such a PDF (made here or by the web app),
extracts them next to it (or into `-C`), giving back a folder that `fill-pdf`
and the web app accept as-is. A file the description reaches outside its own
folder (`source = "../blank.pdf"`, one blank form shared by several
descriptions) is attached under its own file name, and the attached
description names it so — `--unpack` never writes outside its target, and
refuses a PDF whose attachment names would.
