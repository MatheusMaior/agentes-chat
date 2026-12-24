/**
 * A widget's look (ADR 0324 §1), without React: its ground, layout, voice, texture and the colours each ground takes in
 * the reader's theme. Data names only the words; every surface (the web, the phone, the Home Screen's summary) reads
 * the colours from this one table, so a ground stays legible in both themes and no agent picks colours of its own.
 */

import { bayerAt } from "../sky/bayer";
import type { WidgetKind, WidgetSpec } from "./spec";

/** The card's colour: each one with a light and a dark version. */
export const WIDGET_GROUNDS = [
  "paper",
  "graphite",
  "night",
  "sea",
  "leaf",
  "lime",
  "sun",
  "clay",
  "plum",
  "sand",
] as const;
export type WidgetGround = (typeof WIDGET_GROUNDS)[number];

/** How a single reading fills the space beside its data, in a detail view or on the Home Screen. */
export const WIDGET_READING_LAYOUTS = ["agent", "score", "simple"] as const;
export type WidgetReadingLayout = (typeof WIDGET_READING_LAYOUTS)[number];

const PAIR_LAYOUTS = ["score", "simple"] as const;

/** The reading that can fill a card by itself, even on an older widget with no saved look. */
export function standaloneReading(spec: WidgetSpec | null | undefined) {
  if (spec?.kind === "stats" && spec.items.length === 2 && spec.items.every((it) => !it.spark?.length)) {
    return "pair";
  }
  if (spec?.kind === "kpi" && !spec.spark?.length) return "number";
  if (spec?.kind === "custom") {
    const [first, ...rest] = spec.parts;
    if ((first?.type === "countdown" || first?.type === "number") && rest.every((p) => p.type === "caption")) {
      return first.type;
    }
  }
  return null;
}

/** A pair uses both columns for its readings. Charts and longer compositions always keep their full width. */
export function readingLayoutsFor(spec: WidgetSpec | null | undefined): readonly WidgetReadingLayout[] {
  const reading = standaloneReading(spec);
  return reading === "pair" ? PAIR_LAYOUTS : reading ? WIDGET_READING_LAYOUTS : [];
}

/** Long notes are easier to scan beside the portrait, with the whole row above for the reading. */
export const wideWidgetNote = (note: string | undefined): boolean =>
  Boolean(note && (note.length > 32 || note.includes("\n")));

/** One plate per digit for short, whole readings. Never split a sign, unit or localized separator from its number. */
export function scoreDigits(value: string): string[] | null {
  return /^\p{Nd}{1,6}$/u.test(value) ? Array.from(value) : null;
}

/** The type of its large numbers and words: the app's own font, a display face, a monospace, or dots. */
export const WIDGET_VOICES = ["sans", "display", "mono", "dots"] as const;
export type WidgetVoice = (typeof WIDGET_VOICES)[number];

/** Plain, or the kit's 2 px dither thinning from the top corner. */
export const WIDGET_TEXTURES = ["plain", "dots"] as const;
export type WidgetTexture = (typeof WIDGET_TEXTURES)[number];

export interface WidgetLook {
  ground: WidgetGround;
  layout?: WidgetReadingLayout;
  voice: WidgetVoice;
  texture: WidgetTexture;
}

/** The reader's choice for one widget on a board, independent of the look its editors saved (ADR 0324 §3). */
export type WidgetBoardMode = "clean" | "colorful";

// Give a standard widget a stable palette in Colorful, including after reordering or adding a neighbor.
const BOARD_GROUNDS: Record<WidgetKind, WidgetGround> = {
  kpi: "sea",
  goal: "leaf",
  bars: "night",
  line: "sea",
  list: "sand",
  text: "sand",
  stats: "plum",
  rank: "sun",
  days: "leaf",
  status: "night",
  funnel: "plum",
  share: "clay",
  custom: "night",
};

/** The swatch and the board agree even for widgets made before looks. */
export function widgetBoardGround(spec: WidgetSpec | null | undefined, look: WidgetLook | null | undefined) {
  return look?.ground ?? (spec ? BOARD_GROUNDS[spec.kind] : "paper");
}

