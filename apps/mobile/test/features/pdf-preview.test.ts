import { describe, expect, test } from "bun:test";
import type { ArtifactDetail } from "@agenteschat/client";
import { supportsDocumentTalk } from "../../src/features/files/document-preview";
import {
  fileInfo,
  isLocalPdf,
  localPdfPath,
  PDF_PREVIEW_MAX_BYTES,
  pdfPreviewable,
  viewerToolbar,
} from "../../src/features/files/logic";
import { completePdf, PDF_GAP, pageTarget, pdfLayout, readablePages, readingPage } from "../../src/features/files/pdf";

type Input = Pick<ArtifactDetail, "kind" | "title" | "content">;
const upload = (name: string, contentType: string, size: number): Input => ({
  kind: "file",
  title: name,
  content: { kind: "file", name, contentType, size, sha256: "x" },
});

describe("a PDF's first page on its cards", () => {
  test("a PDF up to the cap draws its first page; a heavier one, another file, an unknown size keep their tile", () => {
    expect(pdfPreviewable(upload("report.pdf", "application/pdf", 2 * 1024 * 1024))).toBe(true);
    // Stored as plain bytes, it goes by its name.
    expect(pdfPreviewable(upload("report.pdf", "application/octet-stream", 1000))).toBe(true);
    expect(pdfPreviewable(upload("big.pdf", "application/pdf", PDF_PREVIEW_MAX_BYTES + 1))).toBe(false);
    expect(pdfPreviewable(upload("report.pdf", "application/pdf", PDF_PREVIEW_MAX_BYTES))).toBe(true);
    expect(pdfPreviewable(upload("empty.pdf", "application/pdf", 0))).toBe(false);
    expect(pdfPreviewable(upload("notes.txt", "text/plain", 1000))).toBe(false);
    expect(pdfPreviewable(undefined)).toBe(false);
  });

  test("a file picked on the phone is read from its own path, its escaped name as the renderer needs it", () => {
    expect(isLocalPdf({ type: "application/pdf", name: "x" })).toBe(true);
    expect(isLocalPdf({ type: "", name: "Contract.PDF" })).toBe(true);
    expect(isLocalPdf({ type: "image/png", name: "photo.png" })).toBe(false);
    expect(localPdfPath("file:///tmp/My%20Report%20%C3%A9.pdf")).toBe("/tmp/My Report é.pdf");
    expect(localPdfPath("/already/a/path.pdf")).toBe("/already/a/path.pdf");
    // A link that doesn't decode stays as it is rather than breaking the composer.
    expect(localPdfPath("file:///bad%E0.pdf")).toBe("/bad%E0.pdf");
  });
});

describe("the full PDF reader", () => {
  test("a partial cache entry needs a fresh download even when it has bytes", () => {
    expect(completePdf(null, 200)).toBe(false);
    expect(completePdf(0, 0)).toBe(false);
    expect(completePdf(120, 200)).toBe(false);
    expect(completePdf(201, 200)).toBe(false);
    expect(completePdf(200, 200)).toBe(true);
  });
  test("zero pages or broken dimensions show a failure instead of an empty list", () => {
    const first = { width: 500, height: 900 };
    expect(readablePages([first, { width: 500, height: 250 }])).toBe(true);
    expect(readablePages([])).toBe(false);
    for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(readablePages([first, { width: bad, height: 300 }])).toBe(false);
      expect(readablePages([first, { width: 500, height: bad }])).toBe(false);
    }
  });
});

