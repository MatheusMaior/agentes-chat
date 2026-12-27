import type { TFunction } from "i18next";
import type { AgentStatusLine, Message, WorkView } from "../api/types";
import type { MessageReceipt } from "../realtime/receipts";
import type { LiveRun } from "../realtime/streams";
import { runErrorText } from "./errors";
import { formatTime, keepWhole, lowerFirst } from "./format";
import { plainLines } from "./markdown";
import { usageWhen } from "./plan-usage";
import { replyOf } from "./reply";

/**
 * Long work (ADR 0121), the same on every app: the line under the agent's "Vou cuidar disso" (WorkLine on web, its
 * counterpart on the phone), the card's block and the agent's status line. Plain text, never cut: lines wrap, but for
 * the question it waits on, kept to two lines (its card, one tap away, has all of it).
 */

/** `t` with keys built at run time (a state's, a code's): the typed `t` of the web only takes literal keys. */
type Say = (key: string, options?: Record<string, unknown>) => string;
const loose = (t: TFunction) => t as unknown as Say;

/** Minutes as people say them: "12 min", "1 h 20 min". */
export function workDuration(t: TFunction, ms: number): string {
  const say = loose(t);
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return say("work.duration.minutes", { count: minutes });
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? say("work.duration.hoursMinutes", { h, m }) : say("work.duration.hours", { count: h });
}

export type WorkTone = "working" | "waiting" | "queued" | "done" | "failed" | "stopped";

export interface WorkLineView {
  tone: WorkTone;
  /** The line itself. */
  text: string;
  /** The latest update, as a second line (the agent's words, or the server's in the reader's language). */
  update: string | null;
  /** What it waits to hear, in place of that update: the question it asked. */
  question: { text: string; messageId: string | null } | null;
  /** "Tarefa #42", when it has a card. */
  task: { id: string; number: number; label: string } | null;
  /** Parar: while it isn't over, for who may stop it. */
  stop: { runId: string } | null;
  /** Ver resultado / Ver o que aconteceu: its end message. */
  result: { messageId: string; label: string } | null;
  /** Abrir conversa: where its updates are. */
  threadId: string | null;
}

export interface WorkLineContext {
  locale: string;
  now?: Date;
  /** The reader: "sua aprovação" when they asked for it. */
  meId?: string | null;
  agentName: string;
  /** Who stopped it, by id (null: unknown). */
  nameOf?: (userId: string) => string | null;
  /** The right hand that stopped it at someone's word, by id. */
  agentNameOf?: (agentId: string) => string | null | undefined;
  /** Who may stop it (`mayStopRun`: who asked, the agent's owner, an admin). */
  canStop: boolean;
  /** Shown inside the thread its updates go to: they are read there, so the line doesn't repeat the last one. */
  inUpdatesThread?: boolean;
}

/**
 * Whether a work's approval waits on the reader: it was asked of them (ADR 0084 addendum of 2026-12-18), not merely
 * their request. An older server sends no `approval`: then, as before, whoever asked for the work.
 */
export function approvalWaitsOn(
  w: Pick<WorkView, "approval" | "requestedByUserId">,
  meId: string | null | undefined,
): boolean {
  if (!meId) return false;
  return w.approval ? w.approval.askedOf.includes(meId) : w.requestedByUserId === meId;
}

