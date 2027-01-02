<!-- workline
sources: [bin/fill-pdf, install.sh]
checked: 8bdaa80
weighed: 1a06a4b47cca
-->
# The pdf-flatfill command line

Part of [pdf-flatfill](README.md). Its [CLI section](README.md#the-cli) gives
the install, the Python and package `fill-pdf` needs, and the two commands of a
first run. This page holds where it installs, other ways to get PyMuPDF and the
other options; what the dry run checks is on [its own page](README-cli-usage.md).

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

[What the dry run checks](README-cli-usage.md) says what then waits for the real
run.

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
