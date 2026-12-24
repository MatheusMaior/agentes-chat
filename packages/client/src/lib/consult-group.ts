import type { TFunction } from "i18next";
import type { ConsultationCloseReason, MessageConsultation, RunConsultation, WorkView } from "../api/types";
import { consultationsOf } from "./consultations";
import { runErrorText } from "./errors";
import { clockAt } from "./format";
import { isMediaAfterReply } from "./media";
import { consultationOfNotice, noticeOf } from "./notices";
import { reachHandoffs } from "./reach";

/**
 * The questions an agent asked other agents in one turn, and the work it handed them, drawn as one slim row right
 * before the reply of that turn: the two faces with ⇄ between them and how long it took, several consulted agents
 * folded into the same row (ADR 0034, ADR 0095). What they said opens only on a click. The answers also arrive as
 * `consult_reply` notices; the ones a reply close by already stands for fold away (`consultNoticeFolds`), and the
 * working line leaves out what such a row already says (`consultsForLine`).
 */

/**
 * Where one question is. `waiting`: the consulted agent waits on a person; `offline`: for its computer or its AI
 * provider to come back, or its plan or budget to renew (still out, paused, on no one); `handedOn`: its part done, it
 * waits on agents it handed
 * some to; `queued`: its run waits for a worker. Closed: `answered`; `delivered`, a heads-up that needed no answer;
 * `noReply`, its run ended without replying; `stopped`, by a person; `neverStarted`, no run of it got going; `failed`
 * or `expired` otherwise.
 */
export type ConsultLineState =
  | "working"
  | "waiting"
  | "offline"
  | "handedOn"
  | "queued"
  | "answered"
  | "delivered"
  | "noReply"
  | "failed"
  | "stopped"
  | "neverStarted"
  | "expired";

const CLOSED_STATES: ReadonlySet<ConsultLineState> = new Set([
  "answered",
  "delivered",
  "noReply",
  "failed",
  "stopped",
  "neverStarted",
  "expired",
]);
/** It came back: closed, and not with what was asked for. */
export const closedState = (s: ConsultLineState) => CLOSED_STATES.has(s);
const cameBack = (s: ConsultLineState) => s === "answered" || s === "delivered";
const unfinished = (s: ConsultLineState) => closedState(s) && !cameBack(s);

/** How a failed or expired one ended, by its close reason: none says more than `failed` or `expired`. */
function endedState(reason: ConsultationCloseReason | null | undefined): ConsultLineState | null {
  if (reason === "no_reply") return "noReply";
  if (reason === "stopped" || reason === "chain_stopped") return "stopped";
  if (reason === "never_started" || reason?.startsWith("waited_")) return "neverStarted";
  return null;
}

/** Reloads the list this often while a question is out (a consulted agent that stops waiting sends no event). */
export const CONSULT_GROUP_POLL_MS = 10_000;

/** An opened question reloads this often while it's out: its agents' DM sends the page no events. */
export const CONSULT_CONVERSATION_POLL_MS = 4_000;

export function consultLineState(
  c: Pick<RunConsultation, "status" | "answer" | "expiresAt" | "waiting" | "closeReason">,
  now: number,
): ConsultLineState {
  // An answer kept from people (its run answers agents only) is still an answer.
  if (c.status === "answered") return c.closeReason === "delivered" ? "delivered" : "answered";
  if (c.status === "failed" || c.status === "expired") return endedState(c.closeReason) ?? c.status;
  // Past its deadline the worker closes it within a minute: show it as it will be.
  if (Date.parse(c.expiresAt) < now) return "expired";
  if (c.waiting === "computer" || c.waiting === "outage" || c.waiting === "plan" || c.waiting === "budget")
    return "offline";
  if (c.waiting === "agents") return "handedOn";
  if (c.waiting === "queued") return "queued";
  return c.waiting ? "waiting" : "working";
}

const isNote = (c: Pick<RunConsultation, "kind">) => c.kind === "note";

/** A question's words by its state, in the panel and on the phone's screen ("A Iris espera uma aprovação"). */
export function consultLineKey(state: ConsultLineState, c: Pick<RunConsultation, "waiting" | "kind">) {
  switch (state) {
    case "working":
      return "chat.consultGroup.working" as const;
    case "waiting":
      return c.waiting === "approval"
        ? ("chat.consultGroup.waitingApproval" as const)
        : ("chat.consultGroup.waitingInput" as const);
    case "offline":
      return c.waiting === "outage"
        ? ("chat.consultGroup.waitingProvider" as const)
        : c.waiting === "plan"
          ? ("chat.consultGroup.waitingPlan" as const)
          : c.waiting === "budget"
            ? ("chat.consultGroup.waitingBudget" as const)
            : ("chat.consultGroup.waitingComputer" as const);
    case "handedOn":
      return "chat.consultGroup.waitingAgents" as const;
    case "queued":
      return "chat.consultGroup.queued" as const;
    case "answered":
      return "chat.consultation.answered" as const;
    case "delivered":
      return "chat.consultation.delivered" as const;
    case "noReply":
      return "chat.consultation.noReply" as const;
    case "stopped":
      return "chat.consultation.stopped" as const;
    case "neverStarted":
      return "chat.consultation.neverStarted" as const;
    case "expired":
      return "chat.consultation.expired" as const;
    default:
      return isNote(c) ? ("chat.consultation.failedNote" as const) : ("chat.consultation.failed" as const);
  }
}

/** Over the asking agent's words: what it asked, or what it handed off ("Theo escreveu"). */
export const consultAskedKey = (c: Pick<RunConsultation, "kind">) =>
  isNote(c) ? ("chat.consultation.wrote" as const) : ("chat.consultation.asked" as const);

type PairKey = Pick<ConsultPairItem, "agentId" | "consultedAgentId" | "status">;

/**
 * An earlier exchange a later one between the same two may stand for: answered. One still out, or one that failed or
 * got no answer, keeps its own line, so a failure is never hidden behind a later exchange's state.
 */
