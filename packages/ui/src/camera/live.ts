/**
 * One loop draws every agent camera on screen, and only those: about 15 frames a second for one speaking, thinking,
 * nodding, reacting or raising its hand, 4 for one only listening, nothing while the tab is hidden or a camera is
 * scrolled away, and one still frame per change with reduced motion (or for a still preview). It runs on a timer, not
 * on every display frame: each frame asked of the browser (120 a second on a fast screen) is compositor work too.
 * The rooms' code loads the first time a camera shows.
 */
import { pageHidden } from "../sight";
import type { CameraFrame } from "./draw";
import { HAND_UP_MS } from "./hand";

type Draw = typeof import("./draw").drawCamera;

interface Cam {
  canvas: HTMLCanvasElement;
  get: () => CameraFrame;
  still: boolean;
  /** Device pixels per CSS pixel: the art is 160×90, so 1 is plenty, a preview takes less. */
  res: number;
  seen: boolean;
  /** A still camera draws again only after a change. */
  dirty: boolean;
  /** When a moving camera draws next (`performance.now()`). */
  due: number;
}

export const CAMERA_FRAME_MS = 66;
/** A camera only listening: its slow parallax and its blinks read the same at a few frames a second. */
export const CAMERA_REST_MS = 250;
/**
 * How long after a nod's or a reaction's start a camera keeps the full rate (the nod takes 0.8 s). A reaction is only
 * known to play after a draw, so without this its start would wait a rest's gap.
 */
const NOD_S = 1;

/**
 * The wait before a moving camera's next frame: the full rate while it speaks, thinks, nods, or its hand moves (or a
 * reaction plays: `drawCamera` says so); rest's while it only listens. A shared office keeps every desk at the full
 * rate: its walks cross from one camera into another.
 */
export function cameraGap(st: CameraFrame, nowMs: number, playing: boolean): number {
  if (playing || st.mode !== "listening" || st.office) return CAMERA_FRAME_MS;
  if (st.nod && nowMs / 1000 - st.nod.t0 < NOD_S) return CAMERA_FRAME_MS;
  if (st.react && nowMs / 1000 - st.react.t0 < NOD_S) return CAMERA_FRAME_MS;
  if (st.hand && nowMs - st.hand.at < HAND_UP_MS) return CAMERA_FRAME_MS;
  return CAMERA_REST_MS;
}

const cams = new Set<Cam>();
const byCanvas = new Map<Element, Cam>();
let draw: Draw | null = null;
let loading: Promise<void> | null = null;
let io: IntersectionObserver | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

const reduced = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Loads the rooms and reactions once (a chunk of its own). */
export function loadCamera(): Promise<void> {
  loading ??= import("./draw").then((m) => {
    draw = m.drawCamera;
    for (const c of cams) c.dirty = true;
    kick();
  });
  return loading;
}

function frame() {
  timer = undefined;
  if (cams.size === 0 || !draw || pageHidden()) return;
  const still = reduced();
  const now = performance.now();
  let wait = Number.POSITIVE_INFINITY;
  for (const c of cams) {
    if (!c.seen) continue;
    if (still || c.still) {
      if (c.dirty) c.dirty = draw(c.canvas, c.get(), true, c.res);
      if (c.dirty) wait = Math.min(wait, CAMERA_FRAME_MS);
      continue;
    }
    if (c.dirty || now >= c.due) {
      const st = c.get();
      c.dirty = false;
      c.due = now + cameraGap(st, now, draw(c.canvas, st, false, c.res));
    }
    wait = Math.min(wait, c.due - now);
  }
  if (wait < Number.POSITIVE_INFINITY) timer = setTimeout(frame, Math.max(0, wait));
}

/** Draws on the next turn what changed (a camera shown, a new state); the loop goes on from there. */
function kick() {
  if (cams.size === 0) return;
  clearTimeout(timer);
  timer = setTimeout(frame, 0);
}

/** Starts drawing `canvas`; returns what stops it. `get` is read each frame. */
export function watchCamera(
  canvas: HTMLCanvasElement,
  get: () => CameraFrame,
  opts: { still?: boolean; res?: number },
) {
  const cam: Cam = { canvas, get, still: !!opts.still, res: opts.res ?? 1, seen: true, dirty: true, due: 0 };
  cams.add(cam);
  byCanvas.set(canvas, cam);
  if (typeof IntersectionObserver === "function") {
    io ??= new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          const c = byCanvas.get(e.target);
          if (!c) continue;
          c.seen = e.isIntersecting;
          if (c.seen) c.dirty = true;
        }
        kick();
      },
      { rootMargin: "80px" },
    );
    cam.seen = false;
    io.observe(canvas);
  }
  void loadCamera();
  kick();
  return {
    /**
     * Something the frame reads changed: a still camera draws again, a moving one at once only when it starts moving
     * at the full rate (a call's tile draws again often; a listening camera keeps its slow pace through that).
     */
    changed() {
      if (cam.still || reduced() || cameraGap(get(), performance.now(), false) === CAMERA_FRAME_MS) cam.dirty = true;
      kick();
    },
    stop() {
      cams.delete(cam);
      byCanvas.delete(canvas);
      io?.unobserve(canvas);
    },
  };
}

if (typeof document !== "undefined")
  document.addEventListener("visibilitychange", () => {
    for (const c of cams) c.dirty = true;
    kick();
  });
