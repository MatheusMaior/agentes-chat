import {
  type ArtifactRef,
  type CodeSession,
  type CodeSessionDevice,
  captureOf,
  useCodeSession,
} from "@agenteschat/client";
import { matchesNow } from "@agenteschat/ui";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { PhoneMediaRef, SessionPanel } from "@/components/browser/screen-panel";
import { useOrg } from "@/components/org-context";
import { STORAGE_KEYS, storage } from "@/lib/storage";
import type { GitOpened } from "./CodeGit";
import { endKeptTerminal } from "./TerminalPane";

export type { PhoneMediaRef, SessionPanel } from "@/components/browser/screen-panel";

/*
 * The Code page's layout (ADR 0215 §4; the phones' sections, §18): how each person arranges it, and each session's
 * tabs.
 *
 * The arrangement is per person and workspace (`STORAGE_KEYS.codeLayout`): the overview's sections (their order, which
 * are folded, how they share the height) and the widths of the session list and of the conversation. It is one store
 * for the page, read through `useSyncExternalStore`, and the other windows of this browser follow it.
 *
 * The tabs are per person and session (`STORAGE_KEYS.codeTabs`): the files, terminals and phone captures open beside
 * the conversation, the one on screen, each terminal's number and whether the session's Terminal was opened. They are
 * read when the session opens and never followed from another window: two windows on one session would take each
 * other's kept shells.
 *
 * What the page does by itself (the agent bringing a screen into view, a phone's narrow window folding everything) is
 * the page's alone: only the person's own hand writes.
 */

// ── Sections ────────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A section of a session's overview: its changes, its computer's screen, the commands its agent runs there, each
 * phone's screen, its files, its terminal.
 */
export type SectionKey = "changes" | "commands" | "files" | "terminal" | "screen:computer" | `screen:phone:${string}`;

/** What a section shows. */
export type SectionKind = "changes" | "computer" | "commands" | "phone" | "files" | "terminal";

const PHONE_PREFIX = "screen:phone:";

/** A phone's section. */
export const phoneSectionKey = (phoneId: string): SectionKey => `${PHONE_PREFIX}${phoneId}`;

/** The phone a section shows; null for any other section. */
export const sectionPhoneId = (key: SectionKey): string | null =>
  key.startsWith(PHONE_PREFIX) ? key.slice(PHONE_PREFIX.length) : null;

/** A section with a live screen: the computer's or a phone's. */
export const isScreenSection = (key: SectionKey) => key.startsWith("screen:");

export function sectionKind(key: SectionKey): SectionKind {
  if (key === "changes" || key === "commands" || key === "files" || key === "terminal") return key;
  return key === "screen:computer" ? "computer" : "phone";
}

/**
 * Each kind's default, the same for everyone until they change it: open or folded, its share of the height (the
 * flex-grow it gets while open) and the least its body takes (px). A phone opens for whoever added it and when the
 * agent turns to it; the Terminal opens in a session only once it was opened there. The least heights keep Changes'
 * branch, whole change and first file in sight, and let Changes, the computer and its commands, open together, fit a
 * window 800 high (a phone opened too scrolls the stack). The commands open, as the agent's work is followed live there.
 */
export const SECTION_DEFAULTS: Readonly<Record<SectionKind, { expanded: boolean; weight: number; min: number }>> = {
  changes: { expanded: true, weight: 1, min: 184 },
  computer: { expanded: true, weight: 1.5, min: 160 },
  commands: { expanded: true, weight: 0.8, min: 96 },
  phone: { expanded: false, weight: 1.2, min: 180 },
  files: { expanded: false, weight: 1, min: 140 },
  terminal: { expanded: false, weight: 0.8, min: 120 },
};

/** A section's header and the hairline over it (px): an open section is at least this plus its body's least. */
export const SECTION_HEAD = 37;

/** The sections every session has, in their default order. Its phones go after the last screen. */
const FIXED_SECTIONS: readonly SectionKey[] = ["changes", "screen:computer", "commands", "files", "terminal"];

/** The phones an arrangement keeps: another session's come back where they were, but not forever. */
const MAX_PHONES = 24;

/** The least part of a pair's height a drag leaves either of them, and the bounds of a stored share. */
const MIN_PART = 0.05;
const MIN_WEIGHT = 0.05;
const MAX_WEIGHT = 50;

/** The session list's width and the conversation's (px). */
export const LIST_WIDTH = { min: 220, max: 460, start: 296 } as const;
export const TALK_WIDTH = { min: 360, max: 1100, start: 620 } as const;

