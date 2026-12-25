import type { Approval, Message } from "@agenteschat/client";
import { actionCardOf } from "@agenteschat/client/lib/action-cards";
import { messageProposalCards } from "@agenteschat/client/lib/proposals";

/**
 * The requests waiting in a conversation, without React Native, so they are unit-tested: which wait on the person,
 * which of those are out of view (the line above the composer says the first), and the times that end them. Whose a
 * request on an agent's screen is: `handoffIsMine` in `@agenteschat/client`, shared with the web.
 */

/**
 * What a request asks (`location`: the person's location, once, ADR 0277; `proposal`: a change to the context or to an
 * agent's instructions; `agent`: a new agent; `code`: a code session for a change asked in the chat, ADR 0215 §11).
 */
export type AskKind =
  | "approval"
  | "secret"
  | "question"
  | "location"
  | "browser"
  | "desktop"
  | "proposal"
  | "agent"
  | "team"
  | "firstTask"
  | "code";

/** A request the person can answer now, in this conversation. `order`: where its message sits in the list. */
export interface PendingAsk {
  id: string;
  kind: AskKind;
  agentId: string;
  /** The thing it is about, short (the action, the secret's name, the question). */
  what: string;
  messageId: string;
  order: number;
}

/**
 * The requests docked over the composer (the request dock, the web's twin): one entry per message that asks, in the
 * conversation's order, the one in `front` whole and the others stacked behind it.
 */
export interface DockState {
  /** The asking messages, oldest first, each with the ids of its requests that wait. */
  entries: readonly { messageId: string; ids: readonly string[] }[];
  /** The message in front: the one the person brought forward, else the oldest. */
  front: string | null;
  /** Folded to its first line. */
  folded: boolean;
  /** Bumped when a stub asks for its card: it lights up. */
  flash: number;
}

const NO_DOCK: DockState = { entries: [], front: null, folded: false, flash: 0 };

/** The first request out of view and how many more are. */
export interface AwayAsk {
  ask: PendingAsk;
  more: number;
  /** Supplied by the screen when the matching progress card is also loaded here. */
  workTitle?: string;
}

/**
 * How long the front request stays in the dock once it stops waiting, its card saying how it went, before the next one
 * comes: a little over what its key takes to say it (`DECISION_STAYS`).
 */
export const DOCK_STAYS = 900;

/** The kinds whose card says how it went; a change's leaves only its question in the dock, nothing once it is made. */
const SAYS_HOW: Readonly<Partial<Record<AskKind, true>>> = {
  approval: true,
  secret: true,
  question: true,
  location: true,
  browser: true,
  desktop: true,
  agent: true,
  code: true,
};

/**
 * Whether how a request went was already said over the field, so its card says nothing again once it is back in its
 * message: from when it is docked until it waits in its message itself.
 */
export const saidAway = (before: boolean, docked: boolean, waits: boolean) => docked || (before && !waits);

/**
 * What waited over the field of each conversation as it was last open, by its place. The probes say what waits only once
 * the screen is drawn: its card came in a second drawing, and the list was placed again over it.
 */
const waitedIn = new Map<string, readonly PendingAsk[]>();

/** What the screen measures of a request's card: where it sits in the window (a React Native view has it). */
export interface Measurable {
  measureInWindow(callback: (x: number, y: number, width: number, height: number) => void): void;
}

/**
 * The requests waiting here, their cards on screen and which of them are out of view. Kept outside React so a
 * look at the list (on every scroll) only redraws what reads it, and only when the answer changes.
 */
export class AskStore {
  private asks = new Map<string, PendingAsk>();
  private settled = new Set<string>();
  private cards = new Map<string, Measurable>();
  /** The waiting requests the screen last found out of view. */
  private hidden = new Set<string>();
  /** The waiting requests in view where the list is on its way to (`headFor`). */
  private ahead = new Set<string>();
  /** The ones in view until the last look, which found them out of view (`look`). */
  private doubted: ReadonlySet<string> = new Set();
  /** The screen looked at least once: before that every request would look out of view. */
  private measured = false;
  private away: AwayAsk | null = null;
  private listeners = new Set<() => void>();
  private watchers = new Set<() => void>();
  private dock: DockState = NO_DOCK;
  private elsewhere: readonly { messageId: string; id: string }[] = [];
  private chosen: string | null = null;
  private folded = false;
  private flash = 0;
  private dockListeners = new Set<() => void>();
  /** The front request that stopped waiting and stays a moment (`stays`), where it stood. */
  private kept: { entry: DockState["entries"][number]; at: number; timer: ReturnType<typeof setTimeout> } | null = null;
  /** The requests just taken out, for the words of the one `kept` (its message's stub). */
  private left = new Map<string, PendingAsk>();
  /** What waited here the last time (`waitedIn`) and no probe has spoken of yet. */
  private recalled = new Set<string>();
  /** The dock the screen is first drawn with. */
  private readonly opened: DockState;