export const foldsAway = (c: Pick<ConsultPairItem, "status">) => c.status === "answered";

/**
 * A run's questions as their rows: several agents asked at once share one row. A second question to the same agent
 * joins the row only once the earlier one was answered (`foldsAway`: the row says the newest, its dialog offers each
 * exchange); otherwise it is a row of its own.
 */
export function consultRows<T extends PairKey>(items: readonly T[]): T[][] {
  const rows: T[][] = [];
  for (const c of items) {
    const row = rows.find((r) => !r.some((x) => !foldsAway(x) && samePair(x, c)));
    if (row) row.push(c);
    else rows.push([c]);
  }
  return rows;
}

export const samePair = (
  a: Pick<ConsultPairItem, "agentId" | "consultedAgentId">,
  b: Pick<ConsultPairItem, "agentId" | "consultedAgentId">,
) => a.consultedAgentId === b.consultedAgentId && (!a.agentId || !b.agentId || a.agentId === b.agentId);

/** A row's items less the answered ones a later exchange between the same two stands for: what its line says. */
export const newestPerPair = <T extends PairKey>(items: readonly T[]): T[] =>
  items.filter((c, i) => !foldsAway(c) || !items.slice(i + 1).some((x) => samePair(x, c)));

/** The conversation's questions by the run that asked them, each run's oldest first. */
export function groupsByRun(list: readonly RunConsultation[]): Map<string, RunConsultation[]> {
  const out = new Map<string, RunConsultation[]>();
  for (const c of list) {
    const group = out.get(c.runId);
    if (group) group.push(c);
    else out.set(c.runId, [c]);
  }
  for (const group of out.values()) group.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
  return out;
}

export interface ConsultGroupSummary {
  total: number;
  /** Answered, failed or expired. */
  closed: number;
  answered: number;
  /** Some question is still out: the row counts what came back. */
  open: boolean;
  /** Some consulted agent waits on a person (one waiting for its computer doesn't count). */
  waiting: boolean;
}

export function consultGroupSummary(
  group: readonly Pick<RunConsultation, "status" | "answer" | "expiresAt" | "waiting" | "closeReason">[],
  now: number,
): ConsultGroupSummary {
  let closed = 0;
  let answered = 0;
  let waiting = false;
  for (const c of group) {
    const s = consultLineState(c, now);
    if (cameBack(s)) answered++;
    if (closedState(s)) closed++;
    if (s === "waiting") waiting = true;
  }
  return { total: group.length, closed, answered, open: closed < group.length, waiting };
}

/**
 * One question as the pair row reads it: the run's list has it whole; a reply's `meta.consulted` entry or an
 * answer's notice is closed and carries no times (`pairItemOf`).
 */
export type ConsultPairItem = Pick<
  RunConsultation,
  | "id"
  | "kind"
  | "consultedAgentId"
  | "status"
  | "waiting"
  | "question"
  | "answer"
  | "expiresAt"
  | "waitingSince"
  | "closeReason"
  | "failure"
> & {
  agentId?: string;
  /** The consulted agent's run, from the list: whose card here waits on the reader. */
  consultedRunId?: string | null;
  createdAt: string | null;
  answeredAt: string | null;
};

export const pairItemOf = (c: MessageConsultation): ConsultPairItem => ({
  id: c.consultationId,
  kind: c.kind,
  consultedAgentId: c.agentId,
  status: c.status,
  waiting: null,
  question: c.question,
  answer: c.answer,
  expiresAt: "",
  createdAt: null,
  answeredAt: null,
});

/** A handed work as its dialog's choice, until the conversation's list has its question whole. Null: an older server. */
export function workPairItem(w: WorkView): ConsultPairItem | null {
  if (!w.handedBy) return null;
  return {
    id: w.handedBy.consultationId,
    kind: "note",
    agentId: w.handedBy.agentId,
    consultedAgentId: w.agentId,
    status: w.status === "done" ? "answered" : w.status === "queued" || w.status === "live" ? "open" : "failed",
    waiting: null,
    question: w.title,
    answer: null,
    expiresAt: "9999-12-31T00:00:00Z",
    createdAt: w.startedAt,
    answeredAt: w.finishedAt,
  };
}

const CLOSED_STATUSES: ReadonlySet<string> = new Set(["answered", "expired", "failed"]);

/** Where an agent's @mention that woke another was written: its line opens it there. */
export interface TalkMention {
  channelId: string;
  threadId: string | null;
  messageId: string;
}

/**
 * Another agent's request in the DM of the agent it went to (a `hand_off` notice, packages/engine/src/consultations.ts
 * `traceHandOff`): the agent that asked, the channel where the person asked it (none for a DM), and the pair row it
 * draws there, which opens the exchange. `mention`: it was an @mention in a channel (`traceMention`), opened where it
 * was written; its item's id is no consultation's. Null for any other message.
 */
export function handOffOf(
  meta: Record<string, unknown> | undefined,
): { askerId: string; askedIn: string | null; item: ConsultPairItem; mention: TalkMention | null } | null {
  const notice = noticeOf(meta);
  const r = notice?.kind === "hand_off" ? notice.refs : null;
  const mention =
    r?.mention && r.mentionIn
      ? { channelId: r.mentionIn, threadId: r.mentionThread ?? null, messageId: r.mention }
      : null;
  const id = r?.consultationId ?? (mention ? `mention:${mention.messageId}` : null);
  if (!id || !r?.askerAgentId || !r.agentId) return null;
  const status = r.status && CLOSED_STATUSES.has(r.status) ? (r.status as ConsultPairItem["status"]) : "open";
  return {
    askerId: r.askerAgentId,
    askedIn: r.askedIn ?? null,
    mention,
    item: {
      id,
      kind: r.kind === "note" ? "note" : "question",
      consultedAgentId: r.agentId,
      status,
      waiting: null,
      question: r.question ?? "",
      // The row never shows the answer (it opens with the exchange): only that one came.
      answer: status === "answered" ? "…" : null,
      // Its row says nothing while it is out, so no deadline counts down here.
      expiresAt: "9999-12-31T00:00:00Z",
      createdAt: r.createdAt ?? null,
      answeredAt: r.answeredAt ?? null,
    },
  };
}

