/**
 * A tab opened before a deploy keeps running the old app: it reads events the new server sends
 * with old code (another agent's answer shown as the agent's raw words), and crashes already fixed
 * keep coming from it. The page's own bundle (`/assets/index-<hash>.js`) is compared with the one
 * the server's index.html names now; once they differ the app is stale: it says so, and loads the new one at a safe
 * moment, each tab at its own (`reloadWhenSafe`), or at the next page change when the version is urgent.
 */
import { writesInFlight } from "@agenteschat/client";
import { lastInputAt, onScreenKeyboard, onSight, recordingVoice, type Sight, sight } from "@agenteschat/ui";
import { boxes } from "./composer-files";
import { STORAGE_KEYS, sessionStore } from "./storage";

/** How often an open tab asks, besides on focus and after the realtime socket reconnects (a deploy). */
export const VERSION_CHECK_MS = 5 * 60_000;

/** The app's module script in a page's HTML, or null (a dev server, an unexpected page). */
export function entryOf(html: string): string | null {
  for (const tag of html.match(/<script\b[^>]*>/g) ?? []) {
    if (!/type="module"/.test(tag)) continue;
    const src = /\bsrc="([^"]+)"/.exec(tag)?.[1];
    if (src?.includes("/assets/")) return src;
  }
  return null;
}

/** A `<meta name="…" content="…">`'s content in a page's HTML, or null. */
export function metaOf(html: string, name: string): string | null {
  for (const tag of html.match(/<meta\b[^>]*>/g) ?? []) {
    if (tag.includes(`name="${name}"`)) return /\bcontent="([^"]*)"/.exec(tag)?.[1] ?? null;
  }
  return null;
}

/** This many new versions seen since the tab opened: it moves at the first short pause, not only when left alone. */
export const URGENT_BEHIND = 3;

export interface VersionWatch {
  /** Asks the server which version it serves; whether it answered with the app's page. */
  check(): Promise<boolean>;
  readonly stale: boolean;
  /** New versions seen since this page loaded (each deploy restarts the socket, which asks). */
  readonly behind: number;
  /** Too many versions behind, or older than the oldest build the server's index.html still calls good. */
  readonly urgent: boolean;
}

export function createVersionWatch(options: {
  /** The bundle this page runs (null: unknown, never stale). */
  loaded: string | null;
  /** When this page's bundle was built (`agentes-build` in its index.html; null: unknown, never known bad). */
  built?: string | null;
  fetchHtml: () => Promise<string>;
  /** Once, when a new version is first seen. */
  onStale: () => void;
}): VersionWatch {
  let stale = false;
  let behind = 0;
  let bad = false;
  let seen: string | null = null;
  let inFlight: Promise<boolean> | null = null;
  const built = Date.parse(options.built ?? "");
  return {
    get stale() {
      return stale;
    },
    get behind() {
      return behind;
    },
    get urgent() {
      return bad || behind >= URGENT_BEHIND;
    },
    check() {
      if (!options.loaded) return Promise.resolve(false);
      inFlight ??= options
        .fetchHtml()
        .then((html) => {
          const current = entryOf(html);
          // Another page in the app's place (a network's sign-in, a proxy's own notice).
          if (!current) return false;
          if (current === options.loaded) return true;
          if (current !== seen) {
            seen = current;
            behind++;
          }
          // A build with a fix every open tab must get names the oldest one still good (`agentes-oldest-good`).
          if (Date.parse(metaOf(html, "agentes-oldest-good") ?? "") > built) bad = true;
          if (stale) return true;
          stale = true;
          options.onStale();
          return true;
        })
        // Offline or a deploy in progress: the next check asks again.
        .catch(() => false)
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },
  };
}

/** This page's bundle, as index.html named it. */
export function loadedEntry(doc: Document = document): string | null {
  return doc.querySelector<HTMLScriptElement>('script[type="module"][src]')?.getAttribute("src") ?? null;
}

/** When this page's bundle was built, as its index.html says. */
export function loadedBuild(doc: Document = document): string | null {
  return doc.querySelector<HTMLMetaElement>('meta[name="agentes-build"]')?.content ?? null;
}

/** A build's number from its time (`agentes-build`): "2026-11-28T22:21:09Z" is 20261128.2221, in UTC. */
export const buildNumber = (iso: string) => iso.slice(0, 16).replace(/[-:]/g, "").replace("T", ".");

/** An answer that never comes (the connection died with the computer asleep) would keep every later check waiting. */
const INDEX_WAIT_MS = 30_000;