/** The line under a work's anchor, in the reader's language. */
export function workLine(t: TFunction, w: WorkView, c: WorkLineContext): WorkLineView {
  const say = loose(t);
  const now = c.now ?? new Date();
  const since = Date.parse(w.startedAt);
  const mine = Boolean(c.meId && w.requestedByUserId === c.meId);
  const task = w.issue ? { ...w.issue, label: say("work.task", { number: w.issue.number }) } : null;
  const over = workIsOver(w);
  const stop = !over && c.canStop && w.runId ? { runId: w.runId } : null;
  const asked = w.state === "waiting_input" ? w.question : null;
  // Its card draws the Markdown; a line of plain text can't.
  const question = asked ? { ...asked, text: plainLines(asked.text).join(" ") || asked.text } : null;
  // The last update is news only while it works: once over, the report says where it ended.
  const update = over || question || c.inUpdatesThread ? null : (w.lastUpdate?.text ?? null);
  const base = { task, stop, threadId: w.threadId, update, question };
  const took = workDuration(t, (w.finishedAt ? Date.parse(w.finishedAt) : now.getTime()) - since);
  if (w.status === "done")
    return {
      ...base,
      tone: "done",
      text: say("work.line.done", { duration: took }),
      result: w.resultMessageId ? { messageId: w.resultMessageId, label: say("work.result") } : null,
    };
  if (w.status === "failed")
    return {
      ...base,
      tone: "failed",
      text: say("work.line.failed"),
      result: w.resultMessageId ? { messageId: w.resultMessageId, label: say("work.whatHappened") } : null,
    };
  if (w.status === "canceled") {
    const name = w.canceledByAgentId
      ? c.agentNameOf?.(w.canceledByAgentId)
      : w.canceledByUserId
        ? c.nameOf?.(w.canceledByUserId)
        : null;
    return {
      ...base,
      tone: "stopped",
      text: name
        ? say("work.line.canceled", { name, duration: took })
        : say("work.line.canceledAnon", { duration: took }),
      result: null,
    };
  }
  if (w.state === "queued" || w.status === "queued")
    return {
      ...base,
      tone: "queued",
      text: say("work.line.queued", { agent: c.agentName, position: w.queuePosition ?? 1 }),
      result: null,
    };
  const waits: Partial<Record<NonNullable<WorkView["state"]>, string>> = {
    agents_paused: "taskManager.state.paused",
    waiting_approval: approvalWaitsOn(w, c.meId) ? "work.line.waitingApprovalYou" : "work.line.waitingApproval",
    waiting_input: (asked?.requestedForUserId ? asked.requestedForUserId === c.meId : mine)
      ? "work.line.waitingAnswerYou"
      : "work.line.waitingAnswer",
    waiting_computer: "work.line.waitingComputer",
  };
  if (w.state === "paused")
    return {
      ...base,
      tone: "waiting",
      text: w.pausedUntil
        ? say("work.line.pausedUntil", { time: formatTime(c.locale, w.pausedUntil) })
        : say("work.line.paused"),
      result: null,
    };
  const wait = w.state ? waits[w.state] : undefined;
  if (wait) return { ...base, tone: "waiting", text: say(wait), result: null };
  // How long it has been at it, alone: when it says more next is its own cadence, nothing a person needs at a glance.
  return {
    ...base,
    tone: "working",
    text: say("work.line.working", { duration: workDuration(t, now.getTime() - since) }),
    result: null,
  };
}

/**
 * A handed work's line, under the reply of the agent that handed it ("Handed to Atlas · working on it · step 3 of 5 ·
 * 2 min"): `state` is the coloured word, `facts` what follows it. No task label (the chip above links it) and no last
 * update (the delegate's updates are the messages right below).
 */
export interface HandedLineView extends Pick<WorkLineView, "tone" | "stop" | "result" | "question"> {
  state: string;
  facts: string[];
  /** Failed: why, mid-sentence ("sem IA disponível"); empty when unknown. */
  why?: string;
}