/** The short word after the names while one question is out ("perguntando 42 s"). */
function pairOpenKey(state: ConsultLineState, c: ConsultPairItem) {
  switch (state) {
    case "waiting":
      return c.waiting === "approval"
        ? ("chat.consultPair.waitingApproval" as const)
        : ("chat.consultPair.waitingInput" as const);
    case "offline":
      return c.waiting === "outage"
        ? ("chat.consultPair.waitingProvider" as const)
        : c.waiting === "plan"
          ? ("chat.consultPair.waitingPlan" as const)
          : c.waiting === "budget"
            ? ("chat.consultPair.waitingBudget" as const)
            : ("chat.consultPair.waitingComputer" as const);
    case "handedOn":
      return "chat.consultPair.handedOn" as const;
    case "queued":
      return "chat.consultPair.queued" as const;
    default:
      return isNote(c) ? ("chat.consultPair.working" as const) : ("chat.consultPair.asking" as const);
  }
}

/** What waits on the person reading: the consulted agent's card here is theirs to decide or answer. */
export type ConsultYours = "approval" | "answer";

export interface ConsultPair {
  /** The consulted agents, each once, in the order asked; `off`: it didn't answer (its face dims). */
  faces: { agentId: string; off: boolean }[];
  /** The question a click opens: the first still out, else the first. */
  opens: string;
  /** What the slot after the names says, if anything: "perguntando", "1 de 3 responderam", "não respondeu". */
  word: {
    key:
      | ReturnType<typeof pairOpenKey>
      | "chat.consultPair.waitingYourApproval"
      | "chat.consultPair.waitingYourAnswer"
      | ReturnType<typeof endedPairKey>
      | "chat.consultPair.someAnswered";
    values?: { done: number; total: number };
  } | null;
  /**
   * `live`: some question is still out and at work (accent, the clock ticks); `you`: it waits on the person reading
   * (amber); `wait`: it waits on someone or something else (quiet); `bad`: some went unanswered.
   */
  tone: "live" | "you" | "wait" | "bad" | null;
  /**
   * How long it took, or has been out while live (while one waits, how long it has waited); null without times (a
   * reply's `meta.consulted`).
   */
  seconds: number | null;
}

/**
 * The pair row of a run's questions: "Theo ⇄ Atlas · 2 min", "Theo ⇄ Atlas e mais 2 · 1 de 3 42 s". `askerId`: the
 * row's asker; in an exchange the other agent may have asked it too, and its face is still the other agent's.
 * `yours`: one question out whose consulted agent has a card here waiting on the person reading (it wins over the
 * list, which may not have heard the run park yet).
 */
export function consultPair(
  group: readonly ConsultPairItem[],
  now: number,
  askerId?: string,
  yours?: ConsultYours | null,
): ConsultPair | null {
  const first = group[0];
  if (!first) return null;
  const states = group.map((c) => consultLineState(c, now));
  const other = (c: ConsultPairItem) =>
    askerId && c.agentId && c.consultedAgentId === askerId ? c.agentId : c.consultedAgentId;
  const off = new Map<string, boolean>();
  group.forEach((c, i) => {
    off.set(other(c), unfinished(states[i] ?? "working"));
  });
  const faces = [...off].map(([agentId, o]) => ({ agentId, off: o }));
  const summary = consultGroupSummary(group, now);
  const starts = group.map((c) => (c.createdAt ? Date.parse(c.createdAt) : Number.NaN));
  const start = Math.min(...starts);
  const out = group.findIndex((_, i) => !closedState(states[i] ?? "answered"));
  const opens = group[out]?.id ?? first.id;
  if (summary.open) {
    const state = states[0] ?? "working";
    const one = group.length === 1;
    const you = one ? (yours ?? null) : null;
    const waits = one && !you && (["waiting", "offline", "handedOn", "queued"] as const).some((s) => s === state);
    // While it waits, the clock counts the wait (the bar and the lists say the same).
    const waited = (you || waits) && first.waitingSince ? Date.parse(first.waitingSince) : Number.NaN;
    const from = Number.isNaN(waited) ? start : waited;
    return {
      faces,
      opens,
      word: you
        ? { key: you === "approval" ? "chat.consultPair.waitingYourApproval" : "chat.consultPair.waitingYourAnswer" }
        : one
          ? { key: pairOpenKey(state, first) }
          : { key: "chat.consultPair.someAnswered", values: { done: summary.answered, total: summary.total } },
      tone: you ? "you" : waits ? "wait" : "live",
      seconds: Number.isNaN(from) ? null : Math.max(1, Math.round((now - from) / 1000)),
    };
  }
  const ends = group.map((c) => (c.answeredAt ? Date.parse(c.answeredAt) : Number.NaN));
  const end = Math.max(...ends);
  const seconds = Number.isNaN(start) || Number.isNaN(end) ? null : Math.max(1, Math.round((end - start) / 1000));
  const only = group.length === 1 ? (states[0] ?? null) : null;
  if (summary.answered === summary.total) {
    // A note that needed no answer says so: no answer is behind it.
    const word = only === "delivered" ? { key: "chat.consultPair.delivered" as const } : null;
    return { faces, opens, word, tone: null, seconds };
  }
  return {
    faces,
    opens,
    word: only
      ? { key: endedPairKey(only, first) }
      : { key: "chat.consultPair.someAnswered", values: { done: summary.answered, total: summary.total } },
    tone: "bad",
    seconds: null,
  };
}

/**
 * The questions a reply in view shows: those of runs with a message (or a live row) loaded here. A notice
 * whose asking reply isn't loaded (further up, not paged in yet) keeps its own row, so no answer goes unseen.
 */
export function shownConsultations(
  list: readonly RunConsultation[],
  runsInView: ReadonlySet<string>,
): ReadonlySet<string> {
  return new Set(list.flatMap((c) => (runsInView.has(c.runId) ? [c.id] : [])));
}

