import type { Pose } from "@agenteschat/ui/agent/engine";
import { inOutCubic, lerp, outCubic, outQuint, part } from "@/lib/ease";
import { type Depth, SKY_FOOT, SKY_HEAD, SKY_MELT } from "@/sky/pixel-sky";

/**
 * Opening the app, as numbers (`LaunchSplash`): no React Native here. It starts on the native launch image, the app's
 * agent in the middle of a bare page. The sky opens out from it and a cloud comes up under its feet. Once the app is
 * ready, all of that sky folds up into the one behind Conversas' bar, the page coming up after it, and the agent leaps
 * into the right hand's own field. Over any other screen the sky lifts off whole, with the agent on its cloud. Times in
 * ms, sizes in points. What moves is worklets.
 */
export const LAUNCH = {
  /** The least it stays once its first frame is up: the sky is all there and the agent on its cloud. */
  least: 420,
  /** The longest it waits, once ready, for Conversas to be drawn under it. */
  drawn: 1200,
  /** How long it waits before one line says why it is still here. */
  lineAfter: 2500,
  /** Leaving with reduced motion: all of it fades. */
  reducedExit: 250,
  /** Coming back over the app, for a server that stopped answering. */
  comesBack: 200,
} as const;

/** The native launch image (assets/images/splash-icon.png, 512 px with the body at 56 to 456) is 120 points wide. */
export const NATIVE_IMAGE = 120;
/** So the agent's body there is this wide, in the middle of the screen: the splash starts exactly on it. */
export const LOGO = (NATIVE_IMAGE * 400) / 512;
/** The agent in the logo (the same as the app icon). */
export const LOGO_LOOK = { color: "sky", eyes: "round" } as const;
/** Glad that you are here, and on its way up to the right hand's field, looking there. */
export const GLAD: Pose = { expression: "happy" };
export const LEAPING: Pose = { expression: "happy", turn: [-0.6, -0.3] };
/** A blink, while it waits. */
export const SHUT: Pose = { expression: "closed" };

/** Whether one line says why it waits: only once it's late, then why (no network, or just slow). */
export function waitLine(late: boolean, offline: boolean): "offline" | "slow" | null {
  if (!late) return null;
  return offline ? "offline" : "slow";
}

/** The screen it opens on. `bar`: how tall Conversas' bar is taken to be until the home tells its own. */
export interface Stage {
  width: number;
  height: number;
  bar: number;
}

/** The agent's feet on the launch image. */
export const feetOf = (stage: Stage) => stage.height / 2 + LOGO / 2;
/** The foot of the sky as it opens: all that melts of it is under the screen. */
export const footOf = (stage: Stage) => stage.height + SKY_MELT;
/** The top of the agent's cloud: it stands this deep in it. */
const DEEP = 22;
export const bankOf = (stage: Stage) => feetOf(stage) - DEEP;

/**
 * Waiting on something the person can act on (a server that doesn't answer), the sky goes up to leave them room: the
 * agent's middle and the sky's foot then, as shares of the screen's height.
 */
const ASKS = { agent: 0.3, foot: 0.58 } as const;
/** How far up that takes the agent, and the sky. */
export const agentAsks = (stage: Stage) => stage.height * (ASKS.agent - 0.5);
export const skyAsks = (stage: Stage) => stage.height * ASKS.foot - footOf(stage);

/** How much of the sky's way each thing in it goes: what is near is gone first, and what is far last. */
const GOES: Record<Depth, number> = { hero: 1.1, near: 1.16, mid: 1, far: 0.86 };
/** How far the sky goes to stand behind a header as tall as it usually is. */
const wayUp = (stage: Stage) => footOf(stage) - (stage.bar + SKY_HEAD + SKY_FOOT);

/** The top of a cloud as the app opens, `y` its place in the home's sky: as far under that as it will go. */
export const openedAt = (y: number, depth: Depth, stage: Stage) => stage.bar + y + wayUp(stage) * GOES[depth];
/** How far something at a depth goes as the sky moves by `way`. */
export const goesWith = (depth: Depth, way: number) => way * GOES[depth];
/** How far a depth's clouds go to stand in the home's sky, under a bar this tall, or off the screen where it isn't. */
export const cloudsGo = (depth: Depth, stage: Stage, bar: number | null) =>
  bar === null ? goesWith(depth, -footOf(stage)) : bar - stage.bar - goesWith(depth, wayUp(stage));

/** The agent leaves its cloud and lands in the field, `f` into the fold. */
const LEAPS = 85;
export const LANDS = 490;
/** The face popping in where it landed, and with it the end of it all. */
const POPS = 200;
export const FOLDED = LANDS + POPS;

/** A frame moves the fold by no more than this: the screen under it can take one for a long while, being built. */
const STEP = 50;
/** So many frames in a row, each no longer than this, say that screen is there. */
const CALM = { frames: 2, most: 34 } as const;
/** And it starts without them after so long, on a phone whose frames never are. */
const WAITS = 200;

