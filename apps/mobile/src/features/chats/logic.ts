import type {
  Agent,
  AppNotification,
  Channel,
  DirectMessage,
  MediaKind,
  Mission,
  MissionStatus,
  PreviewMeta,
  ThreadActor,
  ThreadInfo,
} from "@agenteschat/client";
import { hiddenAgentIds, hiddenDm, opensDm } from "@agenteschat/client/lib/audience";
import type { ChatAgentList } from "@agenteschat/client/lib/chat-look";
import { type GroupFaceMembers, groupFaceOf } from "@agenteschat/client/lib/group-conversations";
import { dmActivityAt } from "@agenteschat/client/lib/recent";
import type { ServerCheck, ServerProblem } from "@agenteschat/client/lib/server";
import { toggleFavorite } from "@agenteschat/client/lib/sidebar-view";
import { looksUnread, unreadTotal } from "@agenteschat/client/lib/unread";
import { previewOf } from "../shared/logic";

/**
 * Conversas: channels, direct messages, threads and missions in one list (newest activity first): the home's pinned
 * strip and Recentes (DMs and channels, no grouping), threads and missions in their own tab, and what waits on you.
 */

export interface LastLine {
  author: ThreadActor | null;
  /** A DM's latest line can come from a thread. */
  threadId?: string;
  /** The author's name as the server sent it (channels), else looked up from `author`. */
  name?: string | null;
  text: string;
  /** A body the server wrote: the row shows it in the reader's language (`previewBody`). */
  meta?: PreviewMeta | null;
  /** A GIF or a sticker with no text (ADR 0091): the row says which ("GIF", "Figurinha"). */
  mediaKind?: MediaKind | null;
}

export type ConversationRow =
  | {
      kind: "channel";
      key: string;
      channelId: string;
      name: string;
      topic: string;
      /** Its sector (ADR 0240); null: none. */
      groupId: string | null;
      last: LastLine | null;
      at: string | null;
      /** New messages (0 while I muted it: it never looks unread). */
      unread: number;
      /** Unread mentions of me: the row's number, as on the web (even while muted). */
      mentions: number;
      /** I muted it (it never looks unread): the swipe offers to turn it back on. Only set when true. */
      muted?: boolean;
      /**
       * Who is in it (ADR 0159, amendments of 2026-11-26 and 2026-11-29): its first agents, then its first people other
       * than me, as its face in place of a #, in both modes. Absent from an older server, which doesn't list them.
       */
      face?: GroupFaceMembers;
    }
  | {
      kind: "dm";
      key: string;
      channelId: string;
      with: DirectMessage["with"];
      last: LastLine | null;
      at: string | null;
      unread: number;
      /** An agent DM where the agent is working right now ("trabalhando…"). */
      working: boolean;
    }
  | {
      kind: "thread" | "mission";
      key: string;
      channelId: string;
      threadId: string;
      title: string;
      channelName: string;
      channelKind: ThreadInfo["channelKind"];
      /** In a DM: who it is with (the channel's own name is an internal one). */
      dmWith: DirectMessage["with"] | null;
      closed: boolean;
      working: boolean;
      needsYou: boolean;
      /** What its work waits on with none of it running, since when, and who works longest (ADR 0084 addendum). */
      wait: ThreadInfo["wait"];
      since: string | null;
      worker: string | null;
      /** A return an agent set there, still ahead: "Retorno às 00:32" when nothing else is on. */
      laterAt: string | null;
      /** Whose face the row shows: the last reply's author, else who started it. */
      face: ThreadActor;
      last: LastLine | null;
      at: string | null;
      unread: number;
      mission: {
        id: string;
        agentId: string;
        status: MissionStatus;
        planDone: number;
        planTotal: number;
        waitingYou: number;
      } | null;
    };

/**
 * Every message with replies is a thread on the server (an agent's answer
 * too). The list shows the ones that are conversations of their own: a
 * mission, a titled or range thread, or one where two people talk.
 */
export function isListedThread(t: Pick<ThreadInfo, "mission" | "title" | "context" | "participants" | "state">) {
  if (t.state === "archived") return false;
  if (t.mission) return true;
  if (t.title?.trim() || t.context) return true;
  return t.participants.filter((p) => p.type === "person" && p.id).length >= 2;
}

