import { WORK_AURA, workAuraColors, workAuraStops, workAuraWidth } from "@agenteschat/ui/agent/aura";
import type { GroupBlock } from "@agenteschat/ui/agent/group";
import { argb } from "./drawing-numbers";

/** One of an aura's two rounded edges: its box, and its corners' radii clockwise from the top left. */
export interface AuraEdge {
  x: number;
  y: number;
  width: number;
  height: number;
  corners: GroupBlock["corners"];
}

/** Where a face's aura stands: a canvas centred on the face, for a tile of `side` in its frame of `size`. */
export function auraLayout(size: number, side: number) {
  const width = workAuraWidth(side);
  // A point past the line on each side for its smoothed edge.
  const box = Math.ceil(side + width * 2) + 2;
  const at = (size - box) / 2;
  return { width, box, left: at, top: at };
}

/**
 * The line of a face's aura in the middle of its `box`: the tile's own edge, and that edge grown by the line's `width`,
 * the corners with it (30% of the side, as the face's, or half of it for a `round` one).
 */
export function tileAura(
  side: number,
  width: number,
  box: number,
  round: boolean,
): Record<"inner" | "outer", AuraEdge> {
  const grown = (by: number): AuraEdge => {
    const s = side + by * 2;
    const r = (round ? side / 2 : side * 0.3) + by;
    return { x: (box - s) / 2, y: (box - s) / 2, width: s, height: s, corners: [r, r, r, r] };
  };
  return { inner: grown(0), outer: grown(width) };
}

/**
 * The aura of one block of a group's picture (`groupBlocks`): the line right outside it, its corners with it, and never
 * wider than the air to the next block, so it reads round the one at work alone.
 */
export function blockAura(block: GroupBlock, air: number) {
  const width = Math.min(workAuraWidth(Math.min(block.width, block.height)), air);
  const grown = (by: number) => ({
    x: block.left - by,
    y: block.top - by,
    width: block.width + by * 2,
    height: block.height + by * 2,
    corners: block.corners.map((r) => r + by) as GroupBlock["corners"],
  });
  return { width, inner: grown(0), outer: grown(width) };
}

/** What an aura is, whatever draws it. */
export interface Aura {
  /** The line's outer edge (the face's tile grown by its width, the corners with it) and its inner one, the tile's. */
  outer: AuraEdge;
  inner: AuraEdge;
  /** The line's colour, and the running light's sweep. */
  glow: string;
  stops: ReturnType<typeof workAuraStops>;
  /** The face's centre, which the light runs round. */
  cx: number;
  cy: number;
  /** Where on the lap this one starts, in seconds: two side by side never run in step. */
  phase: number;
}

/** An aura in its agent's own tones, on a line between two edges, its light round (`cx`, `cy`). */
export function auraOf(
  color: string,
  dark: boolean,
  { outer, inner }: { outer: AuraEdge; inner: AuraEdge },
  cx: number,
  cy: number,
  phase: number,
): Aura {
  const tones = workAuraColors(color, dark);
  return { outer, inner, glow: tones.glow, stops: workAuraStops(tones), cx, cy, phase };
}

/** `color` at `alpha`, as ARGB. */
const faded = (color: string, alpha: number) => ((argb(color) & 0xffffff) | (Math.round(alpha * 255) << 24)) >>> 0;

/** An aura as the numbers Android's own view reads, in this order (`Aura` in `modules/app-perf`'s `Auras.kt`). */
export function auraNumbers({ outer, inner, glow, stops, cx, cy, phase }: Aura): number[] {
  const edge = ({ x, y, width, height, corners }: AuraEdge) => [x, y, width, height, ...corners];
  return [
    ...edge(outer),
    ...edge(inner),
    cx,
    cy,
    phase,
    WORK_AURA.lap,
    ...WORK_AURA.breathe,
    argb(glow),
    WORK_AURA.glow,
    WORK_AURA.stillGlow,
    stops.length,
    ...stops.flatMap((s) => [s.at, faded(s.color, s.alpha)]),
  ];
}