/** A `consult_reply` notice whose question a reply here already shows with its answer: not drawn again. */
export function foldsNotice(meta: Record<string, unknown> | undefined, shown: ReadonlySet<string>): boolean {
  const notice = noticeOf(meta);
  if (notice?.kind !== "consult_reply") return false;
  const id = notice.refs.consultationId;
  return Boolean(id && shown.has(id));
}

/** One agent a group's row stands for, as its dialog offers it: the question that opens its exchange, and its state. */
export interface ConsultChoice {
  agentId: string;
  /** The first of its questions still out, else its first. */
  opens: string;
  /** Where its questions stand, the one still out first. */
  state: ConsultLineState;
  item: ConsultPairItem;
}

/**
 * The agents a row of several asked, each once, in the order asked (the row's faces), so its dialog reaches every
 * exchange. `askerId`: the row's asker; in an exchange the other agent may have asked too.
 */
export function consultChoices(group: readonly ConsultPairItem[], now: number, askerId?: string): ConsultChoice[] {
  // The same two talked more than once: one choice per exchange ("Pergunta 17:17", "Tarefa 19:31").
  if (byExchange(group))
    return group.map((c) => ({
      agentId: askerId && c.agentId && c.consultedAgentId === askerId ? c.agentId : c.consultedAgentId,
      opens: c.id,
      state: consultLineState(c, now),
      item: c,
    }));
  const out = new Map<string, ConsultChoice>();
  // The asker's own questions come first, so the exchange opens on one it asked and its dialog keeps naming it.
  const rank = (c: ConsultPairItem, s: ConsultLineState) =>
    (askerId && c.agentId && c.agentId !== askerId ? 2 : 0) + (closedState(s) ? 1 : 0);
  for (const c of group) {
    const agentId = askerId && c.agentId && c.consultedAgentId === askerId ? c.agentId : c.consultedAgentId;
    const state = consultLineState(c, now);
    const had = out.get(agentId);
    if (!had || rank(c, state) < rank(had.item, had.state)) out.set(agentId, { agentId, opens: c.id, state, item: c });
  }
  return [...out.values()];
}

/**
 * The agent every question of a row shares: their asker, or, for a line of several agents asking one ("Theo and Iris
 * ⇄ Atlas"), the one they asked, so its dialog offers one choice per asker (`consultChoices`).
 */
export function consultPivot(
  items: readonly Pick<ConsultPairItem, "agentId" | "consultedAgentId">[],
): string | undefined {
  const first = items[0];
  if (!first) return undefined;
  if (items.every((i) => i.agentId === first.agentId)) return first.agentId;
  return items.every((i) => i.consultedAgentId === first.consultedAgentId) ? first.consultedAgentId : first.agentId;
}

/** A group that holds two or more exchanges between the same two agents: its dialog offers each exchange. */
export const byExchange = (group: readonly PairKey[]) => newestPerPair(group).length < group.length;

/** An exchange's choice in a dialog `byExchange`: "Pergunta 17:17", "Tarefa 19:31". */
export const consultExchangeKey = (c: Pick<ConsultPairItem, "kind">) =>
  isNote(c) ? ("chat.consultPair.exchangeNote" as const) : ("chat.consultPair.exchangeQuestion" as const);

/**
 * A dialog choice's words: the agent's name; with several exchanges between the same two, the exchange ("Pergunta
 * 17:17"), named too when the row mixes agents ("Theo · Pergunta 17:17"), so no two choices read the same.
 */
export function consultChoiceLabel(
  t: TFunction,
  locale: string,
  ch: ConsultChoice,
  choices: readonly ConsultChoice[],
  nameOf: (agentId: string) => string,
): string {
  if (!byExchange(choices.map((x) => x.item))) return nameOf(ch.agentId);
  const time = ch.item.createdAt ? clockAt(locale, ch.item.createdAt) : "";
  const exchange = t(consultExchangeKey(ch.item), { time }).trim();
  return new Set(choices.map((x) => x.agentId)).size > 1
    ? t("chat.consultPair.exchangeOf", { name: nameOf(ch.agentId), exchange })
    : exchange;
}

/**
 * A line's exchanges for its dialog, in the line's order: as the conversation's list has them now, else as the line
 * had them (`own`: one past the list's end, or while the list loads), so every exchange it stands for has its choice.
 */
export const lineItems = (
  ids: readonly string[],
  listed: readonly ConsultPairItem[] | undefined,
  own: (id: string) => ConsultPairItem | undefined,
): ConsultPairItem[] => ids.flatMap((id) => listed?.find((c) => c.id === id) ?? own(id) ?? []);

/** The choice a question of the group belongs to: its own, else the agent it was asked of, or that asked it back. */
export function consultChoiceOf(choices: readonly ConsultChoice[], group: readonly ConsultPairItem[], id: string) {
  const c = group.find((x) => x.id === id);
  return (
    choices.find((ch) => ch.opens === id) ??
    choices.find((ch) => c !== undefined && (c.consultedAgentId === ch.agentId || c.agentId === ch.agentId))
  );
}

/**
 * A choice's short word: "respondeu", "trabalhando", "esperando aprovação", "não respondeu". The word sits beside the
 * asked agent's own name, where "perguntando" would read as that agent asking.
 */
export function consultChoiceKey(state: ConsultLineState, c: ConsultPairItem) {
  if (state === "answered") return "chat.consultPair.answered" as const;
  if (closedState(state)) return endedPairKey(state, c);
  const key = pairOpenKey(state, c);
  return key === "chat.consultPair.asking" ? ("chat.consultPair.working" as const) : key;
}

/** The short word of one that closed with no answer: "entregue", "terminou sem responder", "parou", "não começou", "não terminou". */
function endedPairKey(state: ConsultLineState, c: Pick<ConsultPairItem, "kind">) {
  if (state === "delivered") return "chat.consultPair.delivered" as const;
  if (state === "noReply") return "chat.consultPair.noReply" as const;
  if (state === "stopped") return "chat.consultPair.stopped" as const;
  if (state === "neverStarted") return "chat.consultPair.neverStarted" as const;
  return isNote(c) ? ("chat.consultPair.notFinished" as const) : ("chat.consultPair.noAnswer" as const);
}