/** A phone's narrow window: every section starts folded there, for the page only (a live screen costs data). */
export const NARROW_WINDOW = "(max-width: 640px)";

/** Where the window has no room for the overview beside the conversation (code.css): it is a tab of the session's. */
export const STACKED = "(max-width: 960px)";

// ── The arrangement ─────────────────────────────────────────────────────────────────────────────────────────────────

/** A person's arrangement of the Code page in a workspace, as stored (`STORAGE_KEYS.codeLayout`). */
export interface Arrangement {
  v: 1;
  /** The sections they arranged, in their order: another session's phones keep their places among them. */
  order: SectionKey[];
  /** Folded (true) or open (false) by their own hand; any other section has its default. */
  collapsed: Partial<Record<SectionKey, boolean>>;
  /** The shares of the height they gave by dragging; any other section has its default. */
  weights: Partial<Record<SectionKey, number>>;
  /** The session list's width and the conversation's (px); null: the default. */
  list: number | null;
  talk: number | null;
}

export const DEFAULT_ARRANGEMENT: Arrangement = {
  v: 1,
  order: [],
  collapsed: {},
  weights: {},
  list: null,
  talk: null,
};

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

const isSectionKey = (k: unknown): k is SectionKey =>
  typeof k === "string" && ((FIXED_SECTIONS as readonly string[]).includes(k) || /^screen:phone:[\w-]{1,64}$/.test(k));

const pixels = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.round(v) : null);

/** An arrangement as stored: anything unexpected in a part gives that part's default. */
export function parseArrangement(raw: string | null): Arrangement {
  let v: unknown = null;
  try {
    v = raw ? JSON.parse(raw) : null;
  } catch {
    return DEFAULT_ARRANGEMENT;
  }
  if (!isRecord(v) || v.v !== 1) return DEFAULT_ARRANGEMENT;
  const collapsed: Arrangement["collapsed"] = {};
  if (isRecord(v.collapsed))
    for (const [k, folded] of Object.entries(v.collapsed))
      if (isSectionKey(k) && typeof folded === "boolean") collapsed[k] = folded;
  const weights: Arrangement["weights"] = {};
  if (isRecord(v.weights))
    for (const [k, w] of Object.entries(v.weights))
      if (isSectionKey(k) && typeof w === "number" && Number.isFinite(w))
        weights[k] = Math.min(MAX_WEIGHT, Math.max(MIN_WEIGHT, w));
  return {
    v: 1,
    order: Array.isArray(v.order) ? [...new Set(v.order.filter(isSectionKey))] : [],
    collapsed,
    weights,
    list: pixels(v.list),
    talk: pixels(v.talk),
  };
}

const LAYOUT_EVENT = "agentes:code-layout";

/**
 * Each arrangement in effect, by its storage key. Held in memory as well: a change still counts for as long as the page
 * is open where storage can't keep it, and each change is read once (`useSyncExternalStore` wants the same object).
 */
const arrangements = new Map<string, Arrangement>();

function arrangementAt(key: string): Arrangement {
  const kept = arrangements.get(key);
  if (kept) return kept;
  const read = parseArrangement(storage.get(key));
  arrangements.set(key, read);
  return read;
}

function writeArrangement(key: string, change: (was: Arrangement) => Arrangement) {
  const next = change(arrangementAt(key));
  arrangements.set(key, next);
  storage.set(key, JSON.stringify(next));
  window.dispatchEvent(new CustomEvent<string>(LAYOUT_EVENT, { detail: key }));
}

function onArrangement(key: string, changed: () => void) {
  const here = (e: Event) => {
    if ((e as CustomEvent<string>).detail === key) changed();
  };
  // Another window of this browser arranged the page, or its storage was cleared there.
  const elsewhere = (e: StorageEvent) => {
    if (e.key !== null && e.key !== key) return;
    arrangements.delete(key);
    changed();
  };
  window.addEventListener(LAYOUT_EVENT, here);
  window.addEventListener("storage", elsewhere);
  return () => {
    window.removeEventListener(LAYOUT_EVENT, here);
    window.removeEventListener("storage", elsewhere);
  };
}

/** This person's arrangement in this workspace: its storage key. */
function useLayoutKey() {
  const { org, me } = useOrg();
  return `${STORAGE_KEYS.codeLayout}.${me.user.id}.${org.id}`;
}

function useArrangement(key: string) {
  const subscribe = useCallback((changed: () => void) => onArrangement(key, changed), [key]);
  const read = useCallback(() => arrangementAt(key), [key]);
  return useSyncExternalStore(subscribe, read, read);
}

