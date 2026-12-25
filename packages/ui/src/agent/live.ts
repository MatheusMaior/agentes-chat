/**
 * Living agents: one shared loop draws every agent avatar on screen from the
 * agent engine (engine.js). Only what says something moves: an agent at work
 * or waiting on someone, a face playing or the gaze, about 24 times a second,
 * and an agent under the pointer, about 12 (every blink still shows; a slow
 * turn reads the same). An agent at rest or asleep stands still, drawn once
 * as with reduced motion: its blinks and turns cost a frame each for every
 * avatar on screen, with nothing to say. Out of sight (`sight`, ADR 0228)
 * none moves; after a while with no input, or with another window in front,
 * only one at work, in a call or making a face does, and with nothing moving the loop
 * stops. In a call an agent turns toward its own gaze (the speaker's tile) and
 * moves with its voice's level. A page can set a gaze point
 * (the landing's pointer): avatars inside an element marked `data-gaze` turn
 * their heads toward it.
 */
import { onSight, outOfSight, type Sight, sight } from "../sight";
import { avatarSky } from "../sky/avatar";
import { motionHeld, onMotionHeld } from "../sky/engine";
import { PAINT_ATTRS } from "../theme";
import {
  ACCESSORY_REACH,
  type AgentColorName,
  bodyTones,
  type CallGesture,
  callPose,
  type DrawAgentOptions,
  drawAccessory,
  drawAgent,
  drawSleep,
  EYE_COLOR,
  GESTURE_SECONDS,
  idlePose,
  type Pose,
  sleepCells,
  sleepPose,
} from "./engine.js";

export interface LiveAgent {
  canvas: HTMLCanvasElement;
  /** The avatar's box (the body), for size and gaze. */
  box: HTMLElement;
  /** Read each frame: what to draw. */
  look: () => {
    color?: AgentColorName;
    eyes?: DrawAgentOptions["eyes"];
    accessory?: string;
    state: "idle" | "thinking" | "writing" | "waiting" | "sleeping";
    expression?: Pose["expression"];
    seed: number;
    /** Plays the transient face started by `playAgentReaction` with this key (e.g. a message id). */
    reactionKey?: string;
    /** Stands in its tile: its own pixel sky fills the box and the agent stands inside it. */
    framed?: boolean;
    /** Unframed, what it stands on when that is not the page (`Avatar`'s `ground`). */
    ground?: "light" | "dark";
    /** In a call: where it looks, [x, y] in -1..1 ([0, 0] at the viewer); null lets it look around. */
    gaze?: readonly [number, number] | null;
    /** In a call: its voice's level (0..1), read each frame. While it is heard, the agent counts as busy. */
    level?: { current: number };
  };
}

/** A person's 👍 (`up`) or 👎 (`down`) on what this agent wrote, or a call's gesture (`nod`, `shake`, `wave`, `inhale`). */
export type AgentReaction = "up" | "down" | CallGesture;
/** How long a 👍 or 👎 face lasts before the agent goes back to idle (a gesture lasts its `GESTURE_SECONDS`). */
export const REACTION_SECONDS = 1.6;
const reactions = new Map<string, { kind: AgentReaction; t0: number; amp?: number }>();
const isGesture = (kind: AgentReaction): kind is CallGesture => kind !== "up" && kind !== "down";
const secondsOf = (kind: AgentReaction) => (isGesture(kind) ? GESTURE_SECONDS[kind] : REACTION_SECONDS);
const clock = () => (typeof performance === "object" ? performance.now() : Date.now());

/**
 * The face for a reaction `e` seconds in: 👍 is
 * happy, then hearts, with a small hop at the start; 👎 is surprised, then a
 * thoughtful look up and aside. With reduced motion only the expression
 * changes (no hop, no turn). `hop` is a fraction of the body's size.
 */
