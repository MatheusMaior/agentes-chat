import { steadyClock } from "@agenteschat/ui/voice/bars";
import { videoClock } from "./logic";

/**
 * Our video player's rules on the phone, the web's (`VideoPlayer` in `@agenteschat/ui`): what a tap on the picture
 * does in each phase, when the controls rest out of sight, the clock, where a touch on the timeline lands and which
 * parts of the bar fit its width. Pure, so they are tested without a phone. The timeline calls some of them on the UI
 * thread: those are worklets, each declared above the worklets that call it (a module's worklet captures what it calls
 * when it is defined), and none has a default parameter (read on the UI thread before what it captured).
 */

/** Where a video is: not started yet, playing, paused, or stopped at its end. */
export type VideoPhase = "idle" | "playing" | "paused" | "ended";

/** Our player's two places: a message's tile, and the viewer, where it fills the screen. */
export type VideoVariant = "tile" | "viewer";

/** Where a video is (seconds) and whether it plays: what passes from a tile to the viewer opened over it, and back. */
export interface VideoMoment {
  time: number;
  playing: boolean;
}

/** The controls rest out of sight this long after the last touch, while it plays. */
export const BAR_REST_MS = 3000;
/** A tile left at its end lets its player go after this long: its still and its play key come back. */
export const ENDED_REST_MS = 10_000;
/** A screen reader's swipe up or down on the timeline moves it this far (the web's arrow keys). */
export const SEEK_STEP_S = 5;
/** How often the player says where it is (seconds); the timeline glides between, on the UI thread. */
export const TIME_EVERY_S = 0.25;
/** The timeline's knob, across. */
export const KNOB = 12;
/** A moment this close to the end is the end: going on from it starts over. */
export const END_SLACK_S = 0.5;
/** A scrubbing finger's moment reaches the clock at most this often (ms), never once a frame. */
export const SCRUB_TELL_MS = 120;

/**
 * The viewer's whole page toggles the bars just as a photo does. Playback has its own button, so a tap to clear the
 * picture never pauses it or restarts a stopped video. With a screen reader on, the bars stay.
 */
export const videoTap = (shown: boolean, reader: boolean): "show" | "hide" => (shown && !reader ? "hide" : "show");

/**
 * Whether the controls may rest out of sight: only while it plays, never while a finger is on the timeline, and never
 * with a screen reader on (it reads them wherever they are).
 */
export const controlsRest = (phase: VideoPhase, holding: boolean, reader: boolean) =>
  phase === "playing" && !holding && !reader;

/**
 * The phase once the player says whether it plays. An end stays an end (the player stops there too, in either order),
 * and a video that never started stays new.
 */
export function phaseOnPlaying(playing: boolean, before: VideoPhase): VideoPhase {
  if (playing) return "playing";
  return before === "ended" || before === "idle" ? before : "paused";
}

/**
 * A tile's system full screen: closed, open, or closing while the app may not read as in front again yet (Android opens
 * it as an activity of its own, and its close and the app's return come in either order).
 */
export type TileFull = "no" | "in" | "leaving";

/** Whether a tile lets its player go: its screen lost focus or the app went to the back, never under its full screen. */
export const tileAway = (full: TileFull, focused: boolean, active: boolean) => full === "no" && (!focused || !active);

/** The first phase: a video handed over paused at a moment waits there, anything else starts new. */
export const firstPhase = (startAt: number, autoPlay: boolean): VideoPhase =>
  !autoPlay && startAt > 0 ? "paused" : "idle";

/**
 * The clock: where it is, as wide as its length so nothing beside it moves as it counts, and the length after it where
 * the bar has room ("0:07 / 1:30").
 */
export function videoTime(seconds: number, duration: number, withLength: boolean): string {
  const length = videoClock(duration);
  const at = duration > 0 ? Math.min(seconds, duration) : seconds;
  const now = steadyClock(videoClock(at), length);
  return withLength ? `${now} / ${length}` : now;
}

/** Until the length arrives a touch has no target. In particular it must never reset a resumed video to zero. */
export function canSeek(duration: number): boolean {
  "worklet";
  return duration > 0 && Number.isFinite(duration);
}

/**
 * Leave a useful stretch of timeline (80), even on a split screen with large text and an hours-long clip.
 * Budget a tabular digit per character, including the narrower separators. The track and clock each have
 * 4 points on both sides. Drop the length before the elapsed time, keeping sound reachable in the viewer.
 */
export function barParts(width: number, variant: VideoVariant, duration: number, scale: number, touch: number) {
  const sound = width >= (variant === "viewer" ? 200 : 280);
  const room = width - touch - (sound ? touch : 12) - 80 - 16;
  const digits = videoClock(duration).length;
  const digit = 8 * scale;
  const clock = digits * digit <= room;
  const length = variant === "viewer" && canSeek(duration) && (digits * 2 + 3) * digit <= room;
  return { clock, length, sound };
}

/** A number held between 0 and 1 (NaN as 0). */
export function unit(x: number): number {
  "worklet";
  return x > 0 ? (x < 1 ? x : 1) : 0;
}

/**
 * Where a touch at `x` on a track `width` across lands, 0 to 1. The knob's middle travels from half a knob in from
 * each end, so the knob never hangs past the track.
 */
export function trackAt(x: number, width: number, knob: number): number {
  "worklet";
  const room = width - knob;
  return room > 0 ? unit((x - knob / 2) / room) : 0;
}

/** The knob's left edge on the track for a fraction of the video. */
export function knobAt(fraction: number, width: number, knob: number): number {
  "worklet";
  return unit(fraction) * Math.max(0, width - knob);
}

/** The moment a fraction of the timeline stands for (0 while the length is unknown). */
export function momentAt(fraction: number, duration: number): number {
  "worklet";
  return canSeek(duration) ? unit(fraction) * duration : 0;
}

/** Where a moment stands on the timeline, 0 to 1 (0 while the length is unknown). */
export function fractionOf(seconds: number, duration: number): number {
  "worklet";
  return canSeek(duration) ? unit(seconds / duration) : 0;
}

/** Whether a scrubbing finger's new second goes to the clock now: a new second, and not sooner than `SCRUB_TELL_MS`. */
export function scrubTells(second: number, lastSecond: number, now: number, lastAt: number): boolean {
  "worklet";
  return second !== lastSecond && now - lastAt >= SCRUB_TELL_MS;
}

/** A screen reader's step on the timeline: `direction` steps of `SEEK_STEP_S`, kept inside the video. */
export function steppedMoment(seconds: number, direction: 1 | -1, duration: number): number {
  const to = seconds + direction * SEEK_STEP_S;
  return duration > 0 ? Math.max(0, Math.min(duration, to)) : Math.max(0, to);
}

/** Where to go on from: an end, or a moment at the very end, starts over. */
export function resumeAt(seconds: number, duration: number, ended: boolean): number {
  if (ended || !Number.isFinite(seconds) || seconds <= 0) return 0;
  return duration > 0 && seconds >= duration - END_SLACK_S ? 0 : seconds;
}

/** Where a playing video is, to the whole second: what its clock and its timeline's screen-reader value read. */
export interface SecondClock {
  get(): number;
  set(seconds: number): void;
  subscribe(listener: () => void): () => void;
}

/**
 * A clock that tells its listeners only when the whole second changes: the player says where it is four times a second,
 * and the clock's text is drawn again once a second, never on each report.
 */
export function secondClock(): SecondClock {
  let now = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => now,
    set(seconds) {
      const whole = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
      if (whole === now) return;
      now = whole;
      for (const listener of listeners) listener();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
