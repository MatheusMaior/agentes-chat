/**
 * One frame of an agent's camera: the room's three layers with a slow parallax, the agent's real face lit by the
 * room between them, and the reaction playing, if any. The camera's lazy chunk (`./load.ts`): the rooms and reactions
 * are only downloaded once a camera shows.
 */
import {
  type AgentColorName,
  bodyTones,
  callPose,
  drawAgent,
  drawEyes,
  EYE_COLOR,
  type EyeStyle,
  eyeShapes,
  idlePose,
  type Pose,
} from "../agent/engine.js";
import { ORBIT_RING, orbitShades } from "../components/PixelSpinner";
import { actorPad, drawHandBehind, type HandMotion, handGaze, handLevel } from "./hand";
import type { G } from "./kit";
import { drawOfficeLive, type OfficeView, officeMoment, officeScene, presence } from "./office";
import { type Head, type Out, REACTIONS, type Reaction, reactionOf } from "./reactions";
import { H, type Layers, M, SCENE_DRAWINGS, type Scene, sceneDrawing, W } from "./scenes";

export type CameraMode = "listening" | "thinking" | "speaking";

export interface CameraFrame {
  scene: string;
  color: AgentColorName;
  eyes?: EyeStyle;
  mode: CameraMode;
  /** A number per agent, so two cameras never breathe in step. */
  seed: number;
  /** The agent's voice, 0..1, while it speaks. */
  level?: { current: number };
  /** Where it looks (the avatar's gaze), null: its own idle. */
  gaze?: readonly [number, number] | null;
  /** The last nod its worker sent, `t0` in seconds of `performance.now()`. */
  nod?: { t0: number; amp: number };
  /** The reaction playing, `t0` as `nod`'s. */
  react?: { id: string; t0: number };
  /** Its raised hand going up or down, `at` in ms of `performance.now()` (`./hand.ts`). */
  hand?: HandMotion | null;
  /** It sits in a shared office: drawn from its desk there, the others behind it (`./office.ts`). */
  office?: OfficeView | null;
}

/** The ids drawn here, for the test that holds them to `./catalog.ts`. */
export const sceneIds = () => SCENE_DRAWINGS.map((s) => s.id);
export const reactionIds = () => REACTIONS.map((r) => r.id);
const now = () => performance.now() / 1000;

/**
 * What the agent does this frame: listening looks where its worker says, thinking looks up, speaking follows its
 * voice; a nod or a reaction on top, which takes over the pose while it plays. The nod its worker sends as it picks the
 * agent to answer comes with its turn to thinking: that nod plays first, looking at whom it answers, then it looks up.
 */
export function cameraPose(st: CameraFrame, t: number, still: boolean, hand: number, look: number | undefined) {
  let base: Pose = still
    ? { turn: [0, 0], blink: false, squash: 0 }
    : idlePose(t, st.seed, { active: st.mode === "thinking", expressions: [], every: 99 });
  let gaze: readonly [number, number] | null = null;
  let gesture: { kind: "nod" | "shake" | "wave" | "inhale"; elapsed: number; amp?: number } | null = null;
  let level = 0;
  const nodding = st.nod && !still && now() - st.nod.t0 < 0.8 ? { ...st.nod, e: now() - st.nod.t0 } : null;
  if (look !== undefined) gaze = [look, 0.06];
  else if (hand > 0 && st.mode === "listening") gaze = handGaze(hand);
  else if (st.mode === "listening" || (st.mode === "thinking" && nodding)) {
    gaze = st.gaze ?? [still ? 0 : 0.1 * Math.sin(t * 0.3 + st.seed), 0.08];
    if (nodding) gesture = { kind: "nod", elapsed: nodding.e, amp: nodding.amp };
  } else if (st.mode === "thinking") {
    base = {
      ...base,
      turn: [0.3 + (still ? 0 : 0.15 * Math.sin(t * 0.9 + st.seed)), -0.7],
      look: [0.06, -0.13],
      expression: undefined,
    };
  } else {
    gaze = st.gaze ?? [still ? 0 : 0.06 * Math.sin(t * 0.4), 0];
    level = st.level?.current ?? 0;
  }
  const r = st.react ? reactionOf(st.react.id) : undefined;
  const e = r && st.react ? now() - st.react.t0 : 0;
  let out: Out = {};
  let playing: { r: Reaction; e: number } | null = null;
  if (r && e >= 0 && e < r.dur) {
    playing = { r, e };
    out = r.pose(still ? r.dur * 0.45 : e, r.dur);
    gesture = still ? null : (out.gesture ?? null);
    if ("gaze" in out) gaze = out.gaze ?? null;
    else if (out.turn) gaze = null;
    base = {
      ...base,
      turn: out.turn ?? base.turn,
      look: out.look ?? base.look,
      squash: still ? base.squash : (out.squash ?? base.squash),
      expression: out.expression,
      writing: out.writing,
      blink: out.blink ?? (out.expression || out.eyes ? false : base.blink),
    };
  }
  const { pose, hop } = callPose(base, { gaze, level, gesture, still });
  const m = still ? 0 : 1;
  return {
    pose,
    hop: hop + m * (out.hop ?? 0),
    drop: m * (out.drop ?? 0),
    tilt: m * (out.tilt ?? 0),
    lean: m * (out.lean ?? 0),
    out,
    playing,
  };
}

