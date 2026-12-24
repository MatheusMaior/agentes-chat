import { type ComponentProps, type ComponentType, createElement, lazy } from "react";

type Load = () => Promise<unknown>;
const loaders = new Set<Load>();

/**
 * A dialog whose code comes when it first renders (React's `lazy`) and, before that, in the background once the
 * workspace's first page is up (`preloadWorkspace`). Opening a dialog always starts its import immediately.
 * Once its code is here it renders directly: a `lazy` still suspends on its first render even with its code loaded,
 * and React holds suspended content back for a moment before showing it.
 */
// biome-ignore lint/suspicious/noExplicitAny: the same bound as React's own `lazy`, any component's props
export function lazyDialog<T extends ComponentType<any>>(load: () => Promise<T>) {
  const Dialog = preloadable(load);
  loaders.add(Dialog.load);
  return Dialog;
}

/** One import for intent and render. If it has finished, render synchronously without a Suspense fallback. */
// biome-ignore lint/suspicious/noExplicitAny: the same bound as React's own `lazy`, any component's props
export function preloadable<T extends ComponentType<any>>(load: () => Promise<T>) {
  let loaded: T | null = null;
  let loading: Promise<T> | null = null;
  const get = () => {
    loading ??= load().then(
      (component) => {
        loaded = component;
        return component;
      },
      (error: unknown) => {
        // A failed fetch (offline, a deploy in between) tries again on the next open.
        loading = null;
        throw error;
      },
    );
    return loading;
  };
  const Lazy = lazy(() => get().then((component) => ({ default: component })));
  function Preloaded(props: ComponentProps<T>) {
    "use no memo";
    const Shown = (loaded ?? Lazy) as ComponentType<ComponentProps<T>>;
    return createElement(Shown, props);
  }
  /** Its code, now: what must draw it in the very frame it opens (a view transition's last picture) waits for it. */
  Preloaded.load = get;
  return Preloaded;
}

/** Quiet time after the workspace mounts or the person last interacted with it. */
const PRELOAD_DELAY_MS = 4_000;
/** How many chunks to fetch per idle slice (avoids 48 concurrent fetches starving conversation switches). */
const PRELOAD_BATCH = 4;
const PRELOAD_GAP_MS = 350;

/** One queue for the workspace. A separate timer for chat could load its styles during a page switch. */
export function preloadWorkspace(conversations: readonly Load[]) {
  if (import.meta.env?.MODE === "test") return;
  return scheduleWorkspacePreloads(conversations, [...loaders]);
}

export function scheduleWorkspacePreloads(conversations: readonly Load[], dialogs: readonly Load[]) {
  const connection = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } })
    .connection;
  const pages = connection?.saveData || connection?.effectiveType?.endsWith("2g") ? [] : conversations;
  const queue = [...pages, ...dialogs];
  let cancelled = false;
  let timer = 0;
  let idleId: number | undefined;
  const w = window as Window & {
    requestIdleCallback?: (cb: () => void, o?: { timeout: number }) => number;
    cancelIdleCallback?: (id: number) => void;
  };
  let at = 0;

  // An import can attach a stylesheet and force WebKit to lay out the conversation on the next key.
  // Idle callbacks can fire between keystrokes. Check the quiet period when a batch actually starts.
  const activity = ["focusin", "input", "keydown", "pointerdown", "click", "scroll"];
  let quietAt = 0;
  const postpone = () => {
    quietAt = performance.now() + PRELOAD_DELAY_MS;
  };
  const stop = () => {
    if (cancelled) return;
    cancelled = true;
    window.clearTimeout(timer);
    if (idleId !== undefined) w.cancelIdleCallback?.(idleId);
    for (const type of activity) window.removeEventListener(type, postpone, true);
  };

  const nextSlice = () => {
    idleId = undefined;
    if (cancelled) return;
    const remaining = quietAt - performance.now();
    if (remaining > 0) {
      timer = window.setTimeout(scheduleIdle, Math.ceil(remaining));
      return;
    }
    // Offline every one of them would fail: they wait for the connection.
    if (navigator.onLine === false) {
      timer = window.setTimeout(scheduleIdle, PRELOAD_DELAY_MS);
      return;
    }
    const end = Math.min(at + PRELOAD_BATCH, queue.length);
    for (; at < end; at++) {
      if (at < pages.length && document.visibilityState === "hidden") continue;
      void queue[at]?.().catch(() => undefined);
    }
    if (at < queue.length) {
      timer = window.setTimeout(scheduleIdle, PRELOAD_GAP_MS);
    } else {
      stop();
    }
  };

  const scheduleIdle = () => {
    if (cancelled || at >= queue.length) return;
    if (typeof w.requestIdleCallback === "function") {
      idleId = w.requestIdleCallback(nextSlice, { timeout: PRELOAD_DELAY_MS });
    } else {
      nextSlice();
    }
  };

  if (queue.length) {
    for (const type of activity) window.addEventListener(type, postpone, { capture: true, passive: true });
    timer = window.setTimeout(scheduleIdle, PRELOAD_DELAY_MS);
  }
  return stop;
}
