import type { ApiClient } from "../api/client";
import type { ActiveRun, Message, ThreadInfo, ThreadStartMeta } from "../api/types";
import type { CodingTask } from "../code/coding";
import { clockHour } from "./format";
import { namedMentions, plainLine } from "./markdown";

/**
 * Threads in the web (ADR 0029): the range suggested by "Criar thread a partir daqui", the
 * selection model of "Ajustar trecho", and what the channel shows for each
 * thread (context marks, closed lines). Pure functions; the components are in
 * components/threads.
 */

/** A pause longer than this ends the suggested range (the subject probably changed). */
export const SUGGEST_GAP_MS = 15 * 60_000;
/** The most messages a suggestion takes; the person can extend it in "Ajustar trecho". */
export const SUGGEST_MAX = 50;

/** `meta.threadStart` of a thread's root made from a range, when it is one. */
export function threadStartOf(meta: Message["meta"]): ThreadStartMeta | null {
  const start = meta?.threadStart;
  if (!start || typeof start !== "object") return null;
  const s = start as Partial<ThreadStartMeta>;
  if (typeof s.firstMessageId !== "string" || typeof s.lastMessageId !== "string") return null;
  return {
    title: typeof s.title === "string" ? s.title : "",
    contextChannelId: typeof s.contextChannelId === "string" ? s.contextChannelId : "",
    firstMessageId: s.firstMessageId,
    lastMessageId: s.lastMessageId,
    count: typeof s.count === "number" ? s.count : 0,
    moved: s.moved === true,
    movedCount: typeof s.movedCount === "number" ? s.movedCount : 0,
  };
}

/** What a range can hold: top-level messages already saved (no thread markers, no unsent ones). */
export function rangeCandidates(list: Message[]): Message[] {
  return list.filter((m) => !m.threadId && !m.local && !threadStartOf(m.meta));
}

/**
 * "Criar thread a partir daqui": the clicked message starts the range ("a
 * partir daqui"), and it runs forward over the conversation that follows
 * without a pause longer than `SUGGEST_GAP_MS`, up to `SUGGEST_MAX`
 * messages. A simple heuristic on purpose (no model): the toast offers
 * "Ajustar" right away, and the selection there shows exactly what went in.
 */
export function suggestRange(
  list: Message[],
  fromId: string,
  options: { gapMs?: number; max?: number } = {},
): { firstId: string; lastId: string; ids: string[] } | null {
  const gap = options.gapMs ?? SUGGEST_GAP_MS;
  const max = options.max ?? SUGGEST_MAX;
  const candidates = rangeCandidates(list);
  const start = candidates.findIndex((m) => m.id === fromId);
  const first = candidates[start];
  if (!first) return null;
  const ids = [first.id];
  let last = first;
  for (const m of candidates.slice(start + 1)) {
    if (ids.length >= max || Date.parse(m.createdAt) - Date.parse(last.createdAt) > gap) break;
    ids.push(m.id);
    last = m;
  }
  return { firstId: first.id, lastId: last.id, ids };
}

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "10:02–10:31"; across days, "14 de out., 10:02 – 15 de out., 09:00"; one message, "10:02". */
export function timeSpan(locale: string, fromIso: string, toIso: string): string {
  const from = new Date(fromIso);
  const to = new Date(toIso);
  const time = new Intl.DateTimeFormat(locale, { hour: clockHour(locale), minute: "2-digit" });
  if (sameDay(from, to)) {
    const a = time.format(from);
    const b = time.format(to);
    return a === b ? a : `${a}–${b}`;
  }
  const full = new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "short",
    hour: clockHour(locale),
    minute: "2-digit",
  });
  return `${full.format(from)} – ${full.format(to)}`;
}

/**
 * A thread's name: its title, else its first message in plain words. With `nameOf`, its mentions by the names they
 * stand for, as the message shows them ("@Ada", not "@ada"). `gone`: what says that the first message was deleted, in
 * the reader's language (the server says it in English).
 */
export const threadTitle = (
  t: Pick<ThreadInfo, "title" | "rootText" | "rootDeleted">,
  nameOf?: (handle: string) => string | null | undefined,
  gone?: string,
) => {
  const title = t.title?.trim() || (t.rootDeleted && gone) || plainLine(t.rootText);
  return nameOf ? namedMentions(title, nameOf) : title;
};

// ── "Ajustar trecho": the selection on the channel ───────────────────────────

/** Start (`a`), end (`b`) and what is left out in between. */
export interface RangeSelection {
  a: string;
  b: string;
  excluded: ReadonlySet<string>;
}

export interface SelectionInfo {
  /** Indexes of the start and the end in the list. */
  ia: number;
  ib: number;
  range: Message[];
  included: Message[];
  left: Message[];
  count: number;
  from: string | null;
  to: string | null;
}

const indexOf = (list: Message[], id: string) => list.findIndex((m) => m.id === id);

