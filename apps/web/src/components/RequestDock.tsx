import { Button, cx } from "@agenteschat/ui";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useSyncExternalStore,
} from "react";
import { useTranslation } from "react-i18next";
import "./request-dock.css";

/**
 * The requests waiting for the viewer in one conversation, docked over its composer (the request dock): while a card
 * waits on the viewer it is drawn there, in front of the conversation's end, and its place among the messages keeps a
 * one-line stub that brings it forward. Once decided it goes back to its message, where it stays as the record of how
 * it ended. Several wait: one in front, the others stacked behind it, oldest first.
 *
 * The card keeps its own React tree (its fields, what is typed in them): it portals itself into its slot here
 * (`RequestCard`), so the dock knows only ids, the order of their stubs and which one is in front.
 */

/** What the dock says of a request: its stub's place in the conversation orders the stack. */
export type DockEntry = { id: string; stub: HTMLElement | null; slot: HTMLElement | null };

/** The kinds that dock. A team's plan and a first task are the conversation's subject, read in its flow. */
export const DOCKS = new Set([
  "approval",
  "secret",
  "question",
  "location",
  "browser",
  "desktop",
  "proposal",
  "agent",
  "code",
  "event",
]);

const byPlace = (a: DockEntry, b: DockEntry) => {
  if (!a.stub || !b.stub) return a.stub ? -1 : b.stub ? 1 : 0;
  return a.stub.compareDocumentPosition(b.stub) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
};

export type DockState = {
  /** In the conversation's order, oldest first. */
  entries: readonly DockEntry[];
  /** The request in front: the one the viewer brought forward, else the oldest. */
  front: string | null;
  /** Folded to its first line. */
  folded: boolean;
  /** Bumped when a stub asks for its card: the front item lights up. */
  flash: number;
};

const EMPTY: DockState = { entries: [], front: null, folded: false, flash: 0 };

export function createRequestDock() {
  const byId = new Map<string, DockEntry>();
  let chosen: string | null = null;
  let state: DockState = EMPTY;
  let folded = false;
  let flash = 0;
  const listeners = new Set<() => void>();
  const publish = () => {
    const entries = [...byId.values()].sort(byPlace);
    const front = chosen && byId.has(chosen) ? chosen : (entries[0]?.id ?? null);
    state = { entries, front, folded: folded && entries.length > 0, flash };
    for (const listener of listeners) listener();
  };
  const entry = (id: string) => {
    let e = byId.get(id);
    if (!e) {
      e = { id, stub: null, slot: null };
      byId.set(id, e);
      // A new request waits: the dock opens to show it is there.
      folded = false;
    }
    return e;
  };
  return {
    get: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    /** A card waits on the viewer here: it docks. */
    put(id: string) {
      if (byId.has(id)) return;
      entry(id);
      publish();
    },
    /** Its stub among the messages, which orders the stack. */
    setStub(id: string, el: HTMLElement | null) {
      // Refs attach before the card's layout effect. Keep its place even if put() hasn't run yet.
      const e = el ? entry(id) : byId.get(id);
      if (!e || e.stub === el) return;
      e.stub = el;
      publish();
    },
    /** Its slot in the dock, which the card portals into. */
    setSlot(id: string, el: HTMLElement | null) {
      const e = byId.get(id);
      if (!e || e.slot === el) return;
      e.slot = el;
      publish();
    },
    /** Decided, or gone from the conversation: back to its message. */
    drop(id: string) {
      if (!byId.has(id)) return;
      // The one in front was decided: the one after it comes forward (the one before, when it was the last).
      if (state.front === id) {
        const at = state.entries.findIndex((e) => e.id === id);
        chosen = (state.entries[at + 1] ?? state.entries[at - 1])?.id ?? null;
      }
      byId.delete(id);
      publish();
    },
    /** One step through the stack, round. */
    step(by: 1 | -1) {
      const { entries, front } = state;
      if (entries.length < 2) return;
      const at = Math.max(
        0,
        entries.findIndex((e) => e.id === front),
      );
      chosen = entries[(at + by + entries.length) % entries.length]?.id ?? null;
      publish();
    },
    /** A stub was pressed: its card in front, open, lit up. */
    show(id: string) {
      if (!byId.has(id)) return;
      chosen = id;
      folded = false;
      flash += 1;
      publish();
    },
    fold(next: boolean) {
      if (folded === next) return;
      folded = next;
      publish();
    },
  };
}

export type RequestDock = ReturnType<typeof createRequestDock>;

const RequestDockContext = createContext<RequestDock | null>(null);

/** Around one conversation's scroller, as its ask registry: a card anywhere else (a panel, the inbox) never docks. */
export const RequestDockProvider = RequestDockContext.Provider;

export const useRequestDock = () => useContext(RequestDockContext);

const noop = () => () => {};

export function useDockState(dock: RequestDock | null): DockState {
  return useSyncExternalStore(dock ? dock.subscribe : noop, dock ? dock.get : () => EMPTY);
}

/**
 * The card's side: while `on`, it docks, and this says where to draw it (its slot, once the dock has laid it out) and
 * gives the ref of its stub among the messages.
 */
export function useDocked(dock: RequestDock | null, id: string, on: boolean) {
  const state = useDockState(on ? dock : null);
  useLayoutEffect(() => {
    if (!dock || !on) return;
    dock.put(id);
    return () => dock.drop(id);
  }, [dock, id, on]);
  const slot = on ? (state.entries.find((e) => e.id === id)?.slot ?? null) : null;
  // One callback while it docks: a new one each render would drop and set the stub again, and publish twice.
  const stub = useCallback(
    (el: HTMLElement | null) => {
      if (dock && on) dock.setStub(id, el);
    },
    [dock, id, on],
  );
  return { slot, stub };
}

