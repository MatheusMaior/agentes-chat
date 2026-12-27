import type { TFunction } from "i18next";
import type { Issue, IssueActivity, IssuePriority, IssueStatus, UnreadTask } from "../api/types";
import { joinNames, namesText, timeAgo } from "./format";
import { agentGrammar } from "./grammar";
import { blockedText, workIsOver } from "./long-work";
import { can } from "./permissions";
import { shownSteps } from "./work";

export const BOARD: IssueStatus[] = ["todo", "in_progress", "in_review", "done"];
export const STATUSES: IssueStatus[] = [...BOARD, "canceled"];
export const PRIORITIES: IssuePriority[] = ["low", "normal", "high"];

/** Columns a stage of the board holds at most (mirror of packages/engine/src/issue-columns.ts). */
export const STAGE_COLUMNS_MAX = 10;

/**
 * A handed work that finished the task: its run ended done with every criterion met. A turn that ends with criteria
 * open ended, nothing more (the server leaves the task in review, mirror of `setWorkIssueState`).
 */
export const handedFinished = (i: Pick<Issue, "criteria" | "backgroundWork">) =>
  i.backgroundWork?.how === "handed" && i.backgroundWork.status === "done" && i.criteria.every((c) => c.done);

/** A circle that fills as the work goes. */
export const STATUS_ICON: Record<IssueStatus, "stageTodo" | "stageProgress" | "stageReview" | "stageDone" | "close"> = {
  todo: "stageTodo",
  in_progress: "stageProgress",
  in_review: "stageReview",
  done: "stageDone",
  canceled: "close",
};

/**
 * Who sees "Excluir tarefa": who created it, an administrator, and, on a task no person created, whoever may give
 * agents work. Mirrors `mayDelete` in packages/engine/src/issue-deletion.ts, which decides.
 */
export function canDeleteIssue(
  org: Parameters<typeof can>[0],
  i: Pick<Issue, "createdBy">,
  myUserId: string | null | undefined,
) {
  if (i.createdBy.type === "person") return i.createdBy.id === myUserId || can(org, "administrator");
  return can(org, "assign_work") || can(org, "administrator");
}

/** The sentences of a task's delete confirmation: what goes with it (`who`: the agent that stops, when one is on it). */
export function deleteIssueText(t: TFunction, i: Pick<Issue, "subIssues">, who: string | null) {
  const steps = i.subIssues?.length ?? 0;
  return [
    t("issues.delete.body"),
    steps > 0 ? t("issues.delete.steps", { count: steps }) : "",
    who ? t("issues.delete.working", { name: who }) : "",
    t("common.cantUndo"),
  ]
    .filter(Boolean)
    .join(" ");
}

/** A task a DM or a private channel holds back: only who reads that conversation sees it (`channels`: the app's list). */
export function heldBack(i: Pick<Issue, "channelId">, channels: { id: string; visibility: string }[] | undefined) {
  if (!i.channelId || !channels) return false;
  const channel = channels.find((c) => c.id === i.channelId);
  return !channel || channel.visibility === "private";
}

/** An event of a task in the person's language from its code (`issues.event.*`); the server's words as the fallback. */
export function issueEventText(
  t: TFunction,
  a: Pick<IssueActivity, "text" | "textCode" | "textParams" | "assignee">,
  /** Names who an `assigned` event put on the task or took off it; without it, the event says only what happened. */
  nameOf?: (who: NonNullable<IssueActivity["assignee"]>) => string,
) {
  if (!a.textCode) return a.text;
  const who = a.assignee && nameOf ? nameOf(a.assignee) : "";
  if (who && (a.textCode === "assigned" || a.textCode === "unassigned"))
    return t(`issues.event.${a.textCode}_named`, { name: who, defaultValue: a.text });
  const p = a.textParams ?? {};
  const extra = {
    ...(p.status ? { status: t(`issues.status.${p.status}`, { defaultValue: p.status }) } : {}),
    ...(p.count ? { count: Number(p.count) } : {}),
    ...(p.priority ? { priority: t(`issues.priority.${p.priority}`, { defaultValue: p.priority }) } : {}),
  };
  return t(`issues.event.${a.textCode}`, { ...p, ...extra, defaultValue: a.text });
}

