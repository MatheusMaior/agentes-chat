/**
 * The pixel sky: an ordered-dither (Bayer 4×4) field over a short list of
 * tones, with pixel-art agents drifting up and blinking, a light that follows
 * the pointer, and calm zones behind text (the field settles on one tone there
 * and the sprites pass behind). Faces and pills on a sky are clear zones: no
 * pixel agent is drawn near them. Ported from the landing page's sky (now in lp-agentes.chat)
 * and made palette-agnostic: any agent color, faded from any surface token.
 *
 * One animation loop runs for every sky on the page, about 30 frames a
 * second, and only while a sky moves: a sky off screen costs nothing, and the
 * browser holds the loop while the page is hidden. With reduced motion a sky
 * is drawn once (and again on resize or a theme change), with no loop between,
 * and nothing in it moves between those frames, the pointer included.
 * Without a 2D context (tests, old browsers) nothing is drawn and the
 * element's CSS background shows.
 */
import { onScreenNow } from "../device";
import { rng } from "../person/engine.js";
import { onSight } from "../sight";
import { PAINT_ATTRS } from "../theme";
import {
  blobsAt,
  type CalmZone,
  calmAt,
  ditherIndex,
  drawSprite,
  lightToward,
  pixelOf,
  placeSprite,
  riseColumn,
  SKY_FRAME_MS,
  SKY_TONES,
  type SkyBlob,
  type SkyFrame,
  spriteNear,
  spriteTone,
} from "./math";

export { drawSprite, SKY_FRAME_MS, type SkyBlob, type SkyFrame, SPRITE } from "./math";

/** What a sky draws, read again on every frame (so it can change live). */
export interface SkyOptions {
  /** Screen pixels per sky pixel (default 4). */
  pixel?: number;
  /** Tones from deep (0) to light; a function gets the surface color (see `surface`). */
  palette: readonly string[] | ((surface: string) => readonly string[]);
  /** CSS custom property of the surface behind the sky (default `--bg`), resolved on the canvas. */
  surface?: string;
  /** The field at (u, v) in 0..1, at time t (seconds): 0 = first tone, 1 = last. */
  base: (u: number, v: number, t: number) => number;
  blobs?: (t: number) => SkyBlob[];
  /**
   * Milliseconds between two frames (default `SKY_FRAME_MS`). For a sky that is always on screen and drifts slowly:
   * between its frames the page asks for none, so the browser has nothing to draw.
   */
  every?: number;
  /** Time multiplier (default 1): a working agent's sky runs faster. */
  speed?: number;
  /** Pixel agents: a count, or one per `area` sky pixels up to `max`. */
  sprites?: number | { area: number; max: number };
  /** Share of near (double size) sprites (default 0.3). */
  near?: number;
  /** Share of the far sprites drawn as faint light silhouettes (default 0.5); the rest take `body`. */
  faint?: number;
  /** Rise speed multiplier (default 1). */
  rise?: number;
  /** Sprites leave above this fraction of the height (default: the top edge). */
  ceil?: number;
  /** The sprites' body color (their eyes are always white), e.g. `spriteTone(color)`. */
  body?: string;
  /** The pointer light's strength (default 0.22; 0 turns it off) and radius (share of the height). */
  light?: number;
  lightR?: number;
  /** Elements whose box stays calm (text over the sky). */
  calm?: () => (Element | null | undefined)[];
  /**
   * Faces and pills on the sky: no pixel agent is drawn within `CLEAR_PX` of their box, nor of a face's accessories
   * drawn past its tile (an `.ac-avatar__canvas` inside).
   */
  clear?: () => (Element | null | undefined)[];
  /** Field value inside calm zones (default 6/7) and the fade around them, in sky pixels. */
  calmV?: number;
  calmPad?: number;
  /**
   * Words over the sky's top part: down to their last line the field keeps its value at the top, and it makes its whole
   * rise under them. A sky deep at its top stays deep behind them, with no shape of its own around them.
   */
  under?: () => Element | null | undefined;
  /**
   * Words on the open sky the agents pass behind, the field left as it is: as `clear`, no pixel agent is drawn within
   * `CLEAR_PX` of them (none stands there), but they rise on any column. Never one cut, never one behind a letter.
   */
  behind?: () => (Element | null | undefined)[];
  /** The first tone paints nothing: what's behind shows, whatever the surface (a card's gradient, a tile). */
  seeThrough?: boolean;
  /** Draws one frame (and again on resize/theme/options change) with no 30fps loop in between. */
  still?: boolean;
  /**
   * It says something is going on (an agent's voice in a call): it keeps moving behind another window or with no input
   * for a while, as a loader does (`sight`), and stands still only out of sight, held (`holdSkies`) or with reduced motion.
   */
  signal?: boolean;
  /** Draws over the field (e.g. one sprite of its own) before the frame is shown. */
  after?: (frame: SkyFrame) => void;
}

