import { mixHex, rgbOf } from "@agenteschat/ui/agent/engine";
import { cellHash, isDarkSurface, type SkyHour, workspaceInk } from "@agenteschat/ui/sky/workspace";

/**
 * The workspace's sky in cells, as the app opens under it and as it stands behind Conversas' bar: one field that melts
 * at its foot, with clouds at three depths. Pure (the drawings as numbers and where each thing stands), drawn by
 * `PixelSky.tsx`. Points unless said otherwise.
 */

/** A cloud's cells, a digit each: 0 where the light falls, 3 its shade, a dot where there is none of it. */
export const CLOUD_ART = {
  bank: [
    "......................00...........000......................",
    "...................00000010.....000000010...................",
    ".................000000010111..00000001111..................",
    "................000000000101110000000001011.................",
    "................000000101111220000001011212.................",
    "...............00000000101111000000001011212................",
    ".........00000101010101111212000101011112222.0000...........",
    "........0000000101010101111210010101011212200000010.........",
    ".......000001011112011112100000011112122220000001111........",
    ".......0000001011211111110000001011112122000000101121.......",
    "......00001011112222112100000011112122223000001111222.......",
    "......01010101121223121000000101111222200001010112122.......",
    "....00111111212230001130101011112222300010112121222233......",
    "...00101121212220001111101011212222300010112221223230001....",
    "..1011222222323010112122112122223233101111223232333011212...",
    "..1112222323233111121223121222232333111212232323333111122...",
    "..22323333333331222233333232333333332222323333333321223333..",
    "..2323333333333223233333232333333333222323333333...223333...",
    "...333333333...33333333333333333....333333333......3333.....",
    "....3..........3333333...333333......333333.........33......",
  ],
  big: [
    "............0000....................",
    "..........00000001...000............",
    ".........00000101120000011..........",
    ".........000000111000001011.........",
    "........0000111122001011212.........",
    ".....00001010111100001011223........",
    "....000011211120001011212230001.....",
    "....0001111112000001121222000112....",
    "...011112233321011112230111011223...",
    "..01121223333301121223011112122001..",
    ".1223333333333222233332122333331223.",
    ".22333333.....232333332223333322233.",
    "..33.33.......333333..33333.3..33...",
  ],
  mid: [
    "........00.............",
    "......000101.001.......",
    "......00101100112......",
    "....00010110000112.....",
    "..001121200011223011...",
    "..0112222001122301122..",
    "..2233333122333322333..",
    "..3333...22333...33....",
  ],
  long: [
    ".........00.................",
    ".......000011.000...........",
    ".......00011200011..........",
    "...0000101120001122001......",
    "..001122222011212310113011..",
    ".1131223231112233312233113..",
    ".233333.3332333....33..333..",
  ],
  puff: ["....001......", "...0011001...", "..001120113..", ".11222221002.", ".233.3.3323.."],
  /** What the wind carries while a pull loads. */
  gust: ["00000"],
  breeze: ["000"],
} as const satisfies Record<string, readonly string[]>;
export type CloudShape = keyof typeof CLOUD_ART;

/** How far a thing in the sky is. `hero`: the agent's own cloud, in front of everything. */
export type Depth = "hero" | "near" | "mid" | "far";

