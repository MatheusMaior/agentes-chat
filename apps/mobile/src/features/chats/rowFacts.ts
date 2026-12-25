import type { Message } from "@agenteschat/client";
import {
  threadWorkState,
  threadWorkTone,
  threadWorkWord,
  workForConversation,
  workLine,
  workTime,
} from "@agenteschat/client/lib/agent-work";
import { agentListTag } from "@agenteschat/client/lib/audience";
import { previewBody } from "@agenteschat/client/lib/message-body";
import { agentFaceWord } from "@agenteschat/client/lib/presence";
import { modeKey } from "@agenteschat/client/lib/workspace-mode";
import type { TFunction } from "i18next";
import { workTitle } from "../agents/work";
import { agentIntro } from "../chat/intent";
import type { Directory } from "../shared/hooks";
import type { PresenceOf } from "../status/hooks";
import { type ConversationRow, type LastLine, rowBadge, threadRowLines } from "./logic";
import type { RowState } from "./now";

/**
 * What a conversation's row says, as plain values: worked out once per screen from what the screen reads (who everyone
 * is, their presence, their work, one clock for the whole list), so each row is a memoized drawing of these and draws
 * again only when something it shows changed. Pure, so the tests read it as the row does.
 */

/** What a screen of rows reads once, for all of them. */
export interface RowContext {
  t: TFunction;
  locale: string;
  /** The list's one clock (a minute's tick): how long work has gone on, when a return comes. */
  now: number;
  dir: Pick<Directory, "agentById" | "nameOf">;
  presence: PresenceOf;
  /** A channel's name by id, for an agent's work in it. */
  channelName: (id: string) => string | undefined;
  /** The agents at work in a conversation (its threads' work too), from the list of who works now. */
  workingIn?: (channelId: string) => readonly string[];
  /** A role's name by id: a teammate's private agent a role answers for says whose it is ("de Engenharia"). */
  roleName?: (id: string) => string | undefined;
  /** The workspace, for the words that read its mode (ADR 0159). */
  org: Parameters<typeof modeKey>[0];
  /** A time as the lists say it ("9:41", "Ontem"). */
  short: (iso: string) => string;
  /** An agent's call in words ("In a call in #standup", `inCallWords`), null when it isn't in one. */
  inCall?: (agentId: string) => string | null;
  /** How many are in a channel's call now; 0 when none goes on there. */
  callIn?: (channelId: string) => number;
  /** Whether I am in a channel: it has a row of its own in the list. */
  joined?: (channelId: string) => boolean;
}

/**
 * How a state's word reads: `you`, what waits on you, in the ink and a step heavier; `on`, work going on, in the ink;
 * `quiet`, a wait that isn't yours. No colour in a list of conversations (ADR 0084 §40): the words say it.
 */
export type RowTone = "you" | "on" | "quiet";

/** The second line, by what it says. */
export type RowLine =
  /** What waits on you there, in words: who asks and for what (`lead`: "Tito espera seu ok:"), then the thing itself. */
  | { kind: "wait"; lead: string; text: string }
  /** A state in words and what follows it (` · 22 min`); a clock before a wait that isn't yours. */
  | { kind: "state"; clock: boolean; word: string; tone: RowTone; rest: string }
  /** Waiting for its offline computer: a clock and the words. */
  | { kind: "away"; text: string }
  /** What an agent is on. */
  | { kind: "doing"; text: string }
  /** In a call: the call's icon and the words. */
  | { kind: "call"; text: string }
  /** Words I left in its field (`lead`: "Rascunho:"). */
  | { kind: "draft"; lead: string; text: string }
  /** My message that waits for the connection: a clock and the message. */
  | { kind: "unsent"; text: string }
  /** The last message, with who said it (`lead`, empty in a DM's own words). */
  | { kind: "last"; lead: string; text: string };

export interface RowFacts {
  /** An agent's face: dozing while it waits for its computer, at work, or idle. */
  face: "idle" | "run" | "rest";
  /**
   * The agents at work whose faces wear their aura on the row (ADR 0084 §26), where `face` doesn't say it: a thread's
   * longest worker, whose face leads its row while it works, or a channel's agents at work in it, each in its group's
   * face. Empty for a DM and a mission (their face is the agent's).
   */
  working: readonly string[];
  /** The faint line over the name ("Missão · #canal"). */
  place: string | null;
  /** An agent's role (its Função, "Redator"), or whose it is ("de João") when it doesn't answer me: a tag by its name. */
  role: string | null;
  line: RowLine;
  /** What the second line says, for screen readers. */
  label: string;
  /** A face's presence in a word, and a person's status line, for screen readers. */
  presence: string | null;
  status: string | null;
  /** The number at the end: unread, mentions of me (`mention`), or what waits on me in a mission. */
  badge: number;
  mention: boolean;
  /** When it last moved, as the lists say it. */
  time: string | null;
}