export function selectionInfo(list: Message[], sel: RangeSelection): SelectionInfo {
  const ia = indexOf(list, sel.a);
  const ib = indexOf(list, sel.b);
  const range = ia >= 0 && ib >= ia ? list.slice(ia, ib + 1) : [];
  const included = range.filter((m) => !sel.excluded.has(m.id));
  const left = range.filter((m) => sel.excluded.has(m.id));
  return {
    ia,
    ib,
    range,
    included,
    left,
    count: included.length,
    from: included[0]?.createdAt ?? null,
    to: included.at(-1)?.createdAt ?? null,
  };
}

/** Exclusions only inside the range (moving an edge drops the ones that fell out). */
function clampExcluded(list: Message[], a: string, b: string, excluded: ReadonlySet<string>): Set<string> {
  const ia = indexOf(list, a);
  const ib = indexOf(list, b);
  return new Set(
    [...excluded].filter((id) => {
      const j = indexOf(list, id);
      return j >= ia && j <= ib;
    }),
  );
}

/**
 * A tap on a row: before the range moves the start there, after it moves the
 * end, inside it toggles the row in or out.
 */
export function pickRow(list: Message[], sel: RangeSelection, id: string): RangeSelection {
  const j = indexOf(list, id);
  const ia = indexOf(list, sel.a);
  const ib = indexOf(list, sel.b);
  if (j < 0) return sel;
  if (j < ia) return { ...sel, a: id };
  if (j > ib) return { ...sel, b: id };
  const excluded = new Set(sel.excluded);
  if (excluded.has(id)) excluded.delete(id);
  else excluded.add(id);
  return { ...sel, excluded };
}

/** Drags an edge to a row; it never crosses the other edge. */
export function moveEdge(list: Message[], sel: RangeSelection, edge: "a" | "b", id: string): RangeSelection {
  const j = indexOf(list, id);
  if (j < 0) return sel;
  let target = id;
  if (edge === "a" && j > indexOf(list, sel.b)) target = sel.b;
  if (edge === "b" && j < indexOf(list, sel.a)) target = sel.a;
  if (sel[edge] === target) return sel;
  const next = { ...sel, [edge]: target };
  return { ...next, excluded: clampExcluded(list, next.a, next.b, sel.excluded) };
}

/** Arrow keys on an edge: one row up (-1) or down (+1). */
export function stepEdge(list: Message[], sel: RangeSelection, edge: "a" | "b", delta: -1 | 1): RangeSelection {
  const j = indexOf(list, sel[edge]) + delta;
  const row = list[Math.max(0, Math.min(list.length - 1, j))];
  return row ? moveEdge(list, sel, edge, row.id) : sel;
}

/**
 * Left-out rows collapse to one line; consecutive ones share it. Returns the
 * first row of each run (with the whole run) and the rows hidden under it.
 * Rows in `open` were expanded by the person and stay as they are.
 */
export function excludedRuns(list: Message[], sel: RangeSelection, open: ReadonlySet<string> = new Set()) {
  const { range } = selectionInfo(list, sel);
  const heads = new Map<string, Message[]>();
  const hidden = new Set<string>();
  let run: Message[] = [];
  const flush = () => {
    const [head, ...rest] = run;
    if (head) {
      heads.set(head.id, run);
      for (const m of rest) hidden.add(m.id);
    }
    run = [];
  };
  for (const m of range) {
    if (sel.excluded.has(m.id) && !open.has(m.id)) run.push(m);
    else flush();
  }
  flush();
  return { heads, hidden };
}

/** The selection a thread's context starts from (what is in the list between its first and last). */
export function selectionOf(list: Message[], ctx: ThreadInfo["context"]): RangeSelection | null {
  if (!ctx) return null;
  if (indexOf(list, ctx.firstMessageId) < 0 || indexOf(list, ctx.lastMessageId) < 0) return null;
  return {
    a: ctx.firstMessageId,
    b: ctx.lastMessageId,
    excluded: clampExcluded(list, ctx.firstMessageId, ctx.lastMessageId, new Set(ctx.excludedMessageIds)),
  };
}

// ── What the channel shows ─────────────────────────────────────────────────

/**
 * What the channel hides because of threads: the replies of closed and
 * archived threads (a closed one is one line; an archived one isn't shown),
 * archived roots, and the replies of threads made from a range (those live in
 * the thread view, not in the channel).
 */
export function hiddenByThreads(threads: ThreadInfo[], list: Message[]) {
  const collapsed = new Set(threads.filter((t) => t.state !== "open").map((t) => t.id));
  const archived = new Set(threads.filter((t) => t.state === "archived").map((t) => t.id));
  const fromRange = new Set(list.filter((m) => threadStartOf(m.meta)).map((m) => m.id));
  return (m: Message) =>
    archived.has(m.id) || Boolean(m.threadId && (collapsed.has(m.threadId) || fromRange.has(m.threadId)));
}

