# Files and attachments

## Working with a file

Tell Anima what you want to learn or change and identify the file.
With workspace access, the agent can inspect a text file, search a directory
or write a result. When a file needs a different reader, an agent with
command access can use an installed program or write a small script.
A terminal program runs with the host account's operating system access.
Check the requested command, destination and any network access before approving.

For a conversion or edit, a useful request is to save a separate copy and
check it with an independent reader. If the program or permission is missing,
the agent should say what it could verify. A file extension alone cannot
establish that the operation succeeded.

## Downloading earlier files

Use the original download in the conversation or the Files view when
available. Older published files remain subject to access, identity, size
and content checks. Saved receipts and previews do not authorize new work.
If the file has changed, select its current version before asking for changes.

## Documents selected in chat

With **Workspace files** enabled, attach supported UTF-8 text or source files
up to 1 MiB each, including `.html`, `.htm`, `.hpp` and `.sh`. The agent receives a
saved path and can use `read_file` to read the source as document data. Uploading
a file does not run it or grant the agent access. When the agent reads a selected
text attachment, Anima verifies the saved bytes against the original upload.
If you edit the file, attach the new version to share those changes.

On Windows, send a DOCX, PDF or XLSX attachment with a message in your own web chat.
Anima extracts bounded DOCX main-body text, PDF text-layer content or XLSX
stored-cell data for that message. The saved attachment shows the outcome and keeps its original download.
The original message and document bytes are preserved. Each excerpt is linked
to its filename by an attachment ID. When a file has no excerpt, the agent is
told that explicitly. To request extraction, send the document with a new
message. Adding a file to a running task saves it without starting extraction.

The first two supported documents in selected order can be parsed, each up to
2 MiB, counting all three formats together. A failed or oversized supported file
still consumes an attempt. Together their quoted excerpts and locators fit within
16 KiB, and may be reduced further to fit the chat context. At most ten selected
documents retain an outcome; extra originals remain downloadable.

Admission can read each of those two sources before and after extraction: four
reads maximum. Each later model request or compaction separately checks at most
four current/newest sources, with 2 MiB plus a sentinel byte per read. Initial
admission plus the first model request can therefore make eight bounded reads.
Four physical read leases are shared across these paths. Older saved excerpts
can be omitted from a request. Changing or deleting the original prevents reuse
of its old excerpt. Reload reuses the saved result without reparsing it.

DOCX coverage is **main-body text only**: ordinary paragraphs, table paragraphs,
tabs, line breaks and ruby base text. Headers, footers, footnotes, comments,
drawings, text boxes, field results, deleted revisions and layout are excluded.
A paragraph locator identifies the original selected attachment and its position
in word/document.xml; it does not identify a page.

PDF coverage is **text layer only**, with at most 100 pages. Anima examines every
accepted page, even after the retained text fills. The outcome reports total
pages, pages producing nonblank text, and pages whose excerpts were included.
An empty text result does not establish whether a page is scanned or image-only.
The native locator `pdf#page=N` identifies the source page. This outcome describes the text layer.
The separate page-evidence path below supplies rendered pages and local OCR. A known limit can shorten a PDF excerpt at a
UTF-8 boundary. Invalid page `Contents` references or failed supported page-stream
decoding discard the whole PDF excerpt. Page content supports unfiltered streams
or a single FlateDecode filter with strict zlib completion and checksum checking.
Other filters, chains and empty filter arrays are unsupported in this slice.
The library can tolerate malformed unused objects and some resource/font/form
data, so success does not certify that every PDF object is valid or every visual
element produced text.

## Read scanned PDF pages and inspect tables or charts

On Windows, attach a supported PDF in your own chat and ask about its contents.
Within the context budget, Anima inspects up to the first two selected pages.
An image-capable model receives page images and available local OCR text.
A text-only model receives recognized text and a limitation about visual
relationships. Pages share the four-image allowance with uploaded images.
Omitted pages are identified; a partial view is not a full document review.

Click **Preview PDF page** beside an attachment to inspect an original page.
Page links in the answer use the authenticated preview. Project citations also
show their original PDF page after current access and source checks. Changed
or deleted originals and revoked grants can make fresh delivery unavailable.

Rendering uses Windows' built-in PDF APIs and installed OCR languages.
No OCR provider or language package is downloaded. Recognition can contain
errors. Chart labels alone do not establish a chart's visual meaning or an
exact value. A local fixture read 137.42 as 137 42, so verify punctuation and
amounts against the page image. The page image is the evidence for a visual
interpretation.

