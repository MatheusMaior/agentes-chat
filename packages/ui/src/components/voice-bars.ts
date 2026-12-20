/** A voice message's wave in bars, the same numbers on the web (`drawVoiceWave`) and the phone. */
export const VOICE_BAR = 3;
export const VOICE_BAR_GAP = 2;
/** The handle's radius. */
export const VOICE_HANDLE = 6;

/** `peaks` as `n` bars: each the loudest of the peaks it stands for. */
export function resamplePeaks(peaks: readonly number[], n: number): number[] {
  if (peaks.length === 0) return Array.from({ length: n }, () => 0.06);
  return Array.from({ length: n }, (_, i) => {
    const from = Math.floor((i * peaks.length) / n);
    const to = Math.max(from + 1, Math.floor(((i + 1) * peaks.length) / n));
    return Math.max(...peaks.slice(from, to));
  });
}

/** How many bars fit in `width`. */
export const barsIn = (width: number) => Math.max(1, Math.floor((width + VOICE_BAR_GAP) / (VOICE_BAR + VOICE_BAR_GAP)));

/** The room at each end of a played wave: its handle centred on an end bar stays whole. */
const PLAYED_END = Math.ceil(VOICE_HANDLE - VOICE_BAR / 2);

/**
 * A played wave's bars on `width`: how many, and where the first starts, centred on whole pixels. The handle's middle
 * travels from the first bar's middle to the last's, riding on the bars, the way a voice note's dot does in other chat
 * apps.
 */
export function playedBars(width: number): { count: number; start: number } {
  const count = barsIn(width - 2 * PLAYED_END);
  return { count, start: Math.round((width - (count * (VOICE_BAR + VOICE_BAR_GAP) - VOICE_BAR_GAP)) / 2) };
}

/** Where a played wave's handle has its middle at `progress`: on the first bar's middle at 0, the last's at 1. */
export function playedHandleAt(progress: number, width: number): number {
  const { count, start } = playedBars(width);
  return start + VOICE_BAR / 2 + progress * (count - 1) * (VOICE_BAR + VOICE_BAR_GAP);
}

/** Where `x` falls on a played wave `width` wide: the progress that puts the handle's middle there, 0 to 1. */
export function playedProgressAt(x: number, width: number): number {
  const travel = (playedBars(width).count - 1) * (VOICE_BAR + VOICE_BAR_GAP);
  return travel > 0 ? Math.min(1, Math.max(0, (x - playedHandleAt(0, width)) / travel)) : 0;
}

/**
 * A clock as wide as `widest` (the sound's length): a figure space (as wide as a tabular digit) for each digit it lacks
 * and a punctuation space for each colon, so 0:00 and 1:00:00 take one width and nothing beside the clock moves.
 */
export const steadyClock = (time: string, widest: string) =>
  widest
    .slice(0, Math.max(0, widest.length - time.length))
    .replace(/\D/g, "\u2008")
    .replace(/\d/g, "\u2007") + time;