/** A board always keeps the speaker by the title. Only a standalone reading gets the large portrait. */
export function widgetCardLook(
  spec: WidgetSpec | null | undefined,
  saved: WidgetLook | null | undefined,
  mode?: WidgetBoardMode,
) {
  const look = saved ?? (mode === "colorful" && spec ? withGround(null, widgetBoardGround(spec, saved)) : null);
  const resting = !!look && mode === "clean";
  const lit = !!look && !resting;
  const layout = lit ? layoutForReading(spec, look) : null;
  const reading = mode ? (layout === "score" && boardScoreFits(spec) ? layout : null) : layout;
  return { look, resting, lit, reading };
}

/** Small square flaps fit five digits with a grouping mark. Longer readings can borrow column space in plain type. */
function boardScoreFits(spec: WidgetSpec | null | undefined) {
  if (spec?.kind === "stats") {
    return spec.items.every(({ value, prefix, suffix }) => !prefix && !suffix && Math.abs(value) < 100_000);
  }
  // A currency and a trailing unit can wrap onto opposite sides of a single hinge.
  return !(spec?.kind === "kpi" && spec.prefix && spec.suffix);
}

/** A look's names as a picker says them, from the app (`KitWords`): Standard, the three choices and each option. */
export interface WidgetLookWords {
  standard: string;
  ground: string;
  layout: string;
  voice: string;
  texture: string;
  grounds: Record<WidgetGround, string>;
  layouts: Record<WidgetReadingLayout, string>;
  voices: Record<WidgetVoice, string>;
  textures: Record<WidgetTexture, string>;
}

/** Only the ground is required. */
export type WidgetLookInput = Pick<WidgetLook, "ground"> & Partial<Omit<WidgetLook, "ground">>;

export const isWidgetGround = (v: unknown): v is WidgetGround =>
  typeof v === "string" && (WIDGET_GROUNDS as readonly string[]).includes(v);
export const isWidgetReadingLayout = (v: unknown): v is WidgetReadingLayout =>
  typeof v === "string" && (WIDGET_READING_LAYOUTS as readonly string[]).includes(v);
export const isWidgetVoice = (v: unknown): v is WidgetVoice =>
  typeof v === "string" && (WIDGET_VOICES as readonly string[]).includes(v);
export const isWidgetTexture = (v: unknown): v is WidgetTexture =>
  typeof v === "string" && (WIDGET_TEXTURES as readonly string[]).includes(v);

export type LookCheck = { ok: true; look: WidgetLook | null } | { ok: false; error: string };

/**
 * A look as the server keeps it, or why not. Null, absent or `"standard"` is the standard look (today's card). A
 * look needs a known `ground`; `voice` and `texture` default to `sans` and `plain`. Anything else is dropped.
 */
export function validateWidgetLook(raw: unknown): LookCheck {
  if (raw === null || raw === undefined || raw === "standard") return { ok: true, look: null };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      error: 'A `look` is `{ ground, layout?, voice?, texture? }`, or null (or "standard") for none.',
    };
  }
  const r = raw as Record<string, unknown>;
  if (!isWidgetGround(r.ground)) return { ok: false, error: `\`ground\` is one of ${WIDGET_GROUNDS.join(", ")}.` };
  if (r.layout !== undefined && !isWidgetReadingLayout(r.layout)) {
    return { ok: false, error: `\`layout\` is one of ${WIDGET_READING_LAYOUTS.join(", ")}.` };
  }
  if (r.voice !== undefined && r.voice !== null && !isWidgetVoice(r.voice)) {
    return { ok: false, error: `\`voice\` is one of ${WIDGET_VOICES.join(", ")}.` };
  }
  if (r.texture !== undefined && r.texture !== null && !isWidgetTexture(r.texture)) {
    return { ok: false, error: `\`texture\` is one of ${WIDGET_TEXTURES.join(", ")}.` };
  }
  return {
    ok: true,
    look: {
      ground: r.ground,
      ...(isWidgetReadingLayout(r.layout) ? { layout: r.layout } : {}),
      voice: isWidgetVoice(r.voice) ? r.voice : "sans",
      texture: isWidgetTexture(r.texture) ? r.texture : "plain",
    },
  };
}

