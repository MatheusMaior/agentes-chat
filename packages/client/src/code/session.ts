import { channelRefNames } from "@agenteschat/tokens/channel-refs";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { TFunction } from "i18next";
import { useEffect, useMemo, useState } from "react";
import { useApi } from "../api/context";
import { ApiError } from "../api/http";
import { keys } from "../api/keys";
import { dayLabel, durationText, formatTime } from "../lib/format";
import { quoteExcerpt } from "../lib/reply";
import { type CodingTask, codingIndicator, codingTaskView, type SessionApp, sessionApp, useCodingTask } from "./coding";
import { codingPicksOf, offerCodingSessions } from "./picks";

/** What a coding session does, for the web and the phone (ADR 0320): its steps, its talk, its files, its trace. */
export interface CodingStep {
  position: number;
  kind: "read" | "search" | "run" | "edit" | "web" | "tool" | "agent" | "ship" | "say" | "me";
  status: "running" | "done" | "failed";
  /** What it acted on. On a question the app asked (`say`), what was answered there. */
  label: string;
  change: CodingChange | null;
  additions: number;
  deletions: number;
  body: string | null;
  at: string;
}
export type CodingChange = "create" | "edit" | "delete" | "move";
export interface CodingWord {
  id: string;
  /** Null: the app's own words, where it tells no steps. */
  userId: string | null;
  text: string;
  at: string;
}
export interface CodingActivity {
  steps: CodingStep[];
  words: CodingWord[];
  after: number;
  behind: boolean;
  state: CodingTask["state"];
}
export interface CodingFile {
  path: string;
  change: CodingChange;
  additions: number;
  deletions: number;
}
export interface CodingFiles {
  files: CodingFile[];
  total: number;
  from: "pull" | "edits";
}
export interface CodingFileDiff {
  path: string;
  patch: string;
  partial: boolean;
}
export interface OwnCodingSession {
  connectionId: string;
  id: string;
  handle: string;
  title: string;
  project: string;
  state: CodingTask["state"];
  updatedAt: string;
  app: SessionApp;
}
export interface OwnCodingSessions {
  connected: boolean;
  sessions: OwnCodingSession[];
}

export const codingLive = (state: CodingTask["state"]) => state === "working" || state === "starting";

/** What was read, with what came after `asked` in its place. The same object when nothing moved. */
export function mergeActivity(prev: CodingActivity | undefined, next: CodingActivity, asked: number): CodingActivity {
  if (!prev || asked < 0) return next;
  const still =
    next.steps.length === 0 &&
    next.words.length === prev.words.length &&
    next.state === prev.state &&
    next.behind === prev.behind;
  if (still) return prev;
  return { ...next, steps: [...prev.steps.filter((s) => s.position <= asked), ...next.steps] };
}

// ── The trace ────────────────────────────────────────────────────────────────

export type TraceCell = "read" | "run" | "edit" | "fail" | "ship";
/** One step or, once the session outgrows its width, a stretch of them. */
export interface Stretch {
  steps: CodingStep[];
  cells: TraceCell[];
}
export const TRACE_ROWS = 5;

function cellOf({ kind, status }: CodingStep): TraceCell {
  if (status === "failed") return "fail";
  if (kind === "edit" || kind === "ship") return kind;
  return kind === "run" || kind === "tool" || kind === "agent" ? "run" : "read";
}

function heightOf(step: CodingStep) {
  const cell = cellOf(step);
  if (cell !== "edit") return { read: 1, run: 2, ship: 4, fail: TRACE_ROWS }[cell];
  const lines = step.additions + step.deletions;
  return lines <= 5 ? 2 : lines <= 20 ? 3 : lines <= 80 ? 4 : TRACE_ROWS;
}

const dayOf = (at: string) => new Date(at).toDateString();

function byDay(steps: CodingStep[]) {
  const days: { day: string; from: number; to: number }[] = [];
  steps.forEach((step, i) => {
    const day = dayOf(step.at);
    const last = days.at(-1);
    if (last?.day === day) last.to = i + 1;
    else days.push({ day, from: i, to: i + 1 });
  });
  return days;
}