/**
 * The dock's controls, at the end of the front card's first line: where it stands in the stack ("1 de 3", with the
 * steps through it) and the fold.
 */
export function DockControls({ id }: { id: string }) {
  const { t } = useTranslation();
  const dock = useRequestDock();
  const state = useDockState(dock);
  if (!dock) return null;
  const count = state.entries.length;
  const at = state.entries.findIndex((e) => e.id === id);
  return (
    <span className="rq-dock__controls ac-acts ac-tail">
      {count > 1 && (
        <span className="rq-dock__steps">
          <Button
            variant="ghost"
            size="sm"
            icon="chevronLeft"
            iconOnly
            aria-label={t("ask.dock.previous")}
            onClick={() => dock.step(-1)}
          />
          <span className="rq-dock__count" aria-live="polite">
            {t("ask.dock.count", { at: at + 1, count })}
          </span>
          <Button
            variant="ghost"
            size="sm"
            icon="chevronRight"
            iconOnly
            aria-label={t("ask.dock.next")}
            onClick={() => dock.step(1)}
          />
        </span>
      )}
      <Button
        variant="ghost"
        size="sm"
        icon={state.folded ? "chevronUp" : "chevronDown"}
        iconOnly
        aria-label={t(state.folded ? "ask.dock.unfold" : "ask.dock.fold")}
        aria-expanded={!state.folded}
        onClick={() => dock.fold(!state.folded)}
      />
    </span>
  );
}

/**
 * Over the composer: a slot per waiting request, the front one shown, up to two edges of the others stacked behind it.
 * Empty, it takes no room.
 */
export function RequestDockHost({ dock }: { dock: RequestDock }) {
  const { t } = useTranslation();
  const state = useDockState(dock);
  const root = useRef<HTMLElement>(null);
  const count = state.entries.length;
  // One ref callback per slot, kept: a new one each render would drop and set the slot again, and publish twice.
  const slotRefs = useRef(new Map<string, (el: HTMLElement | null) => void>());
  const slotRef = (id: string) => {
    let ref = slotRefs.current.get(id);
    if (!ref) {
      ref = (el) => dock.setSlot(id, el);
      slotRefs.current.set(id, ref);
    }
    return ref;
  };
  // The callbacks of requests gone from the dock go with them.
  for (const id of slotRefs.current.keys()) if (!state.entries.some((e) => e.id === id)) slotRefs.current.delete(id);
  // The tray's height as last laid out, read before a change takes effect (a ResizeObserver's last word).
  const height = useRef(0);
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const watch = new ResizeObserver(() => {
      height.current = el.offsetHeight;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  // The tray folds or opens, or another request comes to the front: its height glides from the last one to the new
  // one, never shut and open again. Coming to the front, the new card's words fade in over the tray's surface, which
  // stays (the whole card fading took the tray with it, a blink over the composer).
  const shown = useRef<{ front: string | null; folded: boolean }>({ front: null, folded: false });
  useLayoutEffect(() => {
    const el = root.current;
    const was = shown.current;
    shown.current = { front: state.front, folded: state.folded };
    if (!el || !was.front || !state.front || (was.front === state.front && was.folded === state.folded)) return;
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches || typeof el.animate !== "function") return;
    if (was.front !== state.front) {
      const card = el.querySelector<HTMLElement>(".rq-dock__slot:not([hidden]) > .rq");
      for (const part of Array.from(card?.children ?? []))
        part.animate([{ opacity: 0 }, { opacity: 1 }], {
          duration: 200,
          delay: 60,
          easing: "ease-out",
          fill: "backwards",
        });
    }
    const from = height.current;
    const to = el.offsetHeight;
    if (from && Math.abs(from - to) >= 0.5)
      el.animate(
        [
          { height: `${from}px`, overflow: "clip" },
          { height: `${to}px`, overflow: "clip" },
        ],
        { duration: 260, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
      );
  }, [state.front, state.folded]);
  // A stub asked for its card: the front one lights up (the same flash as "Ver" in the bar).
  useEffect(() => {
    if (!state.flash) return;
    const card = root.current?.querySelector<HTMLElement>(".rq-dock__slot:not([hidden]) > .rq");
    if (!card) return;
    card.classList.remove("rq--flash");
    void card.offsetWidth;
    card.classList.add("rq--flash");
    card.addEventListener("animationend", () => card.classList.remove("rq--flash"), { once: true });
  }, [state.flash]);
  return (
    <section
      ref={root}
      className={cx("rq-dock", count > 0 && "rq-dock--on")}
      data-folded={state.folded || undefined}
      data-stack={count > 1 ? Math.min(count - 1, 2) : undefined}
      aria-label={count > 0 ? t("ask.dock.label", { count }) : undefined}
      hidden={count === 0}
    >
      {count > 1 && <span className="rq-dock__peek" aria-hidden="true" />}
      {count > 2 && <span className="rq-dock__peek rq-dock__peek--far" aria-hidden="true" />}
      {state.entries.map((e) => (
        <div key={e.id} className="rq-dock__slot" hidden={e.id !== state.front} ref={slotRef(e.id)} />
      ))}
    </section>
  );
}
