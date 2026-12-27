# 0198. Office files open in the apps

- Status: Accepted
- Date: 2026-11-17
- Amends: 0025 §3 (uploads past images, PDF and video were download only)
- Amended by: 0200 (a Word document opens as a live document, its pictures kept; documents download as `.docx`,
  `.md` and PDF)
- Amended 2026-12-25: files the apps have no view of their own for (below)
- Code: engine `packages/engine/src/office/*` (`readXlsx`, `writeXlsx`, `readCsv`, `readXls`, `readPptx`,
  `writePptx`, `docxToHtml`, `slidesPdf`), routes in `apps/server/src/routes/app/live.ts` (`…/preview`,
  `…/open-as`, export formats), the readers' shared shapes `WorkbookData` and `DeckData` in `@agenteschat/live`

## Context

Spreadsheets, presentations and Word documents are most of what people upload, and the apps only offer to
download them. Since ADR 0196 the apps draw spreadsheets and slides themselves, so they can draw uploaded ones too.

## Decision

**The server reads the file; the apps draw what it read.** An uploaded `xlsx`, `xls`, `ods`, `csv` or `tsv` is read
into `WorkbookData` (sheets, values, formulas, styles, number formats, merges, column widths, frozen panes) and
drawn read-only by the same spreadsheet view as a live file. A `pptx` is read into `DeckData` (slides, text with
its formatting, pictures, shapes, tables, backgrounds, placeholders resolved through their layout and master) and
drawn by the slides view. A `docx` becomes plain, clean HTML (headings, paragraphs, lists, tables, links, pictures
inline) drawn in the isolated frame of ADR 0019, never on the app's own origin. Nothing in a file runs: macros,
external links, embedded objects and fields are left out. The server reads every one of these formats with its
own code, on its own zip reader and XML scanners (`@xmldom/xmldom` for the small parts): the legacy binary `xls`
(Excel 97 to 2003, BIFF8) through its own compound-file reader (`cfb.ts`), with formulas written back from their
tokens (`xls-formula.ts`, the value Excel last calculated where a token isn't known), and `ods` through its own
OpenDocument reader (`ods-read.ts`, OpenFormula written back in A1). No third-party spreadsheet library is involved,
so the build pulls nothing from outside the npm registry. Excel 95 and older files say so and ask for `.xlsx`;
`.doc` and `.ppt` open as their words alone (below).

Reading is bounded: files up to 25 MB, 200,000 cells, 300 slides, 40 MB unpacked, as `file-reader.ts` already
guards against zip bombs. The result is cached per version in the process, since versions never change.

**Open as a live file.** Editar como planilha, Editar como apresentação and Editar como documento make a new live
file from the upload (a Word document becomes a live document, ADR 0200), beside it: same conversation, same
sharing, a note saying where it came from. The upload stays as it was.

**Live files export to Office.** A spreadsheet downloads as `xlsx` (values and formulas, styles, merges, widths,
frozen panes) or `csv`; a presentation as `pptx` (text boxes with their formatting, pictures, shapes, tables,
speaker notes, the theme's fonts and colors) or `pdf`, written on the server, since the desktop app can't print a
page.

## Consequences

- Office files are seen on every device without an Office suite, including the phone, which can't unzip them.
- What Excel or PowerPoint does that we don't (charts, pivot tables, conditional formats, animations, SmartArt) is
  left out of the view, and the download still has it.

## Amendment (2026-12-25): the files with no view of their own

`…/preview` answers for more than Office files. What `READ_FILE_TYPES` (`@agenteschat/tokens/files`) lists comes back
as a document's HTML, drawn in the same isolated frame and on public links too, with no "Edit as":

- `.doc`, `.ppt`, `.odt`, `.odp`, `.odg`, `.rtf`, `.epub`, `.eml` and `.msg`: their words, read by the same bounded
  readers an AI's reading uses (`readForPerson`), and an email's attachments by name;
- `.zip`, `.tar`, `.gz` and the packages that are zips: the list of their files, nothing extracted;
- `.pages`, `.numbers`, `.key`, `.sketch`, `.fig`, `.xd`, `.procreate`, `.kra`, `.ora` and `.3mf`: the picture the file
  carries of itself, checked by its bytes, or the list of what it holds.

Every word is escaped and nothing of the file's own markup is kept. The page has no words of ours, so it is the same in
every language. A text ends in an ellipsis past 2 MB, the most the viewer shows of a text file: a few KB packed hold
tens of megabytes, and the page is written out again for every reader of a public link.

What the browser can do is done there, with nothing sent to the server: text of any name up to 2 MB, notebooks,
calendar and contact files, fonts, and the pictures most browsers don't draw. Of those, HEIC goes through libheif
(`libheif-js`, LGPL-3.0) and TIFF through `utif2` (MIT); a Photoshop file shows its flat picture and a camera's raw file
the JPEG inside it, read by our own code (`apps/web/src/lib/picture-decode.ts`). They are converted in the viewer only: a
list or a conversation keeps the file's row. `utif2` also counts a TIFF's pages where the browser draws TIFFs, and
decodes one of many: an `<img>` draws the first page alone; the pages past what is decoded are counted under the others.
The new types take no comments (ADR 0208): a message that carried one before would lose its thread.

A file may be made to stop whoever opens it: a few dozen bytes that declare billions of values, or a small packed one
that comes to gigabytes. What can't be true is refused before a library sees it: a TIFF's counts against the size of the
file, its strips and tiles against the sides of the page, what one unpacks to against what it should hold, and none of
the directories inside a page. The rest is the worker's (`picture.worker.ts`), one script for all four, loaded when such
a picture is opened, with libheif's WebAssembly apart: it is ended when one picture takes more than 15 seconds (60 for a HEIC), and the
page never waits for it. What the page draws itself is bounded by what a browser lays out in about a second: characters,
lines and marks of colored code and Markdown, a notebook's cells, a contact file's people, and the parts an SVG uses
again and again. Past them a text is plain text, a list says how many are left, and an SVG says it can't be shown.

Left as a download: formats whose readers cost more than they are asked for (7z, RAR, XZ, DWG, 3D models, Parquet,
SQLite) and videos and sounds no browser plays (AVI, WMV, AMR), which would need transcoding.