/** Description text → description + acceptance criteria (lines starting with "-", "*" or "[ ]"). */
export function splitCriteria(text: string) {
  const criteria: string[] = [];
  const rest: string[] = [];
  for (const line of text.split("\n")) {
    const m = line.match(/^\s*(?:[-*]\s*(?:\[[ x]?\]\s*)?|\[[ x]?\]\s*)(.+)$/i);
    if (m?.[1]?.trim()) criteria.push(m[1].trim());
    else rest.push(line);
  }
  return { description: rest.join("\n").trim(), criteria };
}

/** The agent whose work the task shows: the one its run is (`work.agentId`), else the first agent among who has it. */
export const taskAgentId = (i: Pick<Issue, "assignees" | "work">): string | null =>
  i.work?.agentId ?? i.assignees.find((a) => a.type === "agent")?.id ?? null;

/** Whether this person or agent is one of who has the task. */
export const isAssignee = (i: Pick<Issue, "assignees">, type: "person" | "agent", id: string | null | undefined) =>
  i.assignees.some((a) => a.type === type && a.id === id);

/** Who has a task, as words: "Ada", "Ada, João e Atlas"; past three, "João, Ada e mais 3". */
export const assigneeNames = (t: TFunction, names: string[]) =>
  names.length <= 3 ? joinNames(names, t) : namesText(t, names, 2);

/** An agent working on the issue now (a live run), not a stalled one. */
export const isWorking = (i: Pick<Issue, "work">) => Boolean(i.work && i.work.state !== "stalled");
/** In progress with an agent and no run alive: the agent took it but nobody is working. */
export const isStalled = (i: Pick<Issue, "work">) => i.work?.state === "stalled";
export const isOpen = (i: Pick<Issue, "status">) => i.status !== "done" && i.status !== "canceled";

/** The one state a task's card, row and list say, beside who has it ("Pergunta algo", "Parado há 2 dias"). */
export type CardState =
  | { kind: "approval" }
  | { kind: "question" }
  | { kind: "running" }
  | { kind: "stalled"; since: string }
  | { kind: "blocked"; blocked: NonNullable<Issue["blocked"]> };

/**
 * What a task's card says it needs or does now, from one place: its agent's work first, then background work stopped
 * on something, then a turn live in its conversation (`live`). A closed task says nothing. So a card never says
 * "Pergunta algo" and "Trabalhando" at once, as it did while the conversation's line read the live turn on its own.
 */
export function cardState(i: Pick<Issue, "status" | "work" | "blocked">, live = false): CardState | null {
  if (!isOpen(i)) return null;
  const w = i.work;
  if (w?.state === "waiting_approval") return { kind: "approval" };
  if (w?.state === "waiting_input") return { kind: "question" };
  if (w?.state === "running") return { kind: "running" };
  if (w?.state === "stalled") return { kind: "stalled", since: w.since };
  if (i.blocked) return { kind: "blocked", blocked: i.blocked };
  return live ? { kind: "running" } : null;
}

/**
 * Days since anyone touched an idle task, for a screen to say when `cardState` has nothing to say of it. Null while it
 * isn't idle.
 */
export const idleDays = (i: Pick<Issue, "idleSince">, now = Date.now()): number | null =>
  i.idleSince ? Math.floor((now - Date.parse(i.idleSince)) / 86_400_000) : null;

/** A waiting state calls on a person: the card wears its agent's sky. */
export const cardWaits = (s: CardState | null) => s?.kind === "approval" || s?.kind === "question";

/**
 * Which facts a board card keeps, on the web and the phone alike: a high priority (a low one is no news), a checklist
 * someone started, a conversation with something new for me. The rest stays on the task's page and in the list.
 */
