import { useEffect, useRef } from "react";
import { bodyTones, gradientOf, mixHex } from "../agent/engine.js";
import { cx } from "../cx";
import { outOfSight } from "../sight";
import { motionHeld } from "../sky/engine";
import { PAINT_ATTRS } from "../theme";
import type { AgentColor } from "./AgentLook";

/**
 * How a routine's run went, in pixels on a 2px grid: the agent's own tones when it went fine, the danger tone when it
 * failed, a warm one when it was skipped. Decorative canvases (nothing to read): the caller gives the words, an
 * `aria-label` on a `role="img"` wrapper.
 */
export type RunPixelStatus = "ok" | "silent" | "failed" | "skipped";
export interface RunPixel {
  status: RunPixelStatus;
  /** 0–1. */
  weight?: number;
  at?: string | Date;
}

export const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map((v) => (v + 0.5) / 16);
export const CELL = 2;

/** Still: reduced motion, or an app that paints in software (`holdSkies`), where each frame is a repaint on the CPU. */
export const reduced = () =>
  motionHeld() || (typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches === true);

/** The pixel art's clock in seconds: 0 with reduced motion, so a still art shows its first frame on every load. */
export const artTime = (still = reduced()) => (still ? 0 : performance.now() / 1000);

/** A color token as "#rrggbb" (the mixer reads six digits: "#fff" would come out blue). */
export function token(el: Element, name: string, fallback: string) {
  const v = getComputedStyle(el).getPropertyValue(name).trim();
  if (/^#[0-9a-f]{6}([0-9a-f]{2})?$/i.test(v)) return v.slice(0, 7);
  if (/^#[0-9a-f]{3,4}$/i.test(v)) return `#${[...v.slice(1, 4)].map((c) => c + c).join("")}`;
  return fallback;
}

/** Bayer between a column's tones: deep at the base, light at the top. */
export function column(ctx: CanvasRenderingContext2D, x0: number, w: number, h: number, base: number, pal: string[]) {
  const last = pal.length - 1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const f = h <= 1 ? 0.5 : 1 - y / (h - 1);
      const s = f * last;
      const b = Math.floor(s);
      const idx = s - b > (BAYER[((y & 3) << 2) | ((x0 + x) & 3)] ?? 0.5) ? b + 1 : b;
      ctx.fillStyle = pal[Math.min(last, idx)] ?? pal[0] ?? "#888888";
      ctx.fillRect(x0 + x, base - y, 1, 1);
    }
}

interface Palette {
  ok: string[];
  silent: string[];
  failed: string[];
  skipped: string[];
  dot: string;
  future: string;
}
function paletteFor(el: Element, color: AgentColor): Palette {
  const tones = bodyTones(color);
  const raised = token(el, "--raised", "#ffffff");
  const danger = token(el, "--danger", "#b42a20");
  const warn = token(el, "--warn", "#9a5b00");
  const t = (i: number) => tones[i] ?? "#888888";
  return {
    ok: [t(1), t(1), t(2), t(3)],
    silent: [mixHex(t(3), raised, 0.35), t(4)],
    failed: [danger, danger, mixHex(danger, raised, 0.45)],
    skipped: [warn, mixHex(warn, raised, 0.4)],
    dot: token(el, "--line-strong", "#cfcfc9"),
    future: mixHex(t(3), raised, 0.25),
  };
}

/**
 * Runs a draw function: once (reduced motion, nothing moving) or about 12 times a second while mounted, and again as
 * the theme changes: what it draws reads the theme's colors, and a still one would keep the old ones.
 */
export function useCanvas(
  draw: (ctx: CanvasRenderingContext2D, canvas: HTMLCanvasElement, t: number) => void,
  moving: boolean,
) {
  const ref = useRef<HTMLCanvasElement>(null);
  const fn = useRef(draw);
  fn.current = draw;
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext?.("2d");
    if (!canvas || !ctx) return;
    const still = reduced();
    const paint = () => fn.current(ctx, canvas, artTime(still));
    paint();
    if (!moving || still) return;
    const timer = setInterval(() => {
      if (!outOfSight() && canvas.isConnected) paint();
    }, 80);
    return () => clearInterval(timer);
  });
  useEffect(() => {
    const canvas = ref.current;
    const ctx = canvas?.getContext?.("2d");
    if (!canvas || !ctx || typeof MutationObserver === "undefined") return;
    const theme = new MutationObserver(() => fn.current(ctx, canvas, artTime()));
    theme.observe(document.documentElement, { attributes: true, attributeFilter: PAINT_ATTRS });
    return () => theme.disconnect();
  }, []);
  return ref;
}

/**
 * One routine run as a single pixel mark (4×4 cells, 8px): dithered in the
 * agent's own tones when it went fine, the danger tone when it failed, a
 * pale square when it said nothing new or is still to come. Decorative: the
 * caller gives the words (a button's `aria-label`).
 */
