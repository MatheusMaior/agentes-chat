/** Types for engine.js (plain JavaScript so plain HTML pages can import it as is). */

export type AgentPresetColor = "sky" | "indigo" | "violet" | "rose" | "amber" | "green" | "teal" | "graphite";
/** A custom agent color, "#rrggbb". */
export type HexColor = `#${string}`;
/** A preset or a custom color. */
export type AgentColorName = AgentPresetColor | HexColor;
export type EyeStyle = "round" | "dots" | "wide" | "happy" | "sleepy";
export type EyeKind = "pill" | "arc" | "lid" | "cup" | "spiral" | "heart" | "star" | "cross" | "ring" | "slant";
export type Expression = "closed" | "happy" | "dizzy" | "heart" | "star" | "cross" | "surprised" | "angry" | "wink";

export interface EyeShape {
  x: number;
  y: number;
  w: number;
  h: number;
  kind: EyeKind;
  /** 0 = left eye, 1 = right eye. */
  side: number;
}

export interface Pose {
  writing?: boolean;
  blink?: boolean;
  /** [dx, dy] in fractions of the body. */
  look?: [number, number];
  /** Pseudo-3D head turn, each in -1..1. */
  turn?: [number, number];
  /** Breath: -1..1 (squash and stretch). */
  squash?: number;
  /** A passing expression that replaces the eye style. */
  expression?: Expression;
  /** Speaking: 0..1, how much the eyes swell with the voice. */
  pulse?: number;
}

export interface BodyFrame {
  sx: number;
  sy: number;
  dx: number;
  /** Accessories' parallax shift, in body fractions. */
  head: [number, number];
}

export interface DrawAgentOptions {
  color?: AgentColorName | SkyPair;
  eyes?: EyeStyle;
  pose?: Pose;
  cells?: number;
  overlap?: number;
  deep?: boolean;
  progress?: number;
  withEyes?: boolean;
  /** Draws on the body in its own space (0..s), e.g. accessories. */
  after?: (ctx: Ctx2D, s: number, frame: BodyFrame) => void;
}

/** The 2D context subset the engine draws with (the phone app adapts React Native Skia to it). */
export type Ctx2D = Pick<
  CanvasRenderingContext2D,
  | "save"
  | "restore"
  | "beginPath"
  | "roundRect"
  | "clip"
  | "fillRect"
  | "fill"
  | "stroke"
  | "ellipse"
  | "fillStyle"
  | "strokeStyle"
  | "lineWidth"
  | "lineCap"
  | "lineJoin"
  | "translate"
  | "scale"
  | "moveTo"
  | "lineTo"
  | "bezierCurveTo"
  | "quadraticCurveTo"
  | "closePath"
>;

export const AGENT_GRADIENTS: Record<AgentPresetColor, [string, string]>;
export const DEFAULT_SKY: [string, string];
export function drawnKey(color?: AgentColorName | string): string;
export function setSkyColors(pair: readonly [string, string] | null): void;
/** A [top, bottom] pair drawn as is, as a named color resolves to one. */
export type SkyPair = readonly [string, string];
export const EYE_COLOR: string;
export const BODY_RADIUS: number;
export const BODY_CUT: number;
export const EYE_X: [number, number];
export const EYE_STYLES: Record<EyeStyle, { w: number; h: number; cy: number; kind?: EyeKind }>;
export const WRITING_EYE: { w: number; h: number; cy: number };
export const EXPRESSIONS: Record<
  Expression,
  { w: number; h: number; cy: number; kind: EyeKind; right?: { w: number; h: number; cy: number; kind: EyeKind } }
>;
export function idlePose(
  t: number,
  seed?: number,
  opts?: { active?: boolean; expressions?: Expression[]; every?: number },
): { turn: [number, number]; blink: boolean; squash: number; expression?: Expression };
export function bodyFrame(pose?: Pose): BodyFrame;