export function handedLine(t: TFunction, w: WorkView, c: WorkLineContext): HandedLineView {
  const say = loose(t);
  const base = workLine(t, w, c);
  const now = c.now ?? new Date();
  // Each fact stays on one line ("2 min", "step 3 of 5"): the line wraps between them.
  const took = keepWhole(
    workDuration(t, (w.finishedAt ? Date.parse(w.finishedAt) : now.getTime()) - Date.parse(w.startedAt)),
  );
  const out = { tone: base.tone, stop: base.stop, result: base.result, question: base.question };
  if (w.status === "done") return { ...out, state: say("work.handed.ready"), facts: [took] };
  if (w.status === "failed") {
    // An ordinary job's report has the full reason. Hand-offs can fold their report into this line.
    const why = w.how !== "handed" && w.resultMessageId ? "" : handedWhy(t, w);
    return { ...out, state: say("work.handed.failed"), facts: [], why };
  }
  if (w.status === "canceled") return { ...out, state: say("work.handed.stopped"), facts: [took] };
  if (base.tone === "queued") return { ...out, state: say("work.handed.queued"), facts: [] };
  if (w.state === "agents_paused") return { ...out, state: lowerFirst(base.text), facts: [took] };
  const mine = Boolean(c.meId && w.requestedByUserId === c.meId);
  const asked = w.state === "waiting_input" ? w.question : null;
  const forMe = asked?.requestedForUserId ? asked.requestedForUserId === c.meId : mine;
  const waits: Partial<Record<NonNullable<WorkView["state"]>, string>> = {
    waiting_input: forMe ? "work.handed.waitingYou" : "work.handed.waiting",
    waiting_approval: approvalWaitsOn(w, c.meId) ? "work.handed.waitingApprovalYou" : "work.handed.waitingApproval",
    waiting_computer: "work.handed.waitingComputer",
    paused: "work.handed.paused",
  };
  const wait = w.state ? waits[w.state] : undefined;
  if (wait) return { ...out, state: say(wait), facts: [took] };
  const step = w.planStep ? [keepWhole(say("work.handed.step", w.planStep))] : [];
  return { ...out, state: say("work.handed.working"), facts: [...step, took] };
}

/** Why a handed work failed, mid-sentence: the short words for an agent with no AI, else its run error's. */
const handedWhy = (t: TFunction, w: Pick<WorkView, "errorCode">) =>
  w.errorCode === "run.no_ai" ? loose(t)("work.handed.noAi") : errorWords(t, w.errorCode);

/**
 * A reply's hand-off lines: one per work, but two or more that failed for one reason are one line, where the first
 * was. A work right after done ones handed to the same agent is their line (`earlier`, oldest first): it says the
 * newest, its dialog offers each. One that failed or was stopped keeps its own line.
 */
export type HandedRow =
  | { kind: "one"; work: WorkView; earlier?: WorkView[] }
  | { kind: "failed"; works: WorkView[]; text: string };

export function handedRows(t: TFunction, works: readonly WorkView[]): HandedRow[] {
  const failed = new Map<string, WorkView[]>();
  for (const w of works) {
    if (w.status !== "failed") continue;
    const same = failed.get(w.errorCode ?? "");
    // A second hand-off to the same agent keeps its own row.
    if (same?.some((x) => x.agentId === w.agentId)) continue;
    if (same) same.push(w);
    else failed.set(w.errorCode ?? "", [w]);
  }
  const out: HandedRow[] = [];
  for (const w of works) {
    const same = w.status === "failed" ? failed.get(w.errorCode ?? "") : undefined;
    if (!same || same.length < 2 || !same.includes(w)) {
      const prev = out.at(-1);
      if (
        prev?.kind === "one" &&
        prev.work.status === "done" &&
        prev.work.agentId === w.agentId &&
        prev.work.handedBy?.agentId === w.handedBy?.agentId
      )
        out[out.length - 1] = { kind: "one", work: w, earlier: [...(prev.earlier ?? []), prev.work] };
      else out.push({ kind: "one", work: w });
    } else if (same[0] === w) {
      const why = handedWhy(t, w);
      const count = same.length;
      const text = loose(t)(why ? "work.handed.failedGroupWhy" : "work.handed.failedGroup", { count, why });
      out.push({ kind: "failed", works: same, text });
    }
  }
  return out;
}

/**
 * The ends posted home for failed hand-offs (`work_end_failed`) whose line under the reply that handed them is among
 * `rows`: that line says it, so the helper's post isn't drawn as a second report. Not one with Continuar
 * (`workContinuable`), whose button is only there.
 */
