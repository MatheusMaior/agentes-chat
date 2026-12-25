import { createContext, useCallback, useContext, useEffect } from "react";
import { type FrameInfo, type SharedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";
import { idleStill } from "@/agent/live";
import { coverGone } from "@/lib/parallax";
import type { DitherKind } from "./shaders";

/** A late frame moves a drawing on by this much at most: a hitch (or a return from the background) never jumps it. */
const MAX_STEP_MS = 100;

/**
 * Drawings whose time steps 20 times a second instead of every display frame. Their cells are 4 points and what moves
 * in them is slow (the sky's glow and its stars' twinkle, the sign-in's too, the computer sky's field), so a 50 ms step
 * moves well under a cell and most display frames would draw the same pixels. The workspace's sky takes 8: its clouds
 * go a whole cell at a time, under two a second, and its field breathes over twelve seconds.
 * The fuse's flicker, the sweeps, the plan track's breathing, the splash's wave and the forming picture keep every
 * frame.
 */
const PACED: Partial<Record<DitherKind, number>> = {
  sky: 20,
  team: 20,
  workspace: 8,
  computer: 20,
  ask: 20,
  // A call tile's rings cross a cell in about two display frames: half the rate still moves them evenly.
  ripples: 30,
};

/** The steps a second a drawing's clock needs (`useDrawingClock`'s `fps`); 0: every frame. */
export const drawingFps = (kind: DitherKind): number => PACED[kind] ?? 0;

/** Drawings that only decorate. What tells of something going on (a voice, a picture being made, time left) isn't. */
const DECOR: ReadonlySet<DitherKind> = new Set(["sky", "team", "workspace", "computer", "ask"]);

/** Whether a drawing rests while a list moves, a screen slides or its cover is out of sight (`useDrawingClock`). */
export const drawingRests = (kind: DitherKind): boolean => DECOR.has(kind);

/** Where the cover a drawing stands on is, on the UI thread: how far its page has scrolled and how tall it is. */
export interface CoverPlace {
  y: SharedValue<number>;
  height: SharedValue<number>;
}

/** The cover around a drawing (`CoverParallax`). */
export const CoverContext = createContext<CoverPlace | null>(null);

/**
 * A drawing's time in ms, on the UI thread, that runs only while `moving`. Skia's `useClock` runs a frame callback on
 * every frame for as long as its drawing is mounted, moving or not, and each tick draws it again: a sky under a pushed
 * screen kept redrawing. Here a still drawing has no callback at all, and one that moves again carries on from where
 * it stopped instead of jumping. With `fps`, the time moves in whole steps of that rate, so what reads it (and Skia's
 * redraw) changes only that often.
 *
 * With `rests`, time also stands still while a list moves or a screen slides, as it does for idle faces, and while the
 * drawing's cover is out of sight: each step draws a whole canvas on the thread that moves them. It is read here, frame
 * by frame, so nothing renders for it.
 */
export function useDrawingClock(moving: boolean, fps = 0, rests = false): SharedValue<number> {
  const cover = useContext(CoverContext);
  const clock = useSharedValue(0);
  // The time to the frame; a paced clock shows it only in whole steps.
  const exact = useSharedValue(0);
  const step = fps > 0 ? 1000 / fps : 0;
  const tick = useCallback(
    (frame: FrameInfo) => {
      "worklet";
      if (rests && (idleStill.value || (cover && coverGone(cover.y.value, cover.height.value)))) return;
      exact.value += Math.min(frame.timeSincePreviousFrame ?? 0, MAX_STEP_MS);
      const next = step > 0 ? Math.floor(exact.value / step) * step : exact.value;
      // Written only when it moves: every write draws again what reads it.
      if (next > clock.value) clock.value = next;
    },
    [clock, exact, step, rests, cover],
  );
  const frames = useFrameCallback(tick, false);
  useEffect(() => {
    frames.setActive(moving);
  }, [frames, moving]);
  return clock;
}