export const threadTitle = (t: Pick<ThreadInfo, "title" | "rootText">) => t.title?.trim() || previewOf(t.rootText);

/**
 * Two of the server's times (ISO, all written the same way), the later first: compared as plain text, which orders
 * them as a language's collation does at a fraction of its cost (the home sorts every row on each change).
 */
export const latestFirst = (a: string, b: string) => (a < b ? 1 : a > b ? -1 : 0);

export { hiddenAgentIds };

/**
 * One list: threads and missions, DMs and channels, by the latest activity (channels without any last, by
 * name). `workingChannels`: conversations where an agent has a run in progress (who is working now).
 */
export function buildConversations(input: {
  channels: Channel[];
  dms: DirectMessage[];
  threads: ThreadInfo[];
  workingChannels?: ReadonlySet<string>;
  hiddenAgents?: ReadonlySet<string>;
  /** A personal workspace (ADR 0159): its channels are group conversations, shown by their agents. */
  personal?: boolean;
}): ConversationRow[] {
  const rows: ConversationRow[] = [];
  const dmWith = new Map(input.dms.map((d) => [d.channelId, d.with]));
  for (const t of input.threads) {
    if (!isListedThread(t)) continue;
    const m = t.mission ?? null;
    rows.push({
      kind: m ? "mission" : "thread",
      key: `t:${t.id}`,
      channelId: t.channelId,
      threadId: t.id,
      title: threadTitle(t),
      channelName: t.channelName,
      channelKind: t.channelKind,
      dmWith: t.channelKind === "dm" ? (dmWith.get(t.channelId) ?? null) : null,
      closed: t.state === "closed",
      working: t.working,
      needsYou: t.needsYou,
      wait: t.wait ?? null,
      since: t.since ?? null,
      worker: t.worker ?? null,
      laterAt: t.laterAt ?? null,
      face: t.lastMessage?.author ?? t.rootAuthor,
      last: t.lastMessage
        ? {
            author: t.lastMessage.author,
            text: previewOf(t.lastMessage.excerpt),
            ...(t.lastMessage.meta ? { meta: t.lastMessage.meta } : {}),
            ...(t.lastMessage.mediaKind ? { mediaKind: t.lastMessage.mediaKind } : {}),
          }
        : null,
      at: t.lastActivityAt,
      unread: Math.max(0, t.unread ?? 0),
      mission: m
        ? {
            id: m.id,
            agentId: m.agentId,
            status: m.status,
            planDone: m.planDone,
            planTotal: m.planTotal,
            waitingYou: m.waitingYou,
          }
        : null,
    });
  }
  for (const d of input.dms) {
    if (hiddenDm(d, input.hiddenAgents)) continue;
    rows.push({
      kind: "dm",
      key: `d:${d.channelId}`,
      channelId: d.channelId,
      with: d.with,
      last: d.lastMessage
        ? {
            author: d.lastMessage.authorType === "agent" ? { type: "agent", id: d.with.id } : null,
            text: previewOf(d.lastMessage.body),
            ...(d.lastMessage.threadId && { threadId: d.lastMessage.threadId }),
            ...(d.lastMessage.meta ? { meta: d.lastMessage.meta } : {}),
            ...(d.lastMessage.mediaKind ? { mediaKind: d.lastMessage.mediaKind } : {}),
          }
        : null,
      at: dmActivityAt(d),
      unread: Math.max(0, d.unread),
      working: d.with.type === "agent" && Boolean(input.workingChannels?.has(d.channelId)),
    });
  }
  for (const c of input.channels) {
    if (!c.isMember) continue;
    const last = c.lastMessage ?? null;
    // Who is in it, as its face in place of a # (ADR 0159, amendment of 2026-11-29): every channel, both modes.
    const face = groupFaceOf(c);
    rows.push({
      kind: "channel",
      key: `c:${c.id}`,
      channelId: c.id,
      name: c.name,
      topic: c.topic,
      groupId: c.groupId ?? null,
      last: last
        ? {
            author: { type: last.authorType, id: last.authorId },
            name: last.authorName,
            text: previewOf(last.preview),
            ...(last.meta ? { meta: last.meta } : {}),
            ...(last.mediaKind ? { mediaKind: last.mediaKind } : {}),
          }
        : null,
      at: last?.createdAt ?? null,
      unread: looksUnread(c) ? Math.max(0, c.unreadCount ?? 0) : 0,
      mentions: Math.max(0, c.mentionCount ?? 0),
      ...(c.muted ? { muted: true } : {}),
      ...(face ? { face } : {}),
    });
  }
  return rows.sort((a, b) => {
    if (a.at && b.at) return latestFirst(a.at, b.at);
    if (a.at) return -1;
    if (b.at) return 1;
    return rowName(a).localeCompare(rowName(b));
  });
}