export function reactionPose(kind: "up" | "down", e: number, still: boolean): { pose: Pose; hop: number } {
  if (kind === "up") {
    const expression = e < 0.65 ? "happy" : "heart";
    if (still) return { pose: { expression, blink: false, turn: [0, 0], squash: 0 }, hop: 0 };
    return {
      pose: {
        expression,
        blink: false,
        turn: [0, -0.2],
        squash: Math.sin(e * 13) * 0.8 * Math.max(0, 1 - e / 1.2),
      },
      hop: e < 0.6 ? Math.abs(Math.sin((e * Math.PI) / 0.3)) * 0.07 : 0,
    };
  }
  if (e < 0.55)
    return {
      pose: { expression: "surprised", blink: false, turn: still ? [0, 0] : [0, -0.1], squash: still ? 0 : -0.6 },
      hop: 0,
    };
  return {
    pose: { expression: undefined, blink: false, look: [-0.28, -0.32], turn: still ? [0, 0] : [-0.4, -0.3], squash: 0 },
    hop: 0,
  };
}

/** The reaction playing for `key` and how far in it is (seconds), or null. */
export function agentReactionOf(
  key: string | undefined,
): { kind: AgentReaction; elapsed: number; amp?: number } | null {
  if (!key) return null;
  const r = reactions.get(key);
  if (!r) return null;
  const elapsed = (clock() - r.t0) / 1000;
  if (elapsed > secondsOf(r.kind)) {
    reactions.delete(key);
    return null;
  }
  return { kind: r.kind, elapsed, amp: r.amp };
}

/**
 * Every avatar drawn with `reactionKey === key` makes the reaction's face for
 * ~1.6 s, or plays the gesture (`amp`: a nod's size, 0.12..0.18), then goes back to idle. With reduced motion the loop
 * stands still, so the faces are drawn at each change, and a gesture only shows its eyes.
 */
export function playAgentReaction(key: string, kind: AgentReaction, amp?: number) {
  reactions.set(key, { kind, t0: clock(), amp });
  const redraw = () => {
    for (const a of agents) if (a.look().reactionKey === key) drawLive(a, clock() / 1000);
  };
  redraw();
  if (reduced()) {
    for (const ms of [600, 700, (secondsOf(kind) + 0.05) * 1000]) setTimeout(redraw, ms);
  } else wakeLiveAgents();
}

const agents = new Set<LiveAgent>();
// Observers report boxes. Keep the canvases they own together so resizing a page of avatars costs one pass.
interface AgentBox {
  agents: Set<LiveAgent>;
  visible: boolean;
  size?: number;
}
const boxes = new WeakMap<HTMLElement, AgentBox>();
const visible = new Set<LiveAgent>();
/** Boxes under the pointer: their agent moves, whatever it is doing. */
const hovered = new WeakSet<HTMLElement>();
/** Moving on the last frame drawn: one that stops gets its still frame, once. */
const moving = new Set<LiveAgent>();
let raf = 0;
/** The wait before the next frame is asked for: asking for every frame of the screen kept the page busy between draws. */
let pause: ReturnType<typeof setTimeout> | undefined;
/** An agent on screen moved on the last frame drawn: the loop asks for the next one. */
let wanted = false;
let last = 0;
let lastRest = 0;
let gaze: { x: number; y: number } | null = null;
/** Each agent's gaze as drawn: it eases toward its `gaze`, so a new speaker turns the head instead of snapping it. */
const eased = new WeakMap<LiveAgent, { x: number; y: number; t: number }>();
/** Seconds for the head to cover most of the way to a new gaze. */
const GAZE_EASE = 0.15;
let observer: IntersectionObserver | null = null;
/** Frame gaps (ms): an agent at work, and one at rest. */
const ACTIVE_MS = 40;
const REST_MS = 80;
/** The gap to the next frame drawn: rest's while no agent moves at the full rate. */
let gap = ACTIVE_MS;
/** The wait ends this long before the gap does (a 60 Hz screen's frame), so the frame drawn is never a late one. */
const FRAME_LEAD_MS = 17;

// Read every frame for every avatar: kept here instead of asking the page (a layout read, a media query).
let resizes: ResizeObserver | null = null;
let darkCache = new WeakMap<Element, boolean>();
let motionQuery: MediaQueryList | null | undefined;
const reduced = () => {
  if (motionQuery === undefined) {
    motionQuery = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
    // Motion allowed again: the loop starts moving.
    motionQuery?.addEventListener?.("change", () => {
      if (!motionQuery?.matches) wakeLiveAgents();
    });
  }
  return motionQuery?.matches === true;
};

