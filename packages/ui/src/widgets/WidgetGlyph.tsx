import type { ReactNode } from "react";
import type { WidgetKind } from "./spec";

/** Each format's small drawing (28×24), in `currentColor`. */
const GLYPHS: Record<WidgetKind | "auto", ReactNode> = {
  auto: (
    <path
      d="M14 3v4M14 17v4M5 12h4M19 12h4M8 6l2 2M18 16l2 2M8 18l2-2M18 8l2-2"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
    />
  ),
  kpi: (
    <text
      x="14"
      y="17"
      textAnchor="middle"
      fontSize="13"
      fontWeight="700"
      fill="currentColor"
      style={{ fontFamily: "var(--font-sans)", fontVariantNumeric: "tabular-nums" }}
    >
      42
    </text>
  ),
  line: (
    <path
      d="M3 18l6-6 5 3 9-9"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  ),
  bars: <path d="M5 20V12M11 20V6M17 20V10M23 20V15" stroke="currentColor" strokeWidth="3.2" />,
  list: (
    <path
      d="M4 7h3M10 7h14M4 12h3M10 12h14M4 17h3M10 17h10"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    />
  ),
  text: <path d="M4 7h20M4 12h20M4 17h13" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />,
  goal: (
    <>
      <rect x="3" y="9" width="22" height="7" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <rect x="5" y="11" width="11" height="3" fill="currentColor" />
    </>
  ),
  stats: (
    <>
      <path d="M3 8h4M11 8h4M19 8h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <path d="M3 15h6M11 15h6M19 15h6" stroke="currentColor" strokeWidth="3.4" />
    </>
  ),
  rank: <path d="M3 6h22M3 12h14M3 18h8" stroke="currentColor" strokeWidth="3.2" />,
  days: (
    <path
      d="M4 5h4v4H4zM10 5h4v4h-4zM16 5h4v4h-4zM10 11h4v4h-4zM16 11h4v4h-4zM22 11h4v4h-4zM4 17h4v4H4zM16 17h4v4h-4z"
      fill="currentColor"
    />
  ),
  status: (
    <path
      d="M4 6v4M7 6v4M10 6v4M13 6v4M16 6v4M19 6v4M22 6v4M4 14v4M7 14v4M13 14v4M16 14v4M19 14v4M22 14v4"
      stroke="currentColor"
      strokeWidth="1.8"
    />
  ),
  funnel: <path d="M3 6h22M7 12h14M11 18h6" stroke="currentColor" strokeWidth="3.2" />,
  share: (
    <>
      <rect x="3" y="9" width="22" height="7" rx="2" fill="none" stroke="currentColor" strokeWidth="1.6" />
      <path d="M3 9h9v7H3z" fill="currentColor" />
      <path d="M17 9v7M21 9v7" stroke="currentColor" strokeWidth="1.6" />
    </>
  ),
  custom: (
    <>
      <path d="M4 5h9" stroke="currentColor" strokeWidth="3.4" />
      <path d="M4 10.5h15" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <rect x="4" y="15" width="11" height="6" rx="1.8" fill="currentColor" />
      <rect x="17.7" y="15.7" width="6.6" height="4.6" rx="1.4" fill="none" stroke="currentColor" strokeWidth="1.4" />
    </>
  ),
};

/**
 * The small drawing of a widget's format (ADR 0135), for the format chips and lists: a number, numbers side by side,
 * a line, bars, a ranking, days, health, a funnel, parts of a whole, a list, a summary, a goal, a custom widget's parts
 * and buttons (ADR 0324), or "auto". Decorative: the chip's word names it.
 */
export function WidgetGlyph({ kind, size = 28 }: { kind: WidgetKind | "auto"; size?: number }) {
  return (
    <svg
      className="ac-wglyph"
      viewBox="0 0 28 24"
      width={size}
      height={Math.round((size * 24) / 28)}
      aria-hidden="true"
      focusable="false"
    >
      {GLYPHS[kind] ?? GLYPHS.auto}
    </svg>
  );
}

/**
 * A widget's size drawn on the board (ADR 0135 §23): the board's 8 columns and 4 rows as small cells, the ones the
 * widget takes (`w` × `h`, from its corner) filled. Decorative: the size is written beside it ("4 × 3").
 */
export function WidgetSizeGlyph({ w, h }: { w: number; h: number }) {
  const cells: ReactNode[] = [];
  for (let row = 0; row < 4; row++)
    for (let col = 0; col < 8; col++)
      cells.push(
        <rect
          key={`${row}-${col}`}
          x={col * 3}
          y={row * 3}
          width="2"
          height="2"
          fill="currentColor"
          opacity={col < w && row < h ? 1 : 0.22}
        />,
      );
  return (
    <svg
      className="ac-wglyph ac-wglyph--size"
      viewBox="0 0 23 11"
      width="23"
      height="11"
      shapeRendering="crispEdges"
      aria-hidden="true"
      focusable="false"
    >
      {cells}
    </svg>
  );
}