  /**
   * `docks`: the conversation draws its waiting requests over the composer (`AskDock`), so none of them is ever out of
   * view: the line that says one is never shows. `stays`: how long the front one stays there once it stops waiting
   * (`DOCK_STAYS`; at once by default). `place`: the conversation this is, which opens with what waited over its field
   * the last time (null: with none).
   */
  constructor(
    private readonly docks = false,
    private readonly stays = 0,
    private readonly place: string | null = null,
  ) {
    if (docks && place !== null) {
      for (const ask of waitedIn.get(place) ?? []) {
        this.asks.set(ask.id, ask);
        this.recalled.add(ask.id);
      }
      this.publishDock();
    }
    this.opened = this.dock;
  }

  /**
   * The probes have all spoken once, before the screen shows: what was only recalled doesn't wait any more. Says whether
   * the screen was drawn without something they said, and has to be drawn again.
   */
  heard(): boolean {
    for (const id of [...this.recalled]) this.drop(id);
    return this.docks ? this.dock !== this.opened : this.asks.size > 0;
  }

  /** Kept for the next time this conversation opens. */
  private keep() {
    if (!this.docks || this.place === null) return;
    if (this.asks.size > 0) waitedIn.set(this.place, [...this.asks.values()]);
    else waitedIn.delete(this.place);
  }

  /** Hears when the dock's entries, its front or its fold change. */
  subscribeDock = (listener: () => void) => {
    this.dockListeners.add(listener);
    return () => {
      this.dockListeners.delete(listener);
    };
  };

  getDock = () => this.dock;

  /** Cards without a row in this list share the same steps and fold as the local cards. */
  setElsewhere(entries: readonly { messageId: string; id: string }[]) {
    this.elsewhere = entries;
    this.publishDock();
  }

  /** Whether a card of these requests is drawn in the dock, so its message keeps a stub in its place. */
  docked(ids: readonly string[]): boolean {
    return this.docks && this.dock.entries.some((e) => e.ids.some((id) => ids.includes(id)));
  }

  /** The first of these requests that waits here, or just did, as the probes said it (its stub's words). */
  waitingOf(ids: readonly string[]): PendingAsk | null {
    for (const id of ids) {
      const ask = this.asks.get(id) ?? this.left.get(id);
      if (ask) return ask;
    }
    return null;
  }

  /** One step through the stack, round. */
  step(by: 1 | -1) {
    const { entries, front } = this.dock;
    if (entries.length < 2) return;
    const at = Math.max(
      0,
      entries.findIndex((e) => e.messageId === front),
    );
    this.chosen = entries[(at + by + entries.length) % entries.length]?.messageId ?? null;
    this.publishDock();
  }

  /** A stub was pressed: its message's card in front, open, lit up. */
  show(messageId: string) {
    const ids = this.dock.entries.map((e) => e.messageId);
    if (!ids.includes(messageId)) return;
    this.chosen = messageId;
    this.folded = false;
    this.flash += 1;
    this.publishDock();
  }

  /**
   * The person is using the card in front: it stays there until it is answered. An older request that loads as they
   * read up goes behind it, never in its place with what they wrote in it.
   */
  hold() {
    this.chosen ??= this.dock.front;
  }

  fold(folded: boolean) {
    if (this.folded === folded) return;
    this.folded = folded;
    this.publishDock();
  }