/** `map` with `k` set to `v`. */
function withEntry<T>(map: Partial<Record<SectionKey, T>>, k: SectionKey, v: T): Partial<Record<SectionKey, T>> {
  const next = { ...map };
  next[k] = v;
  return next;
}

/** The entries of `map` for the sections in `keep`. */
function only<T>(map: Partial<Record<SectionKey, T>>, keep: ReadonlySet<SectionKey>): Partial<Record<SectionKey, T>> {
  const out: Partial<Record<SectionKey, T>> = {};
  for (const k of keep) {
    const v = map[k];
    if (v !== undefined) out[k] = v;
  }
  return out;
}

/** `order` with the phone section `k` after its last screen, as a phone new to a session goes. */
function withPhone(order: readonly SectionKey[], k: SectionKey): SectionKey[] {
  if (order.includes(k)) return [...order];
  const at = order.findLastIndex(isScreenSection) + 1;
  return [...order.slice(0, at), k, ...order.slice(at)];
}

/**
 * The order the overview shows: the stored one, then what it lacks where it belongs. A section every session has goes
 * after the one before it in the default order; this session's phones, in the order they were added, after the last
 * screen.
 */
function shownOrder(stored: readonly SectionKey[], phones: readonly string[]): SectionKey[] {
  const here = new Set<SectionKey>([...FIXED_SECTIONS, ...phones.map(phoneSectionKey)]);
  let order = stored.filter((k) => here.has(k));
  let before: SectionKey | null = null;
  for (const k of FIXED_SECTIONS) {
    if (!order.includes(k)) order.splice(before ? order.indexOf(before) + 1 : 0, 0, k);
    before = k;
  }
  for (const id of phones) order = withPhone(order, phoneSectionKey(id));
  return order;
}

/**
 * The stored order once the page shows `shown` (its sections, `page`, in a new order or as they are). Each section on
 * the page gets a place in the stored order first, after the one before it there; then the page's places take its
 * order. Another session's phone keeps its place, so that session shows it where it was. Past 24 phones, other
 * sessions' go, the first stored first.
 */
function nextStoredOrder(stored: readonly SectionKey[], page: readonly SectionKey[], shown: readonly SectionKey[]) {
  const full = [...stored];
  let before: SectionKey | null = null;
  for (const k of page) {
    if (!full.includes(k)) full.splice(before ? full.indexOf(before) + 1 : 0, 0, k);
    before = k;
  }
  const onPage = new Set(page);
  const rest = [...shown];
  const order = full.map((k) => (onPage.has(k) ? (rest.shift() ?? k) : k));
  let extra = order.filter((k) => sectionPhoneId(k) !== null).length - MAX_PHONES;
  return order.filter((k) => {
    if (extra <= 0 || sectionPhoneId(k) === null || onPage.has(k)) return true;
    extra--;
    return false;
  });
}

/** One section of the overview, as the page shows it now. */
export interface Section {
  key: SectionKey;
  kind: SectionKind;
  /** A phone's entry in the session; null for any other section. */
  device: CodeSessionDevice | null;
  expanded: boolean;
  /** Its share of the height while open (flex-grow). */
  weight: number;
  /** The least its body takes while open (px). */
  min: number;
}

/** What the page decides by itself, never stored. */
export interface PageLayout {
  /** Everything starts folded (a phone's narrow window): what the person didn't open here stays folded. */
  foldAll?: boolean;
  /** The session's Terminal was opened in it: only then can it show open. */
  terminalOpen?: boolean;
  /** Heights being dragged, not stored yet. */
  weights?: Partial<Record<SectionKey, number>>;
}

/**
 * The overview's sections, pure: the stored order, then the session's phones after the last screen (`session.devices`,
 * in the order they were added); each open or folded as the page's own reveals say (`reveals`, a phone's waiting until
 * it is in the session), else as the person left it, else its default.
 */
export function resolveSections(
  arrangement: Arrangement,
  session: Pick<CodeSession, "devices"> | null | undefined,
  reveals: Partial<Record<SectionKey, boolean>> = {},
  page: PageLayout = {},
): Section[] {
  const devices = new Map<string, CodeSessionDevice>();
  for (const d of session?.devices ?? []) if (!devices.has(d.phoneId)) devices.set(d.phoneId, d);
  return shownOrder(arrangement.order, [...devices.keys()]).map((key) => {
    const kind = sectionKind(key);
    const fallback = SECTION_DEFAULTS[kind];
    const own = arrangement.collapsed[key];
    const open = reveals[key] ?? (page.foldAll ? false : own === undefined ? fallback.expanded : !own);
    const phoneId = sectionPhoneId(key);
    return {
      key,
      kind,
      device: phoneId ? (devices.get(phoneId) ?? null) : null,
      expanded: kind === "terminal" ? open && page.terminalOpen === true : open,
      weight: page.weights?.[key] ?? arrangement.weights[key] ?? fallback.weight,
      min: fallback.min,
    };
  });
}

