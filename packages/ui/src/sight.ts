/**
 * Whether anyone is looking at the app, for everything that moves on its own (skies, agents, the stylesheets' endless
 * loops), ADR 0228:
 * - `hidden`: the page or the desktop window out of sight (minimized, fully covered, another Space, the screen locked);
 * - `away`: another window has the focus and the pointer isn't over this one, which may still be in sight (a second
 *   screen): what says something is going on keeps moving, or it reads as a hung app, and decoration rests;
 * - `idle`: in sight, but no key, click, touch, wheel or pointer move for `IDLE_MS` (nobody at the computer, or reading);
 * - `present`: someone is here.
 * The page's own visibility says `hidden` in browsers and in the Mac's window (WKWebView follows the window's
 * occlusion). WebView2 is never told its window went out of sight and went on drawing for nobody, so there the desktop
 * app says it (`setWindowSeen`). `<html data-sight>` carries it to the stylesheets (absent while present).
 */
export type Sight = "present" | "idle" | "away" | "hidden";

/** No input for this long: `idle`. */
export const IDLE_MS = 2 * 60_000;

let current: Sight = "present";
let windowSeen = true;
let refresh: (() => void) | null = null;
let lastInput = Date.now();

/** When the person last pressed, typed, touched, scrolled, moved the pointer or came to the page (`watchSight` follows it). */
export const lastInputAt = () => lastInput;
const listeners = new Set<(sight: Sight) => void>();

export const sight = (): Sight => current;

interface PictureWindow extends EventTarget {
  window: Window | null;
}
const pictureWindow = () =>
  typeof window === "undefined"
    ? undefined
    : (window as { documentPictureInPicture?: PictureWindow }).documentPictureInPicture;

/**
 * The page's tab is out of sight and so is all it draws. With its picture-in-picture window open (a popped-out call)
 * the browser still says the page is hidden, but goes on painting it: that window shows what this page draws.
 */
export const pageHidden = () => typeof document !== "undefined" && document.hidden && !pictureWindow()?.window;

/**
 * Nobody can see the page: what draws on a timer of its own skips its frames. The page's visibility too, for pages
 * that don't run `watchSight` (the desktop app's own windows).
 */
export const outOfSight = () => current === "hidden" || pageHidden();

/** Calls `cb` on each change; returns the unsubscribe. */
export function onSight(cb: (sight: Sight) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

/**
 * Whether the window can be seen while another has the focus, where the page's own visibility doesn't tell (the desktop
 * app on Windows). With the focus or the pointer it is in sight whatever this says.
 */
export function setWindowSeen(seen: boolean) {
  windowSeen = seen;
  refresh?.();
}

function setSight(next: Sight) {
  if (next === current) return;
  current = next;
  const root = typeof document === "undefined" ? null : document.documentElement;
  if (root) {
    if (next === "present") delete root.dataset.sight;
    else root.dataset.sight = next;
  }
  for (const cb of [...listeners]) cb(next);
}

/**
 * Follows the page's visibility, the window's focus, the pointer and the person's input, once at start. The pointer
 * over the window counts as someone looking (a window on a second screen, watched while typing in another). The first
 * input, or the window coming forward, is `present` again. Returns the stop.
 */
export function watchSight(idleMs = IDLE_MS): () => void {
  let pointerIn = false;
  let last = Date.now();
  let idle = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const update = () => {
    const elsewhere = !pointerIn && !document.hasFocus();
    if (pageHidden() || (elsewhere && !windowSeen)) setSight("hidden");
    else setSight(elsewhere ? "away" : idle ? "idle" : "present");
  };
  refresh = update;
  const check = () => {
    const left = idleMs - (Date.now() - last);
    if (left > 0) timer = setTimeout(check, left);
    else {
      timer = undefined;
      idle = true;
      update();
    }
  };
  // One timer for a burst of input: it re-arms from the last input when it fires.
  const active = () => {
    last = Date.now();
    lastInput = last;
    if (timer === undefined) timer = setTimeout(check, idleMs);
    if (!idle) return;
    idle = false;
    update();
  };
  // Switching to the page or its window is input of the person's that the page itself never hears.
  const forward = () => {
    if (!pageHidden()) active();
    update();
  };
  const over = () => {
    if (pointerIn) return;
    pointerIn = true;
    update();
  };
  // Leaving the window: the last `pointerout` has nothing it goes to.
  const out = (e: PointerEvent) => {
    if (e.relatedTarget !== null) return;
    pointerIn = false;
    update();
  };
  // The browser still names the window while it closes, and no longer a turn later.
  const popped = (e: Event) => {
    update();
    (e as Event & { window?: Window }).window?.addEventListener("pagehide", () => setTimeout(() => refresh?.()));
  };
  const inputs = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"];
  for (const name of inputs) window.addEventListener(name, active, { capture: true, passive: true });
  window.addEventListener("focus", forward);
  window.addEventListener("blur", update);
  document.addEventListener("visibilitychange", forward);
  pictureWindow()?.addEventListener("enter", popped);
  document.addEventListener("pointerover", over, { passive: true });
  document.addEventListener("pointerout", out, { passive: true });
  active();
  update();
  return () => {
    clearTimeout(timer);
    for (const name of inputs) window.removeEventListener(name, active, { capture: true });
    window.removeEventListener("focus", forward);
    window.removeEventListener("blur", update);
    document.removeEventListener("visibilitychange", forward);
    pictureWindow()?.removeEventListener("enter", popped);
    document.removeEventListener("pointerover", over);
    document.removeEventListener("pointerout", out);
    refresh = null;
    setSight("present");
  };
}