/** The look of stored data, or null (the standard look) when it isn't one. */
export function widgetLookOf(raw: unknown): WidgetLook | null {
  const checked = validateWidgetLook(raw);
  return checked.ok ? checked.look : null;
}

export const sameLook = (a: WidgetLook | null | undefined, b: WidgetLook | null | undefined): boolean =>
  (!a && !b) ||
  (!!a &&
    !!b &&
    a.ground === b.ground &&
    a.voice === b.voice &&
    a.texture === b.texture &&
    readingLayoutOf(a) === readingLayoutOf(b));

export function readingLayoutOf(
  look: WidgetLook | null | undefined,
  choices: readonly WidgetReadingLayout[] = WIDGET_READING_LAYOUTS,
): WidgetReadingLayout {
  const pick = look?.layout ?? "agent";
  return look && choices.includes(pick) ? pick : "simple";
}

/** Never discard a saved preference when a refresh changes the kind of widget. */
export function layoutForReading(spec: WidgetSpec | null | undefined, look: WidgetLook | null | undefined) {
  const choices = readingLayoutsFor(spec);
  return look && choices.length ? readingLayoutOf(look, choices) : null;
}

/** Changing just the colour keeps the chosen layout, type and texture. */
export function withGround(look: WidgetLook | null, ground: WidgetGround | "standard"): WidgetLook | null {
  if (ground === "standard") return null;
  return { voice: "sans", texture: "plain", ...look, ground };
}

/** The standard surface has no stored look. Choosing a layout first uses the theme-aware paper. */
export function withReadingLayout(look: WidgetLook | null, layout: WidgetReadingLayout): WidgetLook | null {
  if (layout === readingLayoutOf(look)) return look;
  return { ground: "paper", voice: "sans", texture: "plain", ...look, layout };
}

/** The colours of a ground in one theme. */
export interface GroundTones {
  /** The card. */
  ground: string;
  /** Its text, and large numbers on the grounds whose accent is their ink. */
  ink: string;
  /** Quieter text: captions, times, a list's second column. */
  muted: string;
  /** Large numbers, a chart's line, a done checklist item: the ground's one bright tone. */
  accent: string;
  /** The card's edge (transparent on a ground dark enough to need none). */
  ring: string;
  /** A button's plate, a track under a progress bar, a list's rows. */
  plate: string;
  /** The main button's fill and its text. */
  go: string;
  goInk: string;
  /** Hairlines and the texture's cells. */
  line: string;
  /** A check that passed and one that failed (a list's `ok` and `warn`, dots that say so). */
  good: string;
  bad: string;
}

interface GroundPalette {
  light: GroundTones;
  dark: GroundTones;
  /**
   * Its tone while the widget rests on a board (ADR 0324 §3): only its charts keep it, on the standard card. Light
   * theme, then dark: each 4.3:1 or more on that theme's card, so a chart's line still reads.
   */
  rest: readonly [string, string];
}

const GOOD = { light: "#176939", dark: "#5fc48a" } as const;
const BAD = { light: "#b42a20", dark: "#f08a80" } as const;
/** Deltas are small text. The mid-tone greens need a lighter pair to clear 4.5:1. */
const ON_GREEN = { good: "#95eeb5", bad: "#ffb8b1" } as const;

/**
 * A ground's tones, the status pair picked by how dark the ground is (`onDark`), or its own where neither reads
 * (`status`: a red ground's failure needs a lighter tone than red).
 */
function tones(
  t: Omit<GroundTones, "good" | "bad">,
  onDark: boolean,
  status?: { good: string; bad: string },
): GroundTones {
  return {
    ...t,
    good: status?.good ?? (onDark ? GOOD.dark : GOOD.light),
    bad: status?.bad ?? (onDark ? BAD.dark : BAD.light),
  };
}

