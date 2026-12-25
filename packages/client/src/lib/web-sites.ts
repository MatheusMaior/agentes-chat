import type { TFunction } from "i18next";
import type { LiveRun } from "../realtime/streams";
import { toolActivity } from "./activity";
import { siteName } from "./sites";

/** The sites the working row names; the others are counted ("mais 8"), so a long search never fills the screen. */
export const SITES_SHOWN = 12;

export interface WebSite {
  host: string;
  /** As people say it: "lonelyplanet.com". */
  name: string;
  state: "open" | "done" | "failed";
}

const RANK = { failed: 0, open: 1, done: 2 } as const;

/**
 * The sites an agent looked at so far, for the row that says it works (web and phone alike): each once, in the order it
 * first opened them, keeping its place whatever happens to it, since a name that left would move the ones after it. A
 * site is one that didn't open only while none of its pages did.
 */
export function webSites(run: Pick<LiveRun, "web"> | undefined): { sites: WebSite[]; more: number } {
  const all = new Map<string, WebSite>();
  for (const { site, state } of run?.web ?? []) {
    const name = siteName(site);
    const known = all.get(name);
    if (!known) all.set(name, { host: site, name, state });
    else if (RANK[state] > RANK[known.state]) known.state = state;
  }
  const sites = [...all.values()];
  return { sites: sites.slice(0, SITES_SHOWN), more: Math.max(0, sites.length - SITES_SHOWN) };
}

/**
 * "lendo 6 sites…" while it reads: every site of the calls still going, those that ended included, so the number holds
 * until the call does. A call that hasn't told its sites yet counts by its line's ("lonelyplanet.com +5"), so the words
 * don't turn once it does. Null when it reads none.
 */
export function readingSites(t: TFunction, run: Pick<LiveRun, "web" | "work">): string | null {
  const web = run.web ?? [];
  const going = new Set(web.filter((l) => l.state === "open").map((l) => l.callId));
  let untold = 0;
  for (const w of run.work ?? []) {
    if (w.kind !== "call" || !w.running || toolActivity(w.tool, w.connector).kind !== "readingWeb") continue;
    if (web.some((l) => l.callId === w.id)) going.add(w.id);
    else untold += 1 + Number(/ \+(\d+)$/.exec(w.detail ?? "")?.[1] ?? 0);
  }
  const count = new Set(web.filter((l) => going.has(l.callId)).map((l) => siteName(l.site))).size + untold;
  return count > 0 ? `${t("chat.webSites.reading", { count })}…` : null;
}
