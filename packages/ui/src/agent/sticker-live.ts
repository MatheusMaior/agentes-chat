/**
 * Living stickers (ADR 0091): one shared loop draws every sticker on screen, about 25 times a second, and only the
 * ones in view (a picker full of them, or a long conversation, costs what is visible). With reduced motion the loop
 * stands still: each sticker is drawn once, at its still frame, and again when what it shows changes.
 */
import { onSight, outOfSight } from "../sight";
import { motionHeld, onMotionHeld } from "../sky/engine";
import { drawSticker, STICKER_STILL_T, type StickerLook, type StickerMood } from "./stickers";

export interface LiveSticker {
  canvas: HTMLCanvasElement;
  /**
   * Read at each frame: what to draw, and the canvas's side in CSS pixels. With `end`, it plays once: `seed` is minus
   * the moment it started, and from `end` seconds in it holds that frame.
   */
  spec: () => { look: StickerLook; mood: StickerMood; size: number; seed: number; end?: number };
}

const stickers = new Set<LiveSticker>();
const visible = new Set<HTMLCanvasElement>();
let raf = 0;
let pause: ReturnType<typeof setTimeout> | undefined;
let last = 0;
let observer: IntersectionObserver | null = null;
let sightWatched = false;
/** The gap between frames (ms). */
const FRAME_MS = 40;
/** Wake slightly before the next vsync so the rAF lands cleanly on frame cadence without 120 Hz busy-waiting. */
const FRAME_LEAD_MS = 6;

let motionQuery: MediaQueryList | null | undefined;
const reduced = () => {
  if (motionQuery === undefined) {
    motionQuery = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
    // Motion allowed again: the loop starts; asked to stop: every sticker stands at its still frame.
    motionQuery?.addEventListener?.("change", () => {
      if (!motionQuery?.matches) start();
      else for (const s of stickers) drawLiveSticker(s, STICKER_STILL_T);
    });
  }
  return motionHeld() || motionQuery?.matches === true;
};

/** The loop's clock, in seconds. */
export const stickerNow = () => (typeof performance === "object" ? performance.now() : Date.now()) / 1000;

/** How many stickers the loop is drawing (tests). */
export function liveStickerCount() {
  return stickers.size;
}

/** Draws one sticker now, at `t` seconds (its seed added), sizing its canvas to the screen's pixels. */
export function drawLiveSticker(sticker: LiveSticker, t: number) {
  const { canvas } = sticker;
  const { look, mood, size, seed, end } = sticker.spec();
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext("2d");
  } catch {
    return;
  }
  if (!ctx) return;
  const dpr = Math.min(2, typeof devicePixelRatio === "number" && devicePixelRatio > 0 ? devicePixelRatio : 1);
  const side = Math.max(1, Math.round(size * dpr));
  if (canvas.width !== side || canvas.height !== side) {
    canvas.width = side;
    canvas.height = side;
  }
  ctx.clearRect(0, 0, side, side);
  const at = end === undefined ? t + seed : Math.min(Math.max(0, t + seed), end);
  drawSticker(ctx, look, mood, reduced() ? STICKER_STILL_T : at, side);
}

function stopLoop() {
  if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
  raf = 0;
  if (pause !== undefined) {
    clearTimeout(pause);
    pause = undefined;
  }
}

function tick(time: number) {
  raf = 0;
  if (!stickers.size || !visible.size || reduced() || outOfSight()) return;
  if (time - last >= FRAME_MS) {
    last = time;
    const t = time / 1000;
    for (const s of stickers) if (visible.has(s.canvas)) drawLiveSticker(s, t);
  }
  if (!stickers.size || !visible.size || reduced() || outOfSight()) return;
  const wait = FRAME_MS - (time - last) - FRAME_LEAD_MS;
  if (wait > 0) {
    pause = setTimeout(() => {
      pause = undefined;
      if (stickers.size && visible.size && !reduced() && !outOfSight() && typeof requestAnimationFrame === "function") {
        raf = requestAnimationFrame(tick);
      }
    }, wait);
  } else {
    raf = requestAnimationFrame(tick);
  }
}

function start() {
  if (
    !raf &&
    pause === undefined &&
    stickers.size &&
    visible.size &&
    !reduced() &&
    !outOfSight() &&
    typeof requestAnimationFrame === "function"
  ) {
    raf = requestAnimationFrame(tick);
  }
}

function watchVisibility() {
  if (sightWatched) return;
  sightWatched = true;
  const sync = () => {
    if (outOfSight()) stopLoop();
    else start();
  };
  onSight(sync);
  onMotionHeld(() => {
    if (reduced()) for (const s of stickers) drawLiveSticker(s, STICKER_STILL_T);
    else start();
  });
  if (typeof document !== "undefined") document.addEventListener("visibilitychange", sync);
}

/** Starts drawing a sticker (in view only); returns the cleanup. */
export function addLiveSticker(sticker: LiveSticker): () => void {
  stickers.add(sticker);
  watchVisibility();
  if (typeof IntersectionObserver === "function") {
    observer ??= new IntersectionObserver((entries) => {
      for (const e of entries) {
        const canvas = e.target as HTMLCanvasElement;
        if (!e.isIntersecting) {
          visible.delete(canvas);
          continue;
        }
        visible.add(canvas);
        // Standing still: drawn once as it comes into view (it may have changed while away).
        if (reduced()) for (const s of stickers) if (s.canvas === canvas) drawLiveSticker(s, STICKER_STILL_T);
      }
      if (visible.size) start();
      else stopLoop();
    });
    observer.observe(sticker.canvas);
  } else visible.add(sticker.canvas);
  drawLiveSticker(sticker, stickerNow());
  start();
  return () => {
    stickers.delete(sticker);
    observer?.unobserve(sticker.canvas);
    visible.delete(sticker.canvas);
    if (stickers.size === 0 || visible.size === 0) stopLoop();
  };
}