describe("moving through a PDF", () => {
  const sizes = [
    { width: 600, height: 900 },
    { width: 600, height: 300 },
    { width: 600, height: 1500 },
  ];
  const sheets = pdfLayout(sizes, 300);
  test("page sizes and positions follow the space available in the reader's pane", () => {
    expect(sheets.map(({ height, offset }) => [height, offset])).toEqual([
      [450, PDF_GAP],
      [150, 450 + 2 * PDF_GAP],
      [750, 600 + 3 * PDF_GAP],
    ]);
    expect(pdfLayout(sizes, 600).map(({ height }) => height)).toEqual([900, 300, 1500]);
  });
  test("a page button brings a short sheet to the center and a tall one to its beginning", () => {
    for (const sheet of sheets) {
      const top = pageTarget(sheets, sheet.index, 400)?.offset ?? -1;
      expect(readingPage(sheets, top, 400)).toBe(sheet.index);
    }
    expect(pageTarget(sheets, 0, 400)?.offset).toBe(0);
    expect(pageTarget(sheets, 1, 400)?.offset).toBe(474 + 75 - 200);
    expect(pageTarget(sheets, 2, 400)?.offset).toBe(636 - PDF_GAP);
  });
  test("a link to a comment near the bottom of a tall sheet reveals the mark, not just its page", () => {
    expect(pageTarget(sheets, 2, 400, 0.7)?.offset).toBe(636 + 750 * 0.7 - 200);
    expect(pageTarget(sheets, 2, 400, 0.9)?.offset).toBe(636 + 750 + PDF_GAP - 400);
    expect(pageTarget(sheets, 0, 400, 0)?.offset).toBe(0);
  });
  test("a second tap steps from the requested page during an animated jump, until manual scrolling resumes", () => {
    const target = { index: 1, offset: 349, moving: true };
    expect(readingPage(sheets, 25, 400, target)).toBe(1);
    expect(readingPage(sheets, 25, 400, { ...target, moving: false })).toBe(0);
    expect(readingPage(sheets, 25, 400, null)).toBe(0);
  });
  test("page buttons keep working when multiple pages fit at the same offset", () => {
    const short = pdfLayout(Array(3).fill({ width: 600, height: 200 }), 300);
    for (const page of [0, 1, 2, 1, 0]) {
      const target = pageTarget(short, page, 500);
      expect(target).toEqual({ index: page, offset: 0 });
      expect(readingPage(short, 0, 500, target)).toBe(page);
    }
    expect(pageTarget(short, -1, 500)).toBeNull();
    expect(pageTarget(short, 3, 500)).toBeNull();
  });
  test("the indicator follows free scrolling and shows the last sheet at the end, including very short pages", () => {
    const wide = pdfLayout(Array(1000).fill({ width: 600, height: 200 }), 300);
    const last = wide[999];
    expect(readingPage(wide, -20, 500)).toBe(0);
    expect(readingPage(wide, wide[333].offset + 50 - 250, 500)).toBe(333);
    expect(readingPage(wide, last.offset + last.length - 500, 500)).toBe(999);
  });
});

test("PDF and gallery counters leave room for the conversation badge at 320 points", () => {
  const row = 320 - 2 * 16;
  for (const touch of [44, 48]) {
    for (const sendCopy of [true, false]) {
      const { counter, talk } = viewerToolbar(row, touch, "999999 von 999999", 1.3, sendCopy);
      expect(counter).toBeGreaterThanOrEqual(32);
      expect(row - 2 * touch - 8 - counter - (sendCopy ? touch + 8 : 0)).toBeGreaterThanOrEqual(72);
      expect(talk).toBe("icon");
    }
  }
  expect(viewerToolbar(358, 44, "8 de 8", 1, false)).toEqual({ counter: 48, talk: "label" });
  expect(viewerToolbar(358, 44, "", 1, false)).toEqual({ counter: 0, talk: "preview" });
});

test("an extension-only PDF can be read with no conversation button or marking gesture", () => {
  const untyped = upload("report.pdf", "application/octet-stream", 1000);
  expect(fileInfo(untyped).view).toBe("pdf");
  expect(supportsDocumentTalk(fileInfo(untyped).view, untyped)).toBe(false);
  expect(supportsDocumentTalk("pdf", upload("report.pdf", "application/pdf", 1000))).toBe(true);
  expect(supportsDocumentTalk("html", upload("report.html", "text/html", 1000))).toBe(true);
  expect(supportsDocumentTalk("html", upload("report.html", "application/octet-stream", 1000))).toBe(false);
  expect(supportsDocumentTalk("pdf", upload("report.pdf", "text/html", 1000))).toBe(false);
  expect(supportsDocumentTalk("html", { kind: "html" })).toBe(true);
});
