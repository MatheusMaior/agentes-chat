import { ApiError } from "../api/http";
import type { SoundName } from "./sounds";

/**
 * A call whose connection dropped (the network, the media server, the voice service restarting) comes back by itself
 * (ADR 0297): the media connection retries first, and when it gives up or the call's media is gone, the app asks core
 * for a fresh join and connects again to the same call, with the same mic and camera. Web and phone run this same loop
 * and the same sounds; only how they connect differs.
 */

/** How long a dropped call keeps trying before it asks the person, as most call apps do. */
export const RECONNECT_LIMIT_MS = 120_000;

/** The waits before each of our own rejoins: quick at first, then every 15 s until the limit. */
export const REJOIN_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000] as const;

export const rejoinDelay = (attempt: number): number =>
  REJOIN_BACKOFF_MS[Math.min(Math.max(attempt, 0), REJOIN_BACKOFF_MS.length - 1)] as number;

/**
 * A rejoin that can never work: the call ended, I may no longer be in it, calls were switched off, or I am signed
 * out. Anything else (no network, a busy or restarting server) is worth another try.
 */
export function rejoinIsOver(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  if (error.status === 401 || error.status === 403 || error.status === 404) return true;
  return error.code === "call.ended" || error.code === "call.unavailable";
}

export interface Timers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface Rejoiner {
  /** Stops trying (the person left, or the call came back some other way). */
  stop(): void;
  /** Tries at once instead of waiting (the device came back online). */
  now(): void;
}

/**
 * Our own rejoin after the media library gave up: `attempt` asks core for a fresh join and connects; a failure waits
 * its backoff and tries again, until `RECONNECT_LIMIT_MS` after `since` (when the call dropped). The outcome is one of
 * `onBack` (the attempt resolved), `onOver` (core says it can't work) or `onGiveUp` (the limit passed).
 */
export function startRejoin(o: {
  since: number;
  attempt: () => Promise<void>;
  onBack: () => void;
  onOver: () => void;
  onGiveUp: () => void;
  now?: () => number;
  timers?: Timers;
}): Rejoiner {
  const clock = o.now ?? (() => Date.now());
  const timers = o.timers ?? realTimers;
  let tries = 0;
  let timer: unknown = null;
  let running = false;
  let done = false;

  const finish = (outcome: () => void) => {
    if (done) return;
    done = true;
    if (timer !== null) timers.clear(timer);
    timer = null;
    outcome();
  };
  const schedule = (ms: number) => {
    if (done) return;
    // The last try lands on the limit, never after it.
    const left = o.since + RECONNECT_LIMIT_MS - clock();
    // Past the limit already: it gives up on the next turn, never inside its own start.
    timer = left <= 0 ? timers.set(() => finish(o.onGiveUp), 0) : timers.set(run, Math.min(ms, left));
  };
  const run = () => {
    timer = null;
    if (done || running) return;
    running = true;
    o.attempt().then(
      () => {
        running = false;
        finish(o.onBack);
      },
      (error: unknown) => {
        running = false;
        if (done) return;
        if (rejoinIsOver(error)) return finish(o.onOver);
        tries += 1;
        schedule(rejoinDelay(tries));
      },
    );
  };

  schedule(rejoinDelay(0));
  return {
    stop: () => finish(() => {}),
    now: () => {
      if (done || running) return;
      if (timer !== null) timers.clear(timer);
      timer = null;
      run();
    },
  };
}

/**
 * What a connected or reconnecting call shows once the network or its media changed: Reconnecting while the device is
 * offline or the media says it's down, connected again once neither holds; null for no change (any other state, a
 * rejoin's or a final one, is not this to move).
 */
export function dropShown(
  status: string,
  o: { offline: boolean; mediaDown: boolean },
): "connected" | "reconnecting" | null {
  const down = o.offline || o.mediaDown;
  if (status === "connected" && down) return "reconnecting";
  if (status === "reconnecting" && !down) return "connected";
  return null;
}

/** A blip shorter than this makes no sound: most drops heal in well under a second. */
export const CALL_DOWN_GRACE_MS = 1_000;
/** The soft "still trying" sound, after the call-down's own, then again every few seconds while it tries. */
export const RECONNECTING_FIRST_MS = 3_000;
export const RECONNECTING_EVERY_MS = 6_000;

/**
 * The sounds of a drop: the call-down once it outlasts the grace, then the reconnecting sound every few seconds. The
 * returned stop ends them, with the reconnected chirp when the call came back after a drop that was heard. `heard`:
 * the drop already sounded (Try again after Couldn't reconnect), so it starts with the reconnecting sound.
 */
export function startReconnectSounds(
  play: (sound: SoundName) => void,
  options: { heard?: boolean; timers?: Timers } = {},
): (back: boolean) => void {
  const timers = options.timers ?? realTimers;
  let heard = options.heard ?? false;
  let every: unknown = null;
  const pulse = () => {
    play("reconnecting");
    every = timers.set(pulse, RECONNECTING_EVERY_MS);
  };
  const down = heard
    ? null
    : timers.set(() => {
        heard = true;
        play("callDown");
      }, CALL_DOWN_GRACE_MS);
  every = timers.set(pulse, heard ? CALL_DOWN_GRACE_MS : RECONNECTING_FIRST_MS);
  let stopped = false;
  return (back) => {
    if (stopped) return;
    stopped = true;
    if (down !== null) timers.clear(down);
    if (every !== null) timers.clear(every);
    if (back && heard) play("reconnected");
  };
}