/** The desktop cover and the site's loading screen meet on the same sky. */
export const SKY_FILL_MS = 1800;

/**
 * The loading sky: deep at the top, it fills toward its light tones in its first moments. White words stand on it: its
 * callers name them (`under`, and `behind` where its agents fly), so they read on its deep tones, never on a light one.
 */
export function bootSky(elapsedMs: number, dimmed = false): SkyOptions {
  // Sample the fill once per frame. The field runs once per pixel.
  const fill = Math.min(1, elapsedMs / SKY_FILL_MS) * (dimmed ? 0.55 : 1);
  return {
    pixel: 4,
    palette: SKY_TONES,
    sprites: { area: 700, max: 40 },
    rise: 2.2,
    light: 0.12,
    base: (u, v, t) => -0.3 + 1.15 * fill * (0.35 + 0.65 * v) + 0.05 * Math.sin(u * 6 + t),
  };
}

const WHITE = pixelOf("#ffffff");

/** How far (CSS pixels) a pixel agent keeps from a face or a pill, and one standing still from another. */
export const CLEAR_PX = 12;

/* ---------- shared state: pointer, theme, motion, one loop ---------- */

const clock = () => (typeof performance !== "undefined" ? performance.now() : Date.now());
/** Where the pointer is (viewport pixels) and when it last moved (`clock`). */
const pointer = { x: 0, y: 0, at: Number.NEGATIVE_INFINITY };
let pointerUsers = 0;
const onPointer = (e: PointerEvent) => {
  pointer.x = e.clientX;
  pointer.y = e.clientY;
  pointer.at = clock();
};
function trackPointer(): () => void {
  if (typeof window === "undefined") return () => {};
  if (pointerUsers++ === 0) {
    pointer.x = window.innerWidth * 0.7;
    pointer.y = window.innerHeight * 0.4;
    window.addEventListener("pointermove", onPointer, { passive: true });
  }
  return () => {
    if (--pointerUsers === 0) window.removeEventListener("pointermove", onPointer);
  };
}

/** Bumps when the theme changes, so skies re-read their surface color. */
let themeVersion = 0;
let themeWatch: MutationObserver | null = null;
function watchTheme() {
  if (themeWatch || typeof MutationObserver === "undefined" || typeof document === "undefined") return;
  themeWatch = new MutationObserver(() => {
    themeVersion++;
    redrawSkies();
  });
  themeWatch.observe(document.documentElement, { attributes: true, attributeFilter: [...PAINT_ATTRS, "class"] });
}

const REDUCE = "(prefers-reduced-motion: reduce)";

export const prefersReducedMotion = () =>
  typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(REDUCE).matches;

/** Every sky held still (`holdSkies`, or nobody looking: `sight`), and what each live sky does then. */
let held = false;
let away = false;
let hidden = false;
const onHold = new Set<() => void>();

const setHeld = (next: { held?: boolean; away?: boolean; hidden?: boolean }) => {
  const before = [held, away, hidden].join();
  held = next.held ?? held;
  away = next.away ?? away;
  hidden = next.hidden ?? hidden;
  if (before !== [held, away, hidden].join()) for (const changed of onHold) changed();
};

/**
 * Nobody looking (`sight` not present: hidden, behind another window, or no input for a while): the skies stand
 * still, and the first input or the window coming forward moves them again. A hidden desktop window keeps running its
 * page (no throttling there), where each frame of a sky costs a core's time for nothing.
 */
onSight((now) => setHeld({ away: now !== "present", hidden: now === "hidden" }));

/**
 * Holds every sky still, as with reduced motion: drawn once, and again on a resize or a theme change. For the Linux
 * app, whose WebKitGTK paints without the GPU there (its DMA-BUF renderer is off, apps/desktop/src-tauri/src/main.rs):
 * each frame of a moving sky repainted it and everything over it in software, 30 times a second, which kept a core
 * busy and made clicks slow.
 */
export function holdSkies(hold = true) {
  setHeld({ held: hold });
}

