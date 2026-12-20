/**
 * A shared office: agents in one call whose rooms are offices sit at desks in one room. Each camera is drawn from its
 * own desk, so the others show behind at their desks (back or side on, typing, glancing over), placed the same in
 * every camera. When one asks another for something it walks over: it leaves its frame, crosses the room in the
 * others' backgrounds and stands at the other's desk, then walks back. The call's clock drives every camera, so every
 * device draws the same moment. Pure math and drawing on a 2D context; no DOM.
 */
import { type AgentColorName, bodyTones, drawAgent, mixHex as mix } from "../agent/engine.js";
import { isOfficeScene } from "./catalog";
import { type G, H, M, R, type Scene, W } from "./kit";

type V = [number, number];

export interface Desk {
  /** Who sits at it (a call identity). */
  who: string;
  color: AgentColorName;
  /** Where the chair is, on the floor plan (metres; x across, z along). */
  seat: V;
  /** Which way the agent faces its screen (a unit vector). */
  face: V;
}
type WallSide = "n" | "s" | "e" | "w";
/** Something on a wall: `a`..`b` along it (west to east, or north to south), `y0`..`y1` up it. */
interface Decor {
  wall: WallSide;
  a: number;
  b: number;
  y0: number;
  y1: number;
  kind: "window" | "board" | "poster" | "door" | "shelf" | "art";
  color?: string;
}
export interface Office {
  /** The room's shape: the same for every office of as many desks, so its still layers are drawn once. */
  id: string;
  room: { x0: number; x1: number; z0: number; z1: number; h: number };
  desks: Desk[];
  decor: Decor[];
  /** Plants standing on the floor. */
  plants: V[];
}

/** The most desks one office holds: agents past it keep their own rooms. */
export const OFFICE_MAX = 8;

const add = (a: V, b: V, k = 1): V => [a[0] + b[0] * k, a[1] + b[1] * k];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1]];
const unit = (a: V): V => {
  const l = Math.hypot(a[0], a[1]) || 1;
  return [a[0] / l, a[1] / l];
};
const lerp = (a: V, b: V, k: number): V => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];
const ease = (k: number) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
const rot = (v: V, a: number): V => [v[0] * Math.cos(a) - v[1] * Math.sin(a), v[0] * Math.sin(a) + v[1] * Math.cos(a)];

/** Two and three desks as the concept placed them; more sit round a ring, each turned a little off its centre. */
function deskPlaces(n: number): { seat: V; face: V }[] {
  if (n === 2)
    return [
      { seat: [-1.25, 0], face: [0, 1] },
      { seat: [1.25, -3.6], face: [0, -1] },
    ];
  if (n === 3)
    return [
      { seat: [0, 0.9], face: [0, 1] },
      { seat: [-1.95, -2.35], face: unit([-0.866, -0.5]) },
      { seat: [1.95, -2.35], face: unit([0.866, -0.5]) },
    ];
  const r = 1 + 0.55 * n;
  return Array.from({ length: n }, (_, i) => {
    const a = Math.PI / 2 + (2 * Math.PI * i) / n;
    const out: V = [Math.cos(a), Math.sin(a)];
    // Turned off the ring's centre, so nobody sits right behind the agent in front of the camera.
    return { seat: [out[0] * r, out[1] * r] as V, face: rot(out, 0.35) };
  });
}

function decorOf(x0: number, x1: number, z0: number, z1: number): Decor[] {
  const w = x1 - x0;
  const d = z1 - z0;
  return [
    { wall: "n", a: x0 + w * 0.08, b: x0 + w * 0.44, y0: 0.9, y1: 2.2, kind: "window" },
    { wall: "n", a: x0 + w * 0.56, b: x0 + w * 0.92, y0: 0.9, y1: 2.2, kind: "window" },
    { wall: "s", a: x0 + w * 0.1, b: x0 + w * 0.42, y0: 1.0, y1: 2.0, kind: "board" },
    { wall: "s", a: x0 + w * 0.7, b: x0 + w * 0.85, y0: 0, y1: 2.1, kind: "door" },
    { wall: "w", a: z0 + d * 0.12, b: z0 + d * 0.4, y0: 1.4, y1: 1.4, kind: "shelf" },
    { wall: "w", a: z0 + d * 0.55, b: z0 + d * 0.7, y0: 1.2, y1: 1.9, kind: "art", color: "#3f86c8" },
    { wall: "e", a: z0 + d * 0.1, b: z0 + d * 0.26, y0: 1.2, y1: 1.9, kind: "art", color: "#e45b5b" },
    { wall: "e", a: z0 + d * 0.5, b: z0 + d * 0.78, y0: 1.5, y1: 1.5, kind: "shelf" },
  ];
}