const WAITED_KEYS = {
  waited_computer: "chat.consultReason.waitedComputer",
  waited_plan: "chat.consultReason.waitedPlan",
  waited_ai: "chat.consultReason.waitedAi",
  waited_work: "chat.consultReason.waitedWork",
} as const;

/**
 * Why one closed without what was asked for, in the reader's words, and the way out: talk to the agent that asked
 * (`asker`, its name), unless a person stopped it on purpose. Null when it came back, or the server said nothing.
 */
export function consultReasonText(
  t: TFunction,
  c: Pick<ConsultPairItem, "closeReason" | "failure">,
  asker: string,
): string | null {
  const say = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const reason = c.closeReason;
  if (!reason || reason === "delivered") return null;
  if (reason === "stopped") return say("chat.consultReason.stopped");
  if (reason === "chain_stopped") return say("chat.consultReason.chainStopped");
  const why =
    reason === "run_failed"
      ? (runErrorText(t, c.failure?.errorCode, c.failure?.errorParams) ?? say("agentPage.activity.errors.unknown"))
      : reason === "no_reply"
        ? say("chat.consultReason.noReply")
        : reason in WAITED_KEYS
          ? say(WAITED_KEYS[reason as keyof typeof WAITED_KEYS])
          : say("chat.consultReason.neverStarted");
  return say("chat.consultReason.again", { why, name: asker });
}

/**
 * Whom the team's right hand worked for when another agent asked it, and whose AI it took (`thoughtWith`), as one
 * quiet line: "for Walter · Ada's Grok". `nameOf`: a person's first name as the viewer's directory has it; a name it
 * lacks is left out, never guessed. Null when the server said nothing.
 */
export function thoughtWithLine(
  t: TFunction,
  took: RunConsultation["thoughtWith"],
  nameOf: (userId: string) => string | undefined,
): string | null {
  if (!took) return null;
  const say = t as unknown as (key: string, options?: Record<string, unknown>) => string;
  const person = took.personId ? nameOf(took.personId) : undefined;
  const who = took.personId
    ? person
      ? say("chat.consultWho.for", { name: person })
      : null
    : say("chat.consultWho.nobody");
  // Their own plan: "for Walter · Grok", the name said once.
  const owner = took.planOwnerId && took.planOwnerId !== took.personId ? nameOf(took.planOwnerId) : undefined;
  const ai = took.plan
    ? owner
      ? say("chat.consultWho.planOf", { plan: took.plan, owner })
      : took.plan
    : say("chat.consultWho.key");
  return [who, ai].filter(Boolean).join(" · ");
}

/**
 * How many rows away the reply that asked may sit and still stand in for the rest: an answer's notice that close
 * to it folds away, and with it among the last rows the working line doesn't repeat its questions. About what a
 * phone shows above the box: farther up, a person reading the newest messages doesn't see the row.
 */
export const CONSULT_NEAR_ROWS = 3;

/** A row of the conversation as drawn, in order: a message (a notice too). */
export interface ConsultRow {
  id: string;
  agentRunId?: string | null;
  meta?: Record<string, unknown>;
  /** Work its run handed over: each one's line under it says how its hand-off ended. */
  handedWorks?: readonly { handedBy?: { consultationId: string } | null }[] | null;
}

/**
 * How an answer's `consult_reply` notice draws: not at all (the reply that asked is close and shows the answer),
 * one line leading to that reply when it is farther up ("Atlas respondeu à pergunta da Ada · Ver": the answer
 * arriving still leaves a sign where the person reads), or its own row when that reply isn't here.
 */
export type ConsultNoticeFold =
  | { fold: "hide" }
  | { fold: "card" }
  | {
      fold: "line";
      consultation: RunConsultation;
      /** The asking run's message nearest the notice: "Ver" goes there and opens the row. */
      messageId: string;
    };

const NO_RUNS: ReadonlySet<string> = new Set();

/**
 * Where each asking run sits among the rows people see. A notice whose answer a reply here shows takes no row
 * (hidden, or one line): answers to several questions in a row don't push their reply away.
 */
/**
 * Which of a run's messages draws its row: the web draws it on the run's last message, the phone on its first
 * (its rows don't know their neighbours, `firstOfRun`). Distances and "Ver" go to that one message.
 */
export type ConsultAnchor = "first" | "last";

function consultLayout(
  rows: readonly ConsultRow[],
  list: readonly RunConsultation[],
  live: ReadonlySet<string>,
  anchor: ConsultAnchor,
) {
  const byId = new Map(list.map((c) => [c.id, c] as const));
  const shown = shownConsultations(list, new Set([...live, ...rows.flatMap((r) => r.agentRunId ?? [])]));
  /** Each run's rows: its place among the rows people see, and the message. */
  const places = new Map<string, { at: number; id: string }[]>();
  /** Answers' notices, each between the rows `at - 1` and `at`; `consultation` null: it draws its own row. */
  const notices: { id: string; at: number; consultation: RunConsultation | null }[] = [];
  let count = 0;
  for (const row of rows) {
    const notice = noticeOf(row.meta);
    if (notice?.kind === "consult_reply") {
      const consultation = byId.get(notice.refs.consultationId ?? "") ?? null;
      const folds = consultation !== null && foldsNotice(row.meta, shown);
      notices.push({ id: row.id, at: count, consultation: folds ? consultation : null });
      if (folds) continue;
    }
    if (row.agentRunId) {
      const own = places.get(row.agentRunId);
      if (own) own.push({ at: count, id: row.id });
      else places.set(row.agentRunId, [{ at: count, id: row.id }]);
    }
    count++;
  }
  // Only the message that draws the row counts: a run that posted several shows its questions on one of them.
  for (const [runId, own] of places) {
    const one = anchor === "first" ? own[0] : own.at(-1);
    if (one) places.set(runId, [one]);
  }
  return { count, places, notices };
}

