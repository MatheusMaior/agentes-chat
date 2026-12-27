import { gradientOf } from "@agenteschat/ui/agent/engine";
import { agentFrame } from "@/agent/AgentAvatar";
import { argb, drawingNumbers } from "@/agent/drawing-numbers";
import type { AgentLookInput } from "@/agent/looks";
import { STILL_T, seedOf } from "@/agent/poses";
import { RING_FORMAT } from "./plan";

/**
 * An agent's face for a call that rings an Android phone with the app closed (ADR 0298). None of this code runs then,
 * so the app saves the agents' drawings ahead, as the numbers Android's own drawer plays (`Drawing.kt`), and the ring's
 * screen (`RingFace.kt` in modules/push-faces) turns the head and shuts the eyes by going from one to another.
 */

/** The face's side on the ring's screen, here and over the lock screen (`RingScene.kt`). */
export const RING_FACE = 120;

/** From one side to the other in this many drawings, the middle one straight ahead. */
const TURNS = 11;
const TURN = 0.5;
const turnAt = (i: number): [number, number] => [((i / (TURNS - 1)) * 2 - 1) * TURN, 0];

/** The drawings in the order `RingFace.kt` finds them: the turns, then the eyes shut to one side, ahead, to the other. */
const POSES = [
  ...Array.from({ length: TURNS }, (_, i) => ({ turn: turnAt(i) })),
  ...[0, (TURNS - 1) / 2, TURNS - 1].map((i) => ({ turn: turnAt(i), blink: true })),
];

/**
 * All of it in one list: how it is written (`RING_FORMAT`), the two colors of the agent's sky (each in two halves, as
 * `drawingNumbers` writes one), how many drawings a set has, then each drawing behind its length: the set for a light
 * ground and the one for a dark one, where what the agent wears takes other inks. `rest`: a turn for the app between
 * two drawings.
 */
export async function ringNumbers(
  id: string,
  look: AgentLookInput,
  px: number,
  rest: () => Promise<unknown>,
): Promise<Float32Array> {
  const colors = gradientOf(look.color).flatMap((color) => [argb(color) >>> 16, argb(color) & 0xffff]);
  const parts: ArrayLike<number>[] = [[RING_FORMAT], colors, [POSES.length]];
  for (const dark of [false, true]) {
    for (const pose of POSES) {
      await rest();
      const ops = agentFrame(look, RING_FACE, "idle", STILL_T, seedOf(id), false, undefined, undefined, dark, {
        pose,
        px,
      });
      const drawing = drawingNumbers(RING_FACE, RING_FACE, px, ops);
      parts.push([drawing.length], drawing);
    }
  }
  const all = new Float32Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