// From the ResizeObserver, which reads it while the layout is fresh. Read here, right after another avatar's canvas
// changed size, it would lay the whole page out again for each avatar: a conversation opens with a hundred of them.
const sizeOf = (box: HTMLElement) =>
  boxes.get(box)?.size ?? (typeof ResizeObserver === "function" ? 0 : box.clientWidth);

/** How many agents the loop is drawing (tests). */
export function liveAgentCount() {
  return agents.size;
}

/** Where avatars inside `[data-gaze]` look (client coordinates), or null to let them wander. */
export function setGaze(point: { x: number; y: number } | null) {
  gaze = point;
  if (point) wakeLiveAgents();
}

/**
 * In the app expressions are rare (one every ~18 s per agent); thinking speeds the head up. `still`: the one pose an
 * agent holds while it doesn't move (reduced motion's).
 */
function poseFor(a: ReturnType<LiveAgent["look"]>, t: number, box: HTMLElement, gazing: boolean, still: boolean): Pose {
  if (a.state === "sleeping") return sleepPose(still ? undefined : t, a.seed);
  if (a.state === "writing") return { writing: true, turn: [Math.sin(t * 1.3 + a.seed) * 0.15, 0.1] };
  // Waiting on you: looking up out of its card, blinking, now and then a glance aside.
  if (a.state === "waiting") {
    const pose: Pose = idlePose(t, a.seed, { every: 99, expressions: [] });
    const g = Math.sin(t * 0.35 + a.seed * 2);
    pose.expression = undefined;
    pose.turn = [g > 0.85 ? 0.45 : g < -0.9 ? -0.4 : 0.05, -0.32];
    pose.look = [0, -0.12];
    return pose;
  }
  const pose: Pose = idlePose(t, a.seed, { active: a.state === "thinking", every: 18 });
  if (a.state === "thinking") pose.expression = undefined;
  if (a.expression) pose.expression = a.expression;
  if (gazing && gaze && a.state !== "thinking") {
    const r = box.getBoundingClientRect();
    const k = (v: number) => Math.max(-1, Math.min(1, v));
    pose.turn = [k((gaze.x - (r.left + r.width / 2)) / 380), k((gaze.y - (r.top + r.height / 2)) / 300)];
  }
  return pose;
}

const isDark = (el: Element) => {
  let dark = darkCache.get(el);
  if (dark === undefined) {
    dark = el.closest("[data-theme]")?.getAttribute("data-theme") === "dark";
    darkCache.set(el, dark);
  }
  return dark;
};

/**
 * Draws one agent now: at `t` if it moves (`agentMotion`), else in its still pose. Framed: the canvas is the tile (the
 * agent's sky, then the agent standing in it). Unframed: the canvas is a bit larger than the box, with room for
 * accessories.
 */
export function drawLive(agent: LiveAgent, t: number) {
  const { canvas, box } = agent;
  const size = sizeOf(box);
  if (!size) return;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    return;
  }
  if (!ctx) return;
  const still = motionOf(agent) === "still";
  const dpr = Math.min(2, typeof devicePixelRatio === "number" ? devicePixelRatio : 1);
  if (agent.look().framed) {
    drawFramed(agent, ctx, size, dpr, t, still);
    return;
  }
  const R = ACCESSORY_REACH;
  const w = Math.round(size * (1 + R.left + R.right) * dpr);
  const h = Math.round(size * (1 + R.top + R.bottom) * dpr);
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  ctx.clearRect(0, 0, w, h);
  const look = agent.look();
  const s = size * dpr;
  const { pose, hop: lift } = livePose(agent, t, still);
  const hop = lift * s;
  drawAgent(ctx, R.left * s, R.top * s - hop, s, {
    color: look.color,
    eyes: look.eyes,
    pose,
    cells: size <= 28 ? 8 : 16,
    after: decorate(agent, t, still),
  });
}