/** What people said isn't work, so it has no column. */
export const traceSteps = (steps: CodingStep[]) => steps.filter((s) => s.kind !== "me");

/**
 * The whole session in `cols` columns, however long it is: a column per step while they fit, then a like number of
 * steps in each, taller the more they did. `null` is the gap between two days.
 */
export function traceColumns(steps: CodingStep[], cols: number): (Stretch | null)[] {
  if (steps.length <= cols)
    return steps.map((step) => ({ steps: [step], cells: new Array<TraceCell>(heightOf(step)).fill(cellOf(step)) }));
  let days = byDay(steps);
  // Weeks of work don't fit a column each: it reads as one line.
  if (days.length * 4 > cols) days = [{ day: "", from: 0, to: steps.length }];
  const room = cols - (days.length - 1);
  // Past days keep their columns while today grows: they settle again only every 80 steps.
  const total = Math.ceil(steps.length / 80) * 80;
  const out: (Stretch | null)[] = [];
  let left = room;
  days.forEach(({ from, to }, k) => {
    const n = to - from;
    const own = k === days.length - 1 ? Math.min(left, n) : Math.min(n, Math.max(3, Math.floor((room * n) / total)));
    left -= own;
    if (k) out.push(null);
    for (let c = 0; c < own; c++)
      out.push({
        steps: steps.slice(from + Math.floor((c * n) / own), from + Math.floor(((c + 1) * n) / own)),
        cells: [],
      });
  });
  const stretches = out.filter((x) => x !== null);
  const most = Math.max(1, ...stretches.map(workIn));
  for (const stretch of stretches) stretch.cells = stretchCells(stretch.steps, workIn(stretch) / most);
  return out;
}

const workIn = ({ steps }: Stretch) =>
  steps.reduce((sum, s) => sum + s.additions + s.deletions + (cellOf(s) === "run" ? 3 : 1), 0);

function stretchCells(steps: CodingStep[], share: number): TraceCell[] {
  const high = Math.max(1, Math.round(share ** 0.75 * TRACE_ROWS));
  const count = (cell: TraceCell) => steps.filter((s) => cellOf(s) === cell).length;
  const edits = count("edit");
  const green = edits ? Math.max(1, Math.round((high * edits) / steps.length)) : 0;
  const rest = count("run") ? "run" : "read";
  const cells = Array.from({ length: high }, (_, i): TraceCell => (i < green ? "edit" : rest));
  // A failure is never averaged away.
  const top = count("fail") ? "fail" : count("ship") ? "ship" : null;
  if (top) cells[high - 1] = top;
  return cells;
}

/** Where each day starts under the trace, when the session went over more than one. */
export function traceDays(columns: (Stretch | null)[]) {
  if (!columns.includes(null)) return [];
  return columns.flatMap((x, i) =>
    x && (i === 0 || columns[i - 1] === null) ? [{ at: x.steps[0]?.at ?? "", i }] : [],
  );
}

export const linesOf = (list: readonly { additions: number; deletions: number }[]) =>
  list.reduce((sum, x) => ({ additions: sum.additions + x.additions, deletions: sum.deletions + x.deletions }), {
    additions: 0,
    deletions: 0,
  });

/** A column in words: the step, or when and how many. */
export function stretchText(t: TFunction, locale: string, { steps }: Stretch) {
  const [first] = steps;
  if (!first) return "";
  if (steps.length === 1) return stepText(t, first);
  return `${dayLabel(t, locale, first.at)}, ${formatTime(locale, first.at)}: ${t("chat.work.steps", { count: steps.length })}`;
}

// ── Words ────────────────────────────────────────────────────────────────────