export const skiesHeld = () => held || away;

/**
 * Whether the app asked for stillness (`holdSkies`), whoever looks: every other canvas that moves on its own (agents,
 * stickers, portraits) stands still then too, each of their frames costing the same repaint in software.
 */
export const motionHeld = () => held;

/** Calls `cb` when the skies are held or let go, or nobody looks any more; returns the unsubscribe. */
export function onMotionHeld(cb: () => void): () => void {
  onHold.add(cb);
  return () => {
    onHold.delete(cb);
  };
}

/** Whether a sky stands still now: every one while held or nobody looks; one that signals only out of sight. */
const heldNow = (signal: boolean) => (signal ? held || hidden : held || away);

interface Sky {
  dirty: boolean;
  /** It draws on a coming frame: it moves and is on screen, or it is still and was asked to draw again. */
  wanted(): boolean;
  /** Its pace, ms between two frames, and when it drew the last one. */
  every(): number;
  at: number;
  step(dt: number): void;
}
const live = new Set<Sky>();
const skyByCanvas = new WeakMap<HTMLCanvasElement, Sky>();
/** How often moving skies re-measure DOM geometry (host/clear/calm rects) instead of forcing layout every 32ms frame. */
const BOX_CACHE_MS = 400;
let raf = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const hasRaf = () => typeof requestAnimationFrame === "function";
/** A frame may come a little early: half of a 60 Hz one, or a sky on every fourth frame would slip to the fifth. */
const EARLY_MS = 8;
function tick(now: number) {
  raf = 0;
  for (const s of live) {
    const since = now - s.at;
    const every = s.every();
    if (!s.dirty && since < every - (every > SKY_FRAME_MS ? EARLY_MS : 0)) continue;
    s.at = now;
    // A page that was held up doesn't make the sky jump: at most half a frame more than its pace.
    s.step(Math.min(Math.max(50, every * 1.5), since) / 1000);
  }
  next(now);
}
/** The loop's next frame: at once for a sky at the usual pace or one to draw again, else once the first one is due. */
function next(now: number) {
  if (raf || !hasRaf()) return;
  clearTimeout(timer);
  timer = undefined;
  let wait = Number.POSITIVE_INFINITY;
  for (const s of live) {
    if (!s.wanted()) continue;
    const every = s.every();
    wait = Math.min(wait, s.dirty || every <= SKY_FRAME_MS ? 0 : s.at + every - EARLY_MS - now);
  }
  // With nothing to draw the loop stops; a sky that has something again wakes it (`wake`).
  if (wait === Number.POSITIVE_INFINITY) return;
  if (wait <= SKY_FRAME_MS) raf = requestAnimationFrame(tick);
  else timer = setTimeout(() => next(clock()), wait);
}
function wake() {
  if (raf || !hasRaf()) return;
  // Stopped until now: the time it stood still isn't time gone by for its skies.
  const now = clock();
  if (timer === undefined) for (const s of live) s.at = now;
  next(now);
}

function context2d(canvas: HTMLCanvasElement): CanvasRenderingContext2D | null {
  try {
    const ctx = canvas.getContext("2d");
    return ctx && typeof ctx.createImageData === "function" ? ctx : null;
  } catch {
    return null;
  }
}

const samePixels = (a: Uint32Array, b: Uint32Array) => {
  for (let i = 0; i < b.length; i++) if (a[i] !== b[i]) return false;
  return true;
};

interface Sprite {
  x: number;
  y: number;
  k: number;
  vy: number;
  ph: number;
  blink: number;
  ghost: boolean;
}