export function RunMark({
  color = "sky",
  status = "next",
  className,
}: {
  color?: AgentColor;
  status?: RunPixelStatus | "next";
  className?: string;
}) {
  const N = 4;
  const ref = useCanvas((ctx, canvas) => {
    const p = paletteFor(canvas, color);
    const tones = bodyTones(color);
    const next = [p.future, tones[4] ?? p.future];
    const pal =
      status === "ok"
        ? p.ok
        : status === "failed"
          ? p.failed
          : status === "skipped"
            ? p.skipped
            : status === "silent"
              ? p.silent
              : next;
    ctx.clearRect(0, 0, N, N);
    column(ctx, 0, N, N, N - 1, pal);
  }, false);
  return (
    <canvas
      ref={ref}
      className={cx("ac-run-mark", className)}
      data-status={status}
      width={N}
      height={N}
      style={{ width: N * CELL, height: N * CELL }}
    />
  );
}

/** A day of an agent's month: its runs and how many failed. */
export interface MonthDay {
  day: number;
  runs: number;
  failed: number;
}

/**
 * An agent's month in pixels (its Atividade tab): a dithered column per day in the agent's tones, as tall as
 * that day's runs over the busiest day's; a day with a failure wears a cap in the danger tone; a day without
 * runs, and every day to come, is a dot on the line. Decorative: the caller gives the words.
 */
export function MonthRuns({
  days,
  today,
  perDay,
  color = "sky",
  className,
}: {
  /** Days in the month. */
  days: number;
  /** Today's day of the month: later days are still to come. */
  today: number;
  /** Only the days with runs. */
  perDay: readonly MonthDay[];
  color?: AgentColor;
  className?: string;
}) {
  const ROWS = 40;
  const ref = useCanvas((ctx, canvas) => {
    const w = Math.max(days * 3, Math.round(canvas.clientWidth / CELL) || days * 8);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== ROWS) canvas.height = ROWS;
    const p = paletteFor(canvas, color);
    ctx.clearRect(0, 0, w, ROWS);
    const byDay = new Map(perDay.map((d) => [d.day, d]));
    const max = Math.max(1, ...perDay.map((d) => d.runs));
    const slot = w / days;
    const colW = Math.max(2, Math.floor(slot * 0.62));
    const base = ROWS - 1;
    for (let d = 1; d <= days; d++) {
      const x0 = Math.round((d - 1) * slot + (slot - colW) / 2);
      const day = byDay.get(d);
      if (d > today || !day || day.runs === 0) {
        ctx.fillStyle = p.dot;
        ctx.fillRect(x0 + Math.floor(colW / 2), base, 1, 1);
        continue;
      }
      const h = Math.max(2, Math.round((day.runs / max) * (ROWS - 5)));
      column(ctx, x0, colW, h, base, p.ok);
      if (day.failed > 0) column(ctx, x0, colW, 2, base - h - 1, p.failed);
    }
  }, false);
  return <canvas ref={ref} className={cx("ac-month-runs", className)} />;
}

/**
 * An agent's browser steps in pixels: one dithered column per
 * step in the agent's tones, as a routine's runs. The height says what it was: an open the whole
 * column, reading most of it, an action a stub, a print two cells; a failure the whole column in
 * the danger tone.
 */
export type BrowserPixelKind = "open" | "read" | "act" | "shot" | "failed";

function browserPalette(el: Element, color: AgentColor): Record<BrowserPixelKind, string[]> {
  const t = bodyTones(color).map((x) => x ?? "#888888");
  const raised = token(el, "--raised", "#ffffff");
  const danger = token(el, "--danger", "#b42a20");
  const at = (i: number) => t[i] ?? "#888888";
  return {
    open: [at(0), at(1), at(2)],
    read: [at(1), at(2), at(3)],
    act: [at(2), at(3), at(4)],
    shot: [mixHex(at(3), raised, 0.35), at(4)],
    failed: [danger, danger, mixHex(danger, raised, 0.45)],
  };
}

const BROWSER_HEIGHT: Record<BrowserPixelKind, number> = { open: 1, read: 0.7, act: 0.4, shot: 0, failed: 1 };
const browserRows = (kind: BrowserPixelKind, rows: number) =>
  kind === "shot" ? 2 : Math.max(3, Math.round(BROWSER_HEIGHT[kind] * rows));