/** "Editando src/total.ts" while it runs, then "Editou src/total.ts". */
export function stepText(t: TFunction, step: CodingStep): string {
  const { kind, status, change } = step;
  if (kind === "say" || kind === "me") return quoteExcerpt(step.body ?? "", 110);
  const what = step.label || t(`coding.session.blank.${kind}`);
  if (status === "failed") return t("coding.session.failed", { what });
  const did = kind === "edit" ? (change ?? "edit") : kind;
  return t(`coding.session.${status === "running" ? "now" : "did"}.${did}`, { what });
}

/** "42 leituras, 66 comandos, 29 edições": a stretch of work in one line. */
export function workGist(t: TFunction, steps: readonly CodingStep[]) {
  const count = (...kinds: CodingStep["kind"][]) => steps.filter((s) => kinds.includes(s.kind)).length;
  const parts = [
    ["reads", count("read", "search", "web")],
    ["commands", count("run")],
    ["edits", count("edit")],
    ["tools", count("tool", "agent", "ship")],
  ] as const;
  const said = parts.flatMap(([key, n]) => (n ? [t(`coding.session.gist.${key}`, { count: n })] : []));
  return said.length ? said.join(", ") : t("chat.work.steps", { count: steps.length });
}

/** The question and its options, as the server lays them out: the options last, one per line. */
export function codingQuestion(text: string | null | undefined) {
  const lines = (text ?? "").trim().split("\n");
  const options: string[] = [];
  while (lines.length > 1 && lines.at(-1)?.startsWith("• ")) options.unshift((lines.pop() ?? "").slice(2).trim());
  return { question: lines.join("\n").trim(), options };
}

/** How long it went on: until now while it works, until its last step otherwise. */
export function sessionMs(task: CodingTask, steps: readonly CodingStep[], now: number) {
  const start = (task.kind === "link" && steps[0]?.at) || task.startedAt || steps[0]?.at;
  if (!start) return null;
  const end = codingLive(task.state) ? now : Date.parse(steps.at(-1)?.at ?? task.updatedAt);
  return Math.max(0, end - Date.parse(start));
}

const RESULT_CHARS = 280;
/** What it does this moment: the step under way, or the app's own progress where it tells no steps. */
export function sessionNow(t: TFunction, task: CodingTask, steps: readonly CodingStep[]) {
  const last = steps.at(-1);
  if (last) return stepText(t, last);
  if (task.state === "starting" || !task.text?.trim())
    return t("coding.session.opening", { app: sessionApp(task).name });
  return quoteExcerpt(task.text, 110);
}

/** What it said as it finished. A merged one is past that. */
export const sessionResult = (task: CodingTask) =>
  task.state === "completed" && task.prState !== "merged" ? quoteExcerpt(task.text ?? "", RESULT_CHARS) : "";

/** How a session that isn't working and didn't finish ended, in one line. */
export function sessionStopped(t: TFunction, task: CodingTask, steps: readonly CodingStep[]) {
  const app = sessionApp(task).name;
  if (task.state === "disconnected") return t("coding.session.offline", { app });
  if (task.state === "failed")
    return task.text?.trim() ? quoteExcerpt(task.text, RESULT_CHARS) : t("coding.session.broke", { app });
  const ms = sessionMs(task, steps, 0);
  return ms === null ? t("agentPage.activity.canceled") : t("coding.session.stopped", { time: durationText(t, ms) });
}

/** "Checks passed", "Merged". Null when nobody reported any. */
export function sessionChecks(t: TFunction, { prState, ci }: Pick<CodingTask, "prState" | "ci">) {
  if (prState === "merged") return { kind: "merged", label: t("coding.session.merged") } as const;
  if (prState === "closed") return { kind: "closed", label: t("coding.pr.closed") } as const;
  return ci ? { kind: ci, label: t(`coding.session.checks.${ci}`) } : null;
}

/** "PR #87" */
export function pullName(t: TFunction, url: string) {
  const number = /\/(?:pull|merge_requests|pull-requests)\/(\d+)/.exec(url)?.[1];
  return number ? `PR #${number}` : t("linkPills.pull");
}