/** Where a thread or mission lives: "#vendas", or who the DM is with ("Theo"); null when unknown. */
export type RowPlace = { kind: "channel"; name: string } | { kind: "with"; name: string } | null;

/**
 * A DM's channel name is internal ("dm-…") and never shown: its other member, else (`nameOf`, from the
 * directory) the mission's agent; nothing when neither resolves.
 */
export function rowPlace(
  r: Pick<
    Extract<ConversationRow, { kind: "thread" | "mission" }>,
    "channelKind" | "channelName" | "dmWith" | "mission"
  >,
  nameOf?: (who: { type: string; id: string | null }) => string,
): RowPlace {
  if (r.channelKind === "dm") {
    const name =
      r.dmWith?.name?.trim() ||
      (r.dmWith ? nameOf?.(r.dmWith) : "") ||
      (r.mission ? nameOf?.({ type: "agent", id: r.mission.agentId }) : "") ||
      "";
    return name ? { kind: "with", name } : null;
  }
  const name = r.channelName?.trim();
  return name ? { kind: "channel", name } : null;
}

export const rowName = (r: ConversationRow) =>
  r.kind === "channel" ? r.name : r.kind === "dm" ? r.with.name : r.title;

/**
 * A conversation's number, as the web's: red for what is for me (a DM's unread; in a channel, mentions of me and replies
 * in threads I follow, even while muted). A channel's other unread has no number: the row's bold says it.
 */
export function rowBadge(r: ConversationRow): { count: number; mention: boolean } {
  if (r.kind === "channel") return { count: r.mentions, mention: r.mentions > 0 };
  return { count: r.unread, mention: r.kind === "dm" && r.unread > 0 };
}

/** The "Não lidas" count: conversations with something unread. */
export const unreadConversations = (rows: ConversationRow[]) => rows.filter((r) => r.unread > 0).length;

/**
 * The badge of Conversas, straight from the two lists (no thread list needed): joined channels and DMs
 * with something unread, the rows of the home's Recentes. Threads and missions have their own tab and
 * badge (`unreadThreadCount`), so nothing is counted twice.
 */
export function unreadConversationCount(input: {
  channels: Pick<Channel, "isMember" | "unreadCount" | "muted">[];
  dms: Pick<DirectMessage, "unread" | "with">[];
  hiddenAgents?: ReadonlySet<string>;
}): number {
  const channels = input.channels.filter(looksUnread).length;
  const dms = input.dms.filter((d) => d.unread > 0 && !hiddenDm(d, input.hiddenAgents)).length;
  return channels + dms;
}

/** The app icon's number: the web tab title's total (unread DM messages and mentions of me), DMs the home hides left out. */
export function appBadgeCount(input: {
  channels: Pick<Channel, "isMember" | "mentionCount">[];
  dms: Pick<DirectMessage, "unread" | "with">[];
  hiddenAgents?: ReadonlySet<string>;
}): number {
  return unreadTotal(input.channels, input.dms, input.hiddenAgents);
}

// ── The home ────────────────────────────────────────────────────────────────

/**
 * Conversas' collapsible sections, in order, remembered on the phone: "Continuar de onde parou", Início's widgets, the
 * pinned strip, and the channels an administrator reads but isn't in. The list of conversations never closes.
 */