const GROUNDS: Record<WidgetGround, GroundPalette> = {
  paper: {
    light: tones(
      {
        ground: "#ffffff",
        ink: "#151514",
        muted: "#5c5c58",
        accent: "#151514",
        ring: "rgba(23,23,22,0.1)",
        plate: "rgba(127,127,127,0.14)",
        go: "#151514",
        goInk: "#ffffff",
        line: "rgba(23,23,22,0.1)",
      },
      false,
    ),
    dark: tones(
      {
        ground: "#1c1c1b",
        ink: "#efefec",
        muted: "#aaaaa5",
        accent: "#efefec",
        ring: "rgba(255,255,255,0.12)",
        plate: "rgba(255,255,255,0.1)",
        go: "#efefec",
        goInk: "#151514",
        line: "rgba(255,255,255,0.12)",
      },
      true,
    ),
    rest: ["#151514", "#efefec"],
  },
  graphite: {
    light: tones(
      {
        ground: "#1a1a19",
        ink: "#f4f4ef",
        muted: "#a8a8a0",
        accent: "#d4f25a",
        ring: "rgba(0,0,0,0)",
        plate: "rgba(255,255,255,0.12)",
        go: "#d4f25a",
        goInk: "#1a2400",
        line: "rgba(255,255,255,0.14)",
      },
      true,
    ),
    dark: tones(
      {
        ground: "#111110",
        ink: "#f4f4ef",
        muted: "#9d9d96",
        accent: "#c9ea4f",
        ring: "rgba(255,255,255,0.1)",
        plate: "rgba(255,255,255,0.12)",
        go: "#c9ea4f",
        goInk: "#1a2400",
        line: "rgba(255,255,255,0.14)",
      },
      true,
    ),
    rest: ["#151514", "#efefec"],
  },
  night: {
    light: tones(
      {
        ground: "#0f1b36",
        ink: "#eef3ff",
        muted: "#a3b4d6",
        accent: "#ffd75e",
        ring: "rgba(0,0,0,0)",
        plate: "rgba(255,255,255,0.12)",
        go: "#eef3ff",
        goInk: "#0f1b36",
        line: "rgba(255,255,255,0.12)",
      },
      true,
    ),
    dark: tones(
      {
        ground: "#0b142a",
        ink: "#e6edfc",
        muted: "#95a6c8",
        accent: "#f5cd55",
        ring: "rgba(255,255,255,0.1)",
        plate: "rgba(255,255,255,0.12)",
        go: "#e6edfc",
        goInk: "#0b142a",
        line: "rgba(255,255,255,0.12)",
      },
      true,
    ),
    rest: ["#2f56b0", "#9db6f0"],
  },
  sea: {
    light: tones(
      {
        ground: "#0c5c57",
        ink: "#ecfffb",
        muted: "#a9dcd4",
        accent: "#86f0da",
        ring: "rgba(0,0,0,0)",
        plate: "rgba(255,255,255,0.14)",
        go: "#ecfffb",
        goInk: "#0c5c57",
        line: "rgba(255,255,255,0.16)",
      },
      true,
      ON_GREEN,
    ),
    dark: tones(
      {
        ground: "#0a3f3c",
        ink: "#dff8f3",
        muted: "#94c9c0",
        accent: "#6fdcc4",
        ring: "rgba(255,255,255,0.08)",
        plate: "rgba(255,255,255,0.14)",
        go: "#dff8f3",
        goInk: "#0a3f3c",
        line: "rgba(255,255,255,0.16)",
      },
      true,
    ),
    rest: ["#0b7a71", "#6fdcc4"],
  },
  leaf: {
    light: tones(
      {
        ground: "#1e5a36",
        ink: "#effbe8",
        muted: "#b0d8b8",
        accent: "#c9f36c",
        ring: "rgba(0,0,0,0)",
        plate: "rgba(255,255,255,0.14)",
        go: "#effbe8",
        goInk: "#1e5a36",
        line: "rgba(255,255,255,0.16)",
      },
      true,
      ON_GREEN,
    ),
    dark: tones(
      {
        ground: "#143e25",
        ink: "#e3f5db",
        muted: "#9cc6a5",
        accent: "#b5e05a",
        ring: "rgba(255,255,255,0.08)",
        plate: "rgba(255,255,255,0.14)",
        go: "#e3f5db",
        goInk: "#143e25",
        line: "rgba(255,255,255,0.16)",
      },
      true,
    ),
    rest: ["#2b7a45", "#94d98a"],
  },
  lime: {
    light: tones(
      {
        ground: "#e2f349",
        ink: "#1c1e08",
        muted: "#4f5318",
        accent: "#1c1e08",
        ring: "rgba(0,0,0,0.06)",
        plate: "rgba(28,30,8,0.1)",
        go: "#1c1e08",
        goInk: "#e2f349",
        line: "rgba(28,30,8,0.16)",
      },
      false,
    ),
    dark: tones(
      {
        ground: "#252f06",
        ink: "#e0f48d",
        muted: "#b3c46a",
        accent: "#e2f349",
        ring: "rgba(255,255,255,0.08)",
        plate: "rgba(224,244,141,0.12)",
        go: "#e2f349",
        goInk: "#1c1e08",
        line: "rgba(224,244,141,0.16)",
      },
      true,
    ),
    rest: ["#577a00", "#c9ea4f"],
  },
  sun: {
    light: tones(
      {
        ground: "#ffd84a",
        ink: "#2a2000",
        muted: "#5f4c00",
        accent: "#2a2000",
        ring: "rgba(0,0,0,0.06)",
        plate: "rgba(42,32,0,0.1)",
        go: "#2a2000",
        goInk: "#ffd84a",
        line: "rgba(42,32,0,0.16)",
      },
      false,
    ),
    dark: tones(
      {
        ground: "#2f2607",
        ink: "#ffe27a",
        muted: "#cdb35e",
        accent: "#ffd84a",
        ring: "rgba(255,255,255,0.08)",
        plate: "rgba(255,226,122,0.12)",
        go: "#ffd84a",
        goInk: "#2a2000",
        line: "rgba(255,226,122,0.16)",
      },
      true,
    ),
    rest: ["#8f6900", "#ffd84a"],
  },
  clay: {
    light: tones(
      {
        ground: "#9a3a20",
        ink: "#fff3ec",
        muted: "#f7d5c6",
        accent: "#ffd6ad",
        ring: "rgba(0,0,0,0)",
        plate: "rgba(255,255,255,0.14)",
        go: "#fff3ec",
        goInk: "#7a2c14",
        line: "rgba(255,255,255,0.16)",
      },
      true,
      { good: "#9be8b4", bad: "#ffc2b8" },
    ),
    dark: tones(
      {
        ground: "#5a2415",
        ink: "#ffe6da",
        muted: "#d9a690",
        accent: "#ffc9a0",
        ring: "rgba(255,255,255,0.08)",
        plate: "rgba(255,255,255,0.14)",
        go: "#ffe6da",
        goInk: "#5a2415",
        line: "rgba(255,255,255,0.16)",
      },
      true,
    ),
    rest: ["#b4472a", "#ff9d7a"],
  },
  plum: {
    light: tones(
      {
        ground: "#3b1651",
        ink: "#f8edff",
        muted: "#cdb0e0",
        accent: "#e8a8ff",
        ring: "rgba(0,0,0,0)",
        plate: "rgba(255,255,255,0.12)",
        go: "#f8edff",
        goInk: "#3b1651",
        line: "rgba(255,255,255,0.14)",
      },
      true,
    ),
    dark: tones(
      {
        ground: "#27103a",
        ink: "#efe1fb",
        muted: "#b9a0cc",
        accent: "#d99cf2",
        ring: "rgba(255,255,255,0.08)",
        plate: "rgba(255,255,255,0.12)",
        go: "#efe1fb",
        goInk: "#27103a",
        line: "rgba(255,255,255,0.14)",
      },
      true,
    ),
    rest: ["#7c3aa6", "#d99cf2"],
  },
  sand: {
    light: tones(
      {
        ground: "#efe6d5",
        ink: "#2b2417",
        muted: "#6b5e48",
        accent: "#2b2417",
        ring: "rgba(0,0,0,0.05)",
        plate: "rgba(43,36,23,0.1)",
        go: "#2b2417",
        goInk: "#efe6d5",
        line: "rgba(43,36,23,0.14)",
      },
      false,
    ),
    dark: tones(
      {
        ground: "#29241b",
        ink: "#efe4cd",
        muted: "#b5a78a",
        accent: "#efe4cd",
        ring: "rgba(255,255,255,0.08)",
        plate: "rgba(239,228,205,0.1)",
        go: "#efe4cd",
        goInk: "#29241b",
        line: "rgba(239,228,205,0.14)",
      },
      true,
    ),
    rest: ["#7a6a4c", "#d8c6a0"],
  },
};