/**
 * The office for these agents: a desk each, given in identity order so every device seats everyone at the same desk,
 * call after call for the same people. Up to `OFFICE_MAX` desks.
 */
export function officeFor(members: readonly { who: string; color: AgentColorName }[]): Office {
  const sorted = [...members].sort((a, b) => (a.who < b.who ? -1 : a.who > b.who ? 1 : 0)).slice(0, OFFICE_MAX);
  const places = deskPlaces(sorted.length);
  const desks = sorted.map((m, i) => ({ ...m, ...(places[i] as { seat: V; face: V }) }));
  let x0 = -3.4;
  let x1 = 3.4;
  let z0 = -6;
  let z1 = 2.4;
  if (sorted.length === 3) [x0, x1, z0, z1] = [-4.4, 4.4, -5.8, 3.4];
  if (sorted.length > 3) {
    const r = 1 + 0.55 * sorted.length + 1.8;
    [x0, x1, z0, z1] = [-r, r, -r, r];
  }
  return {
    id: `office-${sorted.length}`,
    room: { x0, x1, z0, z1, h: 2.7 },
    desks,
    decor: decorOf(x0, x1, z0, z1),
    plants: [
      [x0 + 0.4, z0 + 0.4],
      [x1 - 0.4, z1 - 0.4],
      [x1 - 0.4, (z0 + z1) / 2],
    ],
  };
}

/* ---------- the walk ---------- */

/**
 * One agent walking over to another's desk: from `at` (ms since the epoch) it rises and walks over; it walks back from
 * `back` (when the other's answer ended), or after `STAY_MAX_S` there.
 */
export interface Walk {
  from: string;
  to: string;
  at: number;
  back: number | null;
}

/**
 * Seconds: getting up (and sitting back down), the walk each way, the least and most it stays at the other's desk.
 * The voice service holds the asked agent's first words until the asker arrives: its copy of `ARRIVE_S` changes
 * with this one.
 */
export const RISE_S = 0.5;
export const WALK_S = 1.6;
export const ARRIVE_S = RISE_S + WALK_S;
/** The legs' swing while walking (radians a second): brisk, to match the walk's pace. */
const STRIDE = 10;
const STAY_MIN_S = 1.5;
export const STAY_MAX_S = 20;

/** Where a walk is at `now` (ms): its phase and seconds into the whole of it. */
export function walkPhase(w: Walk, now: number) {
  const e = (now - w.at) / 1000;
  const backAt = Math.min(
    STAY_MAX_S + ARRIVE_S,
    Math.max(ARRIVE_S + STAY_MIN_S, w.back === null ? Number.POSITIVE_INFINITY : (w.back - w.at) / 1000),
  );
  const home = backAt + WALK_S;
  const end = home + RISE_S;
  const phase: "before" | "rise" | "there" | "away" | "back" | "sit" | "done" =
    e < 0
      ? "before"
      : e < RISE_S
        ? "rise"
        : e < ARRIVE_S
          ? "there"
          : e < backAt
            ? "away"
            : e < home
              ? "back"
              : e < end
                ? "sit"
                : "done";
  return { e, phase, backAt, home, end };
}

/** Where the asker stands at the other's desk: beside its chair, on the side it came from. */
function spot(from: Desk, to: Desk): V {
  const side: V = [to.face[1], -to.face[0]];
  const toward = sub(from.seat, to.seat);
  const s = Math.sign(side[0] * toward[0] + side[1] * toward[1]) || 1;
  return add(add(to.seat, side, 0.78 * s), to.face, -0.12);
}

export interface Figure {
  who: string;
  color: AgentColorName;
  at: V;
  face: V;
  pose: "sit" | "walk" | "stand";
  /** Seated and turned round from its screen. */
  turned: boolean;
  /** Seconds into a step, for the legs. */
  step: number;
}

const walkIn = (o: Office, w: Walk) =>
  w.from !== w.to && o.desks.some((d) => d.who === w.from) && o.desks.some((d) => d.who === w.to);