/** The server's index.html now (revalidated: never the browser's cached copy). */
export async function fetchIndexHtml(): Promise<string> {
  const res = await fetch("/index.html", {
    cache: "no-store",
    credentials: "same-origin",
    signal: AbortSignal.timeout(INDEX_WAIT_MS),
  });
  if (!res.ok) throw new Error(`index.html: ${res.status}`);
  return res.text();
}

let current: VersionWatch | null = null;

/** The app's watch (main.tsx); `checkAppVersion` asks it from anywhere (the realtime reconnect). */
export function startVersionWatch(watch: VersionWatch) {
  current = watch;
  return watch;
}

export const checkAppVersion = () => current?.check() ?? Promise.resolve(false);

/** A page's file missing again within this long is a crash, not a deploy. */
const VERSION_RELOAD_MS = 60_000;
let reloading = false;
let stayed: ReturnType<typeof setTimeout> | undefined;
const reloadWatchers = new Set<() => void>();
const setReloading = (now: boolean) => {
  reloading = now;
  for (const watcher of reloadWatchers) watcher();
};

/** True once the app is reloading into a new version: nothing is reported, and the error screen is the boot sky. */
export const reloadingForNewVersion = () => reloading;

/** Calls `watcher` when `reloadingForNewVersion()` changes (`useSyncExternalStore`); returns the unsubscribe. */
export function onVersionReload(watcher: () => void) {
  reloadWatchers.add(watcher);
  return () => void reloadWatchers.delete(watcher);
}

/**
 * A page's code or styles from before a deploy are gone from the server (`reloadForMissingFile`): the app reloads
 * into the new version, at most once a minute. True when it reloads.
 */
export function reloadForNewVersion(now = Date.now()): boolean {
  if (now - Number(sessionStore.get(STORAGE_KEYS.versionReload)) < VERSION_RELOAD_MS) return false;
  sessionStore.set(STORAGE_KEYS.versionReload, String(now));
  // Storage that keeps nothing would reload forever.
  if (sessionStore.get(STORAGE_KEYS.versionReload) !== String(now)) return false;
  setReloading(true);
  window.location.reload();
  // Still here a moment later: the reload didn't happen (the person stayed when a page asked before leaving).
  stayed = setTimeout(resetVersionReload, 3000);
  return true;
}

/**
 * A crash in a tab a deploy left behind is most likely its old code meeting the new server's data (a sidebar tool it
 * has no page for): it reloads into the new version, at most once a minute, instead of staying on the error screen.
 * True when it reloads.
 */
export async function reloadIfStale(): Promise<boolean> {
  await checkAppVersion();
  return current?.stale === true && reloadForNewVersion();
}

/** Not reloading: the page stayed, or a test starts. */
export function resetVersionReload() {
  clearTimeout(stayed);
  setReloading(false);
}

/**
 * Loads the newest version past every copy the browser keeps: this address is fetched again from the server first,
 * which replaces the cached page the reload then opens. The service worker (sw.js) has no fetch handler: nothing of
 * it stands between the page and the server.
 */
export async function reloadFresh() {
  try {
    await fetch(window.location.href, { cache: "reload", credentials: "same-origin" });
  } catch {
    // Offline: the reload says so itself.
  }
  window.location.reload();
}

let holds = 0;

/**
 * A file of the app didn't come (`vite:preloadError`): a deploy took it away, so the app reloads into the new version
 * (`reloadForNewVersion`). Never offline, where it is the connection that is gone and a reload would leave the
 * browser's own error page; nor over a hold or a write on its way, which a file fetched ahead must not cut (an
 * upload). True when it reloads.
 */
export function reloadForMissingFile(now = Date.now()): boolean {
  if (navigator.onLine === false || holds > 0 || writesInFlight() > 0) return false;
  return reloadForNewVersion(now);
}

/** Something a reload would cut (control of a computer, an import's copy) holds the tab on its version. Returns the release. */
export function holdReload(): () => void {
  holds++;
  let held = true;
  return () => {
    if (held) holds--;
    held = false;
  };
}

const TEXT_FIELD =
  'textarea, input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], input[type="number"], input[type="password"], [contenteditable]:not([contenteditable="false"])';
/** What opens over the page; one left open (a flow halfway, a dialog read) holds the tab. */
const OPEN_DIALOG = '[role="dialog"], [role="alertdialog"], dialog[open]';
const typed = new Set<Element>();

/** Follows the fields the person types in (main.tsx), for `reloadWouldCut`. Returns the stop. */
export function watchTyping(doc: Document = document) {
  const typing = (e: Event) => {
    if (e.target instanceof Element && e.target.matches(TEXT_FIELD)) typed.add(e.target);
  };
  doc.addEventListener("input", typing, true);
  return () => {
    doc.removeEventListener("input", typing, true);
    typed.clear();
  };
}