Sources retain the 2 MiB and 100-page admission bounds. Each operation renders
at most two pages, with a longest edge of 1,600 pixels and a 2 MiB PNG limit per
page. The ten-second deadline, shared physical worker slot, 256 MiB process
limit, and retained read capacity still apply. Rendering reserves its before
and after reads within the four-read model-request bound. Pixels stay out of
public session metadata, logs, and saved conversation turns.

Project knowledge indexes recognized text from up to two pages without
retained text per indexing pass. Results identify OCR language and pipeline.
A page without recognized text can have a page-only citation searchable by
document title, with no invented passage. Other content remains partial.
Derived cache entries never grant source access.

## Read stored workbook cells

XLSX coverage is **stored cells only**, in workbook sheet order with numeric
sheet/row/column locators. Visible, hidden and very-hidden sheets are labeled and
included within the limits. Sheet names are quoted as untrusted source metadata.
Shared/inline strings and scalar values are read; formulas are literal text labeled
not evaluated, and cached values are labeled possibly stale or missing. This
stored-cell reader does not calculate formulas, resolve external relationships,
run macros or open workbook connections. Explicit inspection above has a separate
calculation pass. Raw numbers/date serials do not imply formatted dates, currencies or
visual layout. Charts, pivots, images, comments and merged-cell presentation are
outside this text view. The reader supports transitional OOXML; shared/array
formulas, date-string cell types and additional relationship-bearing features are
unsupported. OOXML `_xNNNN_` escape tokens remain literal stored text.

The XLSX reader caps 512 archive entries, 16 sheets, 8 MiB expanded relevant XML,
2 MiB per XML part, 4,096 shared strings, 2,000 observed cells, 250,000 XML events
and depth 64. Individual cell text is limited to 1,024 UTF-8 bytes and is omitted
whole if too long. Over-limit workbooks can be refused without text; sparse
dimensions never cause iteration over an empty grid. Malformed supported parts,
including late invalid cells, discard the excerpt; ignored drawing/style payloads
are not validated. Usable results are partial; the chat badge shows
counts and limitations without exposing names or cell contents. Context fitting
drops whole cells, preserving observed totals and updating included totals. The
original remains downloadable. This is bounded fixture-tested reading, not complete
workbook fidelity or independently verified answer quality.

“Main body text extracted” means extraction succeeded. “Some main body text
extracted” means a known limit shortened coverage. Other outcomes explain an
unsupported, encrypted, malformed, oversized, empty, unavailable, cancelled or
context-omitted result. Historical attachments without an outcome have no
extraction evidence. An extraction outcome does not verify the assistant's
answer or the completeness of the document.

PDF outcomes show text-layer coverage instead of paragraph counts. Failed or
unavailable extraction has unknown page counts. A context-omitted result can
retain known coverage while including zero pages. Encrypted PDFs, including
ones that the library internally opens with an empty password, release no text.
No password is supplied or requested. Original downloads remain available.

Parsing runs in a fixed, one-shot worker with checked Windows Job memory and
process limits before document bytes are sent, a ten-second parent wall deadline,
bounded pipes and an owned cancellation/retirement path. These are resource and
lifetime limits, not a filesystem/network sandbox or a kernel CPU quota. File
read waits also yield to Stop and the extraction deadline; late work cannot
publish a usable result. A stuck physical worker retains its slot until its
retirement is proved.

Automatic Office page rendering, Office OCR and native document extraction on
other operating systems remain unsupported in this reading path; originals can still
be stored and downloaded. Browser dictation, compatible-model image input and [selected audio transcription](voice.md) are
separate capabilities. Extraction itself makes no model request, enables no
tool permission and writes no Fact or knowledge collection. Compaction can
summarize verified excerpts as untrusted conversation data under its existing
bounds.

The Rust parser narrowly ports useful DOCX behavior from the pinned public
Hermes source, with its MIT notice retained. See the
[M54 DOCX plan](../superpowers/plans/2026-10-16-companion-document-understanding-m54.md)
and [M55 PDF plan](../superpowers/plans/2026-10-16-companion-pdf-understanding-m55.md)
for scope, limits and verification. PDF extraction directly uses pinned Rust
libraries rather than a converter process. See the
[M66 XLSX plan](../superpowers/plans/2026-10-16-companion-xlsx-m66.md) for the stored-cell reader. Public Hermes XLSX informed the behavior; its Python runtime was not imported.