export function handedReportsShown(
  rows: readonly { id: string; meta?: Record<string, unknown>; handedWorks?: readonly WorkView[] | null }[],
): Set<string> {
  const reports = new Set(
    rows.flatMap((r) =>
      (r.handedWorks ?? []).flatMap((w) =>
        w.status === "failed" && w.handedBy?.consultationId && w.resultMessageId ? [w.resultMessageId] : [],
      ),
    ),
  );
  if (reports.size === 0) return reports;
  return new Set(rows.flatMap((r) => (reports.has(r.id) && !workContinuable(r.meta) ? [r.id] : [])));
}

/** Keep replies beside the job, including a preview before a question. A thread is a separate action. */
export const replyToWorkHere = (m: Pick<Message, "threadId" | "longWork" | "meta">) =>
  !m.threadId &&
  Boolean(
    (m.longWork && !m.longWork.threadId) ||
      m.meta?.workReply === true ||
      m.meta?.workEnd ||
      (m.meta?.replyTo && (m.meta.questionId || m.meta.approvalId || m.meta.secretRequestId)),
  );

/** A thread the asker chose on a work card. Older jobs only sent progress there and still report in the main chat. */
export const inWorkThread = (work: WorkView | null | undefined) =>
  Boolean(
    work &&
      work.how !== "handed" &&
      work.homeThreadId === work.anchorMessageId &&
      work.threadId === work.anchorMessageId,
  );

/**
 * Where a live job posts its updates, questions and answer: only who asked can change it. Inside the chosen thread it
 * offers the way back to the chat.
 */
export function workThreadAction(work: WorkView, viewer: string | null | undefined, inside: boolean) {
  if (!viewer || viewer !== work.requestedByUserId || !work.runId || work.how === "handed" || workIsOver(work))
    return null;
  if (inside ? !inWorkThread(work) : work.homeThreadId || work.threadId) return null;
  return {
    runId: work.runId,
    inThread: !inside,
    label: inside ? "work.postInMain" : "work.postInThread",
  } as const;
}

export type WorkMove = NonNullable<ReturnType<typeof workThreadAction>>;

/**
 * A saved page, a second device, or an older page joined while the move was in flight can still
 * contain the original card. The anchor tells us exactly which open requests now live in its thread.
 * Earlier decisions, local drafts and other work (even with the same question) stay where they are.
 */
export function withoutMovedRequests(list: Message[]) {
  const pending = new Set<string>();
  const runs = new Set<string>();
  for (const { longWork: work } of list) {
    if (!work || !inWorkThread(work) || workIsOver(work)) continue;
    if (work.runId) runs.add(work.runId);
    if (work.question?.messageId) pending.add(work.question.messageId);
    if (work.approval?.messageId) pending.add(work.approval.messageId);
  }
  if (!runs.size && !pending.size) return list;
  return list.filter((m) => {
    if (m.local || m.threadId) return true;
    if (pending.has(m.id)) return false;
    if (!m.agentRunId || !runs.has(m.agentRunId)) return true;
    const { question, secretRequest } = m.meta ?? {};
    return !(
      (question && typeof question === "object" && "status" in question && question.status === "open") ||
      (secretRequest &&
        typeof secretRequest === "object" &&
        "status" in secretRequest &&
        secretRequest.status === "pending")
    );
  });
}

/** The main card already links to this exact request. Don't repeat it above the other composer. */
export function visibleRequestIds(message: Pick<Message, "id" | "longWork">, inside: boolean) {
  const w = message.longWork;
  const linked = !inside && w && inWorkThread(w) && workDestination(w).pending;
  return linked ? [message.id, linked] : [message.id];
}

/** Where to follow a job. Never invent a thread from its anchor. Pending cards take priority over progress. */
export function workDestination(w: WorkView, inside = false) {
  const question = w.state === "waiting_input" ? w.question?.messageId : null;
  const approval = w.state === "waiting_approval" ? w.approval?.messageId : null;
  const pending = question || approval || null;
  return {
    threadId: w.threadId,
    messageId: pending ?? (w.threadId ? null : w.anchorMessageId),
    label:
      w.threadId && !inside
        ? "work.openConversation"
        : question
          ? "work.viewQuestion"
          : approval
            ? "work.viewApproval"
            : "issues.openConversation",
    pending,
  } as const;
}