/** How much changed: as the app counts it, or by the edits seen so far. */
export function sessionSize(task: Pick<CodingTask, "changes">, files: readonly CodingFile[]) {
  const count = task.changes ? (task.changes.files ?? 0) : files.length;
  const { additions, deletions } = task.changes ?? linesOf(files);
  return count || additions || deletions ? { count, additions, deletions } : null;
}

/** The files its edits touched so far, the most changed first: what the card counts before there is a pull request. */
export function editedFiles(steps: readonly CodingStep[]): CodingFile[] {
  const files = new Map<string, CodingFile>();
  for (const { kind, status, label: path, change, additions, deletions } of steps) {
    if (kind !== "edit" || status !== "done" || !path) continue;
    const file = files.get(path) ?? { path, change: change ?? "edit", additions: 0, deletions: 0 };
    file.additions += additions;
    file.deletions += deletions;
    if (change === "delete" || (change === "create" && file.change === "delete")) file.change = change;
    files.set(path, file);
  }
  return [...files.values()].sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions));
}

// ── The talk ─────────────────────────────────────────────────────────────────

export interface CodingNote {
  path: string;
  line: number;
  text: string;
}
/** A comment on a line travels as an ordinary message to the session, which reads where it is from its first line. */
export const noteText = ({ path, line, text }: CodingNote) => `\`${path}:${line}\`\n${text}`;
export function noteOf(text: string): CodingNote | null {
  const place = /^`([^`\n]+):(\d+)`\n/.exec(text);
  const said = place && text.slice(place[0].length).trim();
  return place?.[1] && said ? { path: place[1], line: Number(place[2]), text: said } : null;
}

export type FlowPart =
  | { kind: "talk"; key: string; who: "app" | "person"; userId: string | null; text: string; note: CodingNote | null }
  | { kind: "work"; key: string; steps: CodingStep[] };
export interface FlowDay {
  key: string;
  at: string;
  parts: FlowPart[];
  steps: CodingStep[];
}

const plain = (text: string) => text.replaceAll("\u200b", "").trim();

/**
 * The session as a conversation, day by day: what people asked, the work folded, and of what the app said each turn
 * its last words. What it said on the way stays inside the work.
 */
export function sessionFlow({ steps, words }: Pick<CodingActivity, "steps" | "words">): FlowDay[] {
  const days: FlowDay[] = [];
  const dayFor = (at: string) => {
    const key = dayOf(at);
    const last = days.at(-1);
    // A word can carry a time a little before the step it follows.
    if (last && (last.key === key || Date.parse(at) < Date.parse(last.at))) return last;
    const day: FlowDay = { key, at, parts: [], steps: [] };
    days.push(day);
    return day;
  };
  const talk = (key: string, at: string, who: "app" | "person", raw: string, userId: string | null = null) => {
    const text = plain(raw);
    if (text)
      dayFor(at).parts.push({ kind: "talk", key, who, userId, text, note: who === "person" ? noteOf(text) : null });
  };
  const work = (list: CodingStep[]) => {
    for (const step of list) {
      const day = dayFor(step.at);
      const last = day.parts.at(-1);
      if (last?.kind === "work") last.steps.push(step);
      else day.parts.push({ kind: "work", key: `w${step.position}`, steps: [step] });
      day.steps.push(step);
    }
  };
  let turn: CodingStep[] = [];
  const endTurn = () => {
    const at = turn.map((s) => s.kind).lastIndexOf("say");
    const said = turn[at];
    if (said) {
      work(turn.slice(0, at));
      talk(`s${said.position}`, said.at, "app", said.body ?? "");
      work(turn.slice(at + 1));
    } else work(turn);
    turn = [];
  };
  const answers = new Set(words.map((w) => plain(w.text)));
  const waiting = [...words];
  const sayUntil = (at: number) => {
    while (waiting[0] && Date.parse(waiting[0].at) <= at) {
      const word = waiting.shift() as CodingWord;
      endTurn();
      talk(word.id, word.at, word.userId ? "person" : "app", word.text, word.userId);
    }
  };
  for (const step of steps) {
    sayUntil(Date.parse(step.at));
    if (step.kind === "me") {
      endTurn();
      talk(`m${step.position}`, step.at, "person", step.body ?? "");
    } else if (step.kind === "say" && step.label) {
      // Asked and answered in the app. Answered from here, the answer is already one of `words`.
      endTurn();
      talk(`s${step.position}`, step.at, "app", step.body ?? "");
      if (!answers.has(plain(step.label))) talk(`a${step.position}`, step.at, "person", step.label);
    } else turn.push(step);
  }
  sayUntil(Number.POSITIVE_INFINITY);
  endTurn();
  return days;
}

export interface SentNote extends CodingNote {
  key: string;
  /** The turn it asked for ended. */
  done: boolean;
}
/** The comments people sent on lines, by file: each waits until its turn ends. */
export function sentNotes(days: readonly FlowDay[], live: boolean): Map<string, SentNote[]> {
  const parts = days.flatMap((d) => d.parts);
  const out = new Map<string, SentNote[]>();
  parts.forEach((part, i) => {
    if (part.kind !== "talk" || !part.note) return;
    const after = parts.slice(i + 1);
    const done = !live || after.some((p) => p.kind === "talk" && p.who === "person");
    out.set(part.note.path, [...(out.get(part.note.path) ?? []), { ...part.note, key: part.key, done }]);
  });
  return out;
}

// ── Reads ────────────────────────────────────────────────────────────────────

const gone = (error: unknown) => error instanceof ApiError && [401, 403, 404].includes(error.status);
const NOTHING: CodingActivity = { steps: [], words: [], after: -1, behind: false, state: "starting" };

/**
 * A session as the card and the panel show it. Its steps come only where its app tells them, and are asked again
 * while it works or someone has it `open`. Any other time the task's own read says when it moves.
 */
export function useCodingSession(orgId: string, id: string, { open = false }: { open?: boolean } = {}) {
  const api = useApi();
  const qc = useQueryClient();
  const { task, act, data } = useCodingTask(orgId, id);
  const live = !!data && codingLive(data.state);
  const queryKey = keys.codingActivity(orgId, id);
  const read = useQuery({
    queryKey,
    queryFn: async () => {
      const prev = qc.getQueryData<CodingActivity>(queryKey);
      const asked = prev?.after ?? -1;
      return mergeActivity(prev, await api.code.activity(orgId, id, asked), asked);
    },
    enabled: !!data && (open || !!data.tracksSteps),
    structuralSharing: false,
    staleTime: 10_000,
    retry: 1,
    refetchInterval: (q) => {
      if (gone(q.state.error)) return false;
      if (q.state.data?.behind) return 700;
      return live ? 3000 : open || data?.state === "waiting" ? 10_000 : false;
    },
    meta: { quiet: true },
  });
  const activity = (gone(read.error) ? undefined : read.data) ?? NOTHING;
  const seen = read.data?.state;
  // The steps can see it end, or ask, before the task's own read does. And a task that moved has new steps.
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per change of either, not while they differ
  useEffect(() => {
    if (!seen || !data || seen === data.state) return;
    void qc.invalidateQueries({ queryKey: keys.codingTask(orgId, id) });
  }, [seen]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as above
  useEffect(() => {
    if (seen && data && seen !== data.state) void qc.invalidateQueries({ queryKey });
  }, [data?.state]);
  const days = useMemo(() => sessionFlow(activity), [activity]);
  const steps = useMemo(() => traceSteps(activity.steps), [activity]);
  const files = useMemo(() => editedFiles(activity.steps), [activity]);
  return { task, act, data, live, activity, read, steps, days, files };
}
export type CodingSessionView = ReturnType<typeof useCodingSession>;

/** Changes with the code: another edit, a pull request, a push to it. */
export function codeVersion(task: CodingTask, files: readonly CodingFile[]) {
  const { additions, deletions } = task.changes ?? linesOf(files);
  return `${task.prUrl ? "pull" : "edits"}:${files.length}:${additions}:${deletions}:${codingLive(task.state)}`;
}

export function useCodingFiles(orgId: string, id: string, version: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: [...keys.codingFiles(orgId, id), version],
    queryFn: () => api.code.sessionFiles(orgId, id),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    meta: { quiet: true },
  });
}

/** One file's change, read when a person opens it (ADR 0320): nothing here loads code ahead. */
export function useCodingDiff(orgId: string, id: string, path: string, version: string, enabled: boolean) {
  const api = useApi();
  return useQuery({
    queryKey: [...keys.codingFiles(orgId, id), version, path],
    queryFn: () => api.code.sessionDiff(orgId, id, path),
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
    retry: 1,
    meta: { quiet: true },
  });
}

/**
 * The conversation of an open session: what was sent and hasn't come back yet, the question it stands on, what changed
 * and who may say what now. The web's panel and the phone's screen draw the same one.
 */
export function useSessionTalk(orgId: string, session: CodingSessionView, data: CodingTask, readOnly: boolean) {
  const { act, days, live, files: edited } = session;
  const view = codingTaskView(data, readOnly);
  const asks = data.state === "waiting";
  const answerable = asks && codingIndicator(data).kind === "answer";
  const version = codeVersion(data, edited);
  const changes = useCodingFiles(orgId, data.id, version, edited.length > 0 || !!data.prUrl);
  const files = changes.data?.files ?? (data.prUrl ? [] : edited);
  const notes = useMemo(() => sentNotes(days, live), [days, live]);
  // What was just sent shows at once, until the session's own copy of it comes.
  const [sent, setSent] = useState<{ text: string; after: number } | null>(null);
  const spoken = days.reduce((n, d) => n + d.parts.filter((p) => p.kind === "talk" && p.who === "person").length, 0);
  const pending = sent && spoken <= sent.after ? sent.text : null;
  /** False when it didn't go: whoever wrote it gets the words back. */
  const send = async (prompt: string) => {
    setSent({ text: prompt, after: spoken });
    try {
      await act.mutateAsync({ action: "send", prompt });
      return true;
    } catch {
      setSent(null);
      return false;
    }
  };
  const { question } = codingQuestion(answerable ? data.text : null);
  const mergeable = !!data.canMerge && !readOnly && !live;
  const last = days.at(-1)?.parts.at(-1);
  // The question the app is waiting on: shown without its options, which are the buttons under it.
  const asking = question && last?.kind === "talk" && last.who === "app" && last.text.includes(question) ? last : null;
  return {
    view,
    asks,
    answerable,
    permission: asks && !answerable,
    version,
    files,
    total: changes.data?.total ?? files.length,
    /** Where the files were read from. Null while they are only counted from the steps. */
    from: changes.data?.from ?? null,
    notes,
    pending,
    send,
    comment: view.canSend && !asks ? (note: CodingNote) => send(noteText(note)) : null,
    question,
    asking,
    last,
    /** It works and shows nothing yet of what it was told: say what it does. */
    reading: live && (!!pending || last?.kind !== "work"),
    heard: !!pending || last?.kind === "talk",
    mergeable,
    /** It can merge, and nothing says its checks passed: it has none, or GitHub didn't tell all of them. */
    unchecked: mergeable && !data.ci,
  };
}
export type SessionTalk = ReturnType<typeof useSessionTalk>;

export function useMergeCodingSession(orgId: string, id: string) {
  const api = useApi();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.code.merge(orgId, id),
    meta: { silent: true },
    onSuccess: ({ queued: _, ...task }) => qc.setQueryData(keys.codingTask(orgId, id), task),
    // Refused because it moved on (a check failed, someone else merged it): show where it is.
    onError: () => void qc.invalidateQueries({ queryKey: keys.codingTask(orgId, id) }),
  });
}

/** My sessions in the apps I connected, for the `#` menu. */
export function useOwnCodingSessions(orgId: string, q: string, enabled = true) {
  const api = useApi();
  return useQuery({
    queryKey: [...keys.codingSessions(orgId), q],
    queryFn: async () => {
      const list = await api.code.ownSessions(orgId, q);
      return { ...list, sessions: offerCodingSessions(orgId, list.sessions) };
    },
    enabled,
    placeholderData: keepPreviousData,
    staleTime: 15_000,
    retry: false,
    meta: { quiet: true },
  });
}