type Shades = readonly [string, string, string, string];
/** Close to the sky each stands in: a cloud is a softer patch of it, and the agent's own the only one that stands out. */
const CLOUD_TONES: Record<SkyHour, Record<"light" | "dark", Record<Depth, Shades>>> = {
  day: {
    dark: {
      hero: ["#c3d5f5", "#86a8de", "#5179ba", "#305794"],
      near: ["#3f5f90", "#2d4874", "#1f3457", "#152541"],
      mid: ["#2c456b", "#213656", "#182943", "#101d32"],
      far: ["#1b2e4c", "#162640", "#111d33", "#0c1627"],
    },
    light: {
      hero: ["#e9f2ff", "#d2e4ff", "#b1d0ff", "#90befc"],
      near: ["#ffffff", "#f8fbff", "#ebf4ff", "#d9e9ff"],
      mid: ["#ffffff", "#fafdff", "#eff6ff", "#e0edff"],
      far: ["#ffffff", "#fbfdff", "#f1f7ff", "#e6f1ff"],
    },
  },
  dusk: {
    dark: {
      hero: ["#d8d1f8", "#a69be2", "#776bbd", "#514692"],
      near: ["#5d528f", "#463d73", "#322b56", "#231e40"],
      mid: ["#433b6b", "#352e57", "#282343", "#1c1832"],
      far: ["#2e284c", "#262140", "#1e1a33", "#161327"],
    },
    light: {
      hero: ["#f0edff", "#dfdaff", "#c8c0ff", "#ada5f7"],
      near: ["#ffffff", "#fbfaff", "#f1eeff", "#e2ddff"],
      mid: ["#ffffff", "#fcfbff", "#f4f2ff", "#e8e4ff"],
      far: ["#ffffff", "#fdfcff", "#f6f4ff", "#edeaff"],
    },
  },
};
/** The wind's marks, thinner than a cloud. */
const WIND: Record<"light" | "dark", { color: string; alpha: number }> = {
  dark: { color: "#a9c6f2", alpha: 0.3 },
  light: { color: "#78aff5", alpha: 0.45 },
};

/** The deepest of the sky's tones, which only the opening and the top of a long pull come near. */
const DEEPEST: Record<SkyHour, Record<"light" | "dark", string>> = {
  day: { light: "#93c4ff", dark: "#224576" },
  dusk: { light: "#b4adf7", dark: "#3a3377" },
};
/** How far each tone is from the page to the deepest: so near one another that the dither is a grain, never a mesh. */
const STEPS = [0, 0.1, 0.2, 0.32, 0.44, 0.59, 0.78, 1];

/** The field's tones over a surface, from the bare one up. */
export function skyTones(hour: SkyHour, surface: string): string[] {
  const deepest = DEEPEST[hour][isDarkSurface(surface) ? "dark" : "light"];
  return STEPS.map((far) => mixHex(surface, deepest, far));
}

const clamp01 = (x: number) => {
  "worklet";
  return x < 0 ? 0 : x > 1 ? 1 : x;
};
/** 0 → 1 as `x` goes from `a` to `b`, eased at both ends. */
export const smooth = (a: number, b: number, x: number) => {
  "worklet";
  const e = clamp01((x - a) / (b - a));
  return e * e * (3 - 2 * e);
};

/** How many cells across a sky this wide has: one more than it needs, so its far edge is never bare. */
export const skyColumns = (width: number, cell: number) => Math.ceil(width / cell) + 1;

/** How many of the dither's own rows a drawing this tall takes: two fields with one foot then draw the same cells. */
export const skyRows = (height: number, cell: number) => Math.ceil(height / cell / 4) * 4;

/** The field's slow wave across, a share of its tones. */
export const SKY_WAVE = 0.05;

/**
 * The field's rows from the top down, as `ditherPixels` takes them: how deep the sky is there (0 the ground, 1 the top
 * tone), its wave, how much deeper it gets toward the right, and how much of the row shows. All of it is told by how far
 * the row is over the sky's foot, where it melts into the page over `melt` points: a tall sky that comes down to a
 * header's height is, cell by cell, the header's. `lift`: the drawing's own foot stands so much over the sky's.
 */
export function fieldLines({
  rows,
  cell,
  dark,
  melt,
  lift = 0,
}: {
  rows: number;
  cell: number;
  dark: boolean;
  melt: number;
  lift?: number;
}): Float32Array {
  const lines = new Float32Array(rows * 4);
  for (let row = 0; row < rows; row++) {
    const over = (rows - row - 0.5) * cell;
    const up = over + lift;
    // A haze behind a header, that deepens only far over it: with a pull, and as the app opens. A black page's darkens
    // again farther up: a whole screen of it is a night's, not a poster's.
    const deep = 0.4 * smooth(20, 210, up) + 0.35 * smooth(190, 460, up) + 0.25 * smooth(460, 900, up);
    const night = dark ? 0.5 * smooth(520, 940, up) : 0;
    lines[row * 4] = clamp01(deep - night);
    lines[row * 4 + 1] = up / 90;
    lines[row * 4 + 2] = 0.05 * smooth(0, 120, up);
    lines[row * 4 + 3] = smooth(0, melt, over);
  }
  return lines;
}