/**
 * What an agent does for me, workspace-wide (ADR 0084 addendum), as its DM's row says it: whom it helps, where, what
 * waits on me, how long. What it waits on me for in another conversation of the list is said on that conversation's
 * row, not here too. Null: nothing, or not an agent's DM.
 */
function workInDm(r: ConversationRow, ctx: Pick<RowContext, "presence" | "joined">) {
  if (r.kind !== "dm" || r.with.type !== "agent") return null;
  const job = workForConversation(ctx.presence.agent(r.with.id)?.work, r.channelId);
  return job?.state === "you" && job.channelId !== r.channelId && ctx.joined?.(job.channelId ?? "") ? null : job;
}

/**
 * Whether something in a channel or a DM waits on me: what its row says as "Waiting for your ok" (`rowFacts`), read
 * with none of the words, so a list can ask it of every conversation (`filterRows`).
 */
export const waitsOnMe = (
  r: ConversationRow,
  state: RowState | undefined,
  ctx: Pick<RowContext, "presence" | "joined">,
): boolean => state?.kind === "waiting" || workInDm(r, ctx)?.state === "you";

/** One row's facts (`state`: what it says instead of its last message, from `indexRowStates`). */
export function rowFacts(r: ConversationRow, state: RowState | undefined, ctx: RowContext): RowFacts {
  const { t, locale, now, dir, presence, org } = ctx;
  const agentDm = r.kind === "dm" && r.with.type === "agent";
  const agentState = agentDm ? (state ?? null) : null;
  const waits = state?.kind === "waiting" ? state : null;
  // Presence and line (ADR 0084): the agent's from its work, the person's as they set it.
  const agentShown = r.kind === "dm" && agentDm ? presence.agent(r.with.id) : null;
  const personShown = r.kind === "dm" && !agentDm ? presence.person(r.with.id) : null;
  const agentLine = agentShown?.line ?? null;
  const presenceWord = agentShown
    ? agentFaceWord(t, agentShown.presence)
    : personShown
      ? t(`presence.${personShown.presence}`)
      : null;
  const work = workLine(
    t,
    locale,
    workInDm(r, ctx),
    { agentName: (id) => dir.agentById.get(id)?.name, channelName: ctx.channelName, here: null },
    now,
  );
  // In a call, that is what it does: said over its work, as the web's lists.
  // A channel with a call going on says so, with how many are in it: found from the list, not only from inside it.
  const inChannel = r.kind === "channel" ? (ctx.callIn?.(r.channelId) ?? 0) : 0;
  const call =
    r.kind === "dm" && agentDm
      ? (ctx.inCall?.(r.with.id) ?? null)
      : inChannel > 0
        ? t("call.people", { count: inChannel })
        : null;
  // Waiting for its offline computer: dozing, no working orbit (its run only waits).
  const away = agentState?.kind === "computer";
  const threadState = r.kind === "thread" && !r.closed ? threadWorkState(r) : null;
  const working =
    r.kind === "thread"
      ? threadState === "working"
      : r.kind !== "channel" && !away && (r.working || agentState?.kind === "working" || work?.tone === "working");
  // Who works in a thread (its longest worker) or a channel (each agent at work in it), by their faces.
  let atWork: readonly string[] = r.kind === "channel" ? (ctx.workingIn?.(r.channelId) ?? []) : [];
  const lines = r.kind === "thread" || r.kind === "mission" ? threadRowLines(r, dir.nameOf) : null;
  // The faint line of a thread or mission: what it is and where ("Missão · #canal").
  const place = lines
    ? [t(lines.kind === "mission" ? "mobile.chats.mission" : "mobile.chats.thread"), lines.where]
        .filter(Boolean)
        .join(" · ")
    : null;
  const own = rowBadge(r);

  const lastText = (last: LastLine | null) => {
    if (!last) return { who: "", text: "" };
    const who = last.name || (last.author ? dir.nameOf(last.author) : "");
    return { who, text: previewBody(t, last.text, last.meta ?? null, last.mediaKind, last.threadId) };
  };
  /**
   * A DM with nothing in it yet: who the agent is (as its first conversation says), or a word to start. A personal
   * workspace's agent is there for its person, not on a team (ADR 0159).
   */
  const introLine = (): string => {
    if (r.kind !== "dm") return "";
    const a = agentDm ? dir.agentById.get(r.with.id) : undefined;
    if (!a) return t("mobile.chats.sayHi", { name: r.with.name });
    const intro = agentIntro(a);
    return intro.kind === "what"
      ? intro.text
      : intro.kind === "role"
        ? t(modeKey(org, "mobile.chat.intent.roleIntro"), { role: intro.role })
        : t("mobile.chat.intent.noIntro");
  };

  // A thread's work, as the chip under its root says it: one state, and how long (ADR 0084 addendum).
  let line: RowLine;
  let label: string;
  if (waits?.title && !(r.kind === "thread" && r.closed)) {
    // In a DM the row is already the agent's: its name isn't said again.
    const who = agentDm || !waits.agentId ? "" : dir.nameOf({ type: "agent", id: waits.agentId });
    const lead = who
      ? t(`mobile.homeNow.waitLeadBy.${waits.wait}`, { name: who })
      : t(`mobile.homeNow.waitLead.${waits.wait}`);
    label = `${lead} ${waits.title}`;
    line = { kind: "wait", lead, text: waits.title };
  } else if (r.kind === "thread" && threadState) {
    const word = threadWorkWord(t, threadState, { at: r.laterAt, locale, now });
    const tone = threadWorkTone(threadState);
    // A return says when it comes, never for how long.
    const held = threadState === "later" ? null : workTime(locale, r.since, now);
    label = [word, held].filter(Boolean).join(" · ");
    if (tone === "working" && r.worker) atWork = [r.worker];
    line = {
      kind: "state",
      clock: tone === "neutral",
      word,
      tone: tone === "working" ? "on" : tone === "you" ? "you" : "quiet",
      rest: held ? ` · ${held}` : "",
    };
  } else if (lines?.state && lines.progress) {
    const progress = t("mobile.chats.missionProgress", lines.progress);
    const state = t(`mobile.chats.missionState.${lines.state}`);
    // No icon: at work, its agent's face wears its aura.
    label = `${state} · ${progress}`;
    line = {
      kind: "state",
      clock: false,
      word: state,
      tone: lines.state === "waiting" ? "you" : lines.state === "working" ? "on" : "quiet",
      rest: ` · ${progress}`,
    };
  } else if (call) {
    label = call;
    line = { kind: "call", text: call };
  } else if (work) {
    // The same words as the web's lists: the status, then its time.
    label = [work.text, work.time].filter(Boolean).join(" · ");
    line = {
      kind: "state",
      clock: false,
      word: work.text,
      tone: work.tone === "you" ? "you" : work.tone === "working" ? "on" : "quiet",
      rest: work.time ? ` · ${work.time}` : "",
    };
  } else if (waits) {
    // Asked with no words of its own: only that it waits.
    label = t(`mobile.homeNow.rowWait.${waits.wait}`);
    line = { kind: "state", clock: false, word: label, tone: "you", rest: "" };
  } else if (agentState?.kind === "computer") {
    label = t("mobile.outage.rowWaiting", { computer: agentState.computer });
    line = { kind: "away", text: label };
  } else if (agentLine && working) {
    // Its own line, or the one picked for its run, in place of the last message while it works (a line kept with
    // `minutes` after the run ended doesn't hide its reply).
    label = agentLine.text;
    line = { kind: "doing", text: agentLine.text };
  } else if (working && r.kind !== "mission") {
    const doing = agentState?.kind === "working" ? workTitle(t, agentState.work) : "";
    label = doing ? t("mobile.homeNow.doingLabel", { what: doing }) : t("mobile.chats.working");
    line = { kind: "doing", text: doing || t("mobile.chats.working") };
  } else {
    const last = lastText(r.last);
    const text =
      r.kind === "channel" ? last.text || r.topic || t("mobile.chats.channelEmpty") : r.last ? last.text : introLine();
    // In a DM the other side's own words need no "Ada:" before them (the row is already Ada's).
    const theirs = r.kind === "dm" && r.last?.author?.type === r.with.type && r.last.author.id === r.with.id;
    const lead = theirs ? "" : last.who;
    label = lead ? `${lead}: ${text}` : text;
    line = { kind: "last", lead, text };
  }
  if (r.kind === "thread" && r.closed) label = `${t("mobile.chats.closed")}, ${label}`;

  // Its role, or whose it is when it doesn't answer me (`agentListTag`).
  const dmAgent = agentDm ? dir.agentById.get(r.with.id) : undefined;
  return {
    face: away ? "rest" : working ? "run" : "idle",
    working: atWork,
    place,
    role: dmAgent
      ? agentListTag(t, dmAgent, {
          person: (id) => dir.nameOf({ type: "person", id }),
          role: (id) => ctx.roleName?.(id),
        }) || null
      : null,
    line,
    label,
    presence: presenceWord,
    status: personShown?.status?.text ?? null,
    badge: lines ? lines.badge : own.count,
    mention: !lines && own.mention,
    time: r.at ? ctx.short(r.at) : null,
  };
}

