/**
 * One shared frame clock for every living agent and pixel orbit (~25 fps). It runs only while someone
 * listens and the app is in the foreground; listeners get the time in seconds. Pure: timers come in, so
 * tests drive it by hand.
 */
export interface ClockTimers {
  now(): number;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(id: unknown): void;
}

export type FrameListener = (t: number) => void;

export interface FrameClock {
  /**
   * `atWork`: an agent at work (its face in "run" or "think"), whose motion is the sign of its work: a list moving
   * (`holdIdle`) never stops it, only a `hold` or the app paused do.
   */
  subscribe(listener: FrameListener, atWork?: boolean): () => void;
  setPaused(paused: boolean): void;
  /**
   * Holds every living thing still while something more important moves (a screen sliding in): the clock stops until
   * each hold is released. Returns the release (calling it twice releases once).
   */
  hold(): () => void;
  /**
   * Holds idle living things still while a list moves: their frames share the thread that places the rows. An agent at
   * work keeps moving (an aura frozen under the finger read as a stuck app). Returns the release, as `hold`'s.
   */
  holdIdle(): () => void;
  /**
   * Tells `listener` whether an agent at work holds still (a `hold`, or the app paused; never a list moving), at once
   * and each time that changes, whether anyone listens to the frames or not: what moves on another clock (the UI
   * thread's aura) holds with this one. Returns the stop.
   */
  watchStill(listener: (still: boolean) => void): () => void;
  /** The same for what only decorates (`idleHeld`): a list moving counts too. */
  watchIdle(listener: (held: boolean) => void): () => void;
  /** Seconds since the clock was made. */
  time(): number;
  /** A transition or the app being in the background. Independent of how many faces are mounted. */
  readonly still: boolean;
  /** Idle-only work yields to a moving list as well as to transitions. */
  readonly idleHeld: boolean;
  readonly running: boolean;
}

const defaultTimers: ClockTimers = {
  now: () => Date.now(),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (id) => clearInterval(id as ReturnType<typeof setInterval>),
};

export function createFrameClock(fps = 25, timers: ClockTimers = defaultTimers): FrameClock {
  const listeners = new Set<FrameListener>();
  const workListeners = new Set<FrameListener>();
  const stillListeners = new Set<(still: boolean) => void>();
  const idleListeners = new Set<(held: boolean) => void>();
  const t0 = timers.now();
  let paused = false;
  let holds = 0;
  let idleHolds = 0;
  let id: unknown = null;
  let still = false;
  let idleHeld = false;
  const time = () => (timers.now() - t0) / 1000;
  const tick = () => {
    const t = time();
    if (idleHolds === 0) for (const l of [...listeners]) l(t);
    for (const l of [...workListeners]) l(t);
  };
  const sync = () => {
    const nowStill = paused || holds > 0;
    if (nowStill !== still) {
      still = nowStill;
      for (const l of [...stillListeners]) l(still);
    }
    const nowHeld = nowStill || idleHolds > 0;
    if (nowHeld !== idleHeld) {
      idleHeld = nowHeld;
      for (const l of [...idleListeners]) l(idleHeld);
    }
    const want = !paused && holds === 0 && (workListeners.size > 0 || (listeners.size > 0 && idleHolds === 0));
    if (want && id === null) id = timers.setInterval(tick, Math.round(1000 / fps));
    else if (!want && id !== null) {
      timers.clearInterval(id);
      id = null;
    }
  };
  return {
    subscribe(listener, atWork = false) {
      const set = atWork ? workListeners : listeners;
      set.add(listener);
      sync();
      return () => {
        set.delete(listener);
        sync();
      };
    },
    setPaused(next) {
      paused = next;
      sync();
    },
    hold() {
      holds += 1;
      sync();
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        holds -= 1;
        sync();
      };
    },
    holdIdle() {
      idleHolds += 1;
      sync();
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        idleHolds -= 1;
        sync();
      };
    },
    watchStill(listener) {
      stillListeners.add(listener);
      listener(still);
      return () => {
        stillListeners.delete(listener);
      };
    },
    watchIdle(listener) {
      idleListeners.add(listener);
      listener(idleHeld);
      return () => {
        idleListeners.delete(listener);
      };
    },
    time,
    get still() {
      return still;
    },
    get idleHeld() {
      return idleHeld;
    },
    get running() {
      return id !== null;
    },
  };
}

/** The app's clock (AppProviders pauses it in the background). */
export const frameClock = createFrameClock(25);