/** A section the page brings into view, and how many times it asked (the same section asked again scrolls again). */
export interface Reveal {
  key: SectionKey;
  n: number;
}

interface PageState {
  sessionId: string | null;
  /** The page's own opens and folds (a reveal opens one), by section. */
  folds: Partial<Record<SectionKey, boolean>>;
  foldAll: boolean;
  reveal: Reveal | null;
}

const pageStart = (sessionId: string | null): PageState => ({
  sessionId,
  folds: {},
  foldAll: matchesNow(NARROW_WINDOW),
  reveal: null,
});

/** A width the person drags (the list's, the conversation's): kept in their arrangement, which other windows follow. */
function useStoredWidth(
  key: string,
  arrangement: Arrangement,
  field: "list" | "talk",
  range: { min: number; max: number; start: number },
) {
  const { min, max, start } = range;
  const [dragged, setDragged] = useState<number | null>(null);
  const size = Math.round(Math.min(max, Math.max(min, dragged ?? arrangement[field] ?? start)));
  const set = useCallback((px: number) => setDragged(px), []);
  const commit = useCallback(
    (px: number) => {
      setDragged(null);
      const v = Math.round(Math.min(max, Math.max(min, px)));
      writeArrangement(key, (was) => (field === "list" ? { ...was, list: v } : { ...was, talk: v }));
    },
    [key, field, min, max],
  );
  const reset = useCallback(() => {
    setDragged(null);
    writeArrangement(key, (was) => (field === "list" ? { ...was, list: null } : { ...was, talk: null }));
  }, [key, field]);
  return { size, set, commit, reset, min, max };
}

/** The session list's width on the Code page, kept with the person's arrangement in the workspace (ADR 0215). */
export function useCodeListWidth() {
  const key = useLayoutKey();
  return useStoredWidth(key, useArrangement(key), "list", LIST_WIDTH);
}

/**
 * A session's layout (ADR 0215 §4): the overview's sections as this person arranged them and this page shows them, the
 * conversation's width and the session's tabs. Give it the session (or its id, while it loads): its phones are its
 * sections (§18).
 *
 * - `toggle`, `setExpanded`, `move`, `moveBy`, `collapseAll`, `expandAll` and `reset` are the person's own: written.
 * - `resizePair` shares two open neighbours' height as a drag goes, written at its end (`commit`); `resetPair` puts
 *   both back.
 * - `reveal` opens a section and asks for it in view (`revealed`), for this page only: never written, forgotten when
 *   the session changes, and a phone not in the session yet opens once it is.
 */
