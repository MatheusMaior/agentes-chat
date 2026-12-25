import { createHash } from "node:crypto";
import { dark } from "@agenteschat/tokens";
import type { SkyPair } from "@agenteschat/ui/agent/engine";
import { BoundedMap } from "@agenteschat/ui/bounded-map";
import {
  barPointText,
  barSegments,
  type ChartData,
  type ChartSpec,
  chartData,
  chartShares,
  formatChartValue,
  parseChart,
} from "@agenteschat/ui/chart-block";
import {
  areaCells,
  areaClip,
  barCells,
  cellPaths,
  chartAreaTones,
  chartInk,
  chartRamp,
  chartSlices,
  lineTops,
  ringCells,
  seriesLinePoints,
  seriesTone,
  smoothPath,
} from "@agenteschat/ui/sky/chart";
import { opaque } from "@agenteschat/ui/sky/math";
import { CHART_FENCE } from "@agenteschat/ui/widgets/spec";
import { svgNumber as n } from "../format";
import { rasterOwnSvg } from "../live/svg";
import { xmlText } from "../office/xml";
import { brandFonts } from "../pdf";

/**
 * A reply's charts as pictures, for a chat surface outside the apps (ADR 0187): the ```chart blocks the apps draw,
 * drawn here as the web's chart card in the dark theme (the same shapes, tones, dither and type, from the same
 * functions) and rasterized with the brand fonts. A chart that can't be drawn becomes its title and its data as short
 * lines of text, so the numbers arrive either way.
 */

export const SURFACE_PICTURE_WIDTH = 1080;
/** Pictures per reply: a chart past these goes as text. */
export const SURFACE_PICTURE_LIMIT = 3;
const PICTURE_MAX_BYTES = 2 * 1024 * 1024;
/**
 * How long one reply's pictures may take. The rasterizer runs to its end once started, so this is checked between
 * pictures: past it, the charts left go as text.
 */
const PICTURE_BUDGET_MS = 4000;

/**
 * The card's width in the apps' points. A phone shows a chat picture about this wide, so the sizes below are the web
 * card's own and read there as they do in the apps.
 */
const W = 300;
const K = SURFACE_PICTURE_WIDTH / W;
/** Pixels per dither cell: whole ones so the grain stays even, and about one point as in the apps. */
const CELL = 4;
const FRAME = 4;
const PAD = 16;
const X0 = FRAME + PAD;
const CW = W - 2 * X0;

const PAGE = dark.pane;
/** The chat's dark card: its soft plate over the page, as one solid color. */
const CARD = opaque(dark.plateSoft, PAGE);
const { ink: INK, ink2: INK2, muted: MUTED, faint: FAINT, line: LINE, plate: PLATE, ok: OK } = dark;

type Pt = [number, number];
type Fonts = NonNullable<ReturnType<typeof brandFonts>>;

/** A rectangle with two rounded corners (a stack's free end): its top ones, or its right ones. */
function capped(x: number, y: number, w: number, h: number, side: "top" | "right"): string {
  const r = Math.min(3, w / 2, h / 2);
  const [l, t, rt, b] = [n(x), n(y), n(x + w), n(y + h)];
  return side === "top"
    ? `M${l},${b}V${n(y + r)}Q${l},${t} ${n(x + r)},${t}H${n(x + w - r)}Q${rt},${t} ${rt},${n(y + r)}V${b}Z`
    : `M${l},${t}H${n(x + w - r)}Q${rt},${t} ${rt},${n(y + r)}V${n(y + h - r)}Q${rt},${b} ${n(x + w - r)},${b}H${l}Z`;
}

export interface AxisLabel {
  index: number;
  text: string;
  x: number;
  width: number;
}

/**
 * The labels under an axis that fit side by side: every `step`-th one counted back from the last (the newest of a
 * series over time), each centered on its point and kept inside the axis, at the smallest step that leaves `gap`
 * between neighbours.
 */
export function axisLabels(
  labels: readonly string[],
  centers: readonly number[],
  width: (text: string) => number,
  from: number,
  to: number,
  gap = 8,
): AxisLabel[] {
  const last = labels.length - 1;
  for (let step = 1; ; step++) {
    const picked: AxisLabel[] = [];
    for (let i = last % step; i >= 0 && i <= last; i += step) {
      const text = labels[i] ?? "";
      const w = width(text);
      picked.push({ index: i, text, width: w, x: Math.max(from, Math.min((centers[i] ?? 0) - w / 2, to - w)) });
    }
    const clear = picked.every((p, k) => {
      const before = picked[k - 1];
      return !before || before.x + before.width + gap <= p.x;
    });
    if (clear || step > last) return picked;
  }
}