export const cardKeeps = (i: Pick<Issue, "priority" | "criteria">, unread: number, mentions: number) => ({
  priority: i.priority === "high",
  criteria: i.criteria.some((c) => c.done),
  talk: unread > 0 || mentions > 0,
});

/**
 * A task's own step without the task's own number, on the web and the phone alike: "Updated a task · #86" on #86
 * says nothing the task doesn't. Another task's number stays.
 */
export const withoutOwnNumber = <S extends { detail?: string | null }>(step: S, number: number): S =>
  step.detail?.trim() === `#${number}` ? { ...step, detail: undefined } : step;

/**
 * An agent's steps on a task as its work box lists them, on the web and the phone alike: the ones a person reads,
 * without the task's own number, and none that would only say it updated this very task.
 */
export const taskSteps = <S extends { tool: string; detail?: string | null }>(steps: readonly S[], number: number) =>
  shownSteps(steps)
    .filter((s) => s.tool !== "update_issue" || s.detail?.trim() !== `#${number}`)
    .map((s) => withoutOwnNumber(s, number));

/** The agent whose work on a task stopped, when the task's one assignee is someone else: the state then names it. */
export const stoppedAgentId = (i: Pick<Issue, "assignees" | "work">): string | null =>
  isStalled(i) && i.work && !(i.assignees.length === 1 && isAssignee(i, "agent", i.work.agentId))
    ? i.work.agentId
    : null;

/**
 * The state in words: "Pede aprovação", "Pergunta algo", "Trabalhando", "Parado há 2 dias", the blocked reason.
 * `stopped`: the name of `stoppedAgentId`, "O Atlas parou há 2 dias".
 */
export function cardStateText(t: TFunction, s: CardState, now = new Date(), stopped?: string): string {
  switch (s.kind) {
    case "approval":
      return t("issues.work.waitingApproval");
    case "question":
      return t("issues.work.waitingInput");
    case "running":
      return t("threads.status.working");
    case "stalled":
      return stopped
        ? t("issues.work.stalledTitle", { ...agentGrammar(stopped), when: timeAgo(t, s.since, now.getTime()) })
        : t("issues.work.stalled", { when: timeAgo(t, s.since, now.getTime()) });
    case "blocked":
      return blockedText(t, s.blocked) ?? "";
  }
}

/** An issue someone asked an agent to implement, as a message carries it. */
export interface IssueWorkRef {
  issueId: string;
  number: number;
  title: string;
  agentId: string;
}

function workRef(v: unknown): IssueWorkRef | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  if (typeof o.issueId !== "string" || typeof o.number !== "number" || typeof o.title !== "string") return null;
  return {
    issueId: o.issueId,
    number: o.number,
    title: o.title,
    agentId: typeof o.agentId === "string" ? o.agentId : "",
  };
}

/** `meta.issueWork`: the root of the work thread in the requester's DM with the agent (shown as a card). */
export const issueWorkOf = (meta: Record<string, unknown> | null | undefined) => workRef(meta?.issueWork);
/** `meta.issueTaken`: the one line where the issue came from ("Ada took issue #24"). */
export const issueTakenOf = (meta: Record<string, unknown> | null | undefined) => workRef(meta?.issueTaken);

/** A task the right hand handed to an agent, as its reply carries it (`meta.tasks`): the chip opens its thread. */
export interface HandedTask extends IssueWorkRef {
  /** Its conversation (a channel of kind `task`) and its root: the thread the chip opens. */
  channelId: string;
  rootId: string;
}

/** `meta.tasks`: the tasks a reply handed on (ADR 0137 §13), one chip each. */
export function handedTasksOf(meta: Record<string, unknown> | null | undefined): HandedTask[] {
  const list = Array.isArray(meta?.tasks) ? (meta.tasks as unknown[]) : [];
  return list.flatMap((v) => {
    const ref = workRef(v);
    const { rootId, channelId } = v as { rootId?: unknown; channelId?: unknown };
    return ref && typeof rootId === "string" && typeof channelId === "string" ? [{ ...ref, channelId, rootId }] : [];
  });
}

