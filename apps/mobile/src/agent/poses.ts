import {
  ACCESSORIES,
  type AccessoryName,
  callPose,
  type Expression,
  idlePose,
  type Pose,
  sleepPose,
} from "@agenteschat/ui/agent/engine";

/**
 * How an agent looks in each state: pure, so tests can check it.
 * - idle: looks around, blinks, now and then a happy face or a wink;
 * - run: working, the eyes are short dashes (words arriving);
 * - think: looks up and aside;
 * - rest: eyes closed, breathing slowly;
 * - sleep: rest with a pixel zz over its head (paused until its plan or budget is back).
 */
export type AgentMode = "idle" | "run" | "think" | "rest" | "sleep";

const IDLE_EXPRESSIONS: Expression[] = ["happy", "wink"];

export function poseFor(mode: AgentMode, t: number, seed: number, reduced = false): Pose {
  if (mode === "run") return { ...idlePose(t, seed, { active: true, expressions: [] }), writing: true };
  if (mode === "think") {
    const p = idlePose(t, seed, { every: 99, expressions: [] });
    const g = Math.sin(t * 0.6 + seed);
    return { ...p, turn: [g * 0.45, -0.3], look: [g * 0.12, -0.14] };
  }
  if (mode === "rest" || mode === "sleep") return sleepPose(reduced ? undefined : t, seed);
  return idlePose(t, seed, { every: 12, expressions: IDLE_EXPRESSIONS });
}

/**
 * The pose with a nod its call sent at `nod.at` (the clock's seconds) playing on it, as the web's call faces play it;
 * as it was once the nod is over, and with reduced motion.
 */
export function nodded(pose: Pose, t: number, nod: { at: number; amp: number } | undefined, reduced = false): Pose {
  if (!nod || reduced) return pose;
  return callPose(pose, { gesture: { kind: "nod", elapsed: t - nod.at, amp: nod.amp } }).pose;
}

/** A stable seed per agent (keeps several agents out of step), from any string such as its id. */
export function seedOf(key: string): number {
  let s = 0;
  for (let i = 0; i < key.length; i++) s = (s + key.charCodeAt(i) * (i + 1)) % 997;
  return (s % 7) + (s % 100) / 100;
}

/** The still frame used with reduced motion and in long lists (drawn at t = 2). */
export const STILL_T = 2;

/**
 * Where the body sits in an avatar box of `size`: smaller with an accessory
 * so a hat fits (at every size: the agent is always itself), bottom-aligned;
 * fewer dither cells at small sizes.
 */
export function agentLayout(size: number, hasAccessory: boolean) {
  const withAccessory = hasAccessory;
  const inner = size * (withAccessory ? 0.74 : 0.86);
  return {
    x: (size - inner) / 2,
    y: size - inner,
    inner,
    withAccessory,
    cells: size <= 18 ? 9 : size <= 32 ? 12 : undefined,
  };
}

/**
 * How much wider and shorter a body is by a pose's `squash`, from its feet (the engine's `bodyFrame`): for a still that
 * is moved, on the UI thread. Under zero it is stretched.
 */
export const pressed = (squash: number) => {
  "worklet";
  return { wide: 1 + 0.035 * squash, tall: 1 - 0.045 * squash };
};

/**
 * Inside a framed tile (the web's `drawFramed`): the agent stands centered,
 * feet near the bottom edge, smaller with an accessory so it has room above (at every size).
 */
export function framedLayout(size: number, hasAccessory: boolean) {
  const withAccessory = hasAccessory;
  const inner = size * (withAccessory ? 0.6 : 0.66);
  return {
    x: (size - inner) / 2,
    y: size - inner - size * (withAccessory ? 0.1 : 0.14),
    inner,
    withAccessory,
    cells: size <= 32 ? 12 : undefined,
  };
}

/**
 * A transparent portrait draws the complete body at the photo's size. When it wears something, fit the
 * union of the body and that accessory on the engine's 16-cell grid, including a cap's brim or a scarf below.
 */
export function memberLayout(size: number, accessory?: string) {
  const art = accessory && Object.hasOwn(ACCESSORIES, accessory) ? ACCESSORIES[accessory as AccessoryName] : undefined;
  const cells = size <= 32 ? 12 : undefined;
  if (!art) return { x: 0, y: 0, inner: size, withAccessory: false, cells };
  const left = Math.min(0, art.ox);
  const top = Math.min(0, art.oy);
  const width = Math.max(16, art.ox + Math.max(...art.rows.map((row) => row.length))) - left;
  const height = Math.max(16, art.oy + art.rows.length) - top;
  // A half cell either side keeps the outermost pixels inside the canvas.
  const unit = size / (Math.max(width, height) + 1);
  return {
    x: (size - width * unit) / 2 - left * unit,
    y: (size - height * unit) / 2 - top * unit,
    inner: 16 * unit,
    withAccessory: true,
    cells,
  };
}

/** Framed by default, like the web: not the tiny receipt faces nor the big hero, which stand on their own. */
export const framedByDefault = (size: number) => size >= 20 && size < 64;