/**
 * Name an offscreen question by its own job, even if the agent just finished a different one.
 * Only reuse the title shown on a loaded progress card in this conversation. A missing or stale
 * association keeps the generic label. Never infer it from the agent, the latest job or the text.
 */
export function questionWorkTitle(
  rows: readonly Pick<Message, "id" | "channelId" | "threadId" | "meta" | "longWork">[],
  ask: { id: string; kind: string; agentId: string } | null | undefined,
  threadId: string | null = null,
): string | null {
  if (ask?.kind !== "question") return null;
  const card = rows.find((m) => m.threadId === threadId && m.meta?.questionId === ask.id);
  if (!card || card.meta?.confidential) return null;
  for (const row of rows) {
    const w = row.longWork;
    if (
      w?.question?.messageId === card.id &&
      w.status === "live" &&
      w.state === "waiting_input" &&
      w.agentId === ask.agentId &&
      w.channelId === card.channelId &&
      w.anchorMessageId === row.id &&
      row.channelId === card.channelId &&
      !row.meta?.confidential &&
      row.threadId === threadId &&
      w.threadId === threadId &&
      w.homeThreadId === threadId
    )
      return w.title.replace(/\s+/g, " ").trim() || null;
  }
  return null;
}

/** Held on a person's answer or approval. */
export const workWaitsOnPerson = (w: Pick<WorkView, "state">) =>
  w.state === "waiting_input" || w.state === "waiting_approval";

/** A work that ended (done, failed or stopped): its anchor is dimmed and keeps no promise. */
export const workIsOver = (w: Pick<WorkView, "status">) =>
  w.status === "done" || w.status === "failed" || w.status === "canceled";

/** A long work the conversation's last row speaks for: its run as that row reads one, and the card its "Ver" opens. */
export interface WorkBelow extends LiveRun {
  anchorId: string;
}

/**
 * The works at work whose card is no longer the conversation's last message (`rows`, oldest first): what was said after
 * it pushed it up, so the last row says they work, as for any run (ADR 0121, addendum of 2026-12-22). By the messages'
 * order and never by what is on screen: a row that came and went with the scroll would move the conversation. One per
 * agent, its newest, and none for an agent whose run here (`runs`) already has that row. One that waits has its own
 * card, and one that went on in a thread shows in that thread.
 */
export function worksBelow(
  t: TFunction,
  rows: readonly Pick<Message, "id" | "longWork">[],
  threadId: string | null,
  runs: readonly Pick<LiveRun, "agentId" | "status">[],
  runOf: (runId: string) => LiveRun | undefined,
): WorkBelow[] {
  const taken = new Set(
    runs.flatMap((r) =>
      r.status === "thinking" || r.status === "queued" || r.status === "running" ? [r.agentId] : [],
    ),
  );
  const out: WorkBelow[] = [];
  for (let i = rows.length - 2; i >= 0; i--) {
    const w = rows[i]?.longWork;
    if (w?.status !== "live" || w.state !== "working" || !w.runId || w.homeThreadId !== threadId) continue;
    if (taken.has(w.agentId)) continue;
    taken.add(w.agentId);
    const since = Date.parse(w.startedAt);
    const run = runOf(w.runId);
    out.push({
      ...run,
      // Between calls, and before this app hears the run: that it works, in a word that fits a phone.
      intent: run?.intent ?? loose(t)("work.handed.working"),
      runId: w.runId,
      agentId: w.agentId,
      channelId: w.channelId,
      threadId,
      // Never "writing…": its report comes whole, and it writes between its calls all along.
      status: "thinking",
      // The card's own time.
      startedAt: since,
      workingSince: since,
      anchorId: w.anchorMessageId,
    });
  }
  return out;
}

/**
 * The anchor's words once the work is over: the promise of the next update goes, since the line under it now says how
 * it ended ("Finished in 38 min"). The server's own anchor never promised one; an agent's keeps all but a last sentence
 * that promises a time ("Next update in ~10 min.").
 */
