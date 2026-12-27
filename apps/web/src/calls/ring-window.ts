import { useEffect } from "react";
import { type DesktopRing, inDesktopApp, thisMac } from "@/lib/desktop";
import { setBroughtByRing } from "@/lib/unseen";

let last: Promise<unknown> = Promise.resolve();

/** A click meant for the app in use can land here as the window appears under it. */
const STRAY_MS = 500;
/** The person was elsewhere as the call began to ring. */
let elsewhere = false;
let strayUntil = 0;
const settle = () => {
  strayUntil = elsewhere ? Date.now() + STRAY_MS : 0;
};

/**
 * Tells the desktop app of this page's ring, one word at a time: it answers once its window has moved, and an end that
 * overtook its start would leave the window in front. An older app refuses, and the ring has its notification alone.
 */
export function tellRing(state: DesktopRing) {
  if (!inDesktopApp()) return;
  // Before the app is asked: the page hears that its window shows before the app answers.
  if (state === "on") {
    setBroughtByRing(true);
    elsewhere = !document.hasFocus();
    settle();
  }
  const told = last
    .then(() => thisMac.ring(state))
    // Its window moved by now, however long that took.
    .then(() => state === "on" && settle())
    .catch(() => {})
    .then(() => {
      if (state !== "on" && last === told) setBroughtByRing(false);
    });
  last = told;
}

/**
 * Whether the desktop app's window came to someone who was elsewhere: a press beside the ring dialog may be meant for
 * what the window came over, and ends nothing.
 */
export const ringCameToThem = () => elsewhere && inDesktopApp();

/** The last ring that brought the window, by its start. */
let newest = 0;

/**
 * While a call rings here (`since`: when it began), the desktop app's window is in front, without the keyboard (ADR
 * 0265). Answered here, or declined with no other call ringing, is told by its button (`tellRing`), before the end this
 * says. A newer ring says `on` again, with no end between: the window would go and come back. An older one that rings on
 * behind it doesn't: someone who put the window away has seen it.
 */
export function useRingWindow(since: number | null) {
  const ringing = since !== null;
  useEffect(() => {
    if (since === null || since <= newest) return;
    newest = since;
    tellRing("on");
  }, [since]);
  useEffect(() => {
    if (!ringing || !inDesktopApp()) return;
    let stray = false;
    const drop = (e: Event) => {
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    const press = (e: Event) => {
      stray = Date.now() < strayUntil;
      if (stray) drop(e);
    };
    // The keyboard's and a screen reader's clicks have no press, and `detail` 0.
    const click = (e: MouseEvent) => {
      if (stray && e.detail > 0) drop(e);
    };
    // A minimized window takes half a second out of a Mac's Dock, after the app answered: it is there from here on.
    const shows = () => {
      if (document.visibilityState === "visible" && !document.hasFocus()) settle();
    };
    document.addEventListener("visibilitychange", shows);
    window.addEventListener("pointerdown", press, true);
    window.addEventListener("click", click, true);
    return () => {
      document.removeEventListener("visibilitychange", shows);
      window.removeEventListener("pointerdown", press, true);
      window.removeEventListener("click", click, true);
      newest = 0;
      tellRing("over");
    };
  }, [ringing]);
}