/** Sad eyes (the engine has none): angry's slanted pill mirrored, its top cut down toward the outside. */
function sadEyes(g: G, s: number, pose: Pose) {
  g.fillStyle = EYE_COLOR;
  for (const e of eyeShapes("round", { ...pose, expression: undefined, blink: false })) {
    const w = e.w * s * 0.85;
    const h = e.h * s * 0.85;
    const cx = (e.x + e.w / 2) * s;
    const ey = (e.y + e.h * 0.22) * s;
    const ex = cx - w / 2;
    const inner = e.side === 0 ? ex + w : ex;
    const outer = e.side === 0 ? ex : ex + w;
    g.beginPath();
    g.moveTo(inner, ey);
    g.lineTo(outer, ey + h * 0.42);
    g.lineTo(outer, ey + h - w / 2);
    g.quadraticCurveTo(outer, ey + h, cx, ey + h);
    g.quadraticCurveTo(inner, ey + h, inner, ey + h - w / 2);
    g.closePath();
    g.fill();
  }
}

/** The eyes, blush and paw a reaction adds, drawn on the face. */
function faceExtras(g: G, s: number, pose: Pose, out: Out, color: AgentColorName) {
  const plain = eyeShapes("round", { ...pose, expression: undefined, blink: false });
  if (out.eyes === "sad") sadEyes(g, s, pose);
  else if (out.eyes === "sleepy")
    drawEyes(
      g,
      0,
      0,
      s,
      plain.map((e) => ({ ...e, kind: "lid", y: e.y + e.h * 0.5, h: e.h * 0.34 })),
    );
  else if (out.eyes === "squint")
    drawEyes(
      g,
      0,
      0,
      s,
      plain.map((e) => ({ ...e, y: e.y + e.h * 0.38, h: e.h * 0.26 })),
    );
  if (out.blush) {
    g.fillStyle = `rgba(255,110,150,${0.6 * out.blush})`;
    for (const x of [0.17, 0.66]) g.fillRect(s * x, s * 0.62, s * 0.17, s * 0.07);
  }
  if (out.paw) {
    const tones = bodyTones(color);
    const y = s * (0.86 - 0.5 * out.paw);
    g.fillStyle = tones[0] as string;
    g.beginPath();
    g.roundRect(s * 0.12, y - s * 0.015, s * 0.48, s * 0.25, s * 0.1);
    g.fill();
    g.fillStyle = tones[2] as string;
    g.beginPath();
    g.roundRect(s * 0.14, y, s * 0.44, s * 0.22, s * 0.09);
    g.fill();
    g.fillStyle = tones[0] as string;
    for (let i = 1; i < 4; i++) g.fillRect(s * (0.14 + i * 0.11), y, s * 0.015, s * 0.09);
  }
}