  /** `leaves`: the one that was kept a moment goes now. */
  private publishDock(leaves = false) {
    if (!this.docks && !this.elsewhere.length && !this.dock.entries.length) return;
    const byMessage = new Map<string, { order: number; ids: string[] }>();
    if (this.docks) {
      for (const ask of this.asks.values()) {
        const e = byMessage.get(ask.messageId);
        if (e) {
          e.ids.push(ask.id);
          e.order = Math.min(e.order, ask.order);
        } else byMessage.set(ask.messageId, { order: ask.order, ids: [ask.id] });
      }
    }
    const entries = [...byMessage]
      .sort(([, a], [, b]) => a.order - b.order)
      .map(([messageId, { ids }]) => ({ messageId, ids }));
    for (const { messageId, id } of this.elsewhere) {
      if (!byMessage.has(messageId) && !this.settled.has(id)) entries.push({ messageId, ids: [id] });
    }
    const before = this.dock;
    this.keepFront(before, entries, leaves);
    // A new message asks: the dock opens to show it, but not for the rest of a card whose first request was decided. The
    // one in front was answered: the one after it comes forward.
    const known = (e: { messageId: string; ids: readonly string[] }) =>
      before.entries.some((b) => b.messageId === e.messageId && e.ids.some((id) => b.ids.includes(id)));
    if (!entries.every(known)) this.folded = false;
    if (this.chosen !== null && !entries.some((e) => e.messageId === this.chosen)) {
      const at = before.entries.findIndex((e) => e.messageId === this.chosen);
      const next = before.entries.slice(at + 1).find((e) => entries.some((n) => n.messageId === e.messageId));
      this.chosen = next?.messageId ?? null;
    }
    const front = this.chosen ?? entries[0]?.messageId ?? null;
    const folded = this.folded && entries.length > 0;
    const same =
      before.front === front &&
      before.folded === folded &&
      before.flash === this.flash &&
      before.entries.length === entries.length &&
      entries.every(
        (e, i) =>
          e.messageId === before.entries[i]?.messageId &&
          e.ids.length === before.entries[i]?.ids.length &&
          e.ids.every((id, j) => id === before.entries[i]?.ids[j]),
      );
    if (same) return;
    this.dock = { entries, front, folded, flash: this.flash };
    for (const listener of this.dockListeners) listener();
  }

  /**
   * The front request just stopped waiting (answered here or by someone else, run out): it stays in its place for
   * `stays`, its card saying how it went. Folded it is not on screen to say it.
   */
  private keepFront(before: DockState, entries: { messageId: string; ids: readonly string[] }[], leaves: boolean) {
    const waits = (messageId: string) => entries.some((e) => e.messageId === messageId);
    if (this.kept && waits(this.kept.entry.messageId)) this.letGo();
    const at = before.entries.findIndex((e) => e.messageId === before.front);
    const entry = before.entries[at];
    const goes = entry !== undefined && !waits(entry.messageId) && !before.folded && this.saysHow(entry.ids);
    if (goes && this.stays > 0 && !this.kept && !leaves) {
      const timer = setTimeout(() => {
        this.letGo();
        this.publishDock(true);
      }, this.stays);
      this.kept = { entry, at, timer };
    }
    if (this.kept) entries.splice(this.kept.at, 0, this.kept.entry);
  }

  /** One of another conversation is an approval: only this one's asks are known by their kind. */
  private saysHow(ids: readonly string[]) {
    const kinds = ids.flatMap((id) => this.left.get(id)?.kind ?? []);
    return kinds.length === 0 || kinds.some((kind) => SAYS_HOW[kind]);
  }

  private letGo() {
    if (this.kept) clearTimeout(this.kept.timer);
    this.kept = null;
    this.left.clear();
  }

  /** Hears when the first request out of view, or how many more, changes. */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getAway = () => this.away;

  /** Hears when what waits or which cards are drawn changes: the screen looks again. */
  watch(watcher: () => void) {
    this.watchers.add(watcher);
    return () => {
      this.watchers.delete(watcher);
    };
  }

  hasWaiting() {
    return this.asks.size > 0;
  }

  waiting(): PendingAsk[] {
    return [...this.asks.values()];
  }

  cardOf(id: string): Measurable | undefined {
    return this.cards.get(id);
  }

  put(ask: PendingAsk) {
    this.recalled.delete(ask.id);
    if (this.settled.has(ask.id)) return;
    const old = this.asks.get(ask.id);
    if (
      old &&
      old.kind === ask.kind &&
      old.what === ask.what &&
      old.messageId === ask.messageId &&
      old.order === ask.order &&
      old.agentId === ask.agentId
    )
      return;
    this.asks.set(ask.id, ask);
    this.left.delete(ask.id);
    this.keep();
    this.update();
    this.publishDock();
    this.changed();
  }

  /** `leaving`: the screen goes, or the message it is in: it may wait still. */
  drop(id: string, leaving = false) {
    const ask = this.asks.get(id);
    if (!ask) return;
    this.asks.delete(id);
    // One only recalled was decided while the conversation was closed: its card has nothing to say on its way out.
    const recalled = this.recalled.delete(id);
    if (this.stays > 0 && !recalled) this.left.set(id, ask);
    this.hidden.delete(id);
    if (!leaving) this.keep();
    this.update();
    this.publishDock(recalled);
    if (!this.kept) this.left.clear();
  }

