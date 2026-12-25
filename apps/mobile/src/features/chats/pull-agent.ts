import type { Pose } from "@agenteschat/ui/agent/engine";
import { clamp, lerp, part } from "@/lib/ease";

/**
 * The agent a pull brings up on Conversas, as numbers (`PullAgent`): it comes up from behind a cloud looking at the
 * finger, is in the air for as long as the news take, and lands glad when they came. `down`: how far the page is pulled,
 * in points. What moves is worklets.
 */

/** The faces that look at the finger, from one side to the other. */
export const GAZES = 7;
const FLIGHTS = 3;
const CAUGHT = GAZES;
const FLIES = CAUGHT + 1;
const GLAD = FLIES + FLIGHTS;
const SHUT = GLAD + 1;
/** Every face it has, each a still drawn once: one is shown at a time. */
export const FACES = SHUT + 1;
/** The one that looks straight ahead, there before the others are drawn. */
export const AHEAD = (GAZES - 1) / 2;

/** What a face is. */
export function facePose(face: number): Pose {
  if (face < GAZES) {
    const to = face / AHEAD - 1;
    // A little down as well: the finger is under it.
    return { turn: [to * 0.8, 0.35], look: [to * 0.07, 0.06] };
  }
  if (face === CAUGHT) return { expression: "surprised", turn: [0, 0.2] };
  if (face < GLAD) return { writing: true, turn: [0.25 + 0.2 * (face - FLIES), -0.05] };
  return { expression: face === GLAD ? "happy" : "closed" };
}

/** How long it is surprised that the pull took, and how long its hop of joy goes. */
export const CAUGHT_MS = 260;
export const CHEER_MS = 260;
/** How far aside of the screen's middle a finger has it look all the way there. */
const GAZE_REACH = 160;

/** What the pull is at, as the agent knows it. `caught` and `cheered`: since when, in ms. */
export interface PullMoment {
  /** Off for the news, or let go to be. */
  away: boolean;
  held: boolean;
  glad: boolean;
  caught: number;
  cheered: number;
  /** How long it has been in the air. */
  aloft: number;
  /** The finger's way from the screen's middle, in points. */
  aside: number;
}

/** Which of its faces it shows. */
export function faceAt({ away, held, glad, caught, aloft, aside }: PullMoment): number {
  "worklet";
  if (glad) return GLAD;
  if (caught < CAUGHT_MS) return CAUGHT;
  if (away) return FLIES + Math.round(((Math.sin(aloft * 0.0017) + 1) / 2) * (FLIGHTS - 1));
  if (!held) return SHUT;
  return Math.round((clamp(aside / GAZE_REACH, -1, 1) + 1) * AHEAD);
}

/** How far it is off its cloud, and how pressed its body is (as an engine pose's `squash`: under zero, stretched). */
export function bodyAt({ away, caught, cheered, aloft }: PullMoment): { up: number; squash: number } {
  "worklet";
  const cheer = Math.sin(Math.PI * part(cheered, 0, CHEER_MS));
  if (cheer > 0.001) return { up: cheer * 6, squash: -0.8 * cheer };
  const start = Math.sin(Math.PI * part(caught, 0, 220));
  const hop = away ? Math.abs(Math.sin(aloft * 0.0036)) * 4 : 0;
  if (start > 0.001) return { up: hop + start * 4, squash: -1.2 * start };
  return { up: hop, squash: away ? lerp(1, -0.4, part(hop, 0.4, 1.8)) : 0 };
}

/**
 * Pulled from here to there they come out, and past it they go with the page. It is all out before the pull takes
 * (`PULL_ARMS`), its head under the title in the bar at any moment of the way.
 */
const OUT = { from: 10, to: 60 } as const;

/** The top of its cloud, from the bar's foot on a page at rest: up from under the page's own head, swaying in the wind. */
export function cloudAt(down: number, aloft: number): number {
  "worklet";
  return lerp(10, 36, part(down, OUT.from, OUT.to)) - Math.min(down, OUT.to) + Math.sin(aloft * 0.0031) * 1.6;
}

/** Its feet, from the top of its cloud: they are always in it, and the rest of it comes up over it. */
export function feetAt(down: number): number {
  "worklet";
  const out = part(down, OUT.from, OUT.to);
  return lerp(78, 52, 1 - (1 - out) ** 2) - lerp(10, 36, out);
}

/** How much of it all shows: nothing of it on a page that rests. */
export const pullShown = (down: number) => {
  "worklet";
  return part(down, 3, 14);
};