/** A value's label by its point: where it is centered and its baseline. */
interface Tag {
  text: string;
  cx: number;
  base: number;
}

/** The points a reader looks for first, by index: the highest, the last, the first, the lowest. */
function keyPoints(values: readonly number[]): number[] {
  return [values.indexOf(Math.max(...values)), values.length - 1, 0, values.indexOf(Math.min(...values))];
}

/** One drawing: text measured with the brand fonts, vector shapes in the card's points and dither layers in pixels. */
class Sheet {
  /** A letter, digit or currency sign had no glyph: the text is in a script these fonts don't cover. */
  uncovered = false;
  private vector = "";
  private body = "";
  private defs = "";
  private ids = 0;

  constructor(private readonly fonts: Fonts) {}

  /** Text as it can be drawn: marks with no glyph (an emoji) are left out. */
  clean(text: string): string {
    let out = "";
    for (const ch of text.normalize("NFC")) {
      const cp = ch.codePointAt(0) ?? 0;
      if (/\s/.test(ch)) out += " ";
      else if (this.fonts.F1.glyphOf(cp) && this.fonts.F2.glyphOf(cp)) out += ch;
      else if (/[\p{L}\p{N}\p{Sc}]/u.test(ch)) this.uncovered = true;
    }
    return out.replace(/ +/g, " ").trim();
  }

  width(text: string, size: number, bold = false): number {
    const f = bold ? this.fonts.F2 : this.fonts.F1;
    let units = 0;
    for (const ch of text) units += f.advance(f.glyphOf(ch.codePointAt(0) ?? 0));
    return (units * size) / f.unitsPerEm;
  }

  /** The text, or its start and an ellipsis, within `max`. */
  fit(text: string, size: number, max: number, bold = false): string {
    if (this.width(text, size, bold) <= max) return text;
    const chars = [...text];
    while (chars.length > 1 && this.width(`${chars.join("").trimEnd()}…`, size, bold) > max) chars.pop();
    return `${chars.join("").trimEnd()}…`;
  }

  /** The text on up to `lines` lines within `max`, the last one cut with an ellipsis. */
  wrap(text: string, size: number, max: number, bold: boolean, lines: number): string[] {
    const out: string[] = [];
    let rest = text.split(" ");
    while (rest.length && out.length < lines - 1) {
      let take = 1;
      while (take < rest.length && this.width(rest.slice(0, take + 1).join(" "), size, bold) <= max) take++;
      if (take === rest.length) break;
      out.push(this.fit(rest.slice(0, take).join(" "), size, max, bold));
      rest = rest.slice(take);
    }
    if (rest.length) out.push(this.fit(rest.join(" "), size, max, bold));
    return out;
  }

  /** The baseline of text of `size` centered in a line box `line` tall that starts at `top`. */
  base(top: number, line: number, size: number): number {
    const f = this.fonts.F1;
    const ascent = f.ascent / f.unitsPerEm;
    const descent = -f.descent / f.unitsPerEm;
    return top + (line - (ascent + descent) * size) / 2 + ascent * size;
  }

  text(
    text: string,
    x: number,
    y: number,
    size: number,
    fill: string,
    o: { bold?: boolean; anchor?: "middle" | "end"; halo?: boolean; spacing?: number } = {},
  ): string {
    const attrs = [
      `x="${n(x)}" y="${n(y)}" font-family="Onest" font-size="${size}" fill="${fill}"`,
      o.bold ? 'font-weight="700"' : "",
      o.anchor ? `text-anchor="${o.anchor}"` : "",
      o.spacing ? `letter-spacing="${n(o.spacing)}"` : "",
      // A ring in the card's color, so a value over a line or its area still reads.
      o.halo ? `stroke="${CARD}" stroke-width="3" stroke-linejoin="round" paint-order="stroke"` : "",
    ];
    return `<text ${attrs.filter(Boolean).join(" ")}>${xmlText(text)}</text>`;
  }

  /** Vector shapes, in the card's points. */
  draw(markup: string) {
    this.vector += markup;
  }

  /** A clip for vector shapes, in the card's points. */
  clip(shape: string): string {
    const id = `c${this.ids++}`;
    this.defs += `<clipPath id="${id}">${shape}</clipPath>`;
    return id;
  }

