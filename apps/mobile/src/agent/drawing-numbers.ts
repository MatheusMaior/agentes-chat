import type { CompiledOp, PathCmd } from "./recorder";

/**
 * A recorded drawing (./recorder.ts) as plain numbers, for the drawer Android has of its own (`Drawing.kt` in
 * `modules/app-perf`, which reads them in this order): its width and height in device pixels and how many of those make
 * a point, then each command, its kind first and what that kind takes after it. One call hands a whole frame over,
 * where building it on a Skia canvas from here took a call for each of its hundreds of cells. The rings' drawings are
 * saved as these numbers: a change to what they mean raises `RING_FORMAT` (src/features/push-faces/plan.ts).
 */
export const OP: Record<CompiledOp["op"], number> = {
  save: 0,
  restore: 1,
  translate: 2,
  scale: 3,
  rotate: 4,
  rects: 5,
  fill: 6,
  stroke: 7,
  clip: 8,
};
export const PATH: Record<PathCmd["k"], number> = { M: 0, L: 1, C: 2, Q: 3, Z: 4, RR: 5, A: 6 };
const CAP: Record<CanvasLineCap, number> = { butt: 0, round: 1, square: 2 };
const JOIN: Record<CanvasLineJoin, number> = { miter: 0, round: 1, bevel: 2 };

const BLACK = 0xff000000;
const KEPT_COLORS = 400;
const colors = new Map<string, number>();

/** A colour as the recorder writes it ("#rgb", "#rrggbb", "rgba(…)") → ARGB in 32 bits, never negative. */
export function argb(color: string): number {
  const known = colors.get(color);
  if (known !== undefined) return known;
  const value = parsed(color);
  if (colors.size >= KEPT_COLORS) colors.clear();
  colors.set(color, value);
  return value;
}

function parsed(color: string): number {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    return (BLACK | Number.parseInt(full, 16)) >>> 0;
  }
  const parts = /^rgba?\(([^,]+),([^,]+),([^,)]+)(?:,([^)]+))?\)$/.exec(color.replace(/\s/g, ""));
  if (!parts) return BLACK;
  const byte = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  const [r, g, b] = [byte(Number(parts[1])), byte(Number(parts[2])), byte(Number(parts[3]))];
  const a = byte(Number(parts[4] ?? 1) * 255);
  return ((a << 24) | (r << 16) | (g << 8) | b) >>> 0;
}

// Written into one array that only grows, then copied out at its length.
let room = new Float32Array(4096);
let used = 0;

function need(more: number) {
  if (used + more <= room.length) return;
  const larger = new Float32Array(Math.max(room.length * 2, used + more));
  larger.set(room.subarray(0, used));
  room = larger;
}

/** Two halves: a 32-bit float holds a whole number up to 24 bits. */
function putColor(color: string) {
  const value = argb(color);
  room[used++] = value >>> 16;
  room[used++] = value & 0xffff;
}

function putPath(path: readonly PathCmd[]) {
  // The longest command takes nine, and a whole turn is written as two arcs.
  need(1 + path.length * 14);
  const count = used++;
  let commands = path.length;
  for (const c of path) {
    room[used++] = PATH[c.k];
    switch (c.k) {
      case "M":
      case "L":
        room[used++] = c.x;
        room[used++] = c.y;
        break;
      case "C":
        room[used++] = c.x1;
        room[used++] = c.y1;
        room[used++] = c.x2;
        room[used++] = c.y2;
        room[used++] = c.x;
        room[used++] = c.y;
        break;
      case "Q":
        room[used++] = c.x1;
        room[used++] = c.y1;
        room[used++] = c.x;
        room[used++] = c.y;
        break;
      case "RR":
        room[used++] = c.x;
        room[used++] = c.y;
        room[used++] = c.w;
        room[used++] = c.h;
        for (const r of c.r) room[used++] = r;
        break;
      case "A": {
        // A whole turn in one arc collapses: two halves, as on Skia's canvas (`buildPath`).
        const whole = Math.abs(c.sweep) >= 360;
        const sweep = whole ? Math.sign(c.sweep) * 180 : c.sweep;
        putArc(c, c.start, sweep);
        if (whole) {
          commands += 1;
          room[used++] = PATH.A;
          putArc(c, c.start + sweep, sweep);
        }
        break;
      }
    }
  }
  room[count] = commands;
}

function putArc(c: { x: number; y: number; w: number; h: number }, start: number, sweep: number) {
  room[used++] = c.x;
  room[used++] = c.y;
  room[used++] = c.w;
  room[used++] = c.h;
  room[used++] = start;
  room[used++] = sweep;
}

/** `ops` for a picture of `width` by `height` points on a screen of `px` device pixels to one. */
export function drawingNumbers(width: number, height: number, px: number, ops: readonly CompiledOp[]): Float32Array {
  used = 0;
  need(3);
  room[used++] = Math.max(1, Math.round(width * px));
  room[used++] = Math.max(1, Math.round(height * px));
  room[used++] = px;
  for (const op of ops) {
    need(8);
    room[used++] = OP[op.op];
    switch (op.op) {
      case "translate":
      case "scale":
        room[used++] = op.x;
        room[used++] = op.y;
        break;
      case "rotate":
        room[used++] = op.degrees;
        break;
      case "rects": {
        const cells = op.rects;
        putColor(op.color);
        room[used++] = cells.length / 4;
        need(cells.length);
        for (let i = 0; i < cells.length; i++) room[used++] = cells[i] as number;
        break;
      }
      case "fill":
        putColor(op.color);
        putPath(op.path);
        break;
      case "stroke":
        putColor(op.color);
        room[used++] = op.width;
        room[used++] = CAP[op.cap] ?? 0;
        room[used++] = JOIN[op.join] ?? 0;
        putPath(op.path);
        break;
      case "clip":
        putPath(op.path);
        break;
    }
  }
  return room.slice(0, used);
}