/** The steps in order, oldest left (the card's header). */
export function BrowserStrip({
  kinds,
  color = "sky",
  rows: ROWS = 10,
  className,
}: {
  kinds: BrowserPixelKind[];
  color?: AgentColor;
  /** Its height in pixels: 7 sits on one line of text. */
  rows?: number;
  className?: string;
}) {
  const W = 3;
  const GAP = 1;
  const width = Math.max(1, kinds.length * (W + GAP) - GAP);
  const ref = useCanvas((ctx, canvas) => {
    const pal = browserPalette(canvas, color);
    ctx.clearRect(0, 0, width, ROWS);
    kinds.forEach((k, i) => {
      column(ctx, i * (W + GAP), W, browserRows(k, ROWS), ROWS - 1, pal[k]);
    });
  }, false);
  return (
    <canvas
      ref={ref}
      className={cx("ac-run-strip", className)}
      width={width}
      height={ROWS}
      style={{ width: width * CELL, height: ROWS * CELL }}
    />
  );
}

/** One step's column, marking its line in the list. */
export function BrowserMark({
  kind,
  color = "sky",
  className,
}: {
  kind: BrowserPixelKind;
  color?: AgentColor;
  className?: string;
}) {
  const W = 3;
  const ROWS = 7;
  const ref = useCanvas((ctx, canvas) => {
    ctx.clearRect(0, 0, W, ROWS);
    column(ctx, 0, W, browserRows(kind, ROWS), ROWS - 1, browserPalette(canvas, color)[kind]);
  }, false);
  return (
    <canvas
      ref={ref}
      className={cx("ac-run-mark", className)}
      width={W}
      height={ROWS}
      style={{ width: W * CELL, height: ROWS * CELL }}
    />
  );
}

/**
 * Acceptance criteria as pixel blocks: one block per
 * criterion, done ones dithered in the assignee's tones (an agent's color;
 * a person or nobody: neutral ink), open ones a dotted outline.
 */
export function CriteriaPixels({
  done,
  color,
  className,
}: {
  done: boolean[];
  color?: AgentColor | null;
  className?: string;
}) {
  const W = 5;
  const H = 4;
  const G = 1;
  const width = Math.max(1, done.length * (W + G) - G);
  const ref = useCanvas((ctx, canvas) => {
    const raised = token(canvas, "--raised", "#ffffff");
    const ink = token(canvas, "--ink", "#151514");
    const tones = color ? bodyTones(color) : null;
    const t = (i: number) => tones?.[i] ?? "#888888";
    const pal = tones
      ? [t(1), t(2), t(3)]
      : [mixHex(ink, raised, 0.1), mixHex(ink, raised, 0.3), mixHex(ink, raised, 0.5)];
    // Open: a quiet solid block, so the row reads as slots to fill (not noise).
    const open = mixHex(raised, ink, 0.1);
    ctx.clearRect(0, 0, width, H);
    done.forEach((d, k) => {
      const x0 = k * (W + G);
      if (d) column(ctx, x0, W, H, H - 1, pal);
      else {
        ctx.fillStyle = open;
        ctx.fillRect(x0, 0, W, H);
      }
    });
  }, false);
  return (
    <canvas
      ref={ref}
      className={cx("ac-crit-pixels", className)}
      width={width}
      height={H}
      style={{ width: width * CELL, height: H * CELL }}
    />
  );
}

/** A plan cell's side in canvas pixels (square), and the gap between cells. */
export const STRIP_CELL = 7;
export const STRIP_GAP = 2;

/** A plan item's cell in the strip: done, doing, waiting for a person, stopped with the computer, dropped, to do. */
export type PlanStripCell = "done" | "doing" | "waiting" | "stopped" | "dropped" | "todo";

/**
 * One pixel of a plan cell (`null`: left empty), in the agent's tones
 * (`bodyTones`: 0 deep … 4 lightest). `t` in seconds, or null when still.
 * Every kind but dropped fills the whole square, so cells never change size.
 */
export function planCellPixel(
  kind: PlanStripCell,
  color: AgentColor,
  x: number,
  y: number,
  index = 0,
  t: number | null = null,
): { color: string; alpha: number } | null {
  const tones = bodyTones(color);
  const tone = (i: number) => tones[i] ?? "#888888";
  const last = STRIP_CELL - 1;
  const edge = x === 0 || y === 0 || x === last || y === last;
  const b = BAYER[((y & 3) << 2) | (x & 3)] ?? 0.5;
  const faint = { color: tone(3), alpha: 0.28 };
  switch (kind) {
    case "done": {
      const f = 1 - y / last;
      return { color: tone(1 + Math.min(2, Math.floor(f * 2 + b))), alpha: 1 };
    }
    case "doing": {
      const w = t == null ? 0.6 : (Math.sin(t * 4 - x * 0.7 + index) + 1) / 2;
      if (w + b * 0.8 > 0.7) return { color: tone(2 + Math.min(2, Math.floor((w + b) * 1.5))), alpha: 1 };
      return faint;
    }
    case "waiting":
      if (edge) return { color: tone(2), alpha: t == null ? 1 : 0.7 + 0.3 * ((Math.sin(t * 3) + 1) / 2) };
      return faint;
    case "stopped":
      if (edge) return { color: tone(2), alpha: 0.5 };
      return faint;
    case "dropped":
      return (x + y) % 3 === 0 ? { color: tone(3), alpha: 0.3 } : null;
    default:
      return faint;
  }
}

