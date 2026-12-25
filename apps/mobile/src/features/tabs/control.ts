import { createContext, useContext, useSyncExternalStore } from "react";
import type { BarTab } from "./bar";

/**
 * What the bar at the tabs' foot holds (`BottomBar`): the place in front, whether its search is open and with what
 * words, whether the places are aside, and the "+" of the root in front. The roots say it from their own screens and
 * the bar draws it, so neither is drawn again for the other's sake: each part reads only what it shows (`useBarState`).
 */

/** The "+" of a root that makes something of its own, as a screen reader hears it, and while it can't be pressed. */
export interface BarCreate {
  label: string;
  disabled: boolean;
}

export interface BarState {
  /** The place in front; null until its root says so. */
  tab: BarTab | null;
  /** The search is open over the places. */
  searching: boolean;
  /** The places are aside for the list being read. */
  folded: boolean;
  /** The search's words, as the field shows them. */
  words: string;
  /** Null: the "+" is the app's own "New". */
  create: BarCreate | null;
}

/** The field, as whoever moves the focus knows it. */
export interface BarFieldDoor {
  focus: () => void;
  blur: () => void;
  focused: () => boolean;
}

/** The open search, as the field knows it: what is typed goes through its filters, and "Search" on the keyboard. */
export interface BarSearchDoor {
  change: (text: string) => void;
  remember: () => void;
}

/** Holds the last value handed over, until whoever handed it takes it back: one that came later stays. */
function door<T>() {
  let held: T | null = null;
  return {
    get: () => held,
    hand(value: T): () => void {
      held = value;
      return () => {
        if (held === value) held = null;
      };
    },
  };
}

export function createBarControl() {
  let state: BarState = { tab: null, searching: false, folded: false, words: "", create: null };
  const listeners = new Set<() => void>();
  const set = (next: Partial<BarState>) => {
    const keys = Object.keys(next) as (keyof BarState)[];
    if (keys.every((key) => Object.is(state[key], next[key]))) return;
    state = { ...state, ...next };
    for (const listener of [...listeners]) listener();
  };
  const tabs = door<(route: string) => void>();
  const field = door<BarFieldDoor>();
  const search = door<BarSearchDoor>();
  const top = door<() => void>();
  let own: (() => void) | null = null;
  // The place the bar asked the tabs for, until its root comes to the front, and the last root that came meanwhile.
  let asked: BarTab | null = null;
  let passed: BarTab | null = null;
  const front = (tab: BarTab) => {
    asked = null;
    if (tab !== state.tab) set({ tab, searching: false, folded: false, words: "" });
  };
  return {
    get: () => state,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /**
     * A place's root came to the front. Another place closes the search; the same one again (a screen closed over it)
     * keeps it. One that isn't the place asked for last was drawn on the way to it, and is on its way out already.
     */
    arrive(tab: BarTab) {
      if (asked !== null && tab !== asked) passed = tab;
      else front(tab);
    },
    /** The bar asks the tabs for a place. True while the one it asked for before is still being drawn. */
    ask(tab: BarTab): boolean {
      const late = asked !== null;
      asked = tab === state.tab ? null : tab;
      passed = null;
      return late;
    },
    /**
     * The tabs are done with a place they were asked for. Where another root came and that one didn't, something took
     * them elsewhere as it was being drawn (Android's Back): the one that came is in front, on its way nowhere.
     */
    drawn(tab: BarTab) {
      if (asked === tab && passed) front(passed);
    },
    /** The search, opened from outside its field (a link, a shortcut): over the conversations. */
    land() {
      asked = null;
      set({ tab: "chats", searching: true });
    },
    /**
     * Something of the app goes to a place by its name (a link, a notice, a button). It may be the one in front already,
     * under the search, and no root would come to the front to say so: the search is put away for it here.
     */
    linked() {
      asked = null;
      set({ searching: false, folded: false, words: "" });
    },
    open() {
      set({ searching: true });
    },
    /** Out of the search, its words with it: the bar stands whole over the place under it. */
    close() {
      set({ searching: false, folded: false, words: "" });
    },
    fold(folded: boolean) {
      set({ folded });
    },
    /** The search wrote its own words (a filter taken out of them, a recent search picked). */
    say(words: string) {
      set({ words });
    },
    /** What the person typed: the open search reads its filters out of it. */
    type(text: string) {
      const open = search.get();
      if (open) open.change(text);
      else set({ words: text });
    },
    submit() {
      search.get()?.remember();
    },
    /** The root in front makes something of its own; what takes it back leaves a later root's in place. */
    offer(create: BarCreate, run: () => void): () => void {
      own = run;
      set({ create });
      return () => {
        if (own !== run) return;
        own = null;
        set({ create: null });
      };
    },
    /** The "+": the root's own, or the app's. */
    create(app: () => void) {
      (own ?? app)();
    },
    /** The system's tabs, asked on the native side for one of theirs (`showTab`). */
    tabs,
    field,
    search,
    onTop: top.hand,
    /** The place in front, tapped again. One still being drawn has the list that is leaving in its place: not that one. */
    toTop() {
      if (asked === null) top.get()?.();
    },
  };
}

export type BarControl = ReturnType<typeof createBarControl>;

/** None where the system's own tab bar stands (a wide window), and outside the tabs. */
export const BarContext = createContext<BarControl | null>(null);

/** One thing of what the bar holds: whoever reads it is drawn again only when that one changes. */
export const useBarState = <T>(control: BarControl, pick: (state: BarState) => T): T =>
  useSyncExternalStore(control.subscribe, () => pick(control.get()));

export const useBarControl = (): BarControl | null => useContext(BarContext);