/** Colors as the bytes the native side reads: red, green and blue of each. */
export const toneBytes = (tones: readonly string[]) => Uint8Array.from(tones.flatMap((tone) => rgbOf(tone)));

/** A drawing's cells: red, green, blue and alpha of each (the colors already multiplied by it). */
export interface Cells {
  columns: number;
  cells: Uint8Array;
}

function put(cells: Uint8Array, at: number, color: string, alpha = 1) {
  const [r, g, b] = rgbOf(color);
  cells[at * 4] = Math.round(r * alpha);
  cells[at * 4 + 1] = Math.round(g * alpha);
  cells[at * 4 + 2] = Math.round(b * alpha);
  cells[at * 4 + 3] = Math.round(255 * alpha);
}

export function cloudCells(shape: CloudShape, depth: Depth, hour: SkyHour, dark: boolean): Cells {
  const art: readonly string[] = CLOUD_ART[shape];
  const theme = dark ? "dark" : "light";
  const wind = shape === "gust" || shape === "breeze" ? WIND[theme] : null;
  const shades = CLOUD_TONES[hour][theme][depth];
  const columns = art[0]?.length ?? 0;
  const cells = new Uint8Array(columns * art.length * 4);
  art.forEach((row, y) => {
    for (let x = 0; x < columns; x++) {
      const shade = row.charCodeAt(x) - 48;
      if (shade < 0 || shade > 3) continue;
      if (wind) put(cells, y * columns + x, wind.color, wind.alpha);
      else put(cells, y * columns + x, shades[shade] as string);
    }
  });
  return { columns, cells };
}

/** One star in so many cells, and one bright in so many of them. */
const STARS = 1 / 260;
const BRIGHT = 1 / 3;
/** A dusk sky's stars: single cells, most of them dim, always the same ones. The foot's `clear` rows have none. */
export function starCells(columns: number, rows: number, clear: number, surface: string): Cells {
  const ink = workspaceInk("dusk", surface);
  const cells = new Uint8Array(columns * rows * 4);
  for (let y = 0; y < rows - clear; y++)
    for (let x = 0; x < columns; x++) {
      const chance = cellHash(x, y);
      if (chance < STARS) put(cells, y * columns + x, chance < STARS * BRIGHT ? ink.bright : ink.dim);
    }
  return { columns, cells };
}

/**
 * The sky behind Conversas' header: how far under what stands there it ends, over how much of its foot it melts into the
 * page, and how tall what stands under the bar usually is (the right hand's field and its room).
 */
export const SKY_FOOT = 16;
export const SKY_MELT = 92;
export const SKY_HEAD = 64;

/** Something that goes by in the sky. */
export interface SkyPlace {
  shape: CloudShape;
  depth: Exclude<Depth, "hero">;
  /** On a screen `PLACED_ON` wide. */
  x: number;
  /** From the bar's foot, with the page at rest: over it, less than zero. */
  y: number;
  /** Points a second, to the left. */
  pace: number;
}
const PLACED_ON = 402;

/**
 * The sky's clouds. The first two stand in the header, between the hour and the workspace's name; the rest over it,
 * where a pull uncovers them and the app opens under them.
 */
export const SKY_CLOUDS: readonly SkyPlace[] = [
  { shape: "puff", depth: "far", x: 96, y: -74, pace: 1.4 },
  { shape: "puff", depth: "far", x: 282, y: -70, pace: 1.2 },
  { shape: "long", depth: "mid", x: 14, y: -148, pace: 2.2 },
  { shape: "mid", depth: "near", x: 262, y: -152, pace: 3.4 },
  { shape: "puff", depth: "far", x: 168, y: -186, pace: 1.1 },
  { shape: "long", depth: "mid", x: 16, y: -312, pace: 2.4 },
  { shape: "puff", depth: "far", x: 300, y: -378, pace: 1.2 },
  { shape: "big", depth: "near", x: -58, y: -542, pace: 4 },
  { shape: "mid", depth: "mid", x: 286, y: -602, pace: 2.6 },
  { shape: "puff", depth: "far", x: 96, y: -614, pace: 1.2 },
  { shape: "puff", depth: "far", x: 214, y: -690, pace: 1 },
  { shape: "long", depth: "mid", x: 60, y: -784, pace: 2 },
];

