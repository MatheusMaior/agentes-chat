import type { Ctx2D } from "../agent/engine.js";

/**
 * What a usage poster draws with (`posters.ts`): a canvas on the web, a Skia surface on the phone. Every length is in
 * the poster's own pixels.
 */
export interface Pen {
  rect(x: number, y: number, w: number, h: number, color: string): void;
  /** Many of one colour: x, y, width and height, one after the other. */
  rects(rects: readonly number[], color: string): void;
  /** A closed shape: x and y, one after the other. */
  shape(points: readonly number[], color: string): void;
  /** `y` is the baseline. */
  text(words: string, x: number, y: number, style: PenText): void;
  measure(words: string, style: Pick<PenText, "font" | "weight" | "size" | "track">): number;
  /** The agent engine's own drawing, from (x, y). */
  agent(x: number, y: number, paint: (ctx: Ctx2D) => void): void;
  /** Whole pixels, each `px` wide. */
  pixels(art: PixelArt, x: number, y: number, px: number): void;
  /** Everything `paint` draws, moved, scaled, faded or cut to a box. */
  group(o: PenGroup, paint: () => void): void;
  /** What is drawn so far, to stamp again: a reflection. */
  shot(): Shot;
  stamp(shot: Shot, from: Box, to: Box, alpha: number): void;
}

export interface PenText {
  font: PenFont;
  weight: number;
  size: number;
  color: string;
  align?: "left" | "center" | "right";
  alpha?: number;
  /** Space between letters. */
  track?: number;
}
/** The product's faces: its words, its code's, its wordmark's and its dot matrix. */
export type PenFont = "sans" | "mono" | "brand" | "dot";

export interface PenGroup {
  x?: number;
  y?: number;
  scale?: number;
  alpha?: number;
  clip?: Box;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A picture of whole pixels, little-endian RGBA. The same object every time, so a pen keeps what it made of it. */
export interface PixelArt {
  w: number;
  h: number;
  data: Uint32Array;
}

/** What `shot` gave: only the pen that took it reads it. */
export type Shot = { readonly shot: unknown };

/** How far under its own place the dot face's middle dot stands on the line, of the size. */
export const DOT_DROP = 0.3;
/**
 * A number in the dot face. Its full stop is a cross, which between two digits reads as a plus: its middle dot, a
 * single square, stands on the line in its place.
 */
export function dotNumber(pen: Pick<Pen, "text" | "measure">, words: string, x: number, y: number, style: PenText) {
  const parts = words.split(".");
  if (parts.length === 1) return pen.text(words, x, y, style);
  const width = pen.measure(words, style);
  const left = style.align === "center" ? x - width / 2 : style.align === "right" ? x - width : x;
  const at: PenText = { ...style, align: "left" };
  let before = "";
  parts.forEach((part, i) => {
    const place = left + (before ? pen.measure(before, at) + (at.track ?? 0) : 0);
    if (part) pen.text(part, place, y, at);
    if (i === parts.length - 1) return;
    before += part;
    pen.text("·", left + (before ? pen.measure(before, at) + (at.track ?? 0) : 0), y + at.size * DOT_DROP, at);
    before += ".";
  });
}
