import { describe, expect, test } from "bun:test";
import { drawAgent } from "@agenteschat/ui/agent/engine";
import { argb, drawingNumbers } from "../src/agent/drawing-numbers";
import { framedLayout, poseFor, seedOf } from "../src/agent/poses";
import { asCtx, type CompiledOp, compile, type PathCmd, RecordingContext } from "../src/agent/recorder";

/** Reads a drawing's numbers back into its commands, in the order Android's own drawer does (`Drawing.kt`). */
function read(numbers: Float32Array) {
  let at = 0;
  const next = () => {
    if (at >= numbers.length) throw new Error("read past the end");
    return numbers[at++] as number;
  };
  const color = () => {
    const high = next();
    return ((high << 16) | next()) >>> 0;
  };
  const box = () => ({ x: next(), y: next(), w: next(), h: next() });
  const path = (): PathCmd[] =>
    Array.from({ length: next() }, (): PathCmd => {
      switch (next()) {
        case 0:
          return { k: "M", x: next(), y: next() };
        case 1:
          return { k: "L", x: next(), y: next() };
        case 2:
          return { k: "C", x1: next(), y1: next(), x2: next(), y2: next(), x: next(), y: next() };
        case 3:
          return { k: "Q", x1: next(), y1: next(), x: next(), y: next() };
        case 4:
          return { k: "Z" };
        case 5:
          return { k: "RR", ...box(), r: [next(), next(), next(), next()] };
        case 6:
          return { k: "A", ...box(), start: next(), sweep: next() };
        default:
          throw new Error("no such path command");
      }
    });
  const size = { width: next(), height: next(), px: next() };
  const ops: unknown[] = [];
  while (at < numbers.length) {
    const kind = next();
    if (kind === 0) ops.push({ op: "save" });
    else if (kind === 1) ops.push({ op: "restore" });
    else if (kind === 2) ops.push({ op: "translate", x: next(), y: next() });
    else if (kind === 3) ops.push({ op: "scale", x: next(), y: next() });
    else if (kind === 4) ops.push({ op: "rotate", degrees: next() });
    else if (kind === 5) {
      const tone = color();
      ops.push({ op: "rects", color: tone, rects: Array.from({ length: next() * 4 }, next) });
    } else if (kind === 6) ops.push({ op: "fill", color: color(), path: path() });
    else if (kind === 7)
      ops.push({ op: "stroke", color: color(), width: next(), cap: next(), join: next(), path: path() });
    else if (kind === 8) ops.push({ op: "clip", path: path() });
    else throw new Error("no such command");
  }
  return { size, ops };
}

const CAPS = { butt: 0, round: 1, square: 2 };
const JOINS = { miter: 0, round: 1, bevel: 2 };

/** Every number inside as a 32-bit float holds it. */
function floats<T>(v: T): T {
  if (typeof v === "number") return Math.fround(v) as T;
  if (Array.isArray(v)) return v.map(floats) as T;
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, floats(x)])) as T;
  return v;
}

/** What a command reads back as: its numbers as 32-bit floats hold them, its colour as ARGB. */
function asRead(op: CompiledOp): unknown {
  const read = floats(op);
  if (read.op === "stroke") return { ...read, color: argb(read.color), cap: CAPS[read.cap], join: JOINS[read.join] };
  return "color" in read ? { ...read, color: argb(read.color) } : read;
}

describe("a drawing as numbers", () => {
  test("a colour is its ARGB value, however the engine writes it", () => {
    expect(argb("#1f6feb")).toBe(0xff1f6feb);
    expect(argb("#fff")).toBe(0xffffffff);
    expect(argb("rgba(31,111,235,0.5)")).toBe(0x801f6feb);
    expect(argb("rgb(0, 0, 0)")).toBe(0xff000000);
    expect(argb("rgba(1, 2, 3, 0)")).toBe(0x00010203);
  });

  test("it opens with its size in the screen's pixels, and how many make a point", () => {
    expect(Array.from(drawingNumbers(28, 28, 2.625, []))).toEqual([74, 74, 2.625]);
    expect(Array.from(drawingNumbers(50, 24, 3, [{ op: "save" }]))).toEqual([150, 72, 3, 0]);
  });

  test("every command reads back as it was", () => {
    const path: PathCmd[] = [
      { k: "M", x: 1, y: 2 },
      { k: "L", x: 3, y: 4 },
      { k: "C", x1: 1, y1: 2, x2: 3, y2: 4, x: 5, y: 6 },
      { k: "Q", x1: 1, y1: 2, x: 3, y: 4 },
      { k: "RR", x: 1, y: 2, w: 30, h: 40, r: [1, 2, 3, 4] },
      { k: "A", x: 1, y: 2, w: 30, h: 40, start: 90, sweep: -120 },
      { k: "Z" },
    ];
    const ops: CompiledOp[] = [
      { op: "save" },
      { op: "translate", x: 0.5, y: -2 },
      { op: "scale", x: 0.25, y: 0.5 },
      { op: "rotate", degrees: 12.5 },
      { op: "clip", path },
      { op: "rects", color: "#0a0b0c", rects: [0, 1, 2, 3, 4, 5, 6, 7] },
      { op: "fill", color: "rgba(255,0,0,0.25)", path },
      { op: "stroke", color: "#abcdef", width: 1.5, cap: "round", join: "bevel", path },
      { op: "restore" },
    ];
    expect(read(drawingNumbers(10, 10, 2, ops)).ops).toEqual(ops.map(asRead));
  });

  test("a whole turn is two halves, since in one arc it is nothing", () => {
    const whole: CompiledOp[] = [
      {
        op: "fill",
        color: "#000000",
        path: [{ k: "A", x: 0, y: 0, w: 8, h: 8, start: 0, sweep: -360 }, { k: "Z" }],
      },
    ];
    expect(read(drawingNumbers(8, 8, 1, whole)).ops).toEqual([
      {
        op: "fill",
        color: 0xff000000,
        path: [
          { k: "A", x: 0, y: 0, w: 8, h: 8, start: 0, sweep: -180 },
          { k: "A", x: 0, y: 0, w: 8, h: 8, start: -180, sweep: -180 },
          { k: "Z" },
        ],
      },
    ]);
  });

  test("a real face at work reads back whole, frame after frame", () => {
    for (const t of [0.4, 1.7, 3.3]) {
      const box = framedLayout(50, true);
      const rec = new RecordingContext();
      drawAgent(asCtx(rec), box.x * 3, box.y * 3, box.inner * 3, {
        color: "teal",
        eyes: "round",
        cells: box.cells,
        pose: poseFor("run", t, seedOf("someone"), false),
      });
      const ops = compile(rec.commands);
      expect(ops.length).toBeGreaterThan(10);
      expect(read(drawingNumbers(50, 50, 3, ops)).ops).toEqual(ops.map(asRead));
    }
  });
});
