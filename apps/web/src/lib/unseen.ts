import { whenIdle } from "@agenteschat/client";
import { onSight, outOfSight } from "@agenteschat/ui/sight";
import { meetingHandle } from "../meeting/handle";
import { recorderHandle } from "../recorder/handle";

/** A quick look at another window loses nothing. */
export const UNSEEN_MS = 10_000;

/**
 * Says `true` once nobody has been able to see `el` for `UNSEEN_MS` and `false` as soon as someone can again, so what
 * streams to it can stop meanwhile. A window of its own (a popped-out call) stays in sight whatever covers the page,
 * and so does a page a recording or an outside meeting is filmed from, which nobody looks at. Returns the unsubscribe.
 */
export function onUnseen(el: Element, cb: (unseen: boolean) => void): () => void {
  if (recorderHandle() || meetingHandle() || el.ownerDocument !== document) return () => {};
  let unseen = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = () => {
    if (outOfSight()) {
      if (!unseen)
        timer ??= setTimeout(() => {
          unseen = true;
          cb(true);
        }, UNSEEN_MS);
      return;
    }
    clearTimeout(timer);
    timer = undefined;
    if (!unseen) return;
    unseen = false;
    cb(false);
  };
  const off = onSight(read);
  read();
  return () => {
    off();
    clearTimeout(timer);
  };
}

let broughtByRing = false;
/** The desktop app's window may be in front only because a call rings (`calls/ring-window.ts`). */
export function setBroughtByRing(on: boolean) {
  broughtByRing = on;
}

/**
 * Calls `cb` now when the page is in view, and each time it comes back into view. The page's own visibility isn't
 * enough: the desktop app's window on Windows says visible while minimized, in the tray or never shown (`sight`), and
 * a ringing call brings it in front of someone who may not be there. Then it is in view once it has the focus.
 * Returns the unsubscribe.
 */
export function onInView(cb: () => void): () => void {
  let inView = false;
  const read = () => {
    const was = inView;
    const byRing = !was && broughtByRing && !document.hasFocus();
    inView = document.visibilityState === "visible" && !outOfSight() && !byRing;
    if (inView && !was) cb();
  };
  const off = onSight(read);
  document.addEventListener("visibilitychange", read);
  window.addEventListener("focus", read);
  read();
  return () => {
    off();
    document.removeEventListener("visibilitychange", read);
    window.removeEventListener("focus", read);
  };
}

/** Runs `run` once, at the first idle moment of the page in view (`onInView`); returns what calls it off. */
export function whenSeen(run: () => void): () => void {
  let cancel = () => {};
  const stop = () => {
    off();
    cancel();
  };
  const off = onInView(() => {
    cancel();
    cancel = whenIdle(() => {
      stop();
      run();
    }, 2_000);
  });
  return stop;
}