export function workAnchorBody(body: string, w: WorkView) {
  if (!workIsOver(w)) return body;
  const kept = body.replace(/(^|[.!?…]\s+)[^.!?…\n]*~\s?\d+\s?min[^.!?…\n]*[.!?…]?\s*$/i, "$1").trim();
  return kept || body;
}

/**
 * A work's end posted home after its AI provider failed (`meta.workEnd`): Continuar goes on from there, once (ADR 0121).
 * Null for any other message or once it was continued.
 */
export function workContinuable(meta: Record<string, unknown> | undefined) {
  const end = meta?.workEnd as
    | { status?: unknown; errorCode?: unknown; errorParams?: Record<string, unknown>; continuedRunId?: unknown }
    | undefined;
  if (end?.status !== "failed" || typeof end.errorCode !== "string") return null;
  // `run.our_error` with a provider: it failed there on the server's own key (`providerFailure` in the engine).
  if (!end.errorCode.startsWith("run.provider_") && !(end.errorCode === "run.our_error" && end.errorParams?.provider))
    return null;
  return {
    code: end.errorCode,
    ...(end.errorParams ? { params: end.errorParams } : {}),
    continuedRunId: typeof end.continuedRunId === "string" ? end.continuedRunId : null,
  };
}

/**
 * An answer cut off midway: its AI's program stopped after its tools ran (`meta.brainInterrupted`), or the server
 * restarted (`meta.interrupted`). Continuar goes on from there, once. Null where the server didn't say it can go on
 * (`continuable`: an older answer, or work handed between agents), and for a long work's end, which has its own.
 */
export function cutAnswer(meta: Record<string, unknown> | undefined) {
  const cut = (meta?.brainInterrupted ?? meta?.interrupted) as
    | { continuable?: unknown; continuedRunId?: unknown }
    | undefined;
  if (cut?.continuable !== true || meta?.workEnd) return null;
  return { code: undefined, continuedRunId: typeof cut.continuedRunId === "string" ? cut.continuedRunId : null };
}

/** What ended with no person stopping it and Continuar can go on from: a long work's end, or an answer cut off. */
export const failedContinuable = (
  meta: Record<string, unknown> | undefined,
): { code?: string | undefined; params?: Record<string, unknown>; continuedRunId: string | null } | null =>
  workContinuable(meta) ?? cutAnswer(meta);

/** Who asked for a stopped job, even when its report is at the top level or the thread's root belongs to
 * someone else. The server checks the person again. Only a report and its own work card identify the asker; a cut
 * answer's is whoever wrote last before it, where it is. */
export function workRequester(report: Message, loaded: readonly Message[]) {
  if (cutAnswer(report.meta)) {
    let asked: Message | undefined;
    for (const m of loaded)
      if (
        m.author.type === "person" &&
        m.channelId === report.channelId &&
        (m.id === report.threadId || (m.threadId ?? null) === (report.threadId ?? null)) &&
        m.createdAt <= report.createdAt &&
        (!asked || m.createdAt > asked.createdAt)
      )
        asked = m;
    return asked?.author.id ?? null;
  }
  const end = report.meta?.workEnd as { id?: unknown; status?: unknown } | undefined;
  if (
    report.author.type !== "agent" ||
    !report.agentRunId ||
    typeof end?.id !== "string" ||
    (end.status !== "failed" && end.status !== "canceled")
  )
    return null;
  const request = replyOf(report.meta);
  if (
    request &&
    !request.deleted &&
    request.author.type === "person" &&
    request.author.id &&
    (request.threadId ?? null) === (report.threadId ?? null)
  )
    return request.author.id;
  for (const m of loaded) {
    const job = m.longWork;
    if (
      job &&
      m.channelId === report.channelId &&
      job.id === end.id &&
      job.agentId === report.author.id &&
      job.resultMessageId === report.id
    )
      return job.requestedByUserId;
  }
  return null;
}