export function useCodeLayout(session: CodeSession | string | null | undefined) {
  const { org } = useOrg();
  const key = useLayoutKey();
  const arrangement = useArrangement(key);
  const sessionId = typeof session === "string" ? session : (session?.id ?? null);
  // Given only its id, the session's phones come from its read, which the page shares.
  const read = useCodeSession(org.id, typeof session === "string" ? session : null);
  const current = typeof session === "string" ? read.data : session;
  const tabs = useSessionTabs(sessionId);
  const { setTerminalOpen, terminalOpen } = tabs;
  const [page, setPage] = useState(() => pageStart(sessionId));
  if (page.sessionId !== sessionId) setPage(pageStart(sessionId));
  const [dragged, setDragged] = useState<Partial<Record<SectionKey, number>>>({});
  const sections = useMemo(
    () => resolveSections(arrangement, current, page.folds, { foldAll: page.foldAll, terminalOpen, weights: dragged }),
    [arrangement, current, page.folds, page.foldAll, terminalOpen, dragged],
  );
  // What the page shows now, for the changes below (their functions stay the same from one render to the next).
  const latest = useRef(sections);
  latest.current = sections;

  /**
   * Writes the person's change with the stored order kept whole: `shown`, the page's sections in a new order; `adding`,
   * a phone being added to the session, not on the page yet.
   */
  const save = useCallback(
    (
      change: (was: Arrangement) => Partial<Pick<Arrangement, "collapsed" | "weights">>,
      shown?: readonly SectionKey[],
      adding?: SectionKey,
    ) => {
      const drawn = latest.current.map((s) => s.key);
      const onPage = adding && sectionPhoneId(adding) !== null ? withPhone(drawn, adding) : drawn;
      writeArrangement(key, (was) => {
        const next = { ...was, ...change(was), order: nextStoredOrder(was.order, onPage, shown ?? onPage) };
        const kept = new Set(next.order);
        return { ...next, collapsed: only(next.collapsed, kept), weights: only(next.weights, kept) };
      });
    },
    [key],
  );

  /** The person opens or folds a section: written, and the page's own open or fold of it gives way. */
  const setExpanded = useCallback(
    (k: SectionKey, expanded: boolean) => {
      save((was) => ({ collapsed: withEntry(was.collapsed, k, !expanded) }), undefined, k);
      setPage((p) => {
        if (p.folds[k] === undefined && !p.foldAll) return p;
        const folds = { ...p.folds };
        // Where everything started folded, what the person opens here stays open, the rest folded.
        if (p.foldAll) folds[k] = expanded;
        else delete folds[k];
        return { ...p, folds };
      });
      // Opening the Terminal opens its shell in this session; folding it leaves the shell running.
      if (k === "terminal" && expanded) setTerminalOpen(true);
    },
    [save, setTerminalOpen],
  );

  const toggle = useCallback(
    (k: SectionKey) => {
      const s = latest.current.find((x) => x.key === k);
      if (s) setExpanded(k, !s.expanded);
    },
    [setExpanded],
  );

  /** Puts `k` where `at` says among the others: written. Its new place (from 1) and the count, or null. */
  const place = useCallback(
    (k: SectionKey, at: (others: SectionKey[], was: number) => number) => {
      const drawn = latest.current.map((s) => s.key);
      const was = drawn.indexOf(k);
      if (was < 0) return null;
      const others = drawn.filter((x) => x !== k);
      const i = Math.max(0, Math.min(others.length, at(others, was)));
      const shown = [...others.slice(0, i), k, ...others.slice(i)];
      if (i !== was) save(() => ({}), shown);
      return { n: i + 1, total: shown.length };
    },
    [save],
  );

  /** Moves `k` to just before `before` (to the end, with null). */
  const move = useCallback(
    (k: SectionKey, before: SectionKey | null) =>
      place(k, (others) => {
        const i = before ? others.indexOf(before) : -1;
        return i < 0 ? others.length : i;
      }),
    [place],
  );

  /** Moves `k` one place up (-1) or down (1). */
  const moveBy = useCallback((k: SectionKey, by: number) => place(k, (_, was) => was + by), [place]);

  /**
   * Shares two open neighbours' height: `share` is the upper one's part of both, so their sum, and every other section,
   * stays as it is. Written with `commit` (a drag's end, a key); before it only shown.
   */
  const resizePair = useCallback(
    (upper: SectionKey, lower: SectionKey, share: number, commit = false) => {
      const a = latest.current.find((s) => s.key === upper);
      const b = latest.current.find((s) => s.key === lower);
      if (!a || !b || !Number.isFinite(share)) return;
      const sum = a.weight + b.weight;
      const part = Math.min(1 - MIN_PART, Math.max(MIN_PART, share));
      let next: Partial<Record<SectionKey, number>> = withEntry({}, upper, sum * part);
      next = withEntry(next, lower, sum - sum * part);
      if (commit) {
        setDragged({});
        save((was) => ({ weights: { ...was.weights, ...next } }));
      } else {
        setDragged((was) => ({ ...was, ...next }));
      }
    },
    [save],
  );

  /** Both back to their default shares (a double click on the line between them). */
  const resetPair = useCallback(
    (upper: SectionKey, lower: SectionKey) => {
      setDragged({});
      save((was) => {
        const weights = { ...was.weights };
        delete weights[upper];
        delete weights[lower];
        return { weights };
      });
    },
    [save],
  );

  /** Opens or folds every section: opening everything starts no shell, the Terminal opens only where it was opened. */
  const setAll = useCallback(
    (expanded: boolean) => {
      const keys = latest.current.filter((s) => !expanded || s.kind !== "terminal" || terminalOpen).map((s) => s.key);
      save((was) => {
        let collapsed = was.collapsed;
        for (const k of keys) collapsed = withEntry(collapsed, k, !expanded);
        return { collapsed };
      });
      setPage((p) => ({ ...p, folds: {}, foldAll: false }));
    },
    [save, terminalOpen],
  );
  const collapseAll = useCallback(() => setAll(false), [setAll]);
  const expandAll = useCallback(() => setAll(true), [setAll]);

  /** The default arrangement again (order, folds, heights); the list's and the conversation's widths stay. */
  const reset = useCallback(() => {
    setDragged({});
    setPage((p) => ({ ...p, folds: {}, foldAll: false }));
    writeArrangement(key, (was) => ({ ...DEFAULT_ARRANGEMENT, list: was.list, talk: was.talk }));
  }, [key]);

  /** Opens `k` and asks for it in view, for this page only (the agent turning to a screen, a key): never written. */
  const reveal = useCallback((k: SectionKey) => {
    setPage((p) => ({ ...p, folds: withEntry(p.folds, k, true), reveal: { key: k, n: (p.reveal?.n ?? 0) + 1 } }));
  }, []);

  const talk = useStoredWidth(key, arrangement, "talk", TALK_WIDTH);
  return {
    sections,
    arrangement,
    /** The section the page last asked to bring into view. */
    revealed: page.reveal,
    toggle,
    setExpanded,
    move,
    moveBy,
    resizePair,
    resetPair,
    collapseAll,
    expandAll,
    reset,
    reveal,
    talk,
    tabs,
  };
}