/**
 * How each answer's notice draws here (every `consult_reply` row, by message id). `rows`: the conversation's
 * messages in order; `live`: the runs drawn as live rows under them (at the end, where the newest answers land:
 * their notices fold); `anchor`: the run's message that draws its row. Close is `CONSULT_NEAR_ROWS` rows at most,
 * on either side.
 */
export function consultNoticeFolds(
  rows: readonly ConsultRow[],
  list: readonly RunConsultation[],
  live: ReadonlySet<string> = NO_RUNS,
  anchor: ConsultAnchor = "last",
): Map<string, ConsultNoticeFold> {
  const out = new Map<string, ConsultNoticeFold>();
  const { places, notices } = consultLayout(rows, list, live, anchor);
  // A hand-off's end is said once, on its line under the reply that handed it.
  const handed = new Set(rows.flatMap((r) => (r.handedWorks ?? []).flatMap((w) => w.handedBy?.consultationId ?? [])));
  for (const r of handed.size === 0 ? [] : rows) {
    const notice = noticeOf(r.meta);
    if (notice?.kind === "consult_reply" && handed.has(notice.refs.consultationId ?? ""))
      out.set(r.id, { fold: "hide" });
  }
  for (const n of notices) {
    if (out.has(n.id)) continue;
    const c = n.consultation;
    if (!c) {
      out.set(n.id, { fold: "card" });
      continue;
    }
    if (live.has(c.runId)) {
      out.set(n.id, { fold: "hide" });
      continue;
    }
    let near: { distance: number; id: string } | null = null;
    for (const p of places.get(c.runId) ?? []) {
      const distance = p.at < n.at ? n.at - p.at : p.at - n.at + 1;
      if (!near || distance < near.distance) near = { distance, id: p.id };
    }
    if (!near) out.set(n.id, { fold: "card" });
    else if (near.distance <= CONSULT_NEAR_ROWS) out.set(n.id, { fold: "hide" });
    else out.set(n.id, { fold: "line", consultation: c, messageId: near.id });
  }
  return out;
}

/**
 * The asking runs whose row shows their questions near the end of the conversation, right above the working
 * line: a reply among the last `CONSULT_NEAR_ROWS` rows, or a live row.
 */
export function consultBlocksNearEnd(
  rows: readonly ConsultRow[],
  list: readonly RunConsultation[],
  live: ReadonlySet<string> = NO_RUNS,
  anchor: ConsultAnchor = "last",
): Set<string> {
  const asked = new Set(list.map((c) => c.runId));
  const out = new Set([...live].filter((runId) => asked.has(runId)));
  const { count, places } = consultLayout(rows, list, live, anchor);
  for (const [runId, own] of places) {
    const last = own.at(-1);
    if (asked.has(runId) && last && count - last.at <= CONSULT_NEAR_ROWS) out.add(runId);
  }
  // A work's line is under its run's last message, wherever the run's pair row is.
  const handed = new Set(rows.flatMap((r) => (r.agentRunId && r.handedWorks?.length ? [r.agentRunId] : [])));
  if (anchor === "first" && handed.size > 0)
    for (const runId of consultBlocksNearEnd(rows, list, live)) if (handed.has(runId)) out.add(runId);
  return out;
}

/**
 * The live questions the working line still says ("Dev está perguntando ao Infra… 0:41"): not those of a run whose
 * row, near the end, shows every question with where it is and its clock. The asker's own work stays on the
 * line. With the reply farther up or not loaded, the line is the only sign that a question is out.
 */
export function consultsForLine<T extends { runId: string }>(live: T[], blocks: ReadonlySet<string>): T[] {
  return blocks.size === 0 ? live : live.filter((c) => !blocks.has(c.runId));
}

/** A stored card's id that opens the two agents' conversation: not the stand-in `consultationsOf` makes for none. */
export const openableConsultation = (id: string | null | undefined) => (id && !id.includes(":") ? id : null);

/** Seconds since the question went out (while open) or until it closed. */
export function consultSeconds(c: RunConsultation, now: number): number {
  const end = c.answeredAt ? Date.parse(c.answeredAt) : now;
  return Math.max(0, Math.round((end - Date.parse(c.createdAt)) / 1000));
}

/**
 * The reply that shows its run's questions when a run posted several (the phone's rows don't know their
 * neighbours): the run's first message, which stays first as later ones arrive.
 */
export function firstOfRun(
  messages: readonly { id: string; agentRunId?: string | null; createdAt: string }[],
  runId: string,
): string | null {
  let first: { id: string; createdAt: string } | null = null;
  for (const m of messages)
    if (m.agentRunId === runId && (!first || Date.parse(m.createdAt) < Date.parse(first.createdAt))) first = m;
  return first?.id ?? null;
}

/**
 * Where "Ver" on an answer's line goes on the phone: the message that draws the asking run's row (its first,
 * `firstOfRun`), not the run's message nearest the notice when the run posted several; that one if none of the
 * run's messages is among `messages`.
 */
export function consultLineTarget(
  messages: readonly { id: string; agentRunId?: string | null; createdAt: string }[],
  fold: Extract<ConsultNoticeFold, { fold: "line" }>,
): string {
  return firstOfRun(messages, fold.consultation.runId) ?? fold.messageId;
}

/** A message as `relayedAnswers` reads it: who wrote it, its words, its run. */
export interface RelayRow extends ConsultRow {
  author: { type: string; id: string | null };
  body: string;
}

/** A consulted agent's words, passed on by the agent that asked it: drawn as the quote at the top of that message. */
export interface RelayedAnswer<T extends RelayRow = RelayRow> {
  /** The consulted agent's message, no longer drawn on its own. */
  message: T;
  consultation: RunConsultation;
}

/** What a consulted run posts for the person rather than for the agent that asked: a request, a file, a card. */
const FOR_PEOPLE = ["approvalId", "question", "secretRequest", "notice", "files", "artifacts", "media", "actionCard"];