/** The walk playing in this office now, if any (the newest one that has not ended). */
export function liveWalk(o: Office, walks: readonly Walk[], now: number): Walk | null {
  let best: Walk | null = null;
  for (const w of walks) {
    if (!walkIn(o, w)) continue;
    const p = walkPhase(w, now).phase;
    if (p === "before" || p === "done") continue;
    if (!best || w.at > best.at) best = w;
  }
  return best;
}

/**
 * The walk to draw and the moment to draw it at. With reduced motion there are no steps: the asker stands at the
 * other's desk from the moment it sets off until it starts back, then sits at its own again.
 */
export function officeMoment(o: Office, walks: readonly Walk[], now: number, still: boolean) {
  const walk = liveWalk(o, walks, now);
  if (!walk || !still) return { walk, now };
  const p = walkPhase(walk, now).phase;
  return p === "rise" || p === "there" || p === "away"
    ? { walk, now: Math.max(now, walk.at + ARRIVE_S * 1000 + 1) }
    : { walk: null, now };
}

/**
 * Milliseconds until the office's picture next changes with no event to say so, for a camera drawn only on change: a
 * walk whose start is still ahead (this device's clock behind the worker's), or the asker sitting back down at the
 * longest stay when no word came that the answer ended. Null: nothing is due. A few ms late, never early.
 */
export function officeWake(o: Office, walks: readonly Walk[], now: number): number | null {
  let next = Number.POSITIVE_INFINITY;
  for (const w of walks) {
    if (!walkIn(o, w)) continue;
    for (const t of [w.at, w.at + walkPhase(w, now).backAt * 1000]) if (t > now && t < next) next = t;
  }
  return Number.isFinite(next) ? Math.ceil(next - now) + 16 : null;
}

/** Calls `draw` at each of the office's timed changes (`officeWake`) from now on; returns what stops it. */
export function wakeOnOffice(v: { office: Office; walks: readonly Walk[] }, draw: () => void): () => void {
  let id: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    const wait = officeWake(v.office, v.walks, Date.now());
    if (wait !== null)
      id = setTimeout(() => {
        draw();
        arm();
      }, wait);
  };
  arm();
  return () => clearTimeout(id);
}

/** Everyone in the office at `now` (ms): seated at their desks, unless a walk is playing. */
export function figures(o: Office, w: Walk | null, now: number): Figure[] {
  const from = w ? o.desks.find((d) => d.who === w.from) : undefined;
  const to = w ? o.desks.find((d) => d.who === w.to) : undefined;
  const p = w ? walkPhase(w, now) : null;
  return o.desks.map((d, i) => {
    const seated: Figure = {
      who: d.who,
      color: d.color,
      at: d.seat,
      face: d.face,
      pose: "sit",
      turned: false,
      step: 0,
    };
    if (!from || !to || !p || p.phase === "before" || p.phase === "done") return seated;
    const { e } = p;
    const start = add(from.seat, from.face, -0.5);
    const end = spot(from, to);
    if (d === from) {
      if (p.phase === "rise" || p.phase === "sit") return seated;
      if (p.phase === "there" || p.phase === "back") {
        const out = p.phase === "there";
        const k = ease(out ? (e - RISE_S) / WALK_S : (e - p.backAt) / WALK_S);
        const [a, b] = out ? [start, end] : [end, start];
        return { ...seated, at: lerp(a, b, k), face: unit(sub(b, a)), pose: "walk", step: e };
      }
      return { ...seated, at: end, face: unit(sub(to.seat, end)), pose: "stand" };
    }
    if (d === to && e > ARRIVE_S - 0.9 && e < p.backAt + 0.4)
      return { ...seated, face: unit(sub(end, d.seat)), turned: true };
    // The others look over now and then while the two talk.
    if (e > ARRIVE_S && e < p.backAt && (i + Math.floor(e / 2.5)) % 2 === 0)
      return { ...seated, face: unit(sub(end, d.seat)), turned: true };
    return seated;
  });
}

