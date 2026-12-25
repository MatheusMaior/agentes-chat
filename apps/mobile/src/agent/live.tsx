import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { makeMutable } from "react-native-reanimated";
import { afterLaunch } from "@/lib/after-launch";
import { holdAuras } from "@/lib/app-perf";
import { frameClock } from "./clock";

/**
 * Living things (agents, orbits) move only on screens that are showing. `LivePause` marks a subtree as
 * off screen (LargeTitleScreen wraps its content with the screen's focus); the shared clock itself is
 * paused while the app is in the background (AppProviders).
 */
const PausedContext = createContext(false);

export function LivePause({ paused, children }: { paused: boolean; children?: ReactNode }) {
  const parent = useContext(PausedContext);
  return <PausedContext.Provider value={parent || paused}>{children}</PausedContext.Provider>;
}

export const useLivePaused = () => useContext(PausedContext);

/**
 * On the UI thread: an agent at work holds still now (a screen sliding in, the app in the background; never a list
 * moving), as the shared frame clock's faces at work do. What moves on the UI thread's own clock (an agent's aura,
 * `AuraFace`) reads it on each frame, with no message to the JS thread and no render. Android's own auras are told.
 */
export const workStill = makeMutable(false);
frameClock.watchStill((still) => {
  // The clock already filters unchanged values. Reading a shared value here would wait on UIKit before a push.
  workStill.value = still;
  holdAuras(still);
});

/** The same for what only decorates (the skies): still while a list moves too, as idle faces are. */
export const idleStill = makeMutable(false);
frameClock.watchIdle((held) => {
  idleStill.value = held;
});

/**
 * Living faces wake this long after the launch has left and the JS thread had a moment (`afterLaunch`): the first
 * screens draw them still, and the launch's own work (the first data, the first rows) has the thread to itself.
 */
const FACES_WAKE_MS = 1500;
let facesAwake = false;
let wakeAsked = false;
const wakeListeners = new Set<() => void>();
function subscribeWake(listener: () => void): () => void {
  wakeListeners.add(listener);
  if (!wakeAsked) {
    wakeAsked = true;
    afterLaunch(() => {
      setTimeout(() => {
        facesAwake = true;
        for (const l of [...wakeListeners]) l();
      }, FACES_WAKE_MS);
    });
  }
  return () => {
    wakeListeners.delete(listener);
  };
}
const isAwake = () => facesAwake;

/** Whether living faces move yet (`FACES_WAKE_MS` after the launch); always, once they have. */
export const useFacesAwake = () => useSyncExternalStore(subscribeWake, isAwake, isAwake);

/** A glide starts right after the finger lifts: the hold waits this long before letting go. */
const SETTLE_MS = 150;

/**
 * Idle living things hold still while a list moves (`frameClock.holdIdle`): the faces' frames are work on the same
 * thread that places the rows. An agent at work keeps moving, its face and its aura: frozen under the finger, its sign
 * of work read as a stuck app. `hold` when a drag or a glide starts, `settle` when it ends.
 */
export function useStillWhileScrolling() {
  const release = useRef<(() => void) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hold = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
    if (!release.current) release.current = frameClock.holdIdle();
  }, []);
  const settle = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      timer.current = null;
      release.current?.();
      release.current = null;
    }, SETTLE_MS);
  }, []);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
      release.current?.();
      release.current = null;
    },
    [],
  );
  return useMemo(() => ({ hold, settle }), [hold, settle]);
}

/** The longest a screen's slide holds the clock, in case its end is never told. */
const SLIDE_HOLD_MAX_MS = 900;
let slideRelease: (() => void) | null = null;
let slideTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Living things hold still while a screen slides in or out (`transitionStart` → `transitionEnd` of a stack): the new
 * screen's first render and the slide get the thread to themselves.
 */
export const slideListeners = {
  transitionStart: () => {
    if (!slideRelease) slideRelease = frameClock.hold();
    if (slideTimer) clearTimeout(slideTimer);
    slideTimer = setTimeout(slideEnd, SLIDE_HOLD_MAX_MS);
  },
  transitionEnd: () => slideEnd(),
};

function slideEnd() {
  if (slideTimer) clearTimeout(slideTimer);
  slideTimer = null;
  slideRelease?.();
  slideRelease = null;
}

/**
 * The shared clock's time in seconds, updating ~25 times a second while `active` (and not paused);
 * otherwise `still`. With `fps`, in steps of that rate: the same step again renders nothing, so what costs more to
 * draw (a sticker) stays on the one clock at fewer frames.
 */
export function useFrameTime(active: boolean, still: number, fps?: number): number {
  const paused = useLivePaused();
  const running = active && !paused;
  const [t, setT] = useState(() => (running ? frameClock.time() : still));
  useEffect(() => {
    if (!running) return;
    return frameClock.subscribe(fps ? (now) => setT(Math.floor(now * fps) / fps) : setT);
  }, [running, fps]);
  return running ? t : still;
}