export const HOME_SECTIONS = ["continue", "widgets", "pinned", "otherChannels"] as const;
export type HomeSection = (typeof HOME_SECTIONS)[number];
/** The kinds of rows: DMs with agents, channels, DMs with people, and threads and missions (their own tab). */
export type RowKind = "agents" | "channels" | "people" | "threads";
/** A pushed list of conversations: Recentes in full, its "See all" (threads and missions are a tab). */
export const LIST_KINDS = ["recent"] as const;
export type ListKind = (typeof LIST_KINDS)[number];
/** Rows the home's list opens with: a tall phone's screen of them, under what stands over the list. */
export const LIST_FIRST = 12;
/** Rows it grows by each time its end comes near. */
const LIST_STEP = 12;
/** Rows it grows to: every one is a view the home keeps, so past them "See all" opens the list that draws only the near ones. */
export const LIST_MAX = 60;
/** How many rows the list may hold once its end comes near. */
export const moreRows = (held: number) => Math.min(held + LIST_STEP, LIST_MAX);

export const isListKind = (v: unknown): v is ListKind => LIST_KINDS.includes(v as ListKind);

/** Which list a row belongs to: agent DMs, channels, DMs with people, threads and missions. */
export function kindOf(r: ConversationRow): RowKind {
  if (r.kind === "channel") return "channels";
  if (r.kind === "dm") return r.with.type === "agent" ? "agents" : "people";
  return "threads";
}

/** The rows of one kind, in the list's order (latest activity first). */
export const rowsOfKind = (rows: ConversationRow[], kind: RowKind) => rows.filter((r) => kindOf(r) === kind);

/**
 * Conversas' Recentes (pure): every DM and channel with no grouping, in the list's order (latest activity first);
 * threads and missions are their own tab. A pinned conversation keeps its place by its activity: the strip above holds
 * the pins, so nothing here is put first for them.
 */
export const recentRows = (rows: ConversationRow[]) => rows.filter((r) => kindOf(r) !== "threads");

/** A conversation's key among Favoritos (`agent:<id>`, `channel:<id>`, `person:<user id>`); null for a thread. */
export function favoriteKeyOf(r: ConversationRow): string | null {
  if (r.kind === "channel") return `channel:${r.channelId}`;
  if (r.kind === "dm") return `${kindOf(r) === "agents" ? "agent" : "person"}:${r.with.id}`;
  return null;
}

/**
 * Favoritos after a star on a row, `from` what they are now; null when they are full. Day one's (`chosen` false, the
 * agents the person made) don't show as favorites on the phone's home, so a star on one of them makes the list theirs as
 * it is, and never takes it off.
 */
export const starred = (from: readonly string[], key: string, chosen: boolean): string[] | null =>
  chosen || !from.includes(key) ? toggleFavorite(from, key) : [...from];

/**
 * The list while the strip of Favoritos is off (it starts so; Você › Personalizar Conversas): the favorites lead, each
 * in its place by activity, then the ones never talked to (of `starters`), then the rest. What the person pinned stays
 * on top, and nobody stands twice on the screen.
 */
export function favoritesFirst(
  rows: readonly ConversationRow[],
  favorites: readonly string[],
  starters: readonly ConversationRow[] = [],
): ConversationRow[] {
  const on = new Set(favorites);
  const isFav = (r: ConversationRow) => {
    const key = favoriteKeyOf(r);
    return key !== null && on.has(key);
  };
  const lead = rows.filter(isFav);
  const there = new Set(lead.map(favoriteKeyOf));
  const toStart = starters.filter((r) => isFav(r) && !there.has(favoriteKeyOf(r)));
  return [...lead, ...toStart, ...rows.filter((r) => !isFav(r))];
}

/**
 * The strip of Favoritos (pure, ADR 0260): the person's favorites (`usePins().favorites`), people, agents and channels
 * in their order. A favorite agent with no conversation yet stands as one to start (its row in `starters`); a favorite
 * channel or person shows while their conversation is among `rows`. A favorite of something no longer listed (gone,
 * hidden from me, the right hand with its own field) holds no place.
 */