/** Words only, nothing the person acts on or opens: they can go into the asker's quote. */
const relayable = (row: RelayRow) =>
  row.author.type === "agent" && row.body.trim() !== "" && !FOR_PEOPLE.some((key) => row.meta?.[key] !== undefined);

/**
 * A consulted agent's words posted here (its run answers a question another agent asked from here,
 * `consultedRunId`): agents' talk never takes a row of its own in a person's conversation. The agent that asked
 * passes them on in its next message close below (`CONSULT_NEAR_ROWS`): that message opens with them as a quote,
 * which opens the two agents' conversation (where the words stay whole). With no such message (not yet, or farther
 * away) the first of that question's words is its slim pair row (`standIns`), opening the same conversation, and the
 * rest draw nothing. Requests, files and cards the consulted run posts are for the person and always stay.
 * `rows`: the conversation's messages in order. `relays`: by the asker's message id; `relayed`: every folded id;
 * `standIns`: by message id, the question whose pair row takes that message's place.
 */
export function relayedAnswers<T extends RelayRow>(
  rows: readonly T[],
  list: readonly RunConsultation[],
): { relays: Map<string, RelayedAnswer<T>>; relayed: Set<string>; standIns: Map<string, RunConsultation> } {
  const relays = new Map<string, RelayedAnswer<T>>();
  const relayed = new Set<string>();
  const standIns = new Map<string, RunConsultation>();
  if (list.length === 0) return { relays, relayed, standIns };
  // Latest first, as the server lists them: a run answering two questions answers the latest.
  const byRun = new Map<string, RunConsultation>();
  for (const c of list) if (c.consultedRunId && !byRun.has(c.consultedRunId)) byRun.set(c.consultedRunId, c);
  const stood = new Set<string>();
  for (const [at, row] of rows.entries()) {
    const c = row.agentRunId ? byRun.get(row.agentRunId) : undefined;
    if (!c || !relayable(row)) continue;
    relayed.add(row.id);
    const asker = rows
      .slice(at + 1, at + 1 + CONSULT_NEAR_ROWS)
      .find((r) => r.author.type === "agent" && r.author.id === c.agentId && r.body.trim() !== "" && !noticeOf(r.meta));
    if (asker) {
      // Two in a row before the same message: it quotes the later one, and the conversation holds both.
      relays.set(asker.id, { message: row, consultation: c });
    } else if (!stood.has(c.id)) {
      stood.add(c.id);
      standIns.set(row.id, c);
    }
  }
  return { relays, relayed, standIns };
}

/** A message as `placeConsults` reads it, with the works the server put on it (the run's last message of its page). */
export interface PlacedRow extends RelayRow {
  handedWorks?: readonly WorkView[] | null;
}

/** Where each question or hand-off draws its one row in a conversation (`placeConsults`). */
export interface ConsultPlaces {
  /** By message id, the last of the run that handed them: the works whose lines it draws. */
  works: ReadonlyMap<string, readonly WorkView[]>;
  /** Drawn elsewhere than in the asking reply's pair row: on a work's line, a reach line, or where the answer landed. */
  elsewhere: ReadonlySet<string>;
  folds: ReadonlyMap<string, ConsultNoticeFold>;
  relayed: ReadonlySet<string>;
  standIns: ReadonlyMap<string, RunConsultation>;
  /** By the id of the first work a message's lines draw: the exchanges right above that its line stands for. */
  earlier: ReadonlyMap<string, readonly ConsultPairItem[]>;
}

/**
 * One question or hand-off is one row in a conversation, whatever speaks of it there: the asking run's questions, the
 * long work the asked agent made of it (`handedWorks`), that agent's words posted here, the answer's notice, a reach
 * line. Its row is the work's line when there is one, else the asking reply's pair row; once it came back more than
 * `CONSULT_NEAR_ROWS` below, the row is where the answer landed instead; with the asking reply not here, the first
 * sign of it. `rows`: the messages in order; `list`: the questions as the server lists them; `live`: runs at work,
 * whose reply is still to come; `anchor`: the run's message that draws its pair row (a work's line: always the last).
 * `rootId`: a thread's root, drawn as it is whoever wrote it.
 */