/** How many of my sessions the `#` menu shows. */
const MENTIONED = 5;
const fold = (s: string) => s.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");

/** My sessions the words after a `#` may mean: by title, project or handle, the most recent first, each app's
 * together. */
export function sessionsNamed(sessions: readonly OwnCodingSession[], query: string): OwnCodingSession[] {
  const words = fold(query).split("-").filter(Boolean);
  // The recent ones and those found by these words, each once.
  const each = new Map(sessions.map((s) => [`${s.connectionId}:${s.id}`, s]));
  const named = [...each.values()].filter((s) => {
    const hay = fold(`${s.title} ${s.project} ${s.handle}`);
    return words.every((w) => hay.includes(w));
  });
  const apps = [...new Set(named.map((s) => s.app.name))].map((app) => named.filter((s) => s.app.name === app));
  // The room is shared in turns: an app with much going on never leaves another out.
  const turns = Array.from({ length: MENTIONED }, (_, turn) => apps.flatMap((own) => own[turn] ?? []));
  const shown = new Set(turns.flat().slice(0, MENTIONED));
  return apps.flatMap((own) => own.filter((s) => shown.has(s)));
}

/** `value` once it stops changing: each look at the app is a trip to it, too long to make for every letter. */
function useRested<T>(value: T, ms = 250): T {
  const [rested, setRested] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setRested(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return rested;
}

/** The sessions to look `typed` up in, read only while a `#` is being written (`undefined`: none is). Null for who
 * connected no app that has sessions: the menu then says nothing of it. */
export function useMentionableSessions(orgId: string, typed: string | undefined): OwnCodingSession[] | null {
  const asking = typed !== undefined;
  const recent = useOwnCodingSessions(orgId, "", asking);
  const connected = recent.data?.connected === true;
  // A session that left the recent ones is still found by its words.
  const words = useRested(typed);
  const found = useOwnCodingSessions(orgId, words ?? "", asking && connected && !!words);
  return connected ? [...(recent.data?.sessions ?? []), ...(found.data?.sessions ?? [])] : null;
}

/** A session a message names, by the title it had then. `id` null: the message is still on its way, so nobody can open
 * it yet. */
export interface CodingMention {
  id: string | null;
  title: string;
  app: SessionApp;
}

/** The session each `#handle` of a message meant when it was written: `meta.codingRefs`, or my own picks until the
 * server has the message. */
export function codingMentionsOf(meta: Record<string, unknown> | null | undefined): Map<string, CodingMention> | null {
  const refs = meta?.codingRefs;
  const mentions =
    refs && typeof refs === "object" && !Array.isArray(refs)
      ? Object.entries(refs as Record<string, CodingMention>).filter(([, ref]) => typeof ref?.id === "string")
      : codingPicksOf(meta).map(({ handle, title, app }): [string, CodingMention] => [
          handle,
          { id: null, title, app },
        ]);
  return mentions.length > 0 ? new Map(mentions) : null;
}

/** The session `#name` means in a message, and the part of the name it matched. A channel of that name comes first. */
export function codingMentionIn(
  sessions: ReadonlyMap<string, CodingMention> | null,
  name: string,
  channels: Record<string, string> | undefined,
): { mention: CodingMention; name: string } | null {
  if (!sessions) return null;
  for (const key of channelRefNames(name)) {
    if (channels?.[key]) return null;
    const mention = sessions.get(key);
    if (mention) return { mention, name: key };
  }
  return null;
}

/** "acme/loja · fix/total": where the work is. */
export const sessionPlace = (task: Pick<CodingTask, "project" | "branch" | "provider" | "app">) =>
  [task.project || sessionApp(task).name, task.branch].filter(Boolean).join(" · ");