/** Starts a sky on `canvas` (sized to its parent); `get` is read on every frame. Returns the cleanup. */
export function startSky(canvas: HTMLCanvasElement, get: () => SkyOptions): () => void {
  const ctx = context2d(canvas);
  const parent = canvas.parentElement;
  if (!ctx || !parent) return () => {};
  const host: HTMLElement = parent;
  const motion = typeof window.matchMedia === "function" ? window.matchMedia(REDUCE) : null;
  let reduced = heldNow(get().signal === true) || motion?.matches === true;
  let w = 0;
  let h = 0;
  let px = 0;
  let img: ImageData | null = null;
  let buf = new Uint32Array(0);
  // The picture on the canvas of a sky with a pace of its own: a frame that came out the same is not painted again.
  let shown: Uint32Array | null = null;
  let visible = true;
  // Still, the sky draws from its own seeded numbers: the same picture on every load, whatever else on the page drew
  // from Math.random before it. Moving, it keeps Math.random.
  const seeded = rng("sky");
  const random = () => (reduced ? seeded() : Math.random());
  let t = random() * 50;
  const flock: Sprite[] = [];
  // The first frame stands the agents about the sky; after it they rise from below (with reduced motion, all stand).
  let first = true;
  // A new size: the agents it leaves outside the sky make way on the next frame.
  let refit = false;
  // With reduced motion, the sky has no room for one more at this size: a redraw adds no one until a new size.
  let full = false;
  const light = { x: 0.5, y: 0.5 };
  // Where the field's rise starts (`under`): it follows the words as the light follows the pointer, so words that come
  // or go never turn a band of the sky at once. Still, it is where they end.
  let deep: number | null = null;
  let surfaceAt = -1;
  let surface = "";
  let toneKey = "";
  let tones: number[] = [];
  let cachedHostRect: DOMRect | null = null;
  let cachedZones: CalmZone[] = [];
  let cachedClear: CalmZone[] = [];
  let cachedBehind: CalmZone[] = [];
  let cachedShown = true;
  let boxesAt = -1;
  const invalidateBoxes = () => {
    boxesAt = -1;
  };

  /**
   * A new pixel agent. With `avoid`: standing where `placeSprite` finds room clear of those boxes, drawn exactly there
   * on this frame (its sway and the parallax `mx` taken back out), else waiting below. Without: rising from below on
   * a column whose path keeps clear of `clear`.
   */
  const spawn = (o: SkyOptions, avoid: CalmZone[] | null, clear: CalmZone[], pad: number, mx: number): Sprite => {
    const near = random() < (o.near ?? 0.3);
    const k = near ? 2 : 1;
    const ph = random() * 6.28;
    const top = o.ceil ? h * o.ceil : 0;
    const at = avoid ? placeSprite(random, w, h, k, top, avoid, pad) : null;
    return {
      // Sway and parallax can carry a rising one 10 sprite pixels sideways: its column keeps that much more room.
      x: at ? at[0] - Math.sin(ph) * 2 * k + mx * 10 * k : riseColumn(random, w, k, top, clear, pad + 10 * k),
      y: at ? at[1] : h + 12,
      k,
      vy: near ? 7 : 3.5 + random() * 2,
      ph,
      blink: random() * 6,
      ghost: !near && random() < (o.faint ?? 0.5),
    };
  };
  const wanted = (o: SkyOptions) => {
    const s = o.sprites;
    if (!s) return 0;
    if (typeof s === "number") return s;
    return Math.min(s.max, Math.round((w * h) / s.area));
  };
  const resize = () => {
    const r = host.getBoundingClientRect();
    cachedHostRect = r;
    invalidateBoxes();
    const o = get();
    const P = o.pixel ?? 4;
    const nw = Math.max(4, Math.ceil(r.width / P));
    const nh = Math.max(4, Math.ceil(r.height / P));
    if (!r.width || (nw === w && nh === h && P === px && img)) return;
    w = nw;
    h = nh;
    px = P;
    canvas.width = w;
    canvas.height = h;
    img = ctx.createImageData(w, h);
    buf = new Uint32Array(img.data.buffer);
    shown = null;
    // The agents keep their places: a new size (a scrollbar, a font arriving) never moves them about.
    refit = true;
    sky.dirty = true;
  };
  /** The elements' boxes in sky pixels of `r` (the host's box). */
  const boxesOf = (els: readonly (Element | null | undefined)[], r: DOMRect) => {
    const out: CalmZone[] = [];
    for (const el of els) {
      if (!el) continue;
      const e = el.getBoundingClientRect();
      if (e.right > e.left)
        out.push([(e.left - r.left) / px, (e.top - r.top) / px, (e.right - r.left) / px, (e.bottom - r.top) / px]);
    }
    return out;
  };

  function draw(dt: number) {
    if (!img) return;
    const o = get();
    const still = reduced || Boolean(o.still);
    if ((o.pixel ?? 4) !== px) resize();
    t += dt * (o.speed ?? 1);
    // Tones: the surface is read from the tokens once per theme.
    if (typeof o.palette === "function") {
      if (surfaceAt !== themeVersion) {
        surfaceAt = themeVersion;
        surface =
          getComputedStyle(canvas)
            .getPropertyValue(o.surface ?? "--bg")
            .trim() || "#808080";
      }
    }
    const list = typeof o.palette === "function" ? o.palette(surface) : o.palette;
    const key = list.join();
    if (key !== toneKey) {
      toneKey = key;
      tones = list.map((tone, i) => (o.seeThrough && i === 0 ? 0 : pixelOf(tone)));
    }
    const levels = tones.length - 1;
    const now = clock();
    const refreshBoxes = boxesAt < 0 || sky.dirty || now - boxesAt >= BOX_CACHE_MS;
    if (refreshBoxes || !cachedHostRect) {
      cachedHostRect = host.getBoundingClientRect();
      cachedZones = boxesOf(o.calm?.() ?? [], cachedHostRect);
      cachedClear = boxesOf(
        (o.clear?.() ?? []).flatMap((el) => (el ? [el, ...el.querySelectorAll(".ac-avatar__canvas")] : [])),
        cachedHostRect,
      );
      cachedBehind = o.behind ? [...cachedClear, ...boxesOf(o.behind(), cachedHostRect)] : cachedClear;
      boxesAt = now;
    }
    const r = cachedHostRect;
    const tx = (pointer.x - r.left) / (r.width || 1);
    const ty = (pointer.y - r.top) / (r.height || 1);
    // Paced by time: still with reduced motion, whose frames take no time.
    light.x = lightToward(light.x, tx, dt);
    light.y = lightToward(light.y, ty, dt);
    const blobs = o.blobs ? o.blobs(t) : [];
    const nb = blobs.length;
    const inv = 1 / h;
    const lk = o.light ?? 0.22;
    const lx = light.x * w;
    const ly = light.y * h;
    const lr = (o.lightR ?? 0.32) * h;
    const lr2 = 1 / (lr * lr);
    const zones = cachedZones;
    const PAD = o.calmPad ?? 22;
    const calmV = o.calmV ?? 6 / 7;
    const words = o.under?.()?.getBoundingClientRect();
    const end = words ? Math.min(0.9, Math.max(0, (words.bottom - r.top) / (r.height || 1))) : 0;
    deep = still || deep === null ? end : lightToward(deep, end, dt);
    const from = deep;
    // Per pixel: the base field, the blobs, the pointer light, the calm zones; then the dither (./math).
    for (let y = 0; y < h; y++) {
      const v = from ? Math.max(0, (y * inv - from) / (1 - from)) : y * inv;
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let f = o.base(x / w, v, t);
        if (nb) f = blobsAt(blobs, x, y, w, h, f);
        if (lk) {
          const ldx = x - lx;
          const ldy = y - ly;
          f += lk * Math.exp(-(ldx * ldx + ldy * ldy) * lr2);
        }
        if (zones.length) {
          const k = calmAt(zones, PAD, x, y);
          if (k) f += (calmV - f) * k;
        }
        buf[row + x] = tones[ditherIndex(f, levels, x, y)] as number;
      }
    }
    // Pixel agents drifting up, with a little parallax (none with reduced motion) and an occasional blink.
    const mx = still ? 0 : Math.min(0.8, Math.max(-0.8, tx - 0.5));
    const at = (p: Sprite): CalmZone => {
      const x = Math.round(p.x + Math.sin(p.ph) * 2 * p.k - mx * 10 * p.k);
      const y = Math.round(p.y);
      return [x, y, x + 9 * p.k, y + 9 * p.k];
    };
    const pad = Math.ceil(CLEAR_PX / px);
    const clear = cachedClear;
    const behind = cachedBehind;
    const top = o.ceil ? h * o.ceil : 0;
    if (refit) {
      refit = false;
      full = false;
      // Those still wholly inside stay put; the rest give way to new ones, placed (or rising) as below.
      const inside = flock.filter((p) => {
        const [x0, y0, x1, y1] = at(p);
        return x0 >= 0 && y0 >= top && x1 <= w && y1 <= h;
      });
      flock.splice(0, flock.length, ...inside);
    }
    const want = wanted(o);
    if (flock.length > want) flock.length = want;
    if (flock.length < want && !full) {
      // Standing: off the faces and the words they pass behind, apart from each other, and out of the text's calm
      // (where they'd show cut).
      const fade = Math.ceil(PAD * 0.6);
      const avoid =
        first || still
          ? [
              ...behind,
              ...zones.map((z): CalmZone => [z[0] - fade, z[1] - fade, z[2] + fade, z[3] + fade]),
              ...flock.map(at),
            ]
          : null;
      while (flock.length < want) {
        const p = spawn(o, avoid, clear, pad, mx);
        // Nothing rises with reduced motion: one with no room to stand is left out.
        if (still && p.y > h) {
          full = true;
          break;
        }
        flock.push(p);
        avoid?.push(at(p));
      }
    }
    first = false;
    const body = pixelOf(o.body ?? spriteTone("sky"));
    // Far agents are faint light silhouettes; near ones are solid, both with white eyes.
    const ghostBody = tones[Math.max(0, levels - 1)] as number;
    const rise = (o.rise ?? 1) * (o.speed ?? 1);
    const skip = zones.length ? (x: number, y: number) => calmAt(zones, PAD, x, y) > 0.35 : undefined;
    for (let i = 0; i < flock.length; i++) {
      const p = flock[i] as Sprite;
      p.y -= p.vy * rise * dt;
      p.ph += dt * 0.7;
      p.blink -= dt;
      if (p.blink < -0.16) p.blink = 3 + Math.random() * 6;
      if (p.y < -12 * p.k || (top && p.y < top)) {
        flock[i] = spawn(o, null, clear, pad, mx);
        continue;
      }
      const [ox, oy] = at(p);
      // Never on a face, a pill or words it passes behind: one passing by shows again once it is clear.
      if (spriteNear(behind, ox, oy, p.k, pad)) continue;
      drawSprite({ buf, w, h }, ox, oy, p.k, p.ghost ? ghostBody : body, WHITE, p.blink < 0, skip);
    }
    if (o.after) {
      const at = { x: (pointer.x - r.left) / px, y: (pointer.y - r.top) / px, idle: (now - pointer.at) / 1000 };
      o.after({ buf, w, h, t, tones, still, pointer: at });
    }
    if (o.every && !sky.dirty && shown && samePixels(shown, buf)) return;
    ctx?.putImageData(img, 0, 0);
    if (!o.every) return;
    shown ??= new Uint32Array(buf.length);
    shown.set(buf);
  }

  const isStill = () => reduced || Boolean(get().still);
  const sky: Sky = {
    dirty: true,
    wanted: () => visible && (!isStill() || sky.dirty),
    every: () => get().every ?? SKY_FRAME_MS,
    at: Number.NEGATIVE_INFINITY,
    step(dt) {
      if (!visible || !canvas.isConnected) return;
      const now = clock();
      if (boxesAt < 0 || sky.dirty || now - boxesAt >= BOX_CACHE_MS) {
        cachedShown = canvas.offsetParent !== null;
      }
      if (!cachedShown) return;
      if (!img) resize();
      const still = isStill();
      if (still && !sky.dirty) return;
      draw(still ? 0 : dt);
      sky.dirty = false;
    },
  };

  const untrack = trackPointer();
  watchTheme();
  // The setting can change while the page is open: a still sky starts moving, a moving one stops.
  const onMotion = () => {
    reduced = heldNow(get().signal === true) || motion?.matches === true;
    sky.dirty = true;
    wake();
  };
  motion?.addEventListener?.("change", onMotion);
  onHold.add(onMotion);
  resize();
  const observers: { disconnect(): void }[] = [];
  if (typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => {
      resize();
      // A new size has cleared the canvas, and this frame paints before the loop's next one: drawn here, never shown
      // blank in between (a window resized, a screenshot of the full page).
      if (sky.dirty) sky.step(0);
      wake();
    });
    ro.observe(host);
    observers.push(ro);
  }
  if (typeof IntersectionObserver !== "undefined") {
    const io = new IntersectionObserver((entries) => {
      visible = onScreenNow(entries) ?? true;
      if (visible) wake();
    });
    io.observe(host);
    observers.push(io);
  }
  live.add(sky);
  skyByCanvas.set(canvas, sky);
  wake();
  sky.step(0);
  return () => {
    live.delete(sky);
    skyByCanvas.delete(canvas);
    untrack();
    motion?.removeEventListener?.("change", onMotion);
    onHold.delete(onMotion);
    for (const o of observers) o.disconnect();
  };
}

/** Marks one sky for a redraw (without waking every other sky in the window). */
export function redrawSky(canvas: HTMLCanvasElement | null) {
  if (!canvas) return;
  const s = skyByCanvas.get(canvas);
  if (!s) return;
  s.dirty = true;
  wake();
}

/** Marks every sky for a redraw (reduced motion draws only on demand). */
export function redrawSkies() {
  for (const s of live) s.dirty = true;
  wake();
}