  private flush() {
    if (this.vector) this.body += `<g transform="scale(${K})">${this.vector}</g>`;
    this.vector = "";
  }

  /**
   * A dither layer over a box (in the card's points): `make` gives each cell's value, `tone` its color (none for a
   * cell left empty), and `clip` (a shape in the box's own points) cuts it. The cells sit on whole pixels, outside
   * the scaled shapes.
   */
  cells(
    box: { x: number; y: number; w: number; h: number },
    make: (cols: number, rows: number) => ArrayLike<number>,
    tone: (value: number) => string | undefined,
    clip: string,
  ) {
    this.flush();
    const cols = Math.max(1, Math.ceil((box.w * K) / CELL));
    const rows = Math.max(1, Math.ceil((box.h * K) / CELL));
    let paths = "";
    for (const [value, d] of cellPaths(make(cols, rows), cols, rows, CELL)) {
      const fill = tone(value);
      if (fill) paths += `<path d="${d}" fill="${fill}"/>`;
    }
    const id = `c${this.ids++}`;
    this.defs += `<clipPath id="${id}" transform="scale(${K})">${clip}</clipPath>`;
    this.body += `<g transform="translate(${Math.round(box.x * K)} ${Math.round(box.y * K)})" clip-path="url(#${id})">${paths}</g>`;
  }

  /** The dither under a line (`points` in the box's own points), as the apps paint it: dense by the curve, thinning down. */
  area(box: { x: number; y: number; w: number; h: number }, points: readonly Pt[], tone: SkyPair) {
    if (points.length < 2) return;
    const [near, far] = chartAreaTones(tone, true);
    const scaled = points.map(([x, y]): Pt => [x * K, y * K]);
    this.cells(
      box,
      (cols, rows) => areaCells(cols, rows, lineTops(scaled, cols, CELL)),
      (v) => (v === 1 ? near : v === 2 ? far : undefined),
      `<path d="${areaClip(points, box.w, box.h)}"/>`,
    );
  }

  /** The whole picture, `height` points tall: the page, the card on it, then what was drawn. */
  svg(height: number): string {
    this.flush();
    const h = Math.ceil(height * K);
    const card = `<rect x="${FRAME}" y="${FRAME}" width="${W - 2 * FRAME}" height="${n(height - 2 * FRAME)}" rx="14" fill="${CARD}"/><rect x="${FRAME + 0.5}" y="${FRAME + 0.5}" width="${W - 2 * FRAME - 1}" height="${n(height - 2 * FRAME - 1)}" rx="13.5" fill="none" stroke="${LINE}"/>`;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${SURFACE_PICTURE_WIDTH}" height="${h}" viewBox="0 0 ${SURFACE_PICTURE_WIDTH} ${h}"><defs>${this.defs}</defs><rect width="${SURFACE_PICTURE_WIDTH}" height="${h}" fill="${PAGE}"/><g transform="scale(${K})">${card}</g>${this.body}</svg>`;
  }
}

type Format = (value: number, unit?: string) => string;

/** The title and the subtitle; returns where the chart starts. */
function header(s: Sheet, spec: ChartSpec): number {
  let y = FRAME + 12;
  for (const line of s.wrap(spec.title, 14.5, CW, true, 2)) {
    s.draw(s.text(line, X0, s.base(y, 20, 14.5), 14.5, INK, { bold: true }));
    y += 20;
  }
  for (const line of spec.subtitle ? s.wrap(spec.subtitle, 12.5, CW, false, 2) : []) {
    s.draw(s.text(line, X0, s.base(y, 17, 12.5), 12.5, FAINT));
    y += 17;
  }
  return y + 12;
}

/** The series' names by their swatches, wrapping; returns its bottom. */
function legend(s: Sheet, names: readonly string[], tones: readonly string[], top: number): number {
  let x = X0;
  let y = top + 10;
  names.forEach((name, k) => {
    const label = s.fit(name, 12, CW - 15);
    const w = 15 + s.width(label, 12);
    if (x > X0 && x + w > X0 + CW) {
      x = X0;
      y += 20;
    }
    s.draw(
      `<rect x="${n(x)}" y="${n(y + 3.5)}" width="9" height="9" rx="2" fill="${tones[k] ?? ""}"/>${s.text(label, x + 15, s.base(y, 16, 12), 12, MUTED)}`,
    );
    x += w + 12;
  });
  return y + 16;
}