/** For an agent's own camera: how far it has risen out of its frame (1: gone), and where it looks (-1 left, 1 right). */
export function presence(o: Office, who: string, w: Walk | null, now: number): { rise: number; look?: number } {
  const p = w ? walkPhase(w, now) : null;
  const me = o.desks.find((d) => d.who === who);
  if (!w || !p || !me || p.phase === "before" || p.phase === "done") return { rise: 0 };
  const { e } = p;
  if (who === w.from) {
    const rise = e < RISE_S ? ease(e / RISE_S) : e < p.home ? 1 : 1 - ease((e - p.home) / RISE_S);
    return { rise };
  }
  const from = o.desks.find((d) => d.who === w.from);
  const to = o.desks.find((d) => d.who === w.to);
  if (!from || !to) return { rise: 0 };
  const pt = project(camOf(me), spot(from, to), 1);
  const side = pt.d > 0 ? Math.sign(pt.x - W / 2) : 0;
  if (who === w.to && e > ARRIVE_S - 0.9 && e < p.backAt + 0.4) return { rise: 0, look: side * 0.85 };
  if (e > ARRIVE_S && e < p.backAt) return { rise: 0, look: side * 0.6 };
  return { rise: 0 };
}

/* ---------- the camera ---------- */

/** Focal length in grid rows; the camera's height; the horizon row. A seated agent at 1 m fills the usual 46 rows. */
const F = 80;
const CAM_H = 0.95;
const HOR = 80 - (CAM_H - 0.5) * F;
const BODY = 46 / F;
const NEAR = 0.15;

interface Cam {
  at: V;
  dir: V;
  right: V;
}
const camOf = (d: Desk): Cam => ({
  at: add(d.seat, d.face),
  dir: [-d.face[0], -d.face[1]],
  right: [-d.face[1], d.face[0]],
});
const view = (c: Cam, p: V) => {
  const r = sub(p, c.at);
  return { d: r[0] * c.dir[0] + r[1] * c.dir[1], lat: r[0] * c.right[0] + r[1] * c.right[1] };
};
/** A point of the room (floor plan `p`, height `y`) in desk `d`'s camera, on the 160×90 grid; `d`: its depth. */
export function project(c: Cam, p: V, y: number) {
  const { d, lat } = view(c, p);
  return { x: W / 2 + (lat * F) / d, y: HOR + ((CAM_H - y) * F) / d, d };
}
/** Where desk `viewer`'s camera sees a point of the room. */
export const seenFrom = (viewer: Desk, p: V, y: number) => project(camOf(viewer), p, y);

type P3 = [number, number, number];
/** A flat polygon in the room (x, y, z points), clipped at the camera and filled. */
function poly(g: G, c: Cam, pts: P3[], fill: string) {
  const v = pts.map(([x, y, z]) => ({ ...view(c, [x, z]), y }));
  const out: typeof v = [];
  for (let i = 0; i < v.length; i++) {
    const a = v[i] as (typeof v)[number];
    const b = v[(i + 1) % v.length] as (typeof v)[number];
    if (a.d >= NEAR) out.push(a);
    if (a.d >= NEAR !== b.d >= NEAR) {
      const k = (NEAR - a.d) / (b.d - a.d);
      out.push({ d: NEAR, lat: a.lat + (b.lat - a.lat) * k, y: a.y + (b.y - a.y) * k });
    }
  }
  if (out.length < 3) return;
  g.fillStyle = fill;
  g.beginPath();
  out.forEach((p, i) => {
    const x = W / 2 + (p.lat * F) / p.d;
    const y = HOR + ((CAM_H - p.y) * F) / p.d;
    if (i) g.lineTo(x, y);
    else g.moveTo(x, y);
  });
  g.closePath();
  g.fill();
}

/** A box on the floor plan: centre, the axis it faces along, half sizes across and along, bottom and top. */
function box(
  g: G,
  c: Cam,
  at: V,
  axis: V,
  hw: number,
  hd: number,
  y0: number,
  y1: number,
  top: string,
  side: string,
  front?: string,
) {
  const u = axis;
  const v: V = [axis[1], -axis[0]];
  const corner = (su: number, sv: number): V => add(add(at, u, su * hd), v, sv * hw);
  const faces: { n: V; pts: [V, V]; col: string }[] = [
    { n: u, pts: [corner(1, -1), corner(1, 1)], col: front ?? side },
    { n: [-u[0], -u[1]], pts: [corner(-1, 1), corner(-1, -1)], col: mix(side, "#000000", 0.12) },
    { n: v, pts: [corner(1, 1), corner(-1, 1)], col: mix(side, "#000000", 0.06) },
    { n: [-v[0], -v[1]], pts: [corner(-1, -1), corner(1, -1)], col: mix(side, "#ffffff", 0.06) },
  ];
  for (const f of faces) {
    const mid = lerp(f.pts[0], f.pts[1], 0.5);
    const toCam = sub(c.at, mid);
    if (toCam[0] * f.n[0] + toCam[1] * f.n[1] <= 0) continue;
    const [a, b] = f.pts;
    poly(
      g,
      c,
      [
        [a[0], y0, a[1]],
        [b[0], y0, b[1]],
        [b[0], y1, b[1]],
        [a[0], y1, a[1]],
      ],
      f.col,
    );
  }
  if (CAM_H > y1) {
    const ps = [corner(1, -1), corner(1, 1), corner(-1, 1), corner(-1, -1)];
    poly(
      g,
      c,
      ps.map(([x, z]) => [x, y1, z] as P3),
      top,
    );
  }
}

