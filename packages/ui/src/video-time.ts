/** "0:07", "12:05", "1:02:09": a video's time, as its player and a file's card write it. */
export function videoClock(seconds: number): string {
  const s = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

/** A video's still, a fifth of the way in, never further than this (seconds). */
const STILL_MAX_S = 2;
const STILL_SHARE = 0.2;

/**
 * Where a video's still is taken (seconds): a moment in, not its first frame, which is often black (a fade in, a
 * recording's first instant), as the Drive's covers take it; 0 when its length isn't known.
 */
export function stillMoment(duration: number): number {
  return duration > 0 ? Math.min(STILL_MAX_S, duration * STILL_SHARE) : 0;
}