export function pinnedRows(
  rows: readonly ConversationRow[],
  starters: readonly ConversationRow[],
  favorites: readonly string[],
): ConversationRow[] {
  const dmWith = (kind: "agents" | "people", id: string) => (r: ConversationRow) =>
    r.kind === "dm" && kindOf(r) === kind && r.with.id === id;
  return favorites
    .map((key) => {
      const at = key.indexOf(":");
      const kind = key.slice(0, at);
      const id = key.slice(at + 1);
      if (kind === "agent") return rows.find(dmWith("agents", id)) ?? starters.find(dmWith("agents", id));
      if (kind === "channel") return rows.find((r) => r.kind === "channel" && r.channelId === id);
      if (kind === "person") return rows.find(dmWith("people", id));
      return undefined;
    })
    .filter((r): r is ConversationRow => r !== undefined);
}

/** #general with nothing new in it: no unread message and no mention of me. */
export const isQuietGeneral = (r: ConversationRow) =>
  r.kind === "channel" && r.name === "general" && r.unread === 0 && r.mentions === 0;

/**
 * The rows without a quiet #general when `hide` (pure): a personal workspace while its person is the only member
 * leaves it out of the home's Recentes and of its "See all", as the web's sidebar does (ADR 0159). Every workspace has
 * one; with family in it, or something new there, it shows.
 */
export const withoutQuietGeneral = (rows: ConversationRow[], hide: boolean) =>
  hide ? rows.filter((r) => !isQuietGeneral(r)) : rows;

/**
 * The agents to start a conversation with, as rows: each a DM with no channel (`channelId: ""`), opened on press (a
 * pinned agent never talked to, on the home's strip). Agents hidden from me are left out, and so is any whose DM the
 * server wouldn't open for me (`opensDm`): one I only edit, or someone's private agent under a mere "Edit agents" (ADR
 * 0085 addendum of 2026-11-17).
 */
export function agentStarters(
  agents: readonly Pick<Agent, "id" | "name" | "handle" | "canTalk" | "canManage">[],
  hidden: ReadonlySet<string> = new Set(),
): ConversationRow[] {
  return agents
    .filter((a) => !hidden.has(a.id) && opensDm(a))
    .map((a) => ({
      kind: "dm" as const,
      key: `a:${a.id}`,
      channelId: "",
      with: { type: "agent" as const, id: a.id, name: a.name, handle: a.handle },
      last: null,
      at: null,
      unread: 0,
      working: false,
    }));
}

/**
 * The right hand's own row (ADR 0137), its field under Conversas' greeting and never among the list's rows: its DM, or
 * one to start (no channel yet); the other rows without it. No pin when there is none for this person (outside its
 * audience).
 */
export function rightHandPin(
  rows: ConversationRow[],
  agent: { id: string; name: string; handle: string } | undefined,
): { pin: ConversationRow | null; rows: ConversationRow[] } {
  if (!agent) return { pin: null, rows };
  const isIt = (r: ConversationRow) => r.kind === "dm" && r.with.type === "agent" && r.with.id === agent.id;
  return { pin: rows.find(isIt) ?? agentStarters([agent])[0] ?? null, rows: rows.filter((r) => !isIt(r)) };
}

/** Threads (pushed from You › Work): threads and missions, by latest activity. */
export const threadRows = (rows: ConversationRow[]) => rowsOfKind(rows, "threads");

/** The count on You › Work's Threads row: thread and mission rows with something unread (replies in threads I follow). */
export const unreadThreadCount = (rows: ConversationRow[]) => threadRows(rows).filter((r) => r.unread > 0).length;

/**
 * The sections the person collapsed, as remembered (anything unreadable: none), out of `keys`. Null `keys` takes any
 * ids: the groups of agents of every workspace share one list, so one workspace's toggles keep the others'.
 */
export function parseCollapsed<K extends string>(
  raw: string | null,
  keys: readonly K[] | null = HOME_SECTIONS as unknown as readonly K[],
): K[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return keys ? keys.filter((k) => v.includes(k)) : v.filter((k): k is K => typeof k === "string");
  } catch {
    return [];
  }
}