/* ---------- the room ---------- */

const FLOOR = "#b9a184";
const WALLS: Record<WallSide, string> = { n: "#ece6dc", s: "#e4ddd1", e: "#e9e2d7", w: "#dfd8cb" };
const CEIL = "#f4f1ec";

function wallPoints(o: Office, side: WallSide, a: number, b: number, y0: number, y1: number, inset = 0): P3[] {
  const { x0, x1, z0, z1 } = o.room;
  const at = (u: number, y: number): P3 =>
    side === "n"
      ? [u, y, z0 + inset]
      : side === "s"
        ? [u, y, z1 - inset]
        : side === "w"
          ? [x0 + inset, y, u]
          : [x1 - inset, y, u];
  return [at(a, y0), at(b, y0), at(b, y1), at(a, y1)];
}

function shell(g: G, o: Office, c: Cam) {
  const { x0, x1, z0, z1, h } = o.room;
  g.fillStyle = CEIL;
  g.fillRect(-M, -M, W + 2 * M, H + 2 * M);
  poly(
    g,
    c,
    [
      [x0, 0, z0],
      [x1, 0, z0],
      [x1, 0, z1],
      [x0, 0, z1],
    ],
    FLOOR,
  );
  // Floorboards: lines along z.
  for (let x = x0 + 0.4; x < x1; x += 0.4)
    poly(
      g,
      c,
      [
        [x, 0.001, z0],
        [x + 0.02, 0.001, z0],
        [x + 0.02, 0.001, z1],
        [x, 0.001, z1],
      ],
      mix(FLOOR, "#000000", 0.08),
    );
  poly(
    g,
    c,
    [
      [x0, h, z0],
      [x1, h, z0],
      [x1, h, z1],
      [x0, h, z1],
    ],
    CEIL,
  );
  poly(g, c, wallPoints(o, "n", x0, x1, 0, h), WALLS.n);
  poly(g, c, wallPoints(o, "s", x0, x1, 0, h), WALLS.s);
  poly(g, c, wallPoints(o, "w", z0, z1, 0, h), WALLS.w);
  poly(g, c, wallPoints(o, "e", z0, z1, 0, h), WALLS.e);
  // Skirting.
  for (const s of ["n", "s"] as const) poly(g, c, wallPoints(o, s, x0, x1, 0, 0.1, 0.005), "#cfc4b2");
  for (const s of ["w", "e"] as const) poly(g, c, wallPoints(o, s, z0, z1, 0, 0.1, 0.005), "#cfc4b2");
  for (const d of o.decor) {
    const pts = wallPoints(o, d.wall, d.a, d.b, d.y0, d.y1, 0.01);
    if (d.kind === "window") {
      poly(g, c, wallPoints(o, d.wall, d.a - 0.06, d.b + 0.06, d.y0 - 0.06, d.y1 + 0.06, 0.005), "#f8f6f2");
      poly(g, c, pts, "#a9d2f2");
      poly(g, c, wallPoints(o, d.wall, d.a, d.b, d.y0, d.y0 + (d.y1 - d.y0) * 0.35, 0.012), "#8fa8c8");
      for (let k = 0; k < 3; k++) {
        const a = d.a + ((d.b - d.a) * (k + 0.15)) / 3;
        poly(g, c, wallPoints(o, d.wall, a, a + 0.25, d.y0, d.y0 + 0.25 + 0.3 * ((k * 7) % 3), 0.014), "#7389ad");
      }
      const m = (d.a + d.b) / 2;
      poly(g, c, wallPoints(o, d.wall, m - 0.03, m + 0.03, d.y0, d.y1, 0.016), "#f8f6f2");
    } else if (d.kind === "board") {
      poly(g, c, wallPoints(o, d.wall, d.a - 0.04, d.b + 0.04, d.y0 - 0.04, d.y1 + 0.04, 0.005), "#9aa3ac");
      poly(g, c, pts, "#fbfcfd");
      for (let k = 0; k < 4; k++) {
        const y = d.y1 - 0.15 - k * 0.15;
        const end = d.a + 0.3 + ((k * 0.37) % 1) * (d.b - d.a - 0.5);
        poly(
          g,
          c,
          wallPoints(o, d.wall, d.a + 0.1, end, y, y + 0.04, 0.012),
          ["#3f7de0", "#e45b5b", "#2b2b33", "#4fb06d"][k] as string,
        );
      }
    } else if (d.kind === "door") {
      poly(g, c, pts, "#a8865a");
      poly(g, c, wallPoints(o, d.wall, d.b - 0.18, d.b - 0.1, 1, 1.05, 0.015), "#e3c06a");
    } else if (d.kind === "shelf") {
      poly(g, c, wallPoints(o, d.wall, d.a, d.b, d.y0, d.y0 + 0.05, 0.02), "#8a6a4a");
      const n = Math.round((d.b - d.a) / 0.09);
      for (let k = 0; k < n; k++) {
        const a = d.a + k * 0.09;
        poly(
          g,
          c,
          wallPoints(o, d.wall, a, a + 0.07, d.y0 + 0.05, d.y0 + 0.22 + ((k * 13) % 5) * 0.02, 0.03),
          ["#c0504d", "#4f81bd", "#9bbb59", "#e3b448", "#8064a2"][k % 5] as string,
        );
      }
    } else {
      poly(g, c, wallPoints(o, d.wall, d.a - 0.04, d.b + 0.04, d.y0 - 0.04, d.y1 + 0.04, 0.005), "#2b2b33");
      poly(g, c, pts, d.color ?? "#f0b43c");
      poly(
        g,
        c,
        wallPoints(o, d.wall, d.a, d.b, d.y0, (d.y0 + d.y1) / 2, 0.012),
        mix(d.color ?? "#f0b43c", "#000000", 0.25),
      );
    }
  }
}