/** The labels under a chart, thinned so none touches the next; returns its bottom. */
function axis(s: Sheet, labels: readonly string[], centers: readonly number[], top: number): number {
  const short = labels.map((l) => s.fit(l, 11.5, CW * 0.45));
  const picked = axisLabels(short, centers, (t) => s.width(t, 11.5), X0, X0 + CW);
  const base = s.base(top, 16, 11.5);
  s.draw(`<g class="x-axis">${picked.map((l) => s.text(l.text, l.x, base, 11.5, FAINT)).join("")}</g>`);
  return top + 16;
}

/**
 * Values by their points: all of them when none runs into another, else only the `key` ones, most telling first, each
 * kept if it is clear of those already there.
 */
function tags(s: Sheet, all: readonly Tag[], key: readonly number[]) {
  const size = 11.5;
  const boxes = all.map((t) => {
    const w = s.width(t.text, size, true);
    return { x: Math.max(X0, Math.min(t.cx - w / 2, X0 + CW - w)), w, top: t.base - size, bottom: t.base + 3 };
  });
  const clash = (i: number, j: number) => {
    const [a, b] = [boxes[i], boxes[j]];
    return !!a && !!b && a.x < b.x + b.w + 4 && b.x < a.x + a.w + 4 && a.top < b.bottom && b.top < a.bottom;
  };
  let keep = all.map((_, i) => i);
  if (keep.some((i) => keep.some((j) => j > i && clash(i, j)))) {
    keep = [];
    for (const i of key) if (all[i] && !keep.includes(i) && !keep.some((j) => clash(i, j))) keep.push(i);
  }
  s.draw(
    keep
      .map((i) =>
        s.text(all[i]?.text ?? "", boxes[i]?.x ?? 0, all[i]?.base ?? 0, size, INK2, { bold: true, halo: true }),
      )
      .join(""),
  );
}

function drawLine(s: Sheet, spec: ChartSpec, top: number, tone: SkyPair, fmt: Format): number {
  const h = 150;
  // Room over the plot for the value by a point at its top.
  const y0 = top + 8;
  const local = seriesLinePoints(
    spec.series.map((v) => v.values),
    CW,
    h,
  );
  const place = (points: readonly Pt[]) => points.map(([x, y]): Pt => [x + X0, y + y0]);
  const main = place(local[0] ?? []);
  const ink = chartInk(tone, true);
  const slices = chartSlices(tone, true);
  s.area({ x: X0, y: y0, w: CW, h }, local[0] ?? [], tone);
  let g = "";
  for (const k of [0.25, 0.5, 0.75]) {
    g += `<line x1="${X0}" x2="${X0 + CW}" y1="${n(y0 + h * k)}" y2="${n(y0 + h * k)}" stroke="${LINE}" stroke-dasharray="2 4"/>`;
  }
  local.slice(1).forEach((points, k) => {
    g += `<path d="${smoothPath(place(points))}" fill="none" stroke="${seriesTone(slices, k + 1, local.length)}" stroke-width="1.8" stroke-dasharray="4 4"/>`;
  });
  g += `<path d="${smoothPath(main)}" fill="none" stroke="${ink}" stroke-width="1.8" stroke-linecap="round"/>`;
  const values = spec.series[0]?.values ?? [];
  const peak = values.indexOf(Math.max(...values));
  main.forEach(([x, y], i) => {
    g += `<circle cx="${n(x)}" cy="${n(y)}" r="${i === peak ? 4.5 : 3}" fill="${i === peak ? ink : CARD}" stroke="${ink}" stroke-width="2"/>`;
  });
  s.draw(g);
  tags(
    s,
    main.map(([x, y], i) => {
      const v = values[i] ?? 0;
      // In a dip the line climbs away on both sides: the value reads under the point, clear of it.
      const dip = [values[i - 1], values[i + 1]].every((o) => o === undefined || o > v);
      const under = dip ? y + 20 <= y0 + h : y - 20 < y0 - 8;
      return { text: fmt(v), cx: x, base: under ? y + 17 : y - (i === peak ? 10 : 8) };
    }),
    keyPoints(values),
  );
  const bottom = axis(
    s,
    spec.labels,
    main.map(([x]) => x),
    y0 + h + 6,
  );
  if (spec.series.length < 2) return bottom;
  return legend(
    s,
    spec.series.map((v) => v.name),
    spec.series.map((_, k) => (k === 0 ? ink : seriesTone(slices, k, spec.series.length))),
    bottom,
  );
}