export function placeConsults(
  rows: readonly PlacedRow[],
  list: readonly RunConsultation[],
  live: ReadonlySet<string> = NO_RUNS,
  anchor: ConsultAnchor = "last",
  rootId?: string,
): ConsultPlaces {
  const byId = new Map(list.map((c) => [c.id, c] as const));
  const { relays, relayed, standIns } = relayedAnswers(rootId ? rows.filter((r) => r.id !== rootId) : rows, list);
  const folds = consultNoticeFolds(
    rows.filter((r) => !relayed.has(r.id)),
    list,
    live,
    anchor,
  );
  const reached = new Set(rows.flatMap((r) => [...reachHandoffs(r.meta)]));
  /** How many rows people see come before each one: what draws nothing of its own doesn't count. */
  const before = new Map<string, number>();
  const firstOf = new Map<string, string>();
  const lastOf = new Map<string, string>();
  let count = 0;
  for (const r of rows) {
    before.set(r.id, count);
    if (!relayed.has(r.id) && !folds.has(r.id)) count++;
    if (!r.agentRunId || isMediaAfterReply(r.meta)) continue;
    if (!firstOf.has(r.agentRunId)) firstOf.set(r.agentRunId, r.id);
    lastOf.set(r.agentRunId, r.id);
  }
  const far = (home: string, landed: string) =>
    Math.abs((before.get(landed) ?? 0) - (before.get(home) ?? 0)) > CONSULT_NEAR_ROWS;

  // Two pages of one conversation may each carry a work, on their own last message of its run: the newer one's.
  const handed = new Map<string, { work: WorkView; home: string }>();
  for (const r of rows)
    for (const work of r.handedWorks ?? [])
      handed.set(work.id, { work, home: (r.agentRunId && lastOf.get(r.agentRunId)) || r.id });
  const elsewhere = new Set(reached);
  for (const { work } of handed.values()) if (work.handedBy) elsewhere.add(work.handedBy.consultationId);

  /** Questions whose row is where a sign of them landed. */
  const landed = new Set<string>();
  const onLine = new Set([...folds.values()].flatMap((f) => (f.fold === "line" ? [f.consultation.id] : [])));
  for (const [id, c] of standIns) {
    const home = (anchor === "first" ? firstOf : lastOf).get(c.runId);
    if (elsewhere.has(c.id) || live.has(c.runId) || onLine.has(c.id)) standIns.delete(id);
    else if (home && (c.status === "open" || !far(home, id))) standIns.delete(id);
    else landed.add(c.id);
  }
  const works = new Map<string, WorkView[]>();
  for (const { work, home } of handed.values()) {
    const id = work.handedBy?.consultationId;
    if (id && reached.has(id)) continue;
    const report = work.status === "done" ? work.resultMessageId : null;
    const c = id ? list.find((x) => x.id === id) : undefined;
    const quoted = [...relays.values()].some((x) => x.message.id === report);
    if (c && report && relayed.has(report) && !quoted && far(home, report)) standIns.set(report, c);
    else works.set(home, [...(works.get(home) ?? []), work]);
  }
  // A reply from before the list goes back that names its own questions (`meta.consulted`) draws them.
  const named = new Set(rows.flatMap((r) => consultationsOf(r.meta).map((c) => c.consultationId)));
  for (const r of rows) {
    const fold = folds.get(r.id);
    const id = noticeOf(r.meta)?.refs.consultationId;
    if (!fold || fold.fold === "hide" || !id) continue;
    if (landed.has(id) || reached.has(id) || (named.has(id) && !byId.has(id))) folds.set(r.id, { fold: "hide" });
    else landed.add(id);
  }
  for (const id of landed) elsewhere.add(id);
  const places = { works, elsewhere, folds, relayed, standIns };
  const anchorOf = anchor === "first" ? firstOf : lastOf;
  return { ...places, earlier: foldIntoHandOffs(rows, list, live, anchorOf, places) };
}

/**
 * A hand-off line stands for the answered exchanges between the same two agents right above it: their own lines draw
 * nothing, its dialog offers each (`earlier`, by the work's id, oldest first). Right above: nothing drawn between
 * them but the asking agent's own messages (the one that handed it over, the one that asked) and those exchanges'
 * own notices. A person's or another agent's message, any other line, or an exchange that didn't end answered
 * (`foldsAway`: a failure keeps its line) keeps the lines above it apart. A failed hand-off never takes others in.
 */
function foldIntoHandOffs(
  rows: readonly PlacedRow[],
  list: readonly RunConsultation[],
  live: ReadonlySet<string>,
  anchorOf: ReadonlyMap<string, string>,
  places: {
    works: Map<string, WorkView[]>;
    elsewhere: Set<string>;
    folds: Map<string, ConsultNoticeFold>;
    relayed: ReadonlySet<string>;
    standIns: Map<string, RunConsultation>;
  },
): Map<string, ConsultPairItem[]> {
  const { works, elsewhere, folds, relayed, standIns } = places;
  const earlier = new Map<string, ConsultPairItem[]>();
  if (works.size === 0) return earlier;
  const byId = new Map(list.map((c) => [c.id, c] as const));
  const byRun = groupsByRun(list);
  const at = new Map(rows.map((r, i) => [r.id, i] as const));
  // Newest first: the newest line takes in every one above it, earlier hand-off lines included.
  const homes = [...works.keys()].sort((a, b) => (at.get(b) ?? 0) - (at.get(a) ?? 0));
  for (const home of homes) {
    const w = works.get(home)?.[0];
    const asker = w?.handedBy?.agentId;
    const from = at.get(home);
    if (!w || !asker || w.status === "failed" || from === undefined) continue;
    const theirs = (c: Pick<ConsultPairItem, "agentId" | "consultedAgentId" | "status">) =>
      c.agentId === asker && c.consultedAgentId === w.agentId && foldsAway(c);
    const askers = (r: PlacedRow) => r.author.type === "agent" && r.author.id === asker;
    const taken: ConsultPairItem[] = [];
    const take: (() => void)[] = [];
    for (let i = from; i >= 0; i--) {
      const r = rows[i] as PlacedRow;
      if (i < from) {
        const under = works.get(r.id);
        if (under) {
          if (!under.every((x) => x.handedBy?.agentId === asker && x.agentId === w.agentId && x.status === "done"))
            break;
          taken.unshift(
            ...under.flatMap((x) => (x.handedBy && byId.get(x.handedBy.consultationId)) || workPairItem(x) || []),
          );
          take.push(() => works.delete(r.id));
        }
        const fold = folds.get(r.id);
        const stand = standIns.get(r.id);
        if (stand) {
          if (!theirs(stand)) break;
          taken.unshift(stand);
          take.push(() => standIns.delete(r.id));
        } else if (fold?.fold === "line" || fold?.fold === "card") {
          const notice = consultationOfNotice(r.meta);
          const item =
            fold.fold === "line"
              ? fold.consultation
              : notice && { ...pairItemOf(notice.consultation), agentId: notice.askerId };
          if (!item || !theirs(item)) break;
          taken.unshift(item);
          take.push(() => folds.set(r.id, { fold: "hide" }));
        } else if (!relayed.has(r.id) && !fold && !askers(r)) break;
      } else if (!askers(r)) break;
      // Its run's pair row, right above it.
      const runId = r.agentRunId;
      if (!runId || anchorOf.get(runId) !== r.id || live.has(runId)) continue;
      if (consultationsOf(r.meta).some((c) => !byId.has(c.consultationId))) break;
      const own = (byRun.get(runId) ?? []).filter((c) => !elsewhere.has(c.id));
      if (!own.every(theirs)) break;
      taken.unshift(...own);
      for (const c of own) take.push(() => elsewhere.add(c.id));
    }
    if (taken.length === 0) continue;
    for (const done of take) done();
    earlier.set(w.id, taken);
  }
  return earlier;
}
