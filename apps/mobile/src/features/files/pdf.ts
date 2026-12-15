import type { PageDim } from "react-native-pdf-light";

/** Android downloads directly to the destination. An interrupted transfer can leave a non-empty prefix there. */
export function completePdf(bytes: number | null, expected: number): boolean {
  return bytes !== null && bytes > 0 && bytes === expected;
}

/** Empty or malformed documents need the same retry path as the native reader rejecting the file. */
export function readablePages(sizes: readonly PageDim[]): boolean {
  return (
    sizes.length > 0 &&
    sizes.every(({ width, height }) => Number.isFinite(width) && width > 0 && Number.isFinite(height) && height > 0)
  );
}

/** The list's leading inset and the gap below each sheet. */
export const PDF_GAP = 12;

/** The same measurements drive layout, jumps from comments and the page indicator. */
export function pdfLayout(sizes: readonly PageDim[], width: number) {
  let offset = PDF_GAP;
  return sizes.map((size, index) => {
    const height = Math.max(1, Math.round((width * size.height) / size.width));
    const page = { index, offset, height, length: height + PDF_GAP };
    offset += page.length;
    return page;
  });
}

export type PdfSheet = ReturnType<typeof pdfLayout>[number];

/** The page at the middle of the viewport. Always report the first and last pages at the ends of a scroll. */
export function readingPage(
  layout: readonly PdfSheet[],
  y: number,
  viewport: number,
  target?: PdfLanding | null,
): number {
  // A second tap steps from the destination even while the first jump is still animating.
  // Several short sheets may also share the same final scroll position.
  if (target && (target.moving || Math.abs(y - target.offset) < 1)) return target.index;
  const last = layout.at(-1);
  if (!last || y <= 0) return 0;
  if (y + viewport >= last.offset + last.length - 1) return last.index;
  const middle = y + viewport / 2;
  let first = 0;
  let end = last.index;
  while (first < end) {
    const i = Math.ceil((first + end) / 2);
    if (layout[i].offset - PDF_GAP / 2 <= middle) first = i;
    else end = i - 1;
  }
  return first;
}

export type PdfTarget = Pick<PdfSheet, "index" | "offset">;
export type PdfLanding = PdfTarget & { moving?: boolean };

/** Show a small page whole. Start a tall one at the top, or bring its comment's exact spot into view. */
export function pageTarget(
  layout: readonly PdfSheet[],
  index: number,
  viewport: number,
  markY?: number,
): PdfTarget | null {
  const page = layout[index];
  const last = layout.at(-1);
  if (!page || !last) return null;
  const end = last.offset + last.length - viewport;
  const to =
    markY === undefined && page.height >= viewport
      ? page.offset - PDF_GAP
      : page.offset + page.height * (markY ?? 0.5) - viewport / 2;
  return { index, offset: Math.max(0, Math.min(end, to)) };
}