/** A visible end owns the recovery action for its run, even after Continue was used. */
export function workFailuresShown(rows: readonly Pick<Message, "author" | "agentRunId" | "meta" | "local">[]) {
  let shown: Set<string> | undefined;
  for (const row of rows) {
    if (row.local || row.author.type !== "agent" || !row.agentRunId || !workContinuable(row.meta)) continue;
    shown ??= new Set();
    shown.add(row.agentRunId);
  }
  return shown;
}

/** Don't offer to start over under a request that already has a Continue action. Keep other agents' failures,
 * including a later run of the same agent. Never alter the live state: paging the report out restores the receipt. */
export function receiptBesideWork(receipt: MessageReceipt | undefined, shown: ReadonlySet<string> | undefined) {
  if (!receipt?.runOf || !shown || receipt.byAgent) return receipt;
  const { runOf } = receipt;
  const agents = receipt.agents.filter(([id, phase]) => phase !== "failed" || !shown.has(runOf[id] ?? ""));
  if (agents.length === receipt.agents.length) return receipt;
  // Bystanders alone would now read as “nobody picked this up”.
  return agents.some(([, phase]) => phase !== "seen") ? { ...receipt, agents } : undefined;
}

/** How far along its plan is: "2 de 5". Null without a plan. */
export function workPlanProgress(w: Pick<WorkView, "plan">) {
  if (w.plan.length === 0) return null;
  return { done: w.plan.filter((p) => p.state === "done").length, total: w.plan.length };
}

/**
 * The agent's status line on background work: "Trabalhando há 20 min: X", "Em 2 trabalhos: A e B"… The time leads, so
 * a line cut to fit loses the end of the title, never the time.
 */
export function workStatusText(t: TFunction, line: AgentStatusLine, now = new Date()): string {
  const say = loose(t);
  const count = line.count ?? 1;
  const duration = line.since ? workDuration(t, now.getTime() - Date.parse(line.since)) : null;
  if (count === 1 && line.wait) {
    const key = `work.status.wait.${line.wait}`;
    return line.subject ? say(`${key}Titled`, { subject: line.subject }) : say(key);
  }
  if (count === 1) {
    if (duration)
      return line.subject
        ? say("work.status.oneFor", { duration, subject: line.subject })
        : say("work.status.oneUntitledFor", { duration });
    return line.subject ? say("work.status.one", { subject: line.subject }) : say("work.status.oneUntitled");
  }
  if (count === 2 && line.subject && line.second)
    return say("work.status.two", { first: line.subject, second: line.second });
  return line.subject
    ? say("work.status.many", { count, subject: line.subject, more: count - 1 })
    : say("work.status.manyUntitled", { count });
}

/** The server's own update of a silent work ("Ainda trabalhando nisso (22 min). Agora: rodando os testes."). */
export function autoUpdateText(t: TFunction, params: Record<string, unknown>): string {
  const say = loose(t);
  const minutes = Number(params.minutes ?? 0);
  const head = say("work.autoUpdate", { duration: workDuration(t, minutes * 60_000) });
  const kind = typeof params.kind === "string" ? params.kind : null;
  if (!kind) return head;
  const now = say(`presence.agent.${kind}`, { subject: typeof params.subject === "string" ? params.subject : "" });
  return `${head} ${say("work.autoUpdateNow", { now: lowerFirst(now) })}`;
}

/**
 * The status line the server posted, until ADR 0131's addendum of 2026-11-19, for a busy agent a person wrote to
 * (`talker_status`): that it couldn't answer yet, how long it had worked, when it would read them (its next step, or
 * `reads: "turn"`: when its computer's turn ended) and what it did; parked on its plan or budget (`wait`), that and when
 * it would be back (`until`). Nothing posts it any more: kept so those messages still read right.
 */