export function rgbOf(hex: string): [number, number, number];
export function mixHex(a: string, b: string, k: number): string;
export function isHexColor(v: unknown): v is HexColor;
export function colorKey<T extends string>(color: T): T extends HexColor ? "custom" : T;
export function hexToHsv(hex: string): [number, number, number];
export function hsvToHex(h: number, s: number, v: number): string;
export function luminance(hex: string): number;
export function contrastOf(a: string, b: string): number;
export function mentionTone(color?: AgentColorName | string, dark?: boolean): { background: string; ink: string };
export function actionTone(color?: AgentColorName | string | SkyPair): string;
export function customGradient(hex: string): [string, string];
export function nearestPreset(color: string): AgentColorName;
export function pickerStart(color?: string): string;
export function gradientOf(color?: AgentColorName | string | SkyPair): [string, string];
export function bodyTones(color?: AgentColorName | string | SkyPair, deep?: boolean): string[];
export function spriteBody(color?: AgentColorName | string): string;
export function ditherCells(px: number): number;
export function inBody(u: number, v: number): boolean;
export function bodyPath(x?: number, y?: number, s?: number): string;
export function toneAt(x: number, y: number, n: number, turn?: [number, number]): number;
export function blockToneAt(x: number, y: number, nx: number, ny: number): number;
export function bodySvg(color: AgentColorName | string | SkyPair | undefined, n: number, deep?: boolean): string;
export function eyeShapes(style?: EyeStyle | string, pose?: Pose): EyeShape[];
export function drawEyes(ctx: Ctx2D, x: number, y: number, s: number, shapes: EyeShape[], color?: string): void;
export function drawAgent(ctx: Ctx2D, x: number, y: number, s: number, opts?: DrawAgentOptions): void;
export function drawBlock(
  ctx: Ctx2D,
  x: number,
  y: number,
  w: number,
  h: number,
  opts?: { color?: AgentColorName | string; eyes?: EyeStyle | string; corners?: number[] },
): void;
export function spriteGrid(n?: number, style?: EyeStyle | string): string[];

export type AccessoryName =
  | "hat"
  | "cap"
  | "headphones"
  | "bow"
  | "crown"
  | "antenna"
  | "headset"
  | "beanie"
  | "party"
  | "flower"
  | "scarf";
export const ACCESSORY_PALETTE: Record<string, string>;
/** An accessory letter's color, on a light ground or a dark one. */
export function accessoryInk(ch: string, dark?: boolean): string;
/** Lowercase accessory letters that are a 2-tone checker of two palette letters. */
export const ACCESSORY_CHECK: Record<string, [string, string]>;
export const ACCESSORIES: Record<AccessoryName, { ox: number; oy: number; rows: string[] }>;
export const ACCESSORY_NAMES: ["none", ...AccessoryName[]];
export const ACCESSORY_REACH: { top: number; left: number; right: number; bottom: number };
/** How far one accessory reaches above the body, in body fractions (0 for none): room for what sits over it. */
export function accessoryTop(name?: string): number;
export function drawAccessory(
  ctx: Ctx2D,
  s: number,
  name: string,
  frame?: BodyFrame,
  t?: number,
  active?: boolean,
  dark?: boolean,
  /** A sleeping agent's zz drawn over it, their cells (`sleepCells`) and ink: a part close to that ink keeps clear. */
  zz?: { cells: [number, number][]; ink: string },
): void;
/** Where each z of `drawSleep` starts (its top-left cell), on the body's 16×16 grid; each is 3 wide and 4 tall. */
export const SLEEP_SPOTS: [number, number][];
export function drawSleep(ctx: Ctx2D, s: number, frame: BodyFrame | undefined, color: string, t?: number): void;
/** The cells `drawSleep` fills at `t` (both z's without it), each [x, y] of its top-left corner on the body's grid. */
export function sleepCells(t?: number): [number, number][];
export function sleepPose(t?: number, seed?: number): Pose;

export type CallGesture = "nod" | "shake" | "wave" | "inhale";
export const GESTURE_SECONDS: Record<CallGesture, number>;
export function gesturePose(
  kind: CallGesture,
  e: number,
  amp?: number,
): { turn: [number, number]; squash: number; hop: number; expression?: Expression } | null;
export function levelSquash(level: number): number;
export function followLevel(prev: number, next: number, dtMs: number): number;
export function callPose(
  base: Pose,
  on?: {
    gaze?: readonly [number, number] | null;
    level?: number;
    gesture?: { kind: CallGesture; elapsed: number; amp?: number } | null;
    still?: boolean;
  },
): { pose: Pose; hop: number };