const LW = W + 2 * M;
const LH = H + 2 * M;
const mk = (w: number, h: number) => {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  return c;
};
type Trio = { far: HTMLCanvasElement; mid: HTMLCanvasElement; front: HTMLCanvasElement };
/** Each room's still layers, drawn once (about 70 KB of pixels a room). */
const statics = new Map<string, Trio>();
function staticOf(sc: Scene): Trio {
  let s = statics.get(sc.id);
  if (!s) {
    s = { far: mk(LW, LH), mid: mk(LW, LH), front: mk(LW, LH) };
    for (const k of ["far", "mid", "front"] as const) {
      const g = s[k].getContext("2d") as G;
      g.translate(M, M);
      sc[k](g);
    }
    statics.set(sc.id, s);
  }
  return s;
}
let work: Trio | null = null;
let actor: HTMLCanvasElement | null = null;

/** Grid rows of the agent's body (46 of the frame's 90). */
const BODY = 46;

const hexA = (hex: string, a: number) => {
  const n = Number.parseInt(hex.slice(1, 7), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
};

/** The kit's pixel orbit (PixelSpinner's ring and trail), floating by the thinking agent's head. */
function orbit(g: G, x: number, y: number, c: number, still: boolean) {
  const gap = Math.max(1, Math.round(c / 3));
  const size = c * 3 + gap * 2;
  const p = c;
  g.save();
  g.fillStyle = "rgba(4,22,48,0.62)";
  g.beginPath();
  g.roundRect(x - p, y - p, size + p * 2, size + p * 2, (size + p * 2) * 0.3);
  g.fill();
  const head = still ? 0 : Math.floor((performance.now() / 110) % ORBIT_RING.length);
  const alpha = [1, 0.62, 0.38, 0.16];
  orbitShades(head).forEach((shade, i) => {
    const [cx, cy] = ORBIT_RING[i] as readonly [number, number];
    g.fillStyle = `rgba(255,255,255,${alpha[shade]})`;
    g.fillRect(Math.round(x + cx * (c + gap)), Math.round(y + cy * (c + gap)), c, c);
  });
  g.restore();
}

/**
 * Draws `st` into `canvas` at `q` device pixels per CSS pixel; `still`: no motion (reduced motion, a preview). True
 * while a reaction plays: a still camera draws again until it ends, to come back to its rest pose.
 */
export function drawCamera(canvas: HTMLCanvasElement, st: CameraFrame, still: boolean, q: number): boolean {
  const cw = Math.round(canvas.clientWidth * q);
  const ch = Math.round(canvas.clientHeight * q);
  if (!cw || !ch) return false;
  if (canvas.width !== cw || canvas.height !== ch) {
    canvas.width = cw;
    canvas.height = ch;
  }
  const g = canvas.getContext("2d") as G | null;
  if (!g) return false;
  work ??= { far: mk(LW, LH), mid: mk(LW, LH), front: mk(LW, LH) };
  actor ??= mk(8, 8);
  const seat = st.office;
  const sc = seat ? officeScene(seat.office, seat.desk) : sceneDrawing(st.scene);
  const wall = Date.now();
  // A shared office runs on the call's clock, so every camera in it, on every device, shows the same moment.
  const t = still ? 0 : seat ? (wall - seat.clock0) / 1000 : now() + st.seed * 17;
  const who = seat ? seat.office.desks[seat.desk]?.who : undefined;
  const moment = seat ? officeMoment(seat.office, seat.walks, wall, still) : { walk: null, now: wall };
  const there: { rise: number; look?: number } =
    seat && who ? presence(seat.office, who, moment.walk, moment.now) : { rise: 0 };
  const gone = there.rise >= 1;
  const k = Math.max(cw / W, ch / H);
  const ox = (cw - W * k) / 2;
  const oy = (ch - H * k) / 2;
  const dx = still ? 0 : Math.sin(t * 0.21) * 0.8 + Math.sin(t * 0.13) * 0.5;
  const dy = still ? 0 : Math.sin(t * 0.17) * 0.4;
  const st3 = staticOf(sc);
  const l = {} as Layers;
  for (const key of ["far", "mid", "front"] as const) {
    const wg = work[key].getContext("2d") as G;
    wg.setTransform(1, 0, 0, 1, 0, 0);
    wg.clearRect(0, 0, LW, LH);
    wg.drawImage(st3[key], 0, 0);
    wg.setTransform(1, 0, 0, 1, M, M);
    l[key] = wg;
  }
  if (!still) sc.live?.(l, t, st.mode === "speaking" ? (st.level?.current ?? 0) : 0);
  if (seat && who) drawOfficeLive(l.far, seat.office, who, moment.walk, moment.now, t, seat.speaking);
  g.imageSmoothingEnabled = false;
  g.clearRect(0, 0, cw, ch);
  const layer = (c: HTMLCanvasElement, depth: number) =>
    g.drawImage(c, ox + (-M + dx * depth) * k, oy + (-M + dy * depth) * k, LW * k, LH * k);
  layer(work.far, 0.35);
  layer(work.mid, 0.7);
  // The agent, lit by the room, with its shadow on what is behind it.
  const hand = handLevel(st.hand, performance.now(), still);
  const { pose, hop, drop, tilt, lean, out, playing } = cameraPose(st, t, still, hand, there.look);
  const size = BODY * (1 + lean);
  const s = size * k;
  const floor = sc.seat ?? 80;
  const gx = W / 2 - size / 2 + dx * 0.9;
  const gy = floor - size + dy * 0.9 - hop * size + drop * size - there.rise * (floor + 4);
  const ax = ox + gx * k;
  const ay = oy + gy * k;
  const pad = actorPad(s, hand > 0);
  const side = Math.ceil(s + pad * 2);
  if (actor.width !== side) {
    actor.width = side;
    actor.height = side;
  }
  const a = actor.getContext("2d") as G;
  a.globalCompositeOperation = "source-over";
  a.clearRect(0, 0, side, side);
  const custom = !!(out.eyes || out.blush || out.paw);
  if (hand > 0) drawHandBehind(a, pad, s, hand, st.color, t);
  drawAgent(a, pad, pad, s, {
    color: st.color,
    eyes: st.eyes,
    pose,
    withEyes: !out.eyes,
    after: custom ? (ctx, sz) => faceExtras(ctx as G, sz, pose, out, st.color) : undefined,
  });
  a.globalCompositeOperation = "source-atop";
  if (sc.night) {
    a.fillStyle = "rgba(6,10,40,0.2)";
    a.fillRect(0, 0, side, side);
  }
  const key = sc.key;
  const lit =
    key.side === 0
      ? a.createLinearGradient(0, pad, 0, pad + s)
      : a.createLinearGradient(key.side < 0 ? pad : pad + s, 0, key.side < 0 ? pad + s : pad, 0);
  lit.addColorStop(0, hexA(key.color, key.a));
  lit.addColorStop(0.55, hexA(key.color, 0));
  lit.addColorStop(1, sc.night ? "rgba(4,6,20,0.38)" : "rgba(20,16,10,0.12)");
  a.fillStyle = lit;
  a.fillRect(0, 0, side, side);
  if (sc.screenGlow) {
    a.fillStyle = hexA(sc.screenGlow, 0.1 + (still ? 0 : 0.03 * Math.sin(t * 3.1)));
    a.fillRect(0, 0, side, side);
  }
  if (out.tint) {
    a.fillStyle = hexA(out.tint, 0.28);
    a.fillRect(0, 0, side, side);
  }
  const body = actor;
  const put = (x: number, y: number) => {
    if (!tilt) return g.drawImage(body, x, y);
    g.save();
    g.translate(ax + s / 2, ay + s);
    g.rotate(tilt);
    g.drawImage(body, x - ax - s / 2, y - ay - s);
    g.restore();
  };
  if (!gone) {
    g.save();
    g.globalAlpha = sc.night ? 0.32 : 0.16;
    g.filter = "brightness(0)";
    put(ax - pad - key.side * s * 0.07, ay - pad + s * 0.03 + (key.side === 0 ? s * 0.04 : 0));
    g.restore();
    put(ax - pad, ay - pad);
  }
  if (st.mode === "thinking" && !playing && !gone)
    orbit(g, ax + s * 0.94, ay - s * 0.02, Math.max(2, Math.round(s * 0.065)), still);
  layer(work.front, 1.35);
  if (playing?.r.fx) {
    const head: Head = { x: gx, y: gy, s: size };
    g.save();
    g.translate(ox, oy);
    g.scale(k, k);
    playing.r.fx(g, head, still ? playing.r.dur * 0.45 : playing.e, t, playing.r.dur);
    g.restore();
  }
  return playing !== null;
}
