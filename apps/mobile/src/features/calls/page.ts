import { useSyncExternalStore } from "react";

/**
 * The call page on the phone, of which there is one at most: whatever asks for a call while it is up (a link, a
 * notification, the bar, a ring) shows that call in it. Kept outside React, and light: the router reads it at each move.
 */

export type CallPageParams = { callId: string; answer?: string };

/** A page asked for that isn't there after this long never came: the next one asked for opens. */
const COMES_MS = 2_000;

/** `leaves`: on its way out, still drawn. It takes no call any more. */
let page: { show: (params: CallPageParams) => void; leaves: boolean } | null = null;
/**
 * Asked for, and not drawn yet: it opens on the last call asked for. `at` is null from before the app had screens to
 * open it on, however long these take (`callPageStarts`).
 */
let coming: { params: CallPageParams; at: number | null } | null = null;
/** It is wholly over the pages: not on its way up or down. */
let covers = false;
const listeners = new Set<() => void>();
const isHere = () => page !== null && !page.leaves;
const set = (now: typeof page, next: typeof coming) => {
  page = now;
  coming = next;
  covers &&= isHere();
  for (const l of listeners) l();
};
const comes = () => (coming && (coming.at === null || Date.now() - coming.at < COMES_MS) ? coming : null);
/** From now on it has `COMES_MS` to come. Never came: whoever waits for it hears so. */
const awaits = (params: CallPageParams) => {
  set(page, { params, at: Date.now() });
  setTimeout(() => set(page, comes()), COMES_MS);
};

/**
 * The call page is up, and shows another call when told, until it `leaves` and is `gone`. Each says so of itself alone:
 * the system tells of a page's leaving late, when the next one may be up.
 */
export function holdCallPage(show: (params: CallPageParams) => void): { leaves: () => void; gone: () => void } {
  const mine = { show, leaves: false };
  const asked = comes();
  set(mine, null);
  if (asked) show(asked.params);
  return {
    leaves: () => {
      if (page === mine && !mine.leaves) callPageCloses();
    },
    gone: () => {
      if (page === mine) set(null, coming);
    },
  };
}

/** The page is on its way out: the next call asked for opens one of its own. */
export function callPageCloses() {
  if (page) page.leaves = true;
  set(page, null);
}

/** A call page on its way out is still the screen in front: the router would show the next call in it. */
export const callPageLeaves = () => page?.leaves === true;

/** The page has come up whole. */
export function callPageCovers() {
  covers = isHere();
  for (const l of listeners) l();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const isUp = () => isHere() || comes() !== null;
export const useCallPageUp = () => useSyncExternalStore(subscribe, isUp);
const isOver = () => covers;
export const useCallPageCovers = () => useSyncExternalStore(subscribe, isOver);

/** The call `href` names, the app's own address or the link the system opens it with; null for any other. */
export function callAsked(href: unknown): CallPageParams | null {
  const link = typeof href === "string" ? href : "";
  const id = /^(?:\/|[\w.-]+:\/\/\/?)call\/([^/?#]+)/.exec(link)?.[1];
  if (!id) return null;
  return { callId: decodeURIComponent(id), ...(/[?&]answer=1(?:&|$)/.test(link) ? { answer: "1" } : {}) };
}

export const callHref = ({ callId, answer }: CallPageParams) =>
  `/call/${encodeURIComponent(callId)}${answer ? "?answer=1" : ""}`;

/**
 * Whether `href` is a call's, shown in the page that is up or on its way: the app's own, or the link the system opens it
 * with. Not taken, it opens the page. `starting`: the app is signed in and has no screens yet, where a screen opened
 * would bring a second app over the first. The link it starts with is drawn with them, any other call waits for them.
 */
export function callPageTakes(href: unknown, starting = false): boolean {
  const params = callAsked(href);
  // Something else was asked for since: a page still on its way may never come.
  if (!params) {
    if (coming?.at !== null) coming = null;
    return false;
  }
  if (page && !page.leaves) {
    page.show(params);
    return true;
  }
  const before = comes();
  if (starting || before?.at === null) set(page, { params, at: null });
  else awaits(params);
  return starting || before !== null;
}

/**
 * The app's screens are up, one of them a call's (`here`) or none: the call asked for before them that they don't bring,
 * to open now.
 */
export function callPageStarts(here: boolean): string | null {
  const asked = coming;
  if (asked?.at !== null) return null;
  if (here) {
    awaits(asked.params);
    return null;
  }
  set(page, null);
  return callHref(asked.params);
}