/** Collapses or opens a section (in the sections' order; with null `keys`, the others stay as they were). */
export function toggleCollapsed<K extends string>(
  list: readonly K[],
  key: K,
  keys: readonly K[] | null = HOME_SECTIONS as unknown as readonly K[],
): K[] {
  const on = list.includes(key);
  if (!keys) return on ? list.filter((k) => k !== key) : [...list, key];
  return keys.filter((k) => (k === key ? !on : list.includes(k)));
}

// ── Threads ─────────────────────────────────────────────────────────────────

/** Threads' collapsible sections, in order. */
export const THREAD_SECTIONS = ["missions", "threads"] as const;
export type ThreadSection = (typeof THREAD_SECTIONS)[number];

type ThreadRow = Extract<ConversationRow, { kind: "thread" | "mission" }>;

/**
 * Missões, then Threads, each by latest activity; empty ones left out. A closed thread goes after the open ones (the
 * row carries no "closed" mark: its place says it), and a finished mission after the live ones likewise.
 */
export function threadSections(rows: ConversationRow[]): { key: ThreadSection; rows: ThreadRow[] }[] {
  const all = threadRows(rows).filter((r): r is ThreadRow => r.kind === "thread" || r.kind === "mission");
  const over = (r: ThreadRow) =>
    r.kind === "thread" ? r.closed : r.mission?.status === "done" || r.mission?.status === "canceled";
  const settle = (list: ThreadRow[]) => [...list.filter((r) => !over(r)), ...list.filter(over)];
  return [
    { key: "missions" as const, rows: settle(all.filter((r) => r.kind === "mission")) },
    { key: "threads" as const, rows: settle(all.filter((r) => r.kind === "thread")) },
  ].filter((s) => s.rows.length > 0);
}

/** Where a mission stands, for its second line ("trabalhando…", "Esperando você", "Pausada", "Concluída"). */
export type MissionState = "working" | "waiting" | "paused" | "done" | "canceled" | "active" | "proposed";

export function missionState(r: Pick<ThreadRow, "working" | "needsYou" | "mission">): MissionState | null {
  const m = r.mission;
  if (!m) return null;
  if (m.status === "canceled") return "canceled";
  if (m.status === "done") return "done";
  if (m.status === "active" && r.working) return "working";
  if (m.waitingYou > 0 || r.needsYou) return "waiting";
  if (m.status === "paused") return "paused";
  if (m.status === "awaiting_close") return "done";
  return m.status === "proposed" ? "proposed" : "active";
}

/**
 * A Threads row's lines (`trowApp`): the faint line with what it is and where ("Missão · #canal", "Missão ·
 * Theo" in a DM, "Thread · #canal"); a mission's state and progress, or a thread's last reply; the badge (a
 * mission: what waits on you in it; a thread: unread).
 */
export function threadRowLines(r: ThreadRow, nameOf?: (who: { type: string; id: string | null }) => string) {
  const place = rowPlace(r, nameOf);
  const where = !place ? null : place.kind === "with" ? place.name : `#${place.name}`;
  const state = r.kind === "mission" ? missionState(r) : null;
  return {
    kind: r.kind === "mission" ? ("mission" as const) : ("thread" as const),
    where,
    state,
    progress: r.mission ? { done: r.mission.planDone, total: r.mission.planTotal } : null,
    badge: r.kind === "mission" ? (r.mission?.waitingYou ?? 0) : r.unread,
  };
}

// ── Esperando você (top of Conversas) ───────────────────────────────────────

/** Agents' questions still open in the inbox ("Pergunta"). */
export function openQuestions<T extends Pick<AppNotification, "kind" | "doneAt">>(items: T[]): T[] {
  return items.filter((n) => n.kind === "agent_question" && !n.doneAt);
}

/** Missions with a review or a decision you may act on, and how many items each has. */
export function missionsWaiting<T extends Pick<Mission, "canAct" | "pending">>(list: T[]): T[] {
  return list.filter((m) => m.canAct && m.pending.reviews + m.pending.decisions > 0);
}

export const missionWaitingItems = (m: Pick<Mission, "pending">) => m.pending.reviews + m.pending.decisions;