export function talkerStatusText(t: TFunction, params: Record<string, unknown>, locale?: string): string {
  const say = loose(t);
  const minutes = Number(params.minutes ?? 0);
  const back = typeof params.until === "string" && params.until ? usageWhen(t, locale, params.until) : null;
  if (params.wait === "budget")
    return back ? say("work.statusReplyBudget", { when: back }) : say("work.statusReplyBudgetUnknown");
  if (params.wait === "plan")
    return back ? say("work.statusReplyPlan", { when: back }) : say("work.statusReplyPlanUnknown");
  // Waiting for its computer it isn't working: the minutes are the wait's, and away there is no telling how long.
  if (params.wait === "away") return say("work.statusReplyAway");
  if (params.wait === "queued") return say("work.statusReplyQueued", { duration: workDuration(t, minutes * 60_000) });
  const head = say(params.reads === "turn" ? "work.statusReplyTurn" : "work.statusReply", {
    duration: workDuration(t, minutes * 60_000),
  });
  const kind = typeof params.kind === "string" ? params.kind : null;
  if (!kind) return head;
  const now = say(`presence.agent.${kind}`, { subject: typeof params.subject === "string" ? params.subject : "" });
  return `${head} ${say("work.autoUpdateNow", { now: lowerFirst(now) })}`;
}

/** A card's blocked badge (background work stopped on something, ADR 0121 §4): in its stage, not a column. */
export function blockedText(
  t: TFunction,
  blocked: { reason: string; text?: string } | null | undefined,
): string | null {
  const say = loose(t);
  if (!blocked) return null;
  if (blocked.reason === "failed") {
    const why = errorWords(t, blocked.text);
    return why ? say("work.blocked.failedWhy", { why }) : say("work.blocked.failed");
  }
  const known = ["waiting_approval", "waiting_input", "waiting_computer", "paused"];
  return say(`work.blocked.${known.includes(blocked.reason) ? blocked.reason : "waiting_approval"}`);
}

/** A run error's code ("run.stuck") in the reader's words, mid-sentence: no capital, no final period; empty if unknown. */
function errorWords(t: TFunction, code: unknown, params?: unknown) {
  if (typeof code !== "string" || !code) return "";
  const values = params && typeof params === "object" ? (params as Record<string, unknown>) : {};
  // A provider interruption already offers Continue here. Do not tell the reader to send the request again.
  const specific = code.startsWith("run.provider_")
    ? loose(t)(`work.failure.${code.slice(4)}`, { ...values, defaultValue: "" })
    : "";
  const reason = specific || runErrorText(t, code, values) || "";
  // Older reports and folded cards can lack the provider name or other interpolation values.
  return /\{\{[^{}]+\}\}/.test(reason) ? "" : lowerFirst(reason.replace(/\.$/, ""));
}

/**
 * The end the server posts home for a work that didn't finish or was stopped (`work_end_failed`, `work_end_canceled`):
 * why (`meta.workEnd.errorCode`) or by whom (`bodyParams.byName`), and the last update it posted.
 */
export function workEndBody(
  t: TFunction,
  code: "work_end_failed" | "work_end_canceled",
  params: Record<string, unknown>,
  end: unknown,
  fallback: string,
): string {
  const say = loose(t);
  const e = (end && typeof end === "object" ? end : {}) as {
    errorCode?: unknown;
    errorParams?: unknown;
    lastUpdate?: unknown;
    continuedRunId?: unknown;
  };
  if (code === "work_end_failed" && typeof e.continuedRunId === "string" && e.continuedRunId)
    return say("work.resumed");
  const why = errorWords(t, e.errorCode, e.errorParams);
  const name = typeof params.byName === "string" ? params.byName : "";
  const key =
    code === "work_end_failed"
      ? why
        ? "chat.body.work_end_failedWhy"
        : "chat.body.work_end_failed"
      : name
        ? "chat.body.work_end_canceledBy"
        : "chat.body.work_end_canceled";
  const head = say(key, { ...params, why, name, defaultValue: fallback });
  const last = typeof e.lastUpdate === "string" && e.lastUpdate ? `${say("work.lastUpdate")}: ${e.lastUpdate}` : "";
  return [head, last].filter(Boolean).join("\n\n");
}