export type CodeLayout = ReturnType<typeof useCodeLayout>;

/**
 * The session's panel for its conversation (`ScreenPanelContext`): one object for the page's life, which reads this
 * render's layout through a ref, so a line that brings a screen into view once per run (an effect on the panel) never
 * does it again on a new render or a new session.
 */
export function useSessionPanel(layout: CodeLayout): SessionPanel {
  const ref = useRef(layout);
  ref.current = layout;
  const [panel] = useState<SessionPanel>(() => ({
    show: () => ref.current.reveal("screen:computer"),
    showPhone: (phoneId) => ref.current.reveal(phoneSectionKey(phoneId)),
    openMedia: (media) => ref.current.tabs.openMedia(media),
    front: () => {
      if (matchesNow(STACKED)) ref.current.tabs.show(OVERVIEW_TAB);
    },
  }));
  return panel;
}

// ── The session's tabs ──────────────────────────────────────────────────────────────────────────────────────────────

/** The main conversation's tab. No file is named so: a path never starts with a colon. */
export const TALK_TAB = ":talk";
/** The overview's, where the window has no room for it beside the conversation (`STACKED`). */
export const OVERVIEW_TAB = ":overview";

const TERMINAL_PREFIX = ":term:";
const CAPTURE_PREFIX = ":capture:";
/** A terminal's kept name, as `TerminalPane` takes it. */
const KEEP = /^[A-Za-z0-9_-]{8,64}$/;

/** A terminal's tab, by the name its shell is kept under on the computer (`:term:<keep>`). */
export const isTerminalTab = (key: string) => key.startsWith(TERMINAL_PREFIX);
export const terminalTabKeep = (key: string) => key.slice(TERMINAL_PREFIX.length);

/** The name the overview's own terminal (its Terminal section) is kept under on the computer (ADR 0215 §4). */
export const overviewTerminalKeep = (sessionId: string) => `drawer-${sessionId}`;

/** A phone's recording or screenshot's tab (ADR 0215 §18), by its file (`:capture:<artifactId>`). */
export const captureTabKey = (artifactId: string) => `${CAPTURE_PREFIX}${artifactId}`;
export const isCaptureTab = (key: string) => key.startsWith(CAPTURE_PREFIX);
export const captureTabId = (key: string) => key.slice(CAPTURE_PREFIX.length);

/** A diff's tab: one per change, commit, or the whole branch. Diffs are read again from the overview, never kept. */
export const diffTabKey = (o: GitOpened) =>
  o.kind === "change" ? `:diff:${o.change.path}` : o.kind === "commit" ? `:commit:${o.commit.sha}` : ":all";
const isDiffTab = (key: string) => key.startsWith(":diff:") || key.startsWith(":commit:") || key === ":all";

/**
 * The lowest number no terminal of the session has, from 1 (ADR 0215 §4): a new terminal's, kept while it lives, never
 * renumbered; a closed terminal's number is free again.
 */
export function nextTerminalNumber(names: Readonly<Record<string, string | number>>): number {
  const taken = new Set(Object.values(names).map(Number));
  let n = 1;
  while (taken.has(n)) n++;
  return n;
}

/** A session's tabs as kept on this browser (`STORAGE_KEYS.codeTabs`). */
interface KeptTabs {
  /** The tabs after the conversations': file paths, terminals and captures, in the order they opened. */
  open: string[];
  active: string;
  /** Each terminal's number, by the name its shell is kept under. */
  names: Record<string, string>;
  /** Each capture's file, by its id. */
  media: Record<string, PhoneMediaRef>;
  /** The session's Terminal (the overview's) was opened in it. */
  terminalOpen: boolean;
}