/** The count next to "Esperando você": requests, mission items and open questions. */
export function waitingTotal(input: {
  approvals: number;
  missions: Pick<Mission, "pending">[];
  questions: number;
}): number {
  return input.approvals + input.missions.reduce((n, m) => n + missionWaitingItems(m), 0) + input.questions;
}

// ── Conversas when it can't load ────────────────────────────────────────────

/**
 * Why Conversas didn't load (pure): no internet on the phone; the server answered its own check, so it is reachable
 * and the list failed for another reason (never "open Tailscale" then); off a tailnet, a server that worked before and
 * doesn't answer is down; else what its check says.
 */
export function serverTrouble(input: {
  offline: boolean;
  check: ServerCheck | null;
  tailnet: boolean;
}): { kind: "offline" } | { kind: "answered" } | { kind: "down" } | { kind: "problem"; problem: ServerProblem } {
  if (input.offline) return { kind: "offline" };
  if (input.check?.ok) return { kind: "answered" };
  const problem = input.check && !input.check.ok ? input.check.problem : "unreachable";
  if (problem === "unreachable" && !input.tailnet) return { kind: "down" };
  return { kind: "problem", problem };
}

/**
 * Conversas' two ways to list a team's conversations: by latest activity, or by the person's own sections (ADR 0260).
 * Stored as before (`sectors`), so the choice made on this phone stays.
 */
export type HomeView = "recent" | "sectors";

export const homeViewOf = (stored: string | null): HomeView => (stored === "sectors" ? "sectors" : "recent");

/**
 * What Conversas' view menu offers a team: Recentes, Seções and, once the person sees a sector, Setores. Setores is
 * Seções with the agents apart, in Agentes and a part per sector: the web's "Agentes na lista: Separados", picked here
 * with the view instead of in the settings (ADR 0260, addendum of 2026-12-17).
 */
export type HomeViewChoice = "recent" | "sections" | "bySector";

export const homeViewChoices = (hasSectors: boolean): HomeViewChoice[] =>
  hasSectors ? ["recent", "sections", "bySector"] : ["recent", "sections"];

/** The choice the menu checks. With no sector to show it is Seções, the agents among the people (`listedSectors`). */
export function homeViewChoiceOf(view: HomeView, agentsApart: boolean, hasSectors: boolean): HomeViewChoice {
  if (view === "recent") return "recent";
  return agentsApart && hasSectors ? "bySector" : "sections";
}

/**
 * What a choice changes: the view, kept on this phone, and where the agents are listed, the person's own on every device
 * (null: left as it is). Recentes leaves the agents' place alone. Seções puts the agents back with the people only where
 * Setores is offered, so picking it with no sector to show changes nothing on the web.
 */
export function pickHomeView(
  choice: HomeViewChoice,
  agentsApart: boolean,
  hasSectors: boolean,
): { view: HomeView; agentList: ChatAgentList | null } {
  if (choice === "recent") return { view: "recent", agentList: null };
  if (choice === "bySector") return { view: "sectors", agentList: agentsApart ? null : "sections" };
  return { view: "sectors", agentList: agentsApart && hasSectors ? "dms" : null };
}

/**
 * The sectors Seções lists the agents by, which is Setores: only with the agents apart and a sector to show. Otherwise
 * none, and the agents stay in Mensagens diretas as the menu's check says, even where the web lists them apart in a
 * workspace with no sector: the phone has no other way to put them back.
 */
export function listedSectors<T>(agentsApart: boolean, sectors: readonly T[] | undefined): readonly T[] | null {
  return agentsApart && sectors && sectors.length > 0 ? sectors : null;
}

/**
 * One part of Seções: Favoritos, one of the person's channel sections, the channels in none, the direct messages; with
 * the agents apart, Agentes and each sector too.
 */
export interface HomeSectorSection {
  /** Remembered collapsed by it: `section:<id>`, `sector:<id>`, or `favorites`, `channels`, `agents`, `dms`. */
  key: string;
  kind: "favorites" | "section" | "channels" | "agents" | "sector" | "dms";
  /** The section's or the sector's own (its name); null for the others. */
  group: { id: string; name: string } | null;
  rows: ConversationRow[];
}

