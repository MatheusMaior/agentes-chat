import { useSyncExternalStore } from "react";

/**
 * Waits before asking again for a site's icon that didn't load. The server answers 404 while it is still fetching an
 * icon it never had (a login just saved for a new site), so a second and third ask show it without a reload. Past these,
 * the site keeps its letter or globe until the app reloads.
 */
export const SITE_ICON_RETRY_MS = [2_000, 6_000];

/** Per registrable domain: loads that failed, and whether its icon must not be asked for now. */
const misses = new Map<string, { count: number; waiting: boolean }>();
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** A load of `domain`'s icon failed. Every tile of one site fails on the same ask, so a miss counts once per wait. */
function siteIconMissed(domain: string): void {
  const before = misses.get(domain);
  if (before?.waiting) return;
  const miss = { count: (before?.count ?? 0) + 1, waiting: true };
  misses.set(domain, miss);
  const wait = SITE_ICON_RETRY_MS[miss.count - 1];
  if (wait !== undefined) {
    setTimeout(() => {
      miss.waiting = false;
      tell();
    }, wait);
  }
  tell();
}

/**
 * For a site icon tile: `waiting` while the icon must not be asked (show the letter or globe, never a broken picture),
 * drawn again when the next ask is due; `missed` for the picture's error event. Read as a store: the React Compiler
 * keeps what a plain read of `misses` gave for as long as the domain is the same, and the tile stayed empty.
 */
export function useSiteIconRetry(domain: string | null) {
  const read = () => (domain ? (misses.get(domain)?.waiting ?? false) : false);
  const waiting = useSyncExternalStore(subscribe, read, read);
  return {
    waiting,
    missed: () => {
      if (domain) siteIconMissed(domain);
    },
  };
}