/** My last message in a conversation (its threads apart) that waits for the connection; null when none does. */
export const lastUnsent = <M extends Pick<Message, "channelId" | "threadId">>(
  waiting: readonly M[],
  { channelId, threadId }: { channelId: string; threadId: string | null },
): M | null => waiting.findLast((m) => m.channelId === channelId && m.threadId === threadId) ?? null;

/**
 * A row's facts with what is only on this phone over its last message: my message there that waits for the connection
 * (`unsent`, null when none does), else the words I left in its field (`draft`). What waits on me stays over a draft.
 */
export function withOwnWords(
  facts: RowFacts,
  { unsent, draft }: { unsent: string | null; draft: string },
  t: TFunction,
): RowFacts {
  if (unsent !== null) {
    const waits = t("mobile.chat.offlineWait");
    return {
      ...facts,
      line: { kind: "unsent", text: unsent || waits },
      label: [unsent, waits].filter(Boolean).join(". "),
    };
  }
  const { line } = facts;
  if (!draft || line.kind === "wait" || (line.kind === "state" && line.tone === "you")) return facts;
  const lead = t("mobile.chats.draft");
  const text = draft.replace(/\s+/g, " ").trim();
  return { ...facts, line: { kind: "draft", lead, text }, label: `${lead} ${text}` };
}

