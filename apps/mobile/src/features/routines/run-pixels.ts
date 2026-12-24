import type { RunStatus } from "@agenteschat/client/lib/routine-view";
import { AGENT_GRADIENTS, type AgentColorName, bodyTones, mixHex } from "@agenteschat/ui/agent/engine";
import { CellGrid, type CellRun, column } from "../browser/trail-pixels";

/**
 * A routine's runs in pixels on the phone, the web's drawing (`RunStrip` in `@agenteschat/ui` `RunPixels.tsx`) as cell
 * lists a Skia canvas replays (./RunPixels.tsx): each run a dithered column in the agent's tones as tall as its cost
 * (`weight`), nothing new a stub, a failure in the danger tone, a skip a short warm one; a run at work flickers in the
 * sky's light. Same grid, tones and Bayer order as the web. Pure TypeScript, so it runs in `bun test`.
 */

export type { CellRun };

/** Points per cell (the web's 2 px cells). */
export const RUN_CELL = 2;

/** A finished run as a pixel (`runPixels`): its status, its cost as a share (0–1) and when. */
export interface RunPixel {
  status: RunStatus;
  weight?: number;
  at: string;
}

/** The surface, the danger and warm tones and the dots' tone, as six-digit hex (the mixer reads six digits). */
export interface RunTones {
  raised: string;
  danger: string;
  warn: string;
  dot: string;
}

interface Palette {
  ok: string[];
  silent: string[];
  failed: string[];
  skipped: string[];
  dot: string;
}

function paletteFor(color: AgentColorName, tones: RunTones): Palette {
  const t = bodyTones(color);
  const at = (i: number) => t[i] ?? "#888888";
  return {
    ok: [at(1), at(1), at(2), at(3)],
    silent: [mixHex(at(3), tones.raised, 0.35), at(4)],
    failed: [tones.danger, tones.danger, mixHex(tones.danger, tones.raised, 0.45)],
    skipped: [tones.warn, mixHex(tones.warn, tones.raised, 0.4)],
    dot: tones.dot,
  };
}

function drawRun(out: CellGrid, p: Palette, x0: number, w: number, rows: number, base: number, run: RunPixel) {
  const tall = (min: number) => Math.max(min, Math.round(min + (run.weight ?? 1) * (rows - min)));
  if (run.status === "ok") column(out, x0, w, tall(Math.ceil(rows * 0.4)), base, p.ok);
  else if (run.status === "silent") column(out, x0, w, 2, base, p.silent);
  else if (run.status === "failed") column(out, x0, w, rows, base, p.failed);
  else column(out, x0, w, Math.ceil(rows * 0.4), base, p.skipped);
}

/** A run in progress: cells arriving in the sky's light end, flickering (`t` in seconds). */
function drawWorking(out: CellGrid, x0: number, w: number, rows: number, base: number, t: number) {
  const [top, bottom] = AGENT_GRADIENTS.sky;
  const sky = [bottom, top, mixHex(top, "#ffffff", 0.5)];
  const h = 3 + Math.round((Math.sin(t * 5) + 1) * ((rows - 3) / 2));
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      if ((x * 7 + y * 13 + Math.floor(t * 12)) % 5 === 0) continue;
      out.put(x0 + x, base - y, sky[Math.min(2, Math.floor((y / h) * 3))] ?? bottom);
    }
}

// ── The strip (a row, the last runs) ────────────────────────────────────────

const COLUMN_W = 3;
const COLUMN_GAP = 1;
/** The strip's height in cells. */
export const STRIP_ROWS = 10;

/** The strip's width in cells for that many slots. */
export const stripWidth = (slots: number) => slots * (COLUMN_W + COLUMN_GAP) - COLUMN_GAP;

/**
 * The last runs as columns, oldest left; empty slots are a dot on the line. `runs` newest first (as the API sends
 * them); `running`: the newest slot shows a run in progress at `t` seconds.
 */
export function stripCells(
  runs: readonly RunPixel[],
  color: AgentColorName,
  tones: RunTones,
  { slots, running = false, t = 0 }: { slots: number; running?: boolean; t?: number },
): CellRun[] {
  const p = paletteFor(color, tones);
  const out = new CellGrid();
  const shown = runs.slice(0, slots - (running ? 1 : 0)).reverse();
  const pad = slots - shown.length - (running ? 1 : 0);
  for (let i = 0; i < pad; i++) out.put(i * (COLUMN_W + COLUMN_GAP) + 1, STRIP_ROWS - 1, p.dot);
  shown.forEach((run, j) => {
    drawRun(out, p, (pad + j) * (COLUMN_W + COLUMN_GAP), COLUMN_W, STRIP_ROWS, STRIP_ROWS - 1, run);
  });
  if (running) drawWorking(out, (slots - 1) * (COLUMN_W + COLUMN_GAP), COLUMN_W, STRIP_ROWS, STRIP_ROWS - 1, t);
  return out.runs();
}

/**
 * The run a finger picked at `x` points across a strip of `slots` (`stripCells`): the nearest drawn run's index in the
 * runs (newest first), `-1` for the run in progress, null with none drawn. A finger is wider than a column, so a tap
 * between columns or on the empty dots still lands on the nearest run.
 */
export function stripRunAt(x: number, count: number, slots: number, running: boolean): number | null {
  const shown = Math.min(count, slots - (running ? 1 : 0));
  const drawn = shown + (running ? 1 : 0);
  if (drawn === 0) return null;
  const slot = Math.floor(x / ((COLUMN_W + COLUMN_GAP) * RUN_CELL));
  const k = Math.min(drawn - 1, Math.max(0, slot - (slots - drawn)));
  return running && k === drawn - 1 ? -1 : shown - 1 - k;
}