  /** Answered here: gone at once, before the server's own update arrives. */
  settle(id: string) {
    this.settled.add(id);
    if (this.asks.has(id)) this.drop(id);
    else this.publishDock();
  }

  /** A request's card is drawn (`AskCard`); returns the call that takes it back when it goes. */
  register(id: string, card: Measurable) {
    this.cards.set(id, card);
    this.changed();
    return () => {
      if (this.cards.get(id) !== card) return;
      this.cards.delete(id);
      this.changed();
    };
  }

  /**
   * The list was sent to its end, where these requests show (`asksAtEnd`): in view from now on, whatever a look on the
   * way finds. The line that says one is out of view goes with the touch, its room with it, and the list aims at where
   * it will rest: it landed first, and went on down as the line left.
   */
  headFor(ids: Iterable<string>) {
    this.ahead = new Set(ids);
    this.update();
  }

  /**
   * The screen's look: which waiting requests are out of view (their cards outside the band, or not drawn). `going`: the
   * list is still on its way to its end; the first look at one that rests, or that the person took, has the last word.
   */
  setHidden(ids: Iterable<string>, going = false) {
    const next = new Set(ids);
    const landed = !going && this.ahead.size > 0;
    const same =
      this.measured && !landed && next.size === this.hidden.size && [...next].every((id) => this.hidden.has(id));
    this.measured = true;
    if (same) return;
    if (landed) this.ahead.clear();
    this.hidden = next;
    this.update();
  }

  /**
   * A look taken while the conversation is in use (`useAskWatch`). One back in view is told at once; one that was in
   * view and is found out of it, only when the next look finds it there too. The list says where it is a moment after it
   * moves: as the keyboard came up on a busy phone, a card in full view was measured where it had been, under the
   * field, and the line over the field came and went. Says whether that next look is owed.
   */
  look(ids: Iterable<string>, going: boolean): boolean {
    const found = [...ids];
    // Told already; one that shows where the list goes, only while it goes.
    const known = (id: string) => (this.ahead.has(id) ? going : this.hidden.has(id));
    const doubts = this.measured ? found.filter((id) => !known(id) && !this.doubted.has(id)) : [];
    this.doubted = new Set(doubts);
    this.setHidden(
      found.filter((id) => !this.doubted.has(id)),
      going || doubts.length > 0,
    );
    return doubts.length > 0;
  }

  private changed() {
    for (const watcher of this.watchers) watcher();
  }

  private update() {
    // Docked, every waiting request is in view over the composer.
    const out =
      this.measured && !this.docks
        ? [...this.asks.values()]
            .filter((a) => this.hidden.has(a.id) && !this.ahead.has(a.id))
            .sort((a, b) => a.order - b.order)
        : [];
    const first = out[0];
    const next = first ? { ask: first, more: out.length - 1 } : null;
    const prev = this.away;
    const same =
      prev === next ||
      (prev &&
        next &&
        prev.ask.id === next.ask.id &&
        prev.ask.what === next.ask.what &&
        prev.ask.kind === next.ask.kind &&
        prev.ask.agentId === next.ask.agentId &&
        prev.ask.messageId === next.ask.messageId &&
        prev.more === next.more);
    if (same) return;
    this.away = next;
    for (const listener of this.listeners) listener();
  }
}

// ── What a message asks ──────────────────────────────────────────────────────

/**
 * The keys of `meta` a request comes in (what they hold is the probes' to read). A change an agent proposed
 * (`memoryUpdates`, `proposalId`) asks the person when it is theirs to make (ADR 0092, amendments of 2026-12-07 and
 * 2026-12-08).
 */
const ASK_KEYS = [
  "approvalId",
  "question",
  "secretRequest",
  "browserHandoff",
  "actionCard",
  "memoryUpdates",
  "proposalId",
] as const;

/**
 * Whether a message may carry a request, by its keys alone: cheap enough to run over every loaded message whenever
 * the list changes.
 */
export function mayAsk(m: Pick<Message, "author" | "meta">): boolean {
  const meta = m.meta;
  return m.author.type === "agent" && meta !== undefined && ASK_KEYS.some((key) => Boolean(meta[key]));
}

export { secretRequestOf } from "@agenteschat/client/lib/secret-requests";

/**
 * The cards of changes a message carries that ask the person to make the rows theirs to make (`ChangeInChat`'s
 * question): an agent's cards (`meta.memoryUpdates`, an older `meta.proposalId`) and the right hand's card of a
 * teammate's settings, unless its decision was handed to the right hand (each row is then a card of its own).
 */