/**
 * Seções, as the web's sidebar (ADR 0260): each of the person's own sections with its channels in their order, then
 * the channels in none, then Mensagens diretas with people and agents together, by latest activity. In Setores
 * (`sectors`: the workspace's sectors in their order, from `listedSectors`, ADR 0260's addendum of 2026-12-17) the DMs
 * with agents leave Mensagens diretas, as on the web with the agents apart: Agentes holds the ones in no sector, then
 * each sector its own, each by latest activity, and Mensagens diretas the people. `favorites` (the strip's rows, while
 * the strip is off) lead in a part of their own and leave the one they would sit in, as there. Threads and missions stay
 * in Recentes and Threads. An empty part is left out.
 */
export function sectorSections(
  rows: readonly ConversationRow[],
  sections: readonly { id: string; name: string; channelIds: readonly string[] }[],
  sectors: readonly { id: string; name: string; agentIds: readonly string[] }[] | null = null,
  favorites: readonly ConversationRow[] = [],
): HomeSectorSection[] {
  const led = new Set(favorites.map((r) => r.key));
  const ordered = recentRows([...rows]).filter((r) => !led.has(r.key));
  const channelRows = ordered.filter((r) => r.kind === "channel");
  const byId = new Map(channelRows.map((r) => [r.kind === "channel" ? r.channelId : "", r]));
  const placed = new Set<string>();
  const parts: HomeSectorSection[] = [{ key: "favorites", kind: "favorites", group: null, rows: [...favorites] }];
  for (const g of sections) {
    const mine = g.channelIds.flatMap((id) => {
      const r = byId.get(id);
      if (!r || placed.has(id)) return [];
      placed.add(id);
      return [r];
    });
    parts.push({ key: `section:${g.id}`, kind: "section", group: { id: g.id, name: g.name }, rows: mine });
  }
  parts.push({
    key: "channels",
    kind: "channels",
    group: null,
    rows: channelRows.filter((r) => r.kind === "channel" && !placed.has(r.channelId)),
  });
  const dms = ordered.filter((r) => r.kind === "dm");
  if (!sectors) {
    parts.push({ key: "dms", kind: "dms", group: null, rows: dms });
    return parts.filter((s) => s.rows.length > 0);
  }
  // An agent is in one sector at most; were it listed in two, the first holds it.
  const sectorOf = new Map<string, string>();
  for (const g of sectors) for (const id of g.agentIds) if (!sectorOf.has(id)) sectorOf.set(id, g.id);
  const agentOf = (r: ConversationRow) => (r.kind === "dm" && r.with.type === "agent" ? r.with.id : null);
  const agentDms = dms.filter((r) => agentOf(r) !== null);
  parts.push(
    {
      key: "agents",
      kind: "agents",
      group: null,
      rows: agentDms.filter((r) => !sectorOf.has(agentOf(r) ?? "")),
    },
    ...sectors.map(
      (g): HomeSectorSection => ({
        key: `sector:${g.id}`,
        kind: "sector",
        group: { id: g.id, name: g.name },
        rows: agentDms.filter((r) => sectorOf.get(agentOf(r) ?? "") === g.id),
      }),
    ),
    { key: "dms", kind: "dms", group: null, rows: dms.filter((r) => agentOf(r) === null) },
  );
  return parts.filter((s) => s.rows.length > 0);
}

/** The row shows an unread mark: something new, or a mention of me in a channel (muted too). */
export const hasUnreadMark = (r: ConversationRow) => r.unread > 0 || (r.kind === "channel" && r.mentions > 0);

/**
 * Closed, a section stays one line but keeps in sight what calls on the person (ADR 0260): its unread channels, an
 * agent at work or that wrote to them.
 */
export const keptWhenClosed = (r: ConversationRow) => hasUnreadMark(r) || (r.kind === "dm" && r.working === true);

/** A closed section's one count: its rows' numbers added up (`rowBadge`). */
export const closedUnread = (rows: readonly ConversationRow[]) => rows.reduce((n, r) => n + rowBadge(r).count, 0);
