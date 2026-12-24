import { sampleVital } from "@agenteschat/client/lib/vitals";

/**
 * "Click → first paint of messages" per conversation: `markOpen` on the sidebar click, `reportPainted` when the
 * messages are on screen. Each open goes to the app's speed report (`chatOpenMs`, and `chatOpenFetchMs` when nothing
 * kept could draw first); in a dev build it is also logged. Silent in tests.
 */
const opened = new Map<string, number>();
/** Opens kept waiting for their paint: one clicked and never painted (an error page) is dropped past it. */
const OPENS_KEPT = 20;

const enabled = () => import.meta.env?.MODE !== "test";

export function markOpen(key: string) {
  if (!enabled() || typeof performance === "undefined") return;
  if (opened.size >= OPENS_KEPT) opened.clear();
  opened.set(key, performance.now());
}

/** Once per open: the time, or null. A dev build logs `[perf] #eng: click → messages 84 ms (cache)`. */
export function reportPainted(key: string, label: string, fromCache: boolean): number | null {
  const at = opened.get(key);
  if (at === undefined || typeof performance === "undefined") return null;
  opened.delete(key);
  const ms = Math.round(performance.now() - at);
  sampleVital("chatOpenMs", ms);
  if (!fromCache) sampleVital("chatOpenFetchMs", ms);
  if (import.meta.env?.DEV) console.debug(`[perf] ${label}: click → messages ${ms} ms${fromCache ? " (cache)" : ""}`);
  return ms;
}
