<!-- workline
sources: [bin/fill-pdf]
checked: 8bdaa80
-->
# The pdf-flatfill command line: what the dry run checks

Part of [the pdf-flatfill command line](README-cli.md).

The dry run checks every value an entry uses, its own or the one it takes from
`[style]` — a number written as text, a colour component outside 0–1, a font
that is neither built in nor given a `fontfile`, a character the font cannot
write — and refuses it with the same one line, exit 1, as the real run. A
built-in font (`helv`, `tiro`, `cour`, `zadb`…) writes only the characters up to
U+00FF: `é`, `ü`, `ß` or `·` are fine, but `ř`, `Ł`, `œ`, `€`, `–`, `’`, `…` or
a `✓` would print as a dot, so the text or mark holding one is refused, naming
it. The way out is a `fontfile` that holds those characters (DejaVu Sans does),
under `[style]` or on the entry. An unknown field or table — a typo such as
`colour` for `color`, or `[[checks]]` for `[[check]]` — is reported by a
`fill-pdf: warning:` line on stderr, naming the known ones, and ignored: the run
goes on, exit status unchanged, in the dry run and the real run alike.

The dry run passes these, and the real run then fails:

- a `fontfile` that is not a font PyMuPDF can read: the real run stops on a
  Python traceback;
- an `output` that cannot be written: it already exists (without `--force`), its
  folder does not exist, or it is a folder or the source PDF itself.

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

Without PyMuPDF, these wait for the real run too:

- whether `source` is a PDF, and one that opens without a password;
- whether each page exists in it;
- whether each image can be read;
- a font name outside the built-in ones (it may name a font the PDF's page
  already holds);
- the characters of a CJK font or a font file.