/**
 * A mission's plan as a pixel strip: one square
 * cell per checklist item, all the same size, in the agent's own tones. To do
 * is a faint solid cell, doing an animated dithered one, done a full dithered
 * one, waiting for a person a faint cell outlined in the agent's mid tone
 * (a slow pulse), stopped with the computer the same outline, still and dim,
 * and dropped a faint diagonal (the only broken-up look; callers usually
 * leave dropped items out). The caller gives the words: `label` on
 * `role="img"`, and `titles` (one per cell) for each cell's tooltip.
 */
export function PlanStrip({
  cells,
  color = "sky",
  label,
  titles,
  className,
}: {
  cells: PlanStripCell[];
  color?: AgentColor;
  /** "4 de 12 itens prontos". */
  label: string;
  /** Each cell's tooltip ("Push · esperando você"), in order. */
  titles?: (string | null | undefined)[];
  className?: string;
}) {
  const n = Math.max(1, cells.length);
  const width = n * STRIP_CELL + (n - 1) * STRIP_GAP;
  const moving = cells.includes("doing") || cells.includes("waiting");
  const ref = useCanvas((ctx, _canvas, t) => {
    const still = reduced();
    ctx.clearRect(0, 0, width, STRIP_CELL);
    cells.forEach((kind, i) => {
      const x0 = i * (STRIP_CELL + STRIP_GAP);
      for (let y = 0; y < STRIP_CELL; y++)
        for (let x = 0; x < STRIP_CELL; x++) {
          const px = planCellPixel(kind, color, x, y, i, still ? null : t);
          if (!px) continue;
          ctx.globalAlpha = px.alpha;
          ctx.fillStyle = px.color;
          ctx.fillRect(x0 + x, y, 1, 1);
        }
    });
    ctx.globalAlpha = 1;
  }, moving);
  const hints = titles?.some(Boolean) ? titles : null;
  return (
    <span className={cx("ac-plan-strip", className)} role="img" aria-label={label}>
      {/* Height follows the width (the canvas's own ratio), so a long plan scales down whole. */}
      <canvas ref={ref} width={width} height={STRIP_CELL} style={{ width: width * CELL }} />
      {hints && (
        <span className="ac-plan-strip__hits" aria-hidden="true">
          {cells.map((kind, i) => (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: cells are positional
              key={i}
              data-cell={kind}
              title={hints[i] ?? undefined}
              style={{
                left: `${((i * (STRIP_CELL + STRIP_GAP)) / width) * 100}%`,
                width: `${(STRIP_CELL / width) * 100}%`,
              }}
            />
          ))}
        </span>
      )}
    </span>
  );
}

/**
 * A thin edge of the agent's pixel sky: two rows
 * of its tones drifting slowly along the top of a card, its identity there. `muted` greys
 * it (a person is in control). Decorative.
 */
export function SkyStrip({
  color = "sky",
  muted = false,
  moving = true,
  className,
}: {
  color?: AgentColor;
  muted?: boolean;
  moving?: boolean;
  className?: string;
}) {
  const ref = useCanvas((ctx, canvas, t) => {
    const w = Math.max(8, Math.ceil(canvas.clientWidth / 3) || 120);
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== 2) canvas.height = 2;
    // Its holder's own ground: inside a raised container (a dialog) the strip itself reads one step up (`--raised-2`).
    const surface = token(canvas.parentElement ?? canvas, "--raised", "#ffffff");
    const dark = document.documentElement.dataset.theme === "dark";
    const [top, bottom] = gradientOf(color);
    const pal = dark
      ? [surface, mixHex(surface, bottom, 0.45), mixHex(bottom, top, 0.35), mixHex(top, bottom, 0.2)]
      : [surface, mixHex(surface, top, 0.35), mixHex(surface, top, 0.7), top];
    const last = pal.length - 1;
    for (let y = 0; y < 2; y++)
      for (let x = 0; x < w; x++) {
        const u = x / w;
        const f = Math.min(
          1,
          Math.max(0, 0.42 + 0.22 * Math.sin(u * 9 - t * 0.8) + 0.16 * Math.sin(u * 23 + t * 1.3) + (y ? -0.1 : 0.1)),
        );
        const s = f * last;
        const b = Math.floor(s);
        ctx.fillStyle = pal[Math.min(last, s - b > (BAYER[((y & 3) << 2) | (x & 3)] ?? 0.5) ? b + 1 : b)] ?? surface;
        ctx.fillRect(x, y, 1, 1);
      }
  }, moving);
  return <canvas ref={ref} className={cx("ac-sky-strip", muted && "is-muted", className)} />;
}