/** Columns going up from a shared floor: one series, several side by side, or stacked with each column's total. */
function drawColumns(s: Sheet, spec: ChartSpec, top: number, tone: SkyPair, fmt: Format): number {
  const count = spec.labels.length;
  const many = spec.series.length;
  const stacked = spec.stacked === true;
  const gap = count > 12 ? 3 : 6;
  const col = (CW - gap * (count - 1)) / count;
  const h = 132;
  const floor = top + 18 + h;
  const slices = chartSlices(tone, true);
  const fill = (k: number) => (many === 1 ? chartInk(tone, true) : seriesTone(slices, k, many));
  const lanes = stacked ? 1 : many;
  const lane = Math.max(1, col / lanes - (lanes > 1 ? 1 : 0));
  const marks: Tag[] = [];
  const centers: number[] = [];
  let g = "";
  barSegments(spec).forEach((bars, i) => {
    const x = X0 + i * (col + gap);
    centers.push(x + col / 2);
    for (const b of bars) {
      const bx = x + ((stacked ? 0 : b.series) / lanes) * col;
      const bh = (b.to - b.from) * h;
      const by = floor - b.to * h;
      if (bh > 0) {
        g +=
          stacked && b.end
            ? `<path d="${capped(bx, by, lane, bh, "top")}" fill="${fill(b.series)}"/>`
            : `<rect x="${n(bx)}" y="${n(by)}" width="${n(lane)}" height="${n(bh)}" rx="${stacked ? 0 : n(Math.min(3, lane / 2, bh / 2))}" fill="${fill(b.series)}"/>`;
      }
      if (!stacked) marks.push({ text: fmt(b.value), cx: bx + lane / 2, base: by - 4 });
    }
    if (stacked) {
      const total = spec.series.reduce((a, v) => a + (v.values[i] ?? 0), 0);
      marks.push({ text: fmt(total), cx: x + col / 2, base: floor - Math.max(0, ...bars.map((b) => b.to)) * h - 4 });
    }
  });
  g += `<line x1="${X0}" x2="${X0 + CW}" y1="${floor + 0.5}" y2="${floor + 0.5}" stroke="${LINE}"/>`;
  s.draw(g);
  const heights = spec.labels.map((_, i) => spec.series.reduce((a, v) => a + (v.values[i] ?? 0), 0));
  const flat = spec.series.length ? spec.labels.flatMap((_, i) => spec.series.map((v) => v.values[i] ?? 0)) : [];
  tags(s, marks, many === 1 || stacked ? keyPoints(heights) : [flat.indexOf(Math.max(...flat))]);
  const bottom = axis(s, spec.labels, centers, floor + 6);
  if (many === 1) return bottom;
  return legend(
    s,
    spec.series.map((v) => v.name),
    spec.series.map((_, k) => fill(k)),
    bottom,
  );
}