/* ---------- the people in it ---------- */

function drawPlant(g: G, c: Cam, at: V) {
  const p = project(c, at, 0);
  if (p.d < 0.6) return;
  box(g, c, at, [0, 1], 0.16, 0.16, 0, 0.32, "#6b4a33", "#c26a4a");
  const top = project(c, at, 0.75);
  const r = (0.32 * F) / p.d;
  g.fillStyle = "#2f6b3a";
  g.beginPath();
  g.ellipse(top.x, top.y, r, r * 1.1, 0, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = "#3f8a48";
  g.beginPath();
  g.ellipse(top.x - r * 0.3, top.y - r * 0.3, r * 0.6, r * 0.6, 0, 0, Math.PI * 2);
  g.fill();
}

function drawDesk(g: G, c: Cam, d: Desk, t: number) {
  const deskAt = add(d.seat, d.face, 0.55);
  box(g, c, deskAt, d.face, 0.62, 0.3, 0.68, 0.74, "#d9c3a0", "#a8865a");
  for (const s of [-1, 1]) {
    const leg = add(deskAt, [d.face[1], -d.face[0]], 0.56 * s);
    box(g, c, leg, d.face, 0.03, 0.26, 0, 0.68, "#6b6f78", "#5a5f6a");
  }
  const monAt = add(d.seat, d.face, 0.72);
  box(g, c, monAt, d.face, 0.3, 0.025, 0.86, 1.18, "#1b1d23", "#1b1d23", "#1b1d23");
  // The screen faces the agent: visible from behind it.
  if (view(c, d.seat).d < view(c, monAt).d) {
    const v: V = [d.face[1], -d.face[0]];
    const a = add(add(monAt, d.face, -0.03), v, -0.27);
    const b = add(add(monAt, d.face, -0.03), v, 0.27);
    poly(
      g,
      c,
      [
        [a[0], 0.89, a[1]],
        [b[0], 0.89, b[1]],
        [b[0], 1.15, b[1]],
        [a[0], 1.15, a[1]],
      ],
      mix("#9cc3ff", "#ffffff", 0.2 + 0.1 * Math.sin(t * 3 + d.seat[0])),
    );
  }
  box(g, c, add(d.seat, d.face, 0.72), d.face, 0.03, 0.03, 0.74, 0.86, "#2a2d35", "#2a2d35");
}

/** Its chair: the back stays low, under a seated agent's shoulders, so its back shows over it. */
function drawChair(g: G, c: Cam, d: Desk, empty: boolean) {
  const back = add(d.seat, d.face, -0.22);
  box(g, c, d.seat, d.face, 0.24, 0.22, 0.42, 0.48, "#4a5060", "#3a3f4c");
  box(g, c, back, d.face, 0.22, 0.03, 0.48, empty ? 0.92 : 0.64, "#4a5060", "#3a3f4c");
  box(g, c, d.seat, d.face, 0.03, 0.03, 0.08, 0.42, "#5a5f6a", "#5a5f6a");
}

function drawFigure(g: G, c: Cam, f: Figure, t: number, talking: boolean) {
  const bottom = f.pose === "sit" ? 0.5 : 0.34;
  const p = project(c, f.at, bottom);
  const s = (BODY * F) / p.d;
  const rel = f.face[0] * c.dir[0] + f.face[1] * c.dir[1];
  const lat = f.face[0] * c.right[0] + f.face[1] * c.right[1];
  const back = rel > 0.45;
  const walking = f.pose === "walk";
  const bob = walking ? Math.abs(Math.sin(f.step * STRIDE)) * s * 0.06 : 0;
  const typing = f.pose === "sit" && !f.turned ? Math.sin(t * 11 + f.at[0] * 5) : 0;
  if (f.pose !== "sit") {
    const legH = (0.34 * F) / p.d;
    const lw = Math.max(1, s * 0.09);
    const swing = walking ? Math.sin(f.step * STRIDE) * s * 0.1 : 0;
    g.fillStyle = bodyTones(f.color)[0] as string;
    g.fillRect(p.x - s * 0.22 + swing - lw / 2, p.y - 1, lw, legH);
    g.fillRect(p.x + s * 0.22 - swing - lw / 2, p.y - 1, lw, legH);
  }
  drawAgent(g, p.x - s / 2, p.y - s - bob, s, {
    color: f.color,
    pose: {
      turn: back ? [0, 0] : [Math.max(-1, Math.min(1, lat * 1.4)), 0],
      blink: (t + f.at[0] * 3) % 4.1 < 0.12,
      squash: typing * 0.25,
    },
    withEyes: !back,
  });
  if (talking) bubble(g, p.x + s * 0.4, p.y - s - bob - 2, t);
}

/** A speech bubble: a few pixels, three dots taking turns. */
function bubble(g: G, x: number, y: number, t: number) {
  const bx = Math.round(x);
  const by = Math.round(y - 8);
  R(g, bx, by, 11, 6, "#ffffff");
  R(g, bx - 1, by + 1, 13, 4, "#ffffff");
  R(g, bx + 1, by + 6, 2, 1, "#ffffff");
  R(g, bx, by + 7, 1, 1, "#ffffff");
  const k = Math.floor(t * 4) % 3;
  for (let i = 0; i < 3; i++) R(g, bx + 2 + i * 3, by + 2, 2, 2, i === k ? "#2b2b33" : "#9aa3ac");
}

/* ---------- each agent's camera, as a room ---------- */

const scenes = new Map<string, Scene>();

/**
 * Desk `i`'s camera in office `o` as a room: the shell (walls, windows, floor) behind, its own chair, its desk edge in
 * front. The others at their desks are drawn each frame by `drawOfficeLive`. Shaped by the office's id alone, so the
 * still layers are drawn once per desk of a shape.
 */
export function officeScene(o: Office, i: number): Scene {
  const id = `${o.id}:${i}`;
  let sc = scenes.get(id);
  if (sc) return sc;
  const me = o.desks[i] as Desk;
  const c = camOf(me);
  sc = {
    id,
    key: { side: me.face[0] > 0.3 ? 1 : me.face[0] < -0.3 ? -1 : 0, color: "#fff4e0", a: 0.22 },
    screenGlow: "#9cc3ff",
    far(g) {
      shell(g, o, c);
    },
    mid(g) {
      // Its own chair, seen when it is away: a mesh back on a post.
      g.fillStyle = "#4a5060";
      g.beginPath();
      g.roundRect(66, 48, 28, 22, 6);
      g.fill();
      g.fillStyle = "#5d6576";
      g.beginPath();
      g.roundRect(68, 50, 24, 18, 5);
      g.fill();
      for (let y = 53; y < 66; y += 3) R(g, 70, y, 20, 1, "#525a6a");
      R(g, 78, 70, 4, 4, "#3a3f4c");
      R(g, 67, 73, 26, 3, "#4a5060");
    },
    front(g) {
      R(g, -M, 72, W + 2 * M, 4, "#d9c3a0");
      R(g, -M, 72, W + 2 * M, 1, "#eadbc2");
      R(g, -M, 76, W + 2 * M, H + M - 76, "#a8865a");
      R(g, 64, 73, 32, 2, "#d9dce3");
      R(g, 104, 73, 6, 2, "#d9dce3");
    },
  };
  scenes.set(id, sc);
  return sc;
}

/**
 * The others in desk `who`'s camera at `now` (ms), on its far layer, nearest last: their desks, chairs and themselves,
 * and the one walking. `t`: the call's clock in seconds (typing, blinks, screens). `speaking`: who speaks now.
 */
export function drawOfficeLive(
  g: G,
  o: Office,
  who: string,
  walk: Walk | null,
  now: number,
  t: number,
  speaking: ReadonlySet<string>,
) {
  const me = o.desks.find((d) => d.who === who);
  if (!me) return;
  const c = camOf(me);
  const away = presence(o, who, walk, now).rise >= 1;
  const people = figures(o, walk, now);
  const things: { d: number; draw: () => void }[] = [];
  for (const p of o.plants) things.push({ d: view(c, p).d, draw: () => drawPlant(g, c, p) });
  for (const d of o.desks) {
    if (d === me || view(c, d.seat).d < 0.9) continue;
    things.push({ d: view(c, add(d.seat, d.face, 0.6)).d, draw: () => drawDesk(g, c, d, t) });
    const empty = !people.some((f) => f.who === d.who && f.pose === "sit");
    things.push({ d: view(c, add(d.seat, d.face, -0.22)).d, draw: () => drawChair(g, c, d, empty) });
  }
  for (const f of people) {
    if (f.who === who && (!away || view(c, f.at).d < 1.9)) continue;
    const dd = view(c, f.at).d;
    if (dd < 0.9) continue;
    const talking = speaking.has(f.who) && f.pose !== "sit";
    things.push({ d: dd - 0.01, draw: () => drawFigure(g, c, f, t, talking || (speaking.has(f.who) && f.turned)) });
  }
  things.sort((a, b) => b.d - a.d);
  for (const th of things) th.draw();
}

/* ---------- who shares an office in a call ---------- */

/**
 * Shared offices in a call: agents whose rooms are offices and who share the call's channel or a team (the server's
 * `office` key on each agent in the call, null for one that keeps its own room) sit in one office, a desk each. Every
 * device works it out from the same facts, so everyone sees the same desks.
 */
export interface OfficeCandidate {
  identity: string;
  /** Its group from the server (`CallParticipant.office`): null keeps its own room. */
  office: string | null | undefined;
  /** The room its camera shows now. */
  scene: string | null | undefined;
  color: AgentColorName;
}

export interface OfficeSeat {
  office: Office;
  desk: number;
}

/** An agent's desk in a shared office and what the office is doing now, as its camera draws it. Times in ms. */
export interface OfficeView extends OfficeSeat {
  /** The walks the agents' faces say are on (`officeWalks`): the camera draws the one playing. */
  walks: readonly Walk[];
  /** When the call started: the office's clock, the same on every device. */
  clock0: number;
  /** Who in the office speaks now. */
  speaking: ReadonlySet<string>;
}

/** Each agent that sits in a shared office, by identity, and its desk there. Two at least make an office. */
export function callOffices(agents: readonly OfficeCandidate[]): Map<string, OfficeSeat> {
  const groups = new Map<string, OfficeCandidate[]>();
  for (const a of agents) {
    if (!a.office || !isOfficeScene(a.scene)) continue;
    groups.set(a.office, [...(groups.get(a.office) ?? []), a]);
  }
  const seats = new Map<string, OfficeSeat>();
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const office = officeFor(members.map((m) => ({ who: m.identity, color: m.color })));
    for (const [desk, d] of office.desks.entries()) seats.set(d.who, { office, desk });
  }
  return seats;
}

/** The walks the agents' faces say are on (`FaceState.walk`), for the offices to draw. */
export function officeWalks(
  faces: Readonly<Record<string, { walk: { to: string; at: number; back: number | null } | null } | undefined>>,
): Walk[] {
  const walks: Walk[] = [];
  for (const [from, f] of Object.entries(faces)) if (f?.walk) walks.push({ from, ...f.walk });
  return walks;
}