export function changeCardsOf(meta: Message["meta"]): string[][] {
  const card = actionCardOf(meta);
  const settings = card?.kind === "settings_proposal" && !card.delegate ? [card.proposalIds] : [];
  return [...messageProposalCards(meta), ...settings];
}

/**
 * How long an approval waits before it expires: the engine's `APPROVAL_TTL_MS`
 * (`packages/engine/src/tools/gateway.ts`), which the phone can't import.
 */
export const APPROVAL_TTL_MS = 24 * 3600_000;

/** Whether an approval asked by a message sent at `createdAt` may still wait (an older one has expired). */
export function approvalMayWait(createdAt: string, now: number): boolean {
  const age = now - Date.parse(createdAt);
  // A time it can't read never hides a request.
  return Number.isNaN(age) || age < APPROVAL_TTL_MS;
}

/**
 * The messages whose card holds a request that waits, by the workspace's list: an agent's later requests join the card
 * of its first, so one asked just now may stand on a message of days ago, past what its own time says.
 */
export function cardsWaiting(
  list: readonly Pick<Approval, "messageId" | "status" | "expiresAt">[] | undefined,
  now: number,
): ReadonlySet<string> {
  const waiting = new Set<string>();
  for (const a of list ?? [])
    if (a.messageId && a.status === "pending" && Date.parse(a.expiresAt) > now) waiting.add(a.messageId);
  return waiting;
}

// ── Times and the screen ─────────────────────────────────────────────────────

/** The longest delay a timer takes: a time farther away is waited for in steps. */
export const MAX_TIMER_MS = 2_147_483_647;

/** A timer's delay to `at` (ms since the epoch): never negative, never past the longest a timer takes. */
export const timerDelay = (at: number, now: number) => Math.min(Math.max(0, at - now), MAX_TIMER_MS);

/** When a request ended: when someone decided it, or the deadline of one that ran out; null when it has neither. */
export const askEndedAt = (r: { status: string; decidedAt: string | null; expiresAt: string }) =>
  r.decidedAt ?? (r.status === "expired" ? r.expiresAt : null);

/** When a card of change proposals closed: its last decision; null when its rows only went stale. */
export const lastDecidedAt = (rows: { decidedAt: string | null }[]) =>
  rows.reduce<string | null>((last, p) => (p.decidedAt && (!last || p.decidedAt > last) ? p.decidedAt : last), null);

/** How much of a request's card has to show for it to count as on screen (the web's rule). */
export const SHOWN_MIN_PX = 40;

/** The list's visible band in window points: below the floating header, above the composer. */
export interface Band {
  top: number;
  bottom: number;
}

/**
 * Whether a card (its window `y` and `height`) shows enough inside the band: 40 points of it, or all of a smaller
 * one. A card not laid out yet (no height) counts as shown, so the line above the composer doesn't flash.
 */
export function cardShows(y: number, height: number, band: Band): boolean {
  if (!(height > 0)) return true;
  const shown = Math.min(y + height, band.bottom) - Math.max(y, band.top);
  return shown >= Math.min(SHOWN_MIN_PX, height);
}

/**
 * How much further down a list is than the places React Native gives for what is in it (pt). It places them by the
 * scroll it last heard of, and hears a few frames late of a list just put in its place, or sent somewhere at once: a
 * card in full view was measured far under the composer. `frame` and `content`: the top of the list and of what scrolls
 * in it, as measured; `scroll`: how far down the list itself is.
 */
export const scrolledSince = ({ frame, content, scroll }: { frame: number; content: number; scroll: number }) =>
  scroll - (frame - content);

/** The most that stands under the last message besides the dock: who works here, a line or two (pt). */
const LINE_UNDER_LAST = 64;

/**
 * Which waiting requests show once the list rests at its end: a card ends its message, so what comes after the message
 * must leave enough of it in the room rows show in. `bottomOf`: where a message ends in the list, null while the list
 * has not measured it (nothing is said of that one: the look at the landed list says it).
 */
export function asksAtEnd(
  asks: readonly Pick<PendingAsk, "id" | "messageId">[],
  { bottomOf, end, room }: { bottomOf: (messageId: string) => number | null; end: number; room: number },
): string[] {
  return asks.flatMap(({ id, messageId }) => {
    const bottom = bottomOf(messageId);
    return bottom !== null && end - bottom + LINE_UNDER_LAST + SHOWN_MIN_PX <= room ? [id] : [];
  });
}