/** Rows going right: a label, its bar on a rail, its value. One series is dithered; several are plain, by lanes or stacked. */
function drawRows(s: Sheet, spec: ChartSpec, top: number, tone: SkyPair, fmt: Format): number {
  const many = spec.series.length;
  const stacked = spec.stacked === true;
  const lanes = stacked ? 1 : many;
  const track = 14 + 6 * (lanes - 1);
  const row = Math.max(20, track);
  const gap = spec.labels.length > 12 ? 5 : 9;
  const values = spec.labels.map((_, i) =>
    stacked
      ? fmt(spec.series.reduce((a, v) => a + (v.values[i] ?? 0), 0))
      : spec.series.map((v) => fmt(v.values[i] ?? 0)).join(" · "),
  );
  const valueW = Math.min(CW * 0.4, Math.max(44, ...values.map((v) => s.width(v, 12.5, true))));
  // The web's share of the row for a label, or more while the rail keeps a readable length.
  const labelW = Math.min(
    Math.max(CW * 0.36, CW - valueW - 110),
    Math.max(...spec.labels.map((l) => s.width(l, 12.5))),
  );
  const rx = X0 + labelW + 10;
  const rw = CW - labelW - valueW - 20;
  const slices = chartSlices(tone, true);
  const ramp = chartRamp(tone);
  const lead = Math.max(0, ...(spec.series[0]?.values ?? []));
  const lane = track / lanes - (lanes > 1 ? 1 : 0);
  barSegments(spec).forEach((bars, i) => {
    const y = top + i * (row + gap);
    const ty = y + (row - track) / 2;
    const base = s.base(y, row, 12.5);
    s.draw(
      s.text(s.fit(spec.labels[i] ?? "", 12.5, labelW), X0, base, 12.5, INK2) +
        `<rect x="${n(rx)}" y="${n(ty)}" width="${n(rw)}" height="${track}" rx="5" fill="${PLATE}"/>` +
        s.text(s.fit(values[i] ?? "", 12.5, valueW, true), X0 + CW, base, 12.5, INK, { bold: true, anchor: "end" }),
    );
    const only = many === 1 ? bars[0] : undefined;
    if (only) {
      const w = only.to * rw;
      if (w < 0.5) return;
      s.cells(
        { x: rx, y: ty, w, h: track },
        (cols, rows) => barCells(cols, rows, only.value === lead),
        (v) => ramp[v],
        `<rect width="${n(w)}" height="${track}" rx="${n(Math.min(5, w / 2))}"/>`,
      );
      return;
    }
    let g = "";
    for (const b of bars) {
      const bx = rx + b.from * rw;
      const bw = (b.to - b.from) * rw;
      const by = ty + ((stacked ? 0 : b.series) / lanes) * track;
      if (bw <= 0) continue;
      g +=
        stacked && b.end
          ? `<path d="${capped(bx, by, bw, lane, "right")}" fill="${seriesTone(slices, b.series, many)}"/>`
          : `<rect x="${n(bx)}" y="${n(by)}" width="${n(bw)}" height="${n(lane)}" rx="${stacked ? 0 : n(Math.min(3, bw / 2))}" fill="${seriesTone(slices, b.series, many)}"/>`;
    }
    // Stacked parts meet square and take the rail's round start.
    const cut = stacked
      ? ` clip-path="url(#${s.clip(`<rect x="${n(rx)}" y="${n(ty)}" width="${n(rw)}" height="${track}" rx="5"/>`)})"`
      : "";
    s.draw(`<g${cut}>${g}</g>`);
  });
  const bottom = top + spec.labels.length * (row + gap) - gap;
  if (many === 1) return bottom;
  return legend(
    s,
    spec.series.map((v) => v.name),
    spec.series.map((_, k) => seriesTone(slices, k, many)),
    bottom,
  );
}

/** A ring with the total inside, and under it each slice's label, value and share. */
function drawPie(s: Sheet, spec: ChartSpec, top: number, tone: SkyPair, fmt: Format): number {
  const size = 132;
  const x = X0 + (CW - size) / 2;
  const shares = chartShares(spec);
  const slices = chartSlices(tone, true);
  const values = spec.series[0]?.values ?? [];
  const c = size / 2;
  const ring = (r: number) =>
    `M${n(c - r)},${c}a${n(r)},${n(r)} 0 1,0 ${n(2 * r)},0a${n(r)},${n(r)} 0 1,0 ${n(-2 * r)},0Z`;
  s.cells(
    { x, y: top, w: size, h: size },
    (cols) => ringCells(cols, shares),
    (v) => slices[v % slices.length],
    // Inside the cells' own steps at both edges, so the ring is round.
    `<path clip-rule="evenodd" d="${ring(c * 0.985)}${ring(c * 0.585)}"/>`,
  );
  const total = fmt(values.reduce((a, b) => a + b, 0));
  const name = s.fit(spec.series[0]?.name ?? "", 11, size * 0.5);
  let big = 20;
  while (big > 11 && s.width(total, big, true) > size * 0.5) big -= 1;
  const block = big * 1.2 + (name ? 14 : 0);
  const cy = top + c - block / 2;
  s.draw(
    s.text(total, x + c, s.base(cy, big * 1.2, big), big, INK, { bold: true, anchor: "middle" }) +
      (name ? s.text(name, x + c, s.base(cy + big * 1.2, 14, 11), 11, FAINT, { anchor: "middle" }) : ""),
  );
  const amounts = values.map((v) => fmt(v));
  const parts = shares.map((share) => fmt(Math.round(share * 100), "%"));
  const partW = Math.max(...parts.map((p) => s.width(p, 12.5, true)));
  const amountW = Math.max(...amounts.map((a) => s.width(a, 12.5)));
  const withAmounts = CW - 17 - partW - amountW - 24 >= 70;
  const labelW = CW - 17 - partW - 12 - (withAmounts ? amountW + 12 : 0);
  const gap = spec.labels.length > 12 ? 3 : 6;
  let y = top + size + 14;
  spec.labels.forEach((label, i) => {
    const base = s.base(y, 19, 12.5);
    s.draw(
      `<rect x="${X0}" y="${n(y + 5)}" width="9" height="9" rx="2" fill="${slices[i % slices.length] ?? ""}"/>` +
        s.text(s.fit(label, 12.5, labelW), X0 + 17, base, 12.5, INK2) +
        (withAmounts ? s.text(amounts[i] ?? "", X0 + CW - partW - 12, base, 12.5, FAINT, { anchor: "end" }) : "") +
        s.text(parts[i] ?? "", X0 + CW, base, 12.5, INK, { bold: true, anchor: "end" }),
    );
    y += 19 + gap;
  });
  return y - gap;
}