/** A ground's colours in the reader's theme. */
export const groundTones = (ground: WidgetGround, dark: boolean): GroundTones =>
  dark ? GROUNDS[ground].dark : GROUNDS[ground].light;

/** Its charts' tone while it rests on a board, on the standard card of the reader's theme (ADR 0324 §3). */
export const restTone = (ground: WidgetGround, dark: boolean): string => GROUNDS[ground].rest[dark ? 1 : 0];

/** Whether the ground in the reader's theme is a dark one: light ink on it, its charts drawn as on a dark card. */
export function isDarkGround(ground: WidgetGround, dark: boolean): boolean {
  return luminance(groundTones(ground, dark).ground) < 0.4;
}

/** The relative luminance of a `#rrggbb` colour (WCAG), 0 to 1. */
export function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!m?.[1]) return 1;
  const n = Number.parseInt(m[1], 16);
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin((n >> 16) & 255) + 0.7152 * lin((n >> 8) & 255) + 0.0722 * lin(n & 255);
}

/** The contrast ratio of two `#rrggbb` colours (WCAG), 1 to 21. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

// ── Drawing a look, on every surface ─────────────────────────────────────────

/** Steps of a clean widget’s corner tint (ADR 0324 §3): each lights two of the sixteen cells. */
export const GROUND_STEPS = 8;
/** One step's time: eight make 240 ms. */
export const GROUND_STEP_MS = 30;