/** The folded bar's own clouds: `y` from the screen's top, and how much of the list's way each goes up with it. */
export const BAR_CLOUDS: readonly (SkyPlace & { up: number })[] = [
  { shape: "puff", depth: "far", x: 104, y: 42, pace: 1.2, up: 0.05 },
  { shape: "puff", depth: "mid", x: 286, y: 88, pace: 2.2, up: 0.09 },
];

/**
 * What the wind carries while a pull loads: `y` from the bar's foot on a page at rest, all of it in the sky that a page
 * waiting some 60 to 80 points down uncovers.
 */
export const WIND_MARKS: readonly SkyPlace[] = [
  { shape: "breeze", depth: "near", x: 40, y: -60, pace: 6 },
  { shape: "gust", depth: "near", x: 137, y: -18, pace: 7.8 },
  { shape: "breeze", depth: "near", x: 234, y: -74, pace: 9.6 },
  { shape: "gust", depth: "near", x: 331, y: -34, pace: 6.8 },
  { shape: "breeze", depth: "near", x: 90, y: -46, pace: 8.4 },
  { shape: "gust", depth: "near", x: 290, y: -6, pace: 9 },
];

/** The same clouds on a screen of another width: as far apart on a wide one, never fewer than it needs. */
export function placesOn<P extends SkyPlace>(places: readonly P[], width: number): P[] {
  const times = Math.max(1, Math.round(width / PLACED_ON));
  const scale = width / (PLACED_ON * times);
  return Array.from({ length: times }, (_, i) =>
    places.map((place) => ({ ...place, x: (place.x + i * PLACED_ON) * scale })),
  ).flat();
}

/** How far past each side of the screen a cloud goes before it comes in at the other. */
const OUT = 20;
/** A cloud's way across a screen `width` wide, as `PixelPictureView`'s `drift` takes it. */
export function driftOf(place: SkyPlace, wide: number, width: number): [number, number, number, number] {
  return [place.pace, width + wide + 2 * OUT, place.x + wide + OUT, wide + OUT];
}

/** The scroll over which the bar takes a sky of its own: whole before a row's words reach it. */
export const FOLDS = { from: 6, to: 56 } as const;
/** And the one over which that sky's clouds come in: once the header's are gone under it, never beside them. */
export const FOLDED_CLOUDS = { from: 48, to: 120 } as const;

/** How much of a pull, and of the scroll that folds the header, each depth goes along with. */
const PULLED: Record<Exclude<Depth, "hero">, number> = { near: 1.12, mid: 0.84, far: 0.5 };
const SLID: Record<Exclude<Depth, "hero">, number> = { near: 0.92, mid: 0.6, far: 0.3 };

/**
 * How far off the page a depth stands, which goes down with a pull (`y` under zero) and up with the scroll: what is far
 * is left behind by both, what is near goes a little ahead of a pull.
 */
export function depthShift(depth: Exclude<Depth, "hero">, y: number): number {
  "worklet";
  if (y < 0) return -y * (PULLED[depth] - 1);
  return (y < FOLDS.to ? y : FOLDS.to) * (1 - SLID[depth]);
}

/** Whether a pull this long under a bar that tall brings a cloud onto the screen: the others are the opening's alone. */
export const uncovered = (place: SkyPlace, cell: number, bar: number, pull: number) =>
  bar + place.y + CLOUD_ART[place.shape].length * cell + pull * PULLED[place.depth] > 0;

/** A cloud's place in the folded bar once the list has gone `y`: up with it, and in again from under the bar's foot. */
export function barCloudAt(place: { y: number; up: number }, tall: number, bar: number, y: number): number {
  "worklet";
  const gone = y > FOLDS.to ? (y - FOLDS.to) * place.up : 0;
  const way = bar + tall;
  const at = place.y - gone + tall;
  return at - way * Math.floor(at / way) - tall;
}