/** The pose for this frame, with a playing reaction's face and hop (a fraction of the body), and the call's. */
function livePose(agent: LiveAgent, t: number, still: boolean): { pose: Pose; hop: number } {
  const look = agent.look();
  const gazing = !!gaze && !!agent.box.closest("[data-gaze]");
  const pose = poseFor(look, still ? 0 : t, agent.box, gazing, still);
  const playing = agentReactionOf(look.reactionKey);
  if (playing && !isGesture(playing.kind)) {
    const face = reactionPose(playing.kind, playing.elapsed, still);
    return { pose: { ...pose, ...face.pose }, hop: face.hop };
  }
  // Only a listening agent follows the call's gaze: thinking it looks around, at work or asleep it keeps its own pose.
  const target = look.state === "idle" ? look.gaze : null;
  if (!target) eased.delete(agent);
  return callPose(pose, {
    gaze: target ? easeGaze(agent, target, t, still) : null,
    level: look.level?.current,
    gesture:
      playing && isGesture(playing.kind) ? { kind: playing.kind, elapsed: playing.elapsed, amp: playing.amp } : null,
    still,
  });
}

/** Moves the agent's drawn gaze toward `target` for the frame at `t` (at once when still or the first time). */
function easeGaze(agent: LiveAgent, target: readonly [number, number], t: number, still: boolean): [number, number] {
  const prev = eased.get(agent);
  const k = !prev || still ? 1 : 1 - Math.exp(-Math.max(0, t - prev.t) / GAZE_EASE);
  const x = prev ? prev.x + (target[0] - prev.x) * k : target[0];
  const y = prev ? prev.y + (target[1] - prev.y) * k : target[1];
  eased.set(agent, { x, y, t });
  return [x, y];
}

/** Still turning toward its gaze: it moves until it gets there. */
function turning(agent: LiveAgent, target: ReturnType<LiveAgent["look"]>["gaze"]): boolean {
  const at = eased.get(agent);
  if (!target || !at) return false;
  return Math.abs(target[0] - at.x) + Math.abs(target[1] - at.y) > 0.01;
}

/**
 * The tile: the agent's pixel sky fills the
 * canvas; the agent stands centered, feet near the bottom edge, smaller with
 * an accessory so it has room above (at every size: the agent is always itself).
 */
function drawFramed(
  agent: LiveAgent,
  ctx: CanvasRenderingContext2D,
  size: number,
  dpr: number,
  t: number,
  still: boolean,
) {
  const { canvas, box } = agent;
  const s = Math.round(size * dpr);
  if (canvas.width !== s || canvas.height !== s) {
    canvas.width = s;
    canvas.height = s;
  }
  ctx.clearRect(0, 0, s, s);
  const look = agent.look();
  const sky = avatarSky(look.color, s, isDark(box));
  if (sky) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(sky, 0, 0, s, s);
  }
  const inner = s * (look.accessory ? 0.6 : 0.66);
  const x = (s - inner) / 2;
  const y = s - inner - s * (look.accessory ? 0.1 : 0.14);
  const { pose, hop } = livePose(agent, t, still);
  drawAgent(ctx, x, y - hop * inner, inner, {
    color: look.color,
    eyes: look.eyes,
    pose,
    cells: size <= 32 ? 12 : undefined,
    after: decorate(agent, t, still),
  });
}

/**
 * What sits on the body: its accessory, then a sleeping agent's zz (the body's darkest tone on a light ground), in the
 * inks of the ground it stands on: its tile's sky (the page's theme), else its `ground` or the page.
 */
function decorate(agent: LiveAgent, t: number, still: boolean): DrawAgentOptions["after"] {
  const look = agent.look();
  const accessory = look.accessory;
  const sleeping = look.state === "sleeping";
  if (!accessory && !sleeping) return undefined;
  const dark = !look.framed && look.ground ? look.ground === "dark" : isDark(agent.box);
  const ink = sleeping ? (dark ? EYE_COLOR : (bodyTones(look.color)[0] ?? EYE_COLOR)) : "";
  const zt = still ? undefined : t;
  return (g, side, frame) => {
    if (accessory)
      drawAccessory(
        g,
        side,
        accessory,
        frame,
        still ? 0 : t,
        look.state === "thinking",
        dark,
        sleeping ? { cells: sleepCells(zt), ink } : undefined,
      );
    if (sleeping) drawSleep(g, side, frame, ink, zt);
  };
}