/** One big figure, the line under it, and its trend beside it when there is room (else under it). */
function drawNumber(s: Sheet, spec: ChartSpec, top: number, tone: SkyPair, fmt: Format): number {
  const value = fmt(spec.value ?? 0);
  const wide = (size: number) => s.width(value, size, true) - 0.02 * size * [...value].length;
  let size = 44;
  while (size > 22 && wide(size) > CW) size -= 2;
  const deltas = spec.delta ? s.wrap(spec.delta, 13, CW, true, 2) : [];
  const blockW = Math.max(wide(size), ...deltas.map((d) => s.width(d, 13, true)));
  const blockH = size + (deltas.length ? 8 + deltas.length * 17 : 0);
  const trend = spec.labels.length > 1 ? (spec.series[0]?.values ?? []) : [];
  const beside = trend.length > 1 && CW - blockW - 16 >= 90;
  const height = beside ? Math.max(blockH, 56) : blockH;
  const y = top + height - blockH;
  s.draw(
    s.text(value, X0, s.base(y, size, size), size, INK, { bold: true, spacing: -0.02 * size }) +
      deltas.map((d, k) => s.text(d, X0, s.base(y + size + 8 + k * 17, 17, 13), 13, OK, { bold: true })).join(""),
  );
  if (trend.length < 2) return top + height;
  const box = beside
    ? { x: X0 + blockW + 16, y: top + height - 56, w: CW - blockW - 16, h: 56 }
    : { x: X0, y: top + height + 12, w: CW, h: 56 };
  const points = seriesLinePoints([trend], box.w, box.h)[0] ?? [];
  s.area(box, points, tone);
  s.draw(
    `<path d="${smoothPath(points.map(([px, py]): Pt => [px + box.x, py + box.y]))}" fill="none" stroke="${chartInk(tone, true)}" stroke-width="1.8" stroke-linecap="round"/>`,
  );
  return box.y + box.h;
}

/**
 * A chart as the SVG of its card, in `tone` (an agent color's top and bottom, as the apps resolve it). Null when the
 * brand fonts aren't there or don't cover its words' script: drawn anyway, the words would come out blank.
 */
export function chartSvg(spec: ChartSpec, locale: string, tone: SkyPair): string | null {
  const fonts = brandFonts();
  if (!fonts) return null;
  const s = new Sheet(fonts);
  const clean: ChartSpec = {
    ...spec,
    title: s.clean(spec.title),
    subtitle: spec.subtitle ? s.clean(spec.subtitle) : undefined,
    delta: spec.delta ? s.clean(spec.delta) : undefined,
    labels: spec.labels.map((l) => s.clean(l)),
    series: spec.series.map((v) => ({ name: s.clean(v.name), values: v.values })),
  };
  const fmt: Format = (value, unit = spec.unit) => s.clean(formatChartValue(value, unit, locale));
  const top = header(s, clean);
  const draw =
    clean.type === "line"
      ? drawLine
      : clean.type === "pie"
        ? drawPie
        : clean.type === "number"
          ? drawNumber
          : clean.vertical
            ? drawColumns
            : drawRows;
  const bottom = draw(s, clean, top, tone, fmt);
  return s.uncovered ? null : s.svg(bottom + PAD + FRAME);
}

/** Drawn pictures by what they show. Drawing is pure, so one drawn again (the service lists a reply until it takes it) is the same bytes. */
const drawn = new BoundedMap<string, Uint8Array>(32 * 1024 * 1024, (_, png) => png.byteLength);

/** Pictures being drawn now, so the same one asked for twice at once is drawn once. */
const drawing = new Map<string, Promise<Uint8Array | null>>();

async function drawPng(key: string, spec: ChartSpec, locale: string, tone: SkyPair): Promise<Uint8Array | null> {
  let svg: string | null;
  try {
    svg = chartSvg(spec, locale, tone);
  } catch {
    svg = null;
  }
  const png = svg ? await rasterOwnSvg(svg, { width: SURFACE_PICTURE_WIDTH }) : null;
  if (!png || png.byteLength > PICTURE_MAX_BYTES) return null;
  drawn.set(key, png);
  return png;
}