/** The ground's 4 × 4 order at `step` (0 to `GROUND_STEPS`): its sixteen cells row by row, lit or not. */
export function groundCells(step: number): boolean[] {
  const out: boolean[] = [];
  for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) out.push(bayerAt(x, y) < step / GROUND_STEPS);
  return out;
}

/** A figure's separators: thousands and decimals, as a locale writes them. */
const SEPARATOR = /([.,'\u2019\u00a0\u202f ])/;

/** A label wraps at spaces, so its longest word sets the useful width of its column. */
export const longestLabelWord = (label: string) =>
  Math.max(...label.split(/\s+/).map((part) => Array.from(part).length));

/**
 * Relative widths in tabular digits for a board's two columns. A grouping mark takes half a digit.
 * Keep at least two places and 40% of the row for either side. If the shorter value has the longer
 * word beneath it, keep both halves equal so the word can stay whole.
 */
export function pairWidths(left: string, right: string, labels: readonly string[] = []): [number, number] {
  const places = (value: string) => Array.from(value).reduce((n, c) => n + (SEPARATOR.test(c) ? 0.5 : 1), 0);
  const a = places(left);
  const b = places(right);
  const [first = 0, second = 0] = labels.map(longestLabelWord);
  const keepEqual = (a < b && first > second) || (b < a && second > first);
  const least = Math.max(2, Math.max(a, b) * (keepEqual ? 1 : 2 / 3));
  return [Math.max(least, a), Math.max(least, b)];
}

/**
 * A large number's text in pieces, its separators apart (`sep`): in the dots voice Doto's own marks read as crosses at
 * its weight, so the apps draw a round dot of their own in their place.
 */
export function figurePieces(text: string): { text: string; sep: boolean }[] {
  return text
    .split(SEPARATOR)
    .filter(Boolean)
    .map((piece) => ({ text: piece, sep: SEPARATOR.test(piece) }));
}

/** A share (0 to 100) in a look's ten cells: how many it reaches, and whether it reaches the last only in part. */
export function goalCells(pct: number): { cells: number; part: boolean } {
  const share = Math.max(0, Math.min(100, pct));
  const cells = Math.ceil(share / 10);
  return { cells, part: cells > 0 && cells * 10 - share > 0.5 };
}