/** Redraws every agent at once (a new theme changes their skies; the loop may be standing still). */
function redrawAll() {
  darkCache = new WeakMap();
  const t = clock() / 1000;
  for (const a of agents) drawLive(a, t);
}

let themeWatch: MutationObserver | null = null;
function watchTheme() {
  if (themeWatch || typeof MutationObserver === "undefined" || typeof document === "undefined") return;
  themeWatch = new MutationObserver(redrawAll);
  // Subtree: a page can theme its own part (the landing's `data-theme`).
  themeWatch.observe(document.documentElement, { attributes: true, subtree: true, attributeFilter: PAINT_ATTRS });
}

/** How an agent moves in a frame: at the full rate, at rest's, or not at all. */
export type AgentMotion = "full" | "rest" | "still";

/**
 * How an agent moves now. Busy (at work, waiting on someone, making a face, following the gaze): the full rate; at
 * rest or asleep under the pointer: rest's rate; else still. With no input for a while (`idle`), or with another window
 * in front (`away`, at rest's rate: nobody follows it closely there), only an agent at work moves: one waiting on
 * someone who isn't there would move for hours. A face being made always plays to its end, or it would stay on. An
 * agent in a call (`live`) moves even with nobody touching the app: people listen to a call without a key or a click.
 * Never with reduced motion, nor out of sight. Where the app paints in software (`held`, `holdSkies`) every frame is a
 * repaint on the CPU: only what is short or answers someone moves there (a face being made, a voice in a call, at
 * rest's rate), and an agent at work stands still, its ring and its words saying so.
 */
export function agentMotion(
  state: ReturnType<LiveAgent["look"]>["state"],
  on: {
    sight: Sight;
    reduced: boolean;
    reacting: boolean;
    gazing: boolean;
    hovered: boolean;
    /** In a call (its voice heard, or turning to a new gaze): moves even with nobody touching the app. */
    live?: boolean;
    /** The app paints in software (`motionHeld`). */
    held?: boolean;
  },
): AgentMotion {
  if (on.reduced || on.sight === "hidden") return "still";
  if (on.reacting) return "full";
  if (on.live) return on.held || on.sight === "away" ? "rest" : "full";
  if (on.held) return "still";
  if (on.sight !== "present") {
    if (state !== "thinking" && state !== "writing") return "still";
    return on.sight === "away" ? "rest" : "full";
  }
  if ((state !== "idle" && state !== "sleeping") || on.gazing) return "full";
  return on.hovered ? "rest" : "still";
}

const motionOf = (a: LiveAgent): AgentMotion => {
  const look = a.look();
  return agentMotion(look.state, {
    sight: outOfSight() ? "hidden" : sight(),
    reduced: reduced(),
    reacting: Boolean(look.reactionKey && reactions.has(look.reactionKey)),
    gazing: Boolean(gaze && a.box.closest("[data-gaze]")),
    hovered: hovered.has(a.box),
    live: voiceMoves(look.level) || turning(a, look.gaze),
    held: motionHeld(),
  });
};

/** Below this level an agent's voice is silence: a listening face in a call stands still until it turns or speaks. */
const VOICE_MOVES = 0.02;

/** An agent's voice in a call moves its face: only while it is heard, not for being in a call. */
export const voiceMoves = (level: { current: number } | undefined) => (level?.current ?? 0) > VOICE_MOVES;