/**
 * What a line says, without what only ticks (how long something has gone on): when it changes, the line's words are new.
 */
export const lineWords = (line: RowLine): string =>
  line.kind === "state" ? line.word : "lead" in line ? `${line.lead} ${line.text}` : line.text;

/**
 * The mark a face on the pinned strip carries before its name, standing for its row's second line (the strip has no
 * room for the words): a small square while it waits on you, a clock for a wait elsewhere (its offline computer, a
 * return); none at work (the face wears its aura) or over a last message.
 */
export function faceMark(line: RowLine): "wait" | "clock" | null {
  if (line.kind === "wait") return "wait";
  if (line.kind === "away") return "clock";
  if (line.kind === "state") return line.tone === "you" ? "wait" : line.clock ? "clock" : null;
  return null;
}

/**
 * A screen can ask for the same conversation twice (pinned and recent), or redraw when a section folds.
 * Reuse the preview, time and accessibility words while the row, its state and the screen's inputs hold.
 * A new clock tick, directory, language or presence gets a new reader. Only retain the token, never the
 * old directory. Entries can disappear with the row, including old search results.
 */
export function createRowReader() {
  const kept = new WeakMap<ConversationRow, { token: symbol; state: RowState | undefined; facts: RowFacts }>();
  return (ctx: RowContext) => {
    const token = Symbol();
    return (row: ConversationRow, state?: RowState) => {
      const old = kept.get(row);
      if (old?.token === token && old.state === state) return old.facts;
      const next = rowFacts(row, state, ctx);
      const facts = old && samePlain(old.facts, next) ? old.facts : next;
      kept.set(row, { token, state, facts });
      return facts;
    };
  };
}

/** Two plain values (what the rows and their facts hold) equal all the way down. */
export function samePlain(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => samePlain(v, b[i]));
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((k) => k in right && samePlain(left[k], right[k]));
}

/**
 * `next` with the objects of `before` (by key) wherever nothing in them changed, and the map for the next time: a list
 * rebuilt on every change keeps the rows that didn't, so their memoized drawings stay as they are.
 */
export function reuseByKey<T extends { key: string }>(
  before: ReadonlyMap<string, T>,
  next: readonly T[],
  same: (a: T, b: T) => boolean = samePlain,
): { list: T[]; byKey: Map<string, T> } {
  const byKey = new Map<string, T>();
  const list = next.map((item) => {
    const old = before.get(item.key);
    const kept = old && same(old, item) ? old : item;
    byKey.set(item.key, kept);
    return kept;
  });
  return { list, byKey };
}