/** The fold's own clock: `f` ms into it, under zero until it starts, after `calm` frames in a row and `waited` ms. */
export interface FoldTick {
  f: number;
  calm: number;
  waited: number;
}
export const UNFOLDED: FoldTick = { f: -1, calm: 0, waited: 0 };

/**
 * One frame of it, `frame` ms long. By the wall clock it was over in the one frame the system takes to draw Conversas
 * for the first time: nobody saw it. So it starts once that is drawn, and a long frame holds it instead of taking it on.
 */
export function foldTick({ f, calm, waited }: FoldTick, frame: number): FoldTick {
  "worklet";
  const step = Math.min(frame, STEP);
  if (f >= 0) return { f: Math.min(f + step, FOLDED), calm, waited };
  const next = { f: -1, calm: frame <= CALM.most ? calm + 1 : 0, waited: waited + step };
  return next.calm >= CALM.frames || next.waited >= WAITS ? { ...next, f: 0 } : next;
}

/** The sky goes off this long into the fold. */
const STARTS = 60;
/** How much of its way up the sky has gone, `f` into the fold: off with the leap, and slowly into its place. */
export function foldAt(f: number): number {
  "worklet";
  return 0.35 * outQuint(part(f, STARTS, 560)) + 0.65 * inOutCubic(part(f, STARTS / 2, 470));
}

/** Where something in the sky is: up by `asks` while it waits on the person (`up`, 0 to 1), then on to where it `goes`. */
export function skyAt(f: number, up: number, asks: number, goes: number): number {
  "worklet";
  return lerp(asks * up, goes, foldAt(f));
}

/** How much of the sky is left over the home's own, once both stand in the same place: what is in the bar comes through. */
export function skyLeft(f: number): number {
  "worklet";
  return 1 - part(f, 300, 470);
}

/** The bare page under the sky, gone as the fold starts (the sky covers it) unless the sky stood higher (`up`). */
export function groundLeft(f: number, up: number): number {
  "worklet";
  return f < 0 ? 1 : up > 0 ? 1 - part(f, 0, 160) : 0;
}

/** The agent and its cloud sway in the air, `e` since the first frame, until the fold has them. */
export function swayAt(e: number, f: number): number {
  "worklet";
  return 2.4 * Math.sin((e - 300) * 0.0025) * part(e, 300, 900) * (1 - part(f, 0, 110));
}

/** How pressed its body is as the cloud comes up under it (as an engine pose's `squash`). */
export function touchAt(e: number): number {
  "worklet";
  return 1.3 * Math.sin(Math.PI * part(e, 230, 450));
}

/** Whether it blinks. */
export function blinksAt(e: number): boolean {
  "worklet";
  return e % 3100 > 2980;
}

/** How pressed it is as it gathers for its leap, and how far its cloud gives under it. */
export function crouchAt(f: number): number {
  "worklet";
  return 2 * Math.sin(Math.PI * part(f, 0, 110));
}
export function dipAt(f: number): number {
  "worklet";
  return 12 * Math.sin(Math.PI * part(f, 0, 170));
}

/** Its cloud stands before its feet until it is off it, and behind it from there. */
export const OFF = 105;
/**
 * Where its cloud is: it goes the way of the sky, but only once the agent is off it. Gone up with the sky, it passed
 * over the agent's face as it leapt.
 */
export function bankAt(f: number, up: number, asks: number, goes: number): number {
  "worklet";
  return skyAt(f - (OFF - STARTS), up, asks, goes);
}

/** Where the agent stands: the middle of its feet and how large its body is. */
export interface Stand {
  x: number;
  feet: number;
  size: number;
}

/** Its leap from its cloud into the field, `f` into the fold, and how pressed it is on the way. */
export function leapAt(f: number, from: Stand, to: Stand): Stand & { squash: number } {
  "worklet";
  const leap = part(f, LEAPS, LANDS);
  return {
    x: lerp(from.x, to.x, inOutCubic(leap)),
    feet: lerp(from.feet, to.feet, outCubic(leap)) - 46 * Math.sin(Math.PI * leap),
    size: lerp(from.size, to.size, inOutCubic(part(f, LEAPS, LANDS - 10))),
    squash: crouchAt(f) - 1.1 * Math.sin(Math.PI * part(leap, 0, 0.7)),
  };
}

/** How much of the right hand's own look it has taken on the way there. */
export function changedAt(f: number): number {
  "worklet";
  return part(f, 190, 330);
}

/** How large the right hand's face is in its field: none of it while the agent is on its way, then it pops in. */
export function faceAt(f: number): number {
  "worklet";
  if (f < 0 || f >= FOLDED) return 1;
  if (f < LANDS) return 0;
  return lerp(0.72, 1, outCubic(part(f, LANDS, LANDS + 90))) + 0.14 * Math.sin(Math.PI * part(f, LANDS, FOLDED));
}

/** How far under its place the home's page is, coming up after the sky. */
export function pageAt(f: number): number {
  "worklet";
  return f < 0 ? 0 : 90 * (1 - outCubic(part(f, 40, 470)));
}