function tick(now: number) {
  raf = 0;
  if (now - last >= gap) {
    last = now;
    wanted = false;
    gap = REST_MS;
    const rest = now - lastRest >= REST_MS;
    if (rest) lastRest = now;
    const t = now / 1000;
    for (const a of visible) {
      const motion = motionOf(a);
      if (motion === "still") {
        // It just stopped (back at rest, the pointer gone, out of sight): its still frame.
        if (moving.delete(a)) drawLive(a, t);
        continue;
      }
      moving.add(a);
      wanted = true;
      if (motion === "full") gap = ACTIVE_MS;
      if (rest || motion === "full") drawLive(a, t);
    }
  }
  if (!wanted) return;
  const wait = gap - (now - last) - FRAME_LEAD_MS;
  if (wait > 0) {
    pause = setTimeout(() => {
      pause = undefined;
      raf = requestAnimationFrame(tick);
    }, wait);
  } else raf = requestAnimationFrame(tick);
}

/**
 * Starts the loop if it stands still: something may move now (an agent's state changed, the pointer came over one,
 * someone looks again). The first frame finds out; with nothing moving the loop stops again.
 */
export function wakeLiveAgents() {
  gap = ACTIVE_MS;
  if (raf || pause !== undefined || !visible.size || typeof requestAnimationFrame !== "function") return;
  wanted = true;
  raf = requestAnimationFrame(tick);
}

/** The last animated face scrolled away or unmounted. An intersection will wake the loop again. */
function restIfEmpty() {
  if (visible.size) return;
  if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
  raf = 0;
  clearTimeout(pause);
  pause = undefined;
  wanted = false;
}

function enter(this: HTMLElement) {
  hovered.add(this);
  wakeLiveAgents();
}
function leave(this: HTMLElement) {
  hovered.delete(this);
}

let followsSight = false;

/** Starts drawing an agent; returns the cleanup. */
export function addLiveAgent(agent: LiveAgent): () => void {
  const { box } = agent;
  const group = boxes.get(box) ?? { agents: new Set<LiveAgent>(), visible: typeof IntersectionObserver !== "function" };
  boxes.set(box, group);
  group.agents.add(agent);
  if (group.visible) visible.add(agent);
  agents.add(agent);
  watchTheme();
  // Seen again: the loop starts (busy agents move); out of sight, the next frame stills them and the loop stops.
  if (!followsSight) {
    followsSight = true;
    onSight(wakeLiveAgents);
    onMotionHeld(wakeLiveAgents);
  }
  if (typeof IntersectionObserver === "function") {
    observer ??= new IntersectionObserver((entries) => {
      let shown = false;
      for (const e of entries) {
        const group = boxes.get(e.target as HTMLElement);
        if (!group) continue; // A queued notification for a box since removed.
        group.visible = e.isIntersecting;
        for (const a of group.agents) {
          if (group.visible) visible.add(a);
          else visible.delete(a);
        }
        if (group.visible) shown = true;
      }
      if (!visible.size) restIfEmpty();
      else if (shown) wakeLiveAgents();
    });
    observer.observe(box);
  }
  box.addEventListener("pointerenter", enter);
  box.addEventListener("pointerleave", leave);
  if (typeof ResizeObserver === "function") {
    resizes ??= new ResizeObserver((entries) => {
      const t = clock() / 1000;
      // Every size first, while the layout is fresh, then the drawing: a canvas that changes size makes it stale.
      const resized: AgentBox[] = [];
      for (const entry of entries) {
        const box = entry.target as HTMLElement;
        const group = boxes.get(box);
        if (!group) continue;
        const w = entry.contentRect?.width;
        group.size = typeof w === "number" && w > 0 ? Math.round(w) : box.clientWidth;
        resized.push(group);
      }
      for (const group of resized) for (const a of group.agents) drawLive(a, t);
    });
    resizes.observe(box);
  }
  drawLive(agent, typeof performance === "object" ? performance.now() / 1000 : 0);
  wakeLiveAgents();
  return () => {
    if (!group.agents.delete(agent)) return;
    agents.delete(agent);
    moving.delete(agent);
    if (visible.delete(agent)) restIfEmpty();
    if (group.agents.size) return;
    box.removeEventListener("pointerenter", enter);
    box.removeEventListener("pointerleave", leave);
    observer?.unobserve(box);
    resizes?.unobserve(box);
    boxes.delete(box);
    hovered.delete(box);
  };
}