const NO_TABS: KeptTabs = { open: [], active: TALK_TAB, names: {}, media: {}, terminalOpen: false };

/** A capture's file as kept: its id and what its card and tab show, with every part its capture needs. */
function keptMedia(v: unknown): Record<string, PhoneMediaRef> {
  const media: Record<string, PhoneMediaRef> = {};
  if (!isRecord(v)) return media;
  for (const [id, raw] of Object.entries(v)) {
    if (!isRecord(raw) || raw.id !== id) continue;
    const ref = raw as unknown as ArtifactRef;
    const capture = captureOf(ref);
    if (!capture) continue;
    media[id] = {
      id,
      ...(typeof ref.version === "number" ? { version: ref.version } : {}),
      ...(typeof ref.title === "string" ? { title: ref.title } : {}),
      ...(typeof ref.name === "string" ? { name: ref.name } : {}),
      ...(typeof ref.contentType === "string" ? { contentType: ref.contentType } : {}),
      ...(typeof ref.size === "number" ? { size: ref.size } : {}),
      ...(typeof ref.width === "number" ? { width: ref.width } : {}),
      ...(typeof ref.height === "number" ? { height: ref.height } : {}),
      capture,
    };
  }
  return media;
}

/** A tab worth opening again: a file, a terminal with a name its pane takes, a capture with its file. */
const keptTab = (key: string, media: Readonly<Record<string, PhoneMediaRef>>) =>
  !key.startsWith(":")
    ? key.length > 0 && key.length <= 4096
    : isTerminalTab(key)
      ? KEEP.test(terminalTabKeep(key))
      : isCaptureTab(key) && media[captureTabId(key)] !== undefined;

/** A session's tabs as this browser kept them; anything unexpected is left out. */
export function parseTabs(raw: string | null): KeptTabs {
  let v: unknown = null;
  try {
    v = raw ? JSON.parse(raw) : null;
  } catch {
    return NO_TABS;
  }
  if (!isRecord(v) || v.v !== 1) return NO_TABS;
  const media = keptMedia(v.media);
  const open = Array.isArray(v.open)
    ? [...new Set(v.open.filter((k): k is string => typeof k === "string" && keptTab(k, media)))]
    : [];
  const names: Record<string, string> = {};
  if (isRecord(v.names))
    for (const [keep, n] of Object.entries(v.names)) {
      const number = typeof n === "number" || typeof n === "string" ? Number(n) : Number.NaN;
      const opened = open.includes(`${TERMINAL_PREFIX}${keep}`);
      if (opened && Number.isInteger(number) && number > 0) names[keep] = String(number);
    }
  // A terminal first seen here takes the lowest free number.
  for (const k of open)
    if (isTerminalTab(k) && names[terminalTabKeep(k)] === undefined)
      names[terminalTabKeep(k)] = String(nextTerminalNumber(names));
  const shown = new Set(open.filter(isCaptureTab).map(captureTabId));
  const kept: Record<string, PhoneMediaRef> = {};
  for (const [id, ref] of Object.entries(media)) if (shown.has(id)) kept[id] = ref;
  // On screen again: a kept tab, a conversation (the tab row checks it is still the session's), else the main one.
  const active =
    typeof v.active === "string" &&
    (open.includes(v.active) ||
      (v.active.startsWith(":") && !isDiffTab(v.active) && !isTerminalTab(v.active) && !isCaptureTab(v.active)))
      ? v.active
      : TALK_TAB;
  return { open, active, names, media: kept, terminalOpen: v.terminalOpen === true };
}

const tabsKeyOf = (userId: string, sessionId: string | null) =>
  sessionId ? `${STORAGE_KEYS.codeTabs}.${userId}.${sessionId}` : null;

/**
 * A session's tabs (ADR 0215): which are open beside the conversation and which is on screen, read when the session
 * opens and written on each change (diffs aside). A terminal's tab closing ends its shell; one with a file unsaved asks
 * first (`asking`), unless `sure`. `forget` drops what this browser kept of the session (it was closed).
 */