const textOf = (field: Element) =>
  field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement ? field.value : (field.textContent ?? "");

/**
 * A reload now would lose something: text the person typed and hasn't sent or cleared (a composer, a dialog's
 * field), files of any conversation's box that its draft doesn't have, an open dialog, a write on its way (a message, an
 * upload), a voice note being recorded, or a hold.
 */
export function reloadWouldCut(doc: Document = document): boolean {
  if (holds > 0 || writesInFlight() > 0 || recordingVoice() || boxes.any((f) => !f.kept)) return true;
  for (const layer of doc.querySelectorAll(OPEN_DIALOG)) if (layer.checkVisibility?.() !== false) return true;
  for (const field of typed) {
    if (!field.isConnected) typed.delete(field);
    else if (textOf(field).trim()) return true;
  }
  return false;
}

/** The short pause an urgent move waits for: no key, click, touch, scroll or pointer move for this long. */
export const URGENT_PAUSE_MS = 15_000;

/**
 * A stale tab moves when nothing would be lost, and nobody is using it: out of sight, or on a computer, no input for a
 * while (`sight`'s idle) or another window in front. A phone or tablet held still is someone reading, so a touch screen
 * waits until the page is out of sight. An urgent one (`VersionWatch.urgent`) moves at the first short pause anywhere.
 */
export function safeToReload(state: {
  sight: Sight;
  pausedMs: number;
  urgent: boolean;
  cuts: boolean;
  touch: boolean;
}): boolean {
  if (state.cuts) return false;
  if (state.sight === "hidden") return true;
  if (state.urgent) return state.sight !== "present" || state.pausedMs >= URGENT_PAUSE_MS;
  return !state.touch && state.sight !== "present";
}

/** A page change in a stale tab loads it as a whole new page (the boot sky): only for an urgent version. */
export const reloadOnNavigation = (watch: Pick<VersionWatch, "stale" | "urgent">) => watch.stale && watch.urgent;

/** How often a stale tab looks for its safe moment, besides each change of who is looking. */
const SAFE_CHECK_MS = 5_000;

/**
 * A tab moves by itself at a random moment within this long of learning of a new version. A release tells every open
 * tab within a minute, and all of them moving then load the whole app from the server together. Minutes
 * flatten that; no longer, so a tab left alone is new when its person comes back, and before the next release.
 */
export const MOVE_SPREAD_MS = 10 * 60_000;
/** The same for an urgent version, from when it became urgent: sooner, and still not every tab at once. */
export const URGENT_MOVE_SPREAD_MS = 3 * 60_000;
/** No look for this long: the computer slept (a browser runs the timers of a tab out of sight once a minute). */
const SLEPT_MS = 2 * 60_000;

/**
 * Once stale, the tab moves to the new version by itself at a safe moment (`safeToReload`) after a wait of its own
 * (`MOVE_SPREAD_MS`), on the address it is on (the router keeps each page's scroll); until then the notice stays its
 * way. Returns the stop.
 */
export function reloadWhenSafe(watch: VersionWatch, now = () => Date.now(), random = Math.random) {
  let urgent = watch.urgent;
  let looked = now();
  const moment = () => now() + random() * (urgent ? URGENT_MOVE_SPREAD_MS : MOVE_SPREAD_MS);
  let due = moment();
  let redrawn = false;
  const safe = () =>
    watch.stale &&
    safeToReload({
      sight: sight(),
      pausedMs: now() - lastInputAt(),
      urgent: watch.urgent,
      cuts: reloadWouldCut(),
      touch: onScreenKeyboard(),
    });
  const attempt = () => {
    const at = now();
    const slept = at - looked > SLEPT_MS;
    const waiting = due > looked;
    looked = at;
    if (watch.urgent && !urgent) {
      // Every tab in use may move from now on, and their waits are long over: a new one, unless this tab's ends sooner.
      urgent = true;
      due = waiting && !slept ? Math.min(due, moment()) : moment();
    } else if (slept && due <= at && !redrawn) {
      // The waits of all this computer's tabs ended in its sleep. Once: a browser also lets a hidden tab run only every
      // few minutes, or for seconds at a time, where a new wait after each gap would never end.
      redrawn = true;
      due = moment();
    }
    if (at < due || !safe()) return;
    // Minutes after it learned of the version the server may be restarting again, or the connection gone: a reload
    // then leaves the browser's own error page, which never comes back by itself.
    void watch.check().then((answered) => {
      if (answered && safe()) reloadForNewVersion(now());
    });
  };
  const timer = setInterval(attempt, SAFE_CHECK_MS);
  const off = onSight(attempt);
  attempt();
  return () => {
    clearInterval(timer);
    off();
  };
}