/** A chart as a PNG `SURFACE_PICTURE_WIDTH` wide, or null when it can't be drawn (no rasterizer, no fonts, a script they don't cover). */
export function chartPng(spec: ChartSpec, locale: string, tone: SkyPair): Promise<Uint8Array | null> {
  const key = JSON.stringify([spec, locale, tone]);
  const hit = drawn.get(key);
  if (hit) return Promise.resolve(hit);
  let pending = drawing.get(key);
  if (!pending) {
    pending = drawPng(key, spec, locale, tone).finally(() => drawing.delete(key));
    drawing.set(key, pending);
  }
  return pending;
}

/** A chart as text, for where it can't be a picture: its title, then one short line per label. */
export function chartLines(spec: ChartSpec, locale: string): string {
  const head = `**${spec.title}**${spec.subtitle ? `\n${spec.subtitle}` : ""}`;
  if (spec.type === "number") {
    return `${head}\n${[formatChartValue(spec.value ?? 0, spec.unit, locale), spec.delta].filter(Boolean).join(" · ")}`;
  }
  return `${head}\n\n${spec.labels.map((_, i) => `- ${barPointText(spec, i, locale)}`).join("\n")}`;
}

/** The data of a block that can't be drawn, as `chartLines` writes a chart's. */
function dataLines({ title, subtitle, header, rows }: ChartData): string {
  const named = header.length > 2;
  const line = (row: string[]) =>
    row
      .map((c, i) => (c && i && named ? `${header[i]} ${c}` : c))
      .filter(Boolean)
      .join(" · ");
  const head = [title && `**${title}**`, subtitle].filter(Boolean).join("\n");
  const list = header.length > 1 ? rows.map((r) => `- ${line(r)}`).join("\n") : `**${header[0]}**\n${rows.join(" · ")}`;
  return [head, list].filter(Boolean).join("\n\n");
}

/**
 * The id of a message's chart as a file of its delivery: the same for the same message and place, and shaped as the
 * UUID (version 8) the bridge's file ids are.
 */
export function chartFileId(messageId: string, index: number): string {
  const h = createHash("sha256").update(`surface-chart:${messageId}:${index}`).digest("hex");
  const variant = "89ab"[Number.parseInt(h.charAt(16), 16) & 3];
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface SurfacePicture {
  id: string;
  title: string;
  png: Uint8Array;
}

/**
 * The chart of a message that `chartFileId` files under `id`, or null: found by its place alone, with nothing drawn,
 * so an id of no chart costs no drawing and a listed picture is there to read whatever the listing's limits were.
 */
export function chartOfFile(message: { id: string; body: string }, id: string): ChartSpec | null {
  let index = 0;
  for (const fence of message.body.matchAll(CHART_FENCE)) {
    if (chartFileId(message.id, index++) === id) return parseChart(fence[1] ?? "");
  }
  return null;
}

/**
 * A message's charts for a surface: the first `SURFACE_PICTURE_LIMIT` that can be drawn as pictures, and every other
 * chart's block replaced by its lines of text. A drawn chart's block stays in the text where it was written: the text
 * is the reply in the apps' Markdown, and the service puts in the block's place what suits it beside the picture (the
 * chart's title, or nothing), never the block as written. A block the apps show as a table of its data goes as
 * its lines too, and one that holds none stays as it is.
 */
export async function surfaceCharts(
  message: { id: string; body: string },
  locale: string,
  tone: SkyPair,
): Promise<{ text: string; pictures: SurfacePicture[] }> {
  const pictures: SurfacePicture[] = [];
  const lines = new Map<number, string>();
  const until = Date.now() + PICTURE_BUDGET_MS;
  let index = 0;
  for (const fence of message.body.matchAll(CHART_FENCE)) {
    const at = index++;
    const spec = parseChart(fence[1] ?? "");
    if (!spec) {
      // The item column has no name in lines of text.
      const data = chartData(fence[1] ?? "", locale, { item: "" });
      if (data) lines.set(at, dataLines(data));
      continue;
    }
    const png =
      pictures.length < SURFACE_PICTURE_LIMIT && Date.now() < until ? await chartPng(spec, locale, tone) : null;
    if (png) pictures.push({ id: chartFileId(message.id, at), title: spec.title, png });
    else lines.set(at, chartLines(spec, locale));
  }
  let place = 0;
  return { text: message.body.replace(CHART_FENCE, (block) => lines.get(place++) ?? block), pictures };
}