export function useSessionTabs(session: CodeSession | string | null | undefined) {
  const { me } = useOrg();
  const sessionId = typeof session === "string" ? session : (session?.id ?? null);
  const storeKey = tabsKeyOf(me.user.id, sessionId);
  const [state, setState] = useState(() => ({ storeKey, ...parseTabs(storeKey ? storage.get(storeKey) : null) }));
  const [asking, setAsking] = useState<string | null>(null);
  const [dirty, setDirtySet] = useState<Set<string>>(() => new Set());
  const [diffs, setDiffs] = useState<Map<string, GitOpened>>(() => new Map());
  // A session closed here: nothing more is written for it.
  const forgotten = useRef<string | null>(null);
  // Another session on the same screen: its own tabs.
  if (state.storeKey !== storeKey) {
    setState({ storeKey, ...parseTabs(storeKey ? storage.get(storeKey) : null) });
    setAsking(null);
    setDirtySet(new Set());
    setDiffs(new Map());
  }
  useEffect(() => {
    if (!state.storeKey || forgotten.current === state.storeKey) return;
    storage.set(
      state.storeKey,
      JSON.stringify({
        v: 1,
        open: state.open.filter((k) => !isDiffTab(k)),
        active: isDiffTab(state.active) ? TALK_TAB : state.active,
        names: state.names,
        media: state.media,
        terminalOpen: state.terminalOpen,
      }),
    );
  }, [state]);

  const show = useCallback((key: string) => setState((s) => ({ ...s, active: key })), []);
  const openFile = useCallback(
    (path: string) =>
      setState((s) => ({ ...s, open: s.open.includes(path) ? s.open : [...s.open, path], active: path })),
    [],
  );
  const openDiff = useCallback((opened: GitOpened) => {
    const key = diffTabKey(opened);
    // The row as it is now: a change's letter and a commit's words are the tab's.
    setDiffs((was) => new Map(was).set(key, opened));
    setState((s) => ({ ...s, open: s.open.includes(key) ? s.open : [...s.open, key], active: key }));
  }, []);
  /** A new terminal's tab, on screen, numbered the lowest free: its key. */
  const openTerminal = useCallback(() => {
    const keep = crypto.randomUUID();
    const key = `${TERMINAL_PREFIX}${keep}`;
    setState((s) => ({
      ...s,
      open: [...s.open, key],
      active: key,
      names: { ...s.names, [keep]: String(nextTerminalNumber(s.names)) },
    }));
    return key;
  }, []);
  /** A phone's recording or screenshot in its tab (`:capture:<artifactId>`), on screen. */
  const openMedia = useCallback((ref: PhoneMediaRef) => {
    const key = captureTabKey(ref.id);
    setState((s) => ({
      ...s,
      open: s.open.includes(key) ? s.open : [...s.open, key],
      active: key,
      media: { ...s.media, [ref.id]: ref },
    }));
  }, []);
  const setDirty = useCallback(
    (key: string, now: boolean) =>
      setDirtySet((was) => {
        if (was.has(key) === now) return was;
        const next = new Set(was);
        if (now) next.add(key);
        else next.delete(key);
        return next;
      }),
    [],
  );
  const close = useCallback(
    (key: string, sure = false) => {
      if (!sure && dirty.has(key)) {
        setState((s) => ({ ...s, active: key }));
        setAsking(key);
        return;
      }
      setAsking(null);
      setDirty(key, false);
      // Its shell ends with its tab.
      if (isTerminalTab(key)) endKeptTerminal(terminalTabKeep(key));
      if (isDiffTab(key))
        setDiffs((was) => {
          const next = new Map(was);
          next.delete(key);
          return next;
        });
      setState((s) => {
        const at = s.open.indexOf(key);
        const open = s.open.filter((k) => k !== key);
        // The tab on screen closed: the one that takes its place, else the one before it.
        const active = s.active !== key ? s.active : (open[at] ?? open[at - 1] ?? TALK_TAB);
        const names = { ...s.names };
        if (isTerminalTab(key)) delete names[terminalTabKeep(key)];
        const media = { ...s.media };
        if (isCaptureTab(key)) delete media[captureTabId(key)];
        return { ...s, open, active, names, media };
      });
    },
    [dirty, setDirty],
  );
  const stay = useCallback(() => setAsking(null), []);
  const setTerminalOpen = useCallback(
    (open: boolean) => setState((s) => (s.terminalOpen === open ? s : { ...s, terminalOpen: open })),
    [],
  );
  const forget = useCallback(() => {
    if (!storeKey) return;
    forgotten.current = storeKey;
    storage.remove(storeKey);
  }, [storeKey]);
  return {
    open: state.open,
    active: state.active,
    asking,
    dirty,
    diffs,
    names: state.names,
    media: state.media,
    terminalOpen: state.terminalOpen,
    show,
    openFile,
    openDiff,
    openTerminal,
    openMedia,
    close,
    setDirty,
    stay,
    setTerminalOpen,
    forget,
  };
}

export type CodeSessionTabs = ReturnType<typeof useSessionTabs>;