/**
 * Closed by itself when the run that answered there ended with nothing waiting (ADR 0261 addendum of 2026-12-02), not
 * by a person: its first message stays in the channel with the closed line under it, and any reply reopens it.
 */
export const closedByItself = (t: Pick<ThreadInfo, "state" | "closedBy">) => t.state === "closed" && !t.closedBy;

/** The chip a thread shows: what it waits on or how it is, never a colored dot. */
export type ThreadStatus = "needsYou" | "working" | "open" | "closed" | "archived";
export function threadStatus(t: Pick<ThreadInfo, "state" | "working" | "needsYou">): ThreadStatus {
  if (t.state === "archived") return "archived";
  if (t.state === "closed") return "closed";
  if (t.needsYou) return "needsYou";
  if (t.working) return "working";
  return "open";
}

/**
 * Messages a thread holds, for the lines and rows ("12 mensagens"). Plain
 * thread: its root and replies. Made from a range: the range and the replies
 * (its root is only the marker); moved messages are replies already.
 */
export const threadMessageCount = (t: Pick<ThreadInfo, "replyCount" | "context">) =>
  !t.context ? t.replyCount + 1 : t.context.moved ? t.replyCount : t.context.count + t.replyCount;

/**
 * Where a thread opens: a channel's or a DM's in its conversation, at its root, with the thread in the panel beside
 * it; a mission's (its plan on top), a task's and a file's on a screen of their own.
 */
export const opensInConversation = (t: Pick<ThreadInfo, "channelKind" | "mission">) =>
  (t.channelKind === "channel" || t.channelKind === "dm") && !t.mission;

/**
 * The message a thread's conversation opens at, beside the thread: its root, or the first message of its range while
 * the range is still there; none for an archived one, which the conversation no longer shows.
 */
export function threadAnchor(t: Pick<ThreadInfo, "id" | "channelId" | "state" | "context">): string | null {
  if (t.state === "archived") return null;
  const ctx = t.context;
  return ctx && !ctx.moved && ctx.channelId === t.channelId ? ctx.firstMessageId : t.id;
}

/**
 * Work still on in a thread: a run at it, or one waiting on an approval, an answer, its computer or a place in line.
 * The same runs the task manager lists, so closing or archiving asks about all of them: a thread never closes while
 * its task stays on there unless the person chose that.
 */
export const hasThreadWork = (t: Pick<ThreadInfo, "working" | "wait">) => t.working || Boolean(t.wait);

/**
 * The active-run list carries the root even for a channel reply (ADR 0214). Only an ask at the root can
 * answer in the channel. An ask inside an existing thread stays there regardless of the channel setting.
 */
export const activeRunThreadId = (run: ActiveRun) =>
  run.replyInThread === false && run.threadId === run.triggerMessageId ? null : run.threadId;

const finished = (state: CodingTask["state"] | undefined) =>
  state === "completed" || state === "failed" || state === "stopped";

/** Only for an explicit stop. A coding session can outlive its agent run. Close or archive only after both ended. */
export async function stopThreadWork(
  api: {
    agents: Pick<ApiClient["agents"], "activeRuns" | "cancelRun">;
    code: Pick<ApiClient["code"], "conversationTasks" | "act">;
  },
  orgId: string,
  threads: Pick<ThreadInfo, "id" | "channelId" | "working" | "wait">[],
): Promise<boolean> {
  const channels = new Map<string, Set<string>>();
  for (const thread of threads.filter(hasThreadWork)) {
    const selected = channels.get(thread.channelId) ?? new Set<string>();
    selected.add(thread.id);
    channels.set(thread.channelId, selected);
  }
  const runs = new Set<string>();
  const tasks = new Map<string, string>();
  try {
    for (const [channelId, selected] of channels) {
      const [active, coding] = await Promise.all([
        api.agents.activeRuns(orgId, channelId),
        api.code.conversationTasks(orgId, channelId),
      ]);
      if (!active) return false;
      for (const run of active) {
        const root = activeRunThreadId(run);
        if (run.channelId === channelId && root && selected.has(root)) runs.add(run.runId);
      }
      for (const task of coding) {
        if (!task.threadId || !selected.has(task.threadId) || finished(task.state)) continue;
        // No remote handle yet, or an older server that cannot confirm its state.
        if (!task.state || task.state === "starting") return false;
        tasks.set(task.id, task.threadId);
      }
    }
    const stops = await Promise.allSettled([
      ...Array.from(runs, (id) => api.agents.cancelRun(orgId, id)),
      ...Array.from(tasks, async ([id, threadId]) => {
        const result = await api.code.act(orgId, id, { action: "stop" });
        // An interrupt can be pending or race the final answer.
        return result.id === id && result.threadId === threadId && finished(result.state);
      }),
    ]);
    return stops.every((stop) => stop.status === "fulfilled" && stop.value !== false);
  } catch {
    return false;
  }
}