/**
 * The tasks a conversation's hand-off lines follow (`ConsultPlaces.works`: every line drawn here), by issue id. A task
 * handed over is the taking agent's work (ADR 0121, addendum of 2026-11-15): its line says how the task stands.
 */
export function linedTasksOf(
  works: ReadonlyMap<string, readonly { issue: { id: string } | null }[]>,
): ReadonlySet<string> {
  return new Set([...works.values()].flatMap((list) => list.flatMap((w) => (w.issue ? [w.issue.id] : []))));
}

/**
 * A reply's task chips: `meta.tasks` but the tasks a hand-off line here follows (`linedTasksOf`). A chip beside that
 * line would say the same task twice, on whichever message of the run each lands.
 */
export function chippedTasksOf(
  meta: Record<string, unknown> | null | undefined,
  lined: ReadonlySet<string>,
): HandedTask[] {
  const tasks = handedTasksOf(meta);
  return lined.size === 0 ? tasks : tasks.filter((task) => !lined.has(task.issueId));
}

/**
 * The tasks the Tarefas count stands for that the screen doesn't show (`shown`: the ids on it): one its filters or its
 * project leave out, a canceled or an old finished one, one past the list's cap. The screen names them, so the count
 * always leads somewhere. A server from before the unread list said a task's number names none.
 */
export function unreadElsewhere(unread: readonly UnreadTask[] | undefined, shown: Iterable<string>) {
  const here = new Set(shown);
  return (unread ?? []).filter(
    (u): u is UnreadTask & { number: number; title: string } =>
      u.unread > 0 && u.number !== undefined && u.title !== undefined && !here.has(u.issueId),
  );
}

/**
 * `meta.taskConversation`: the root of a task's conversation (ADR 0145). It stands for the task and is never drawn:
 * the task's own screen is right there.
 */
export const taskConversationOf = (meta: Record<string, unknown> | null | undefined) => workRef(meta?.taskConversation);

/**
 * The conversation line of a task's screen on the phone: who took part (the first three), how many
 * messages, and an agent at work or when it last moved. Null for a task nobody wrote in yet.
 */
export function conversationLine(i: Pick<Issue, "conversation">) {
  const c = i.conversation;
  if (!c || c.count === 0) return null;
  return { count: c.count, people: c.participants.slice(0, 3), working: c.working, lastAt: c.lastAt };
}

/** Its conversation is the one its background work goes on in, not another one of the task's own. */
export const conversationIsWork = (i: Pick<Issue, "conversation" | "backgroundWork">) =>
  Boolean(i.backgroundWork && i.conversation?.channelId === i.backgroundWork.channelId);

/**
 * The tracked work a task's line in a chat speaks for (ADR 0335): its newest, unless that one ended and the agent is on
 * the task again in a run that isn't tracked yet.
 */
export function lineWorkOf(i: Pick<Issue, "backgroundWork" | "work">) {
  const tracked = i.backgroundWork;
  if (!tracked) return null;
  return workIsOver(tracked) && isWorking(i) && i.work?.runId !== tracked.runId ? null : tracked;
}

/**
 * How the agent's run on a task stands while no work of it is tracked (a run is only after some minutes, or when its
 * agent says so), in a tracked work's words. Null: nothing to say but the task's own stage.
 */
export function runLineOf({ work }: Pick<Issue, "work">) {
  if (work?.state === "running") return { tone: "working", state: "work.handed.working" } as const;
  if (work?.state === "waiting_approval") return { tone: "waiting", state: "work.handed.waitingApproval" } as const;
  if (work?.state === "waiting_input") return { tone: "waiting", state: "work.handed.waiting" } as const;
  if (work?.reason === "canceled") return { tone: "stopped", state: "work.handed.stopped" } as const;
  if (work?.reason) return { tone: "failed", state: "work.handed.failed" } as const;
  return null;
}
