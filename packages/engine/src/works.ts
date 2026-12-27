import { isUuid, type PubSub } from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  desc,
  type Executor,
  eq,
  gte,
  inArray,
  isNull,
  or,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { plainLines } from "@agenteschat/ui/markdown";
import { linkRunActions, publishMessageActions } from "./agent-actions";
import { notifiedIds } from "./approvals";
import { type AuthorityRun, runAuthority, samePrincipal, sentViaApp } from "./authority";
import { callOfRun } from "./calls/tools";
import { confidentialThreadSql, threadIsConfidential } from "./confidential";
import { answersHandOffs, consultationOrigin, settleHandedWorkTrace } from "./consultations";
import { getChannelCached } from "./context";
import { type ContextDeps, judgeOf } from "./context/summaries";
import { deliverNotice, publishDelivery } from "./delivery";
import { eligibleChannelAgents } from "./dispatch";
import { isAgentOnlyDm } from "./dms";
import { publishChannelEvent, publishMessageCreated } from "./events";
import { settleSteeredReturns } from "./follow-through";
import { cutMarked, cutText, untilClock } from "./format";
import { linkIssueToWork, setWorkIssueState } from "./issues";
import { deliverLive, renderSteered } from "./live-steer";
import { messageLink } from "./message-links";
import { asksAsPerson } from "./message-origin";
import { insertMessage, type Message, messageView, replyExcerpt, workRequest } from "./messages";
import { missionOfThread } from "./missions";
import { WITHDRAW_REQUEST_TOOL } from "./open-requests";
import { enqueue } from "./outbox";
import { lineLocale } from "./requester";
import { personCanPost } from "./routine-state";
import { personQuestionOf } from "./run-hold";
import { ACTIVE_RUN_STATUSES, appendToWorkInbox, askTakenBack, markPassedOn, passedOnTo } from "./run-inbox";
import { deliverNoticeToRun } from "./run-resume";
import { AGENTS_PAUSED_WAIT, type RunRow, runColumns, runState } from "./run-state";
import { type AgentRun, continuableEnd, isTerminal, personStopOf, replyThreadOf, runErrorDetail } from "./runs";
import { runStretchOf } from "./stretch";
import { surfaceOn } from "./surfaces/config";
import { surfaceConversationNow } from "./surfaces/deliveries";
import { ago, stepLine } from "./talker-snapshot";
import { channelReaderSql } from "./task-access";
import { nameWork } from "./thread-assess";
import { maskCredentials } from "./tool-detail";
import { currentWaits, type WaitKind } from "./waits";
import { recordReportedAsks, reportedAsks, type WorkEndAsks } from "./work-report";

const {
  agentConsultations,
  agentQuestions,
  approvals,
  agentRunSteps,
  agentWorks,
  agentRuns,
  channels,
  messages,
  users,
} = schema;

export type WorkRow = typeof agentWorks.$inferSelect;
export type WorkPlanItem = schema.WorkPlanItem;
export type WorkStatus = "queued" | "live" | "done" | "failed" | "canceled";

/**
 * Long work (ADR 0121): the run that is already working steps out of its conversation's slot, posts an anchor
 * and keeps answering where it was asked. In a main timeline progress lives on that anchor.
 */
export const WORK_LIMITS = {
  /** Live works per agent: they share its computer and browser. Past it the work waits in line. */
  perAgent: 3,
  sayMax: 280,
  updateMax: 500,
  titleMax: 80,
  planMax: 12,
  /** The agent's progress note (`progress_note`): what it reads again when its earlier steps are summarized. */
  noteMax: 4000,
  /** Between two updates, unless one is `important` (then at most one a minute). */
  minGapMs: 5 * 60_000,
  importantGapMs: 60_000,
  nextMin: 5,
  nextMax: 20,
  nextDefault: 10,
  /** A live work this old without a card gets one (§4). */
  cardAfterMs: 15 * 60_000,
  /** After the nudge, how long before the server posts the update itself. */
  graceMs: 3 * 60_000,
} as const;

/** The deterministic safety net (§1): a run still in the conversation after this much active time, or this many calls. */
export const WORK_AUTO_AFTER_MS = 4 * 60_000;
export const WORK_AUTO_AFTER_CALLS = 20;
/** The call count moves a run only after this much active time: many fast calls are still a quick answer. */
export const WORK_AUTO_MIN_MS = 90_000;

/** An API-model work run hands its job back after this long (the outbox lease ceiling is hours away). */
export const WORK_JOB_YIELD_MS = 60 * 60_000;

export const WORK_CHECK_IN_JOB = "agent_work.check_in";
export const WORK_FOLLOW_UP_JOB = "agent_work.follow_up";
/** A work ended in a channel with a responsible agent: the lead may take its next step (`tellChannelLead`). */
export const CHANNEL_LEAD_JOB = "channel.lead_turn";
export const WORK_IN_BACKGROUND_TOOL = "work_in_background";
export const POST_UPDATE_TOOL = "post_update";
export const STEER_WORK_TOOL = "steer_work";
export const STOP_WORK_TOOL = "stop_work";

let perOrgCap = 10;
/** The workspace's cap of live works (`AGENT_WORK_MAX_PER_ORG`), set once at boot. */
export const setWorkOrgCap = (n: number) => {
  perOrgCap = Math.max(1, Math.floor(n));
};

/** The executor of a run hears its move here (the tool may have run on another replica, through the bridge). */
export const workTopic = (runId: string) => `run-work:${runId}`;

type HomeFields = Pick<WorkRow, "how" | "homeThreadId" | "handedThreadId">;

/**
 * Where a work reports, in its `channelId`: the thread the ask was in. A handed work's run answers in another
 * conversation (the agents' DM, a task's), where `homeThreadId` is its own reply thread; the person's thread is
 * `handedThreadId`.
 */
export const workHomeThreadOf = (w: HomeFields) => (w.how === "handed" ? w.handedThreadId : w.homeThreadId);

/** A pre-existing work may already have an updates thread. Keep its links and replies working. */
export const updatesThreadOf = (w: Pick<WorkRow, "ownThread" | "anchorMessageId"> & HomeFields) =>
  w.how === "handed" ? w.handedThreadId : w.ownThread ? w.anchorMessageId : w.homeThreadId;

/** In SQL, the thread the work `w` (its alias) is read in: `updatesThreadOf`, else its progress card's replies. */
export const workThreadSql = (w: SQL) => sql`(case when ${w}.how = 'handed' then ${w}.handed_thread_id
  when ${w}.own_thread then ${w}.anchor_message_id else coalesce(${w}.home_thread_id, ${w}.anchor_message_id) end)`;

// A main timeline shows progress on the anchor itself. A hand-off can have its anchor in another conversation.
const flatWork = (w: WorkRow) => w.how !== "handed" && updatesThreadOf(w) === null;

async function progressOnAnchor(db: Executor, w: WorkRow) {
  if (!flatWork(w)) return false;
  // An explicit move can leave the anchor behind, as can deleting it. Then progress still has to reach
  // the destination, where there is no inline card to update.
  const [here] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, w.orgId),
        eq(messages.id, w.anchorMessageId),
        eq(messages.channelId, w.channelId),
        isNull(messages.threadId),
        isNull(messages.deletedAt),
      ),
    );
  return Boolean(here);
}

/**
 * Only a legacy work's automatic progress thread closed with a report in the main conversation.
 * A thread the requester chose is the work's home and keeps its follow-ups.
 */
export async function endedWorkThread(db: Executor, run: Pick<AgentRun, "orgId" | "agentId">, threadId: string) {
  const [work] = await db
    .select({ id: agentWorks.id })
    .from(agentWorks)
    .where(
      and(
        eq(agentWorks.orgId, run.orgId),
        eq(agentWorks.anchorMessageId, threadId),
        eq(agentWorks.agentId, run.agentId),
        eq(agentWorks.ownThread, true),
        inArray(agentWorks.status, ["done", "failed", "canceled"] satisfies WorkStatus[]),
      ),
    );
  return Boolean(work);
}

const clampNext = (n: unknown) =>
  Math.min(
    WORK_LIMITS.nextMax,
    Math.max(
      WORK_LIMITS.nextMin,
      typeof n === "number" && Number.isFinite(n) ? Math.round(n) : WORK_LIMITS.nextDefault,
    ),
  );

/** One plain line: credentials masked, and no @handle, so an update never calls another agent or person in. */
const plainText = (s: unknown, max: number) =>
  cutText(
    maskCredentials(String(s ?? ""))
      .replace(/(^|[^\w@.])@(?=[a-zA-Z0-9])/g, "$1")
      .replace(/\s+/g, " ")
      .trim(),
    max,
  );

/** A progress note as the agent gave it (`progress_note`), credentials masked; null: none given. */
export const cleanProgressNote = (s: unknown, max: number = WORK_LIMITS.noteMax) =>
  typeof s === "string" && s.trim() ? cutText(maskCredentials(s).trim(), max) : null;

/** What a tool adds when `cleanProgressNote` cut the note: unsaid, its end is gone without the agent knowing. */
export const progressNoteCut = (s: unknown, max: number = WORK_LIMITS.noteMax) => {
  const length = typeof s === "string" ? s.trim().length : 0;
  return length > max
    ? ` Your progress_note was cut: only its first ${max} of ${length} characters are kept. Save a shorter one.`
    : "";
};

/** A progress note as a run reads it again: its own words from earlier, data like any other saved text. */
export const progressNoteText = (note: string) =>
  `Your progress note on this work (you wrote it earlier; keep it current with progress_note):\n${note}`;

/**
 * The progress note a run keeps: its work's, else the mission's of its thread that its agent runs
 * (`missions.progress_note`; another agent brought into the thread has none); null: none.
 */
export async function progressNoteOf(
  db: Database,
  run: { orgId: string; agentId: string; workId?: string | null; threadRootId?: string | null },
): Promise<string | null> {
  if (run.workId) {
    const [w] = await db
      .select({ note: agentWorks.progressNote })
      .from(agentWorks)
      .where(and(eq(agentWorks.orgId, run.orgId), eq(agentWorks.id, run.workId)));
    return w?.note ?? null;
  }
  if (!run.threadRootId) return null;
  const [m] = await db
    .select({ note: schema.missions.progressNote })
    .from(schema.missions)
    .where(
      and(
        eq(schema.missions.orgId, run.orgId),
        eq(schema.missions.threadRootId, run.threadRootId),
        eq(schema.missions.agentId, run.agentId),
      ),
    );
  return m?.note ?? null;
}

/** Moves and releases count live works against the caps one at a time per workspace (§7). */
const lockWorkCaps = (tx: Executor, orgId: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`agent-works:${orgId}`}))`);

/** Starting a new work and continuing one that stopped claim the same slots. */
async function mustQueueWork(tx: Executor, run: Pick<WorkRow, "orgId" | "agentId">) {
  await lockWorkCaps(tx, run.orgId);
  const [live] = await tx
    .select({
      agent: sql<number>`count(*) filter (where ${agentWorks.agentId} = ${run.agentId})::int`,
      org: sql<number>`count(*)::int`,
    })
    .from(agentWorks)
    .where(and(eq(agentWorks.orgId, run.orgId), eq(agentWorks.status, "live")));
  return (live?.agent ?? 0) >= WORK_LIMITS.perAgent || (live?.org ?? 0) >= perOrgCap;
}

/** A plan as the agent gave it: at most 12 steps of plain text, each with its state. */
export function cleanPlan(input: unknown): WorkPlanItem[] | null {
  if (!Array.isArray(input)) return null;
  const states = new Set(["todo", "doing", "done"]);
  return input.slice(0, WORK_LIMITS.planMax).flatMap((p, i) => {
    const item = typeof p === "string" ? { text: p } : (p as { id?: unknown; text?: unknown; state?: unknown });
    const text = plainText(item?.text, 140);
    if (!text) return [];
    const state = typeof item.state === "string" && states.has(item.state) ? item.state : "todo";
    const id = typeof item.id === "string" && item.id ? item.id.slice(0, 40) : `s${i + 1}`;
    return [{ id, text, state: state as WorkPlanItem["state"] }];
  });
}

/**
 * A finished work's plan: once its run has ended no step is in progress, so a step the agent left `doing` (it
 * reported no plan after it) is open again. Steps it marked done stay done; nothing is marked done on its behalf.
 */
export function settledPlan(plan: WorkPlanItem[]): WorkPlanItem[] {
  return plan.some((p) => p.state === "doing")
    ? plan.map((p) => (p.state === "doing" ? { ...p, state: "todo" as const } : p))
    : plan;
}

/** `settledPlan` in SQL, for the update that ends a work: the same steps, in order, none left `doing`. */
const settledPlanSql = sql<WorkPlanItem[]>`coalesce((select jsonb_agg(case when step->>'state' = 'doing'
  then jsonb_set(step, '{state}', '"todo"') else step end order by at)
  from jsonb_array_elements(${agentWorks.plan}) with ordinality as steps(step, at)), '[]'::jsonb)`;

/** What the apps draw for a work: its line under the anchor, its card's block and the agent's status. */
export interface WorkView {
  id: string;
  agentId: string;
  channelId: string;
  title: string;
  status: WorkStatus;
  /**
   * While live, what its run does: works, waits on a person, its plan (`paused`) or its computer, or waits in line;
   * `agents_paused`: an admin paused every agent.
   */
  state:
    | "working"
    | "waiting_approval"
    | "waiting_input"
    | "paused"
    | "agents_paused"
    | "waiting_computer"
    | "queued"
    | null;
  how: "agent" | "auto" | "handed";
  anchorMessageId: string;
  /** Where to read updates. Null means the main timeline. */
  threadId: string | null;
  homeThreadId: string | null;
  runId: string | null;
  requestedByUserId: string | null;
  startedAt: string;
  finishedAt: string | null;
  nextUpdateAt: string | null;
  lastUpdate: { text: string; at: string; seq: number } | null;
  /** Waiting on an answer: what its run asked (the first if it asked several), and the message that holds the card. */
  question: { text: string; messageId: string | null; requestedForUserId: string | null } | null;
  /**
   * Waiting on an approval: who it was asked of (`notifiedIds`, as its inbox item and push went), so the apps say "your
   * approval" only to them (ADR 0084 addendum of 2026-12-18), never to whoever only asked for the work.
   */
  approval: { askedOf: string[]; messageId?: string } | null;
  plan: WorkPlanItem[];
  issue: { id: string; number: number } | null;
  resultMessageId: string | null;
  /** Queued: its place in its agent's line (1 = next). */
  queuePosition: number | null;
  /** Paused on usage: when it goes on, when known. */
  pausedUntil: string | null;
  /** Stopped by a person: who. */
  canceledByUserId: string | null;
  /** The right hand that made that stop at their word. */
  canceledByAgentId: string | null;
  errorCode: string | null;
  /** Handed over by another agent (`handOverWork`): that agent and its hand-off. */
  handedBy: { agentId: string; consultationId: string } | null;
  /** A handed work: the run that handed it, whose last message here carries its line. */
  askerRunId: string | null;
  /** Where its plan is: the first step not done, 1-based, never past the last. */
  planStep: { current: number; total: number } | null;
  /** Done: the first line of its report. */
  result: { text: string; messageId: string } | null;
}

/** The first step of a plan not done yet, 1-based (the last one once every step is done). */
export function planStepOf(plan: WorkPlanItem[]): WorkView["planStep"] {
  if (plan.length === 0) return null;
  const open = plan.findIndex((p) => p.state !== "done");
  return { current: open === -1 ? plan.length : open + 1, total: plan.length };
}

/** Why a work's run is parked on usage (`USAGE_WAIT_CODES`), as the agent reads it. */
const PAUSED_ON = new Map([
  ["plan_limit", "at its plan's limit"],
  ["budget", "at your monthly budget"],
  ["usage_pause", "near its plan's limit"],
]);

/**
 * A work whose run is parked on usage reads nothing new until it goes on: why and until when, in the agent's words.
 * `room`: a run of its agent thinking now can do the work instead. At a hard limit (a plan's, the budget) what that run
 * thinks with has room, or it would be parked too; near a plan's limit replies go on there, but long work pauses alike.
 */
function workPause(run: { status: string; code?: string | null; resetsAt?: string | null }, now = new Date()) {
  const why = run.status === "waiting_input" ? PAUSED_ON.get(run.code ?? "") : undefined;
  if (!why) return null;
  const reset = Date.parse(run.resetsAt ?? "");
  return {
    words: `paused ${why}${Number.isFinite(reset) ? ` until ${untilClock(new Date(reset), now)} UTC` : " (no reset time known)"}`,
    room: run.code !== "usage_pause",
  };
}

/** What a work can wait on besides usage and its computer, in the agent's words. `how`: what settles it. */
const WAITS_FOR: Partial<Record<WaitKind, { words: string; how?: string }>> = {
  secret: { words: "a secret a person gives on its card", how: "Only that card takes it, never a message." },
  browser_handoff: { words: "a person's help in its browser" },
  consultation: { words: "another agent's answer" },
  device: { words: "a device" },
  mission: { words: "a decision in its mission" },
};

/**
 * Why a work's run reads nothing new for now, in the agent's words: parked on usage (`workPause`), or waiting on a
 * question, an approval or another open request. What is passed on to it (`steerWork`) only joins its inbox: it never
 * answers or wakes that wait, as a message sent to the waiting run itself does. Null: it reads at its next step (a wait
 * for its computer too, often only moments).
 */
async function workHold(
  db: Executor,
  run: {
    id: string;
    orgId: string;
    threadRootId: string;
    status: string;
    code?: string | null;
    resetsAt?: string | null;
  },
  now = new Date(),
): Promise<{ words: string; room: boolean; how?: string } | null> {
  const paused = workPause(run, now);
  if (paused) return paused;
  const waiting = (words: string, how?: string) => ({
    words: `waiting for ${words}`,
    room: false,
    ...(how && { how }),
  });
  if (run.status === "waiting_approval")
    return waiting("a person's decision on its approval card", "Only that card decides it, never a message.");
  if (run.status !== "waiting_input" || run.code) return null;
  const question = await personQuestionOf(db, run.orgId, run.id);
  if (question) {
    // Whom a confidential thread asked stays there (ADR 0190).
    const name = (await threadIsConfidential(db, run.orgId, run.threadRootId)) ? null : question.name;
    return waiting(
      `an answer${name ? ` from ${name}` : ""} to its question`,
      "Passing a message on doesn't answer it: they answer on the question's card, or by replying to that card.",
    );
  }
  const [row] = await db
    .select({ transcript: agentRuns.transcript })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, run.orgId), eq(agentRuns.id, run.id)));
  if (!row) return null;
  for (const w of await currentWaits(db, { id: run.id, orgId: run.orgId, transcript: row.transcript })) {
    const known = WAITS_FOR[w.kind];
    if (known) return waiting(known.words, known.how);
  }
  return null;
}

/** Views of these works (by id), with their current runs' sub-states. */
export async function workViews(db: Executor, orgId: string, ids: string[]): Promise<Map<string, WorkView>> {
  const out = new Map<string, WorkView>();
  const unique = [...new Set(ids)];
  if (unique.length === 0) return out;
  const rows = await db
    .select()
    .from(agentWorks)
    .where(and(eq(agentWorks.orgId, orgId), inArray(agentWorks.id, unique)));
  if (rows.length === 0) return out;
  const runs = await db
    .select({
      id: agentRuns.id,
      workId: agentRuns.workId,
      status: agentRuns.status,
      error: agentRuns.error,
      waitingMachineId: agentRuns.waitingMachineId,
      code: sql<string | null>`${runState}->'waitingForBrain'->>'code'`,
      until: sql<
        string | null
      >`coalesce(${runState}->'waitingForBrain'->>'resetsAt', ${runState}->'waitingForBrain'->>'until')`,
      createdAt: agentRuns.createdAt,
    })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, orgId),
        inArray(
          agentRuns.workId,
          rows.map((r) => r.id),
        ),
      ),
    )
    .orderBy(desc(agentRuns.createdAt));
  const asking = runs.filter((r) => r.status === "waiting_input" && !r.code && !r.waitingMachineId).map((r) => r.id);
  const approving = runs.filter((r) => r.status === "waiting_approval").map((r) => r.id);
  const askedOf = new Map<string, Set<string>>();
  const approvalCards = new Map<string, { channelId: string; messageId: string; threadId: string | null }>();
  if (approving.length) {
    const pending = await db
      .select({
        approval: approvals,
        messageId: messages.id,
        channelId: messages.channelId,
        threadId: messages.threadId,
      })
      .from(approvals)
      .leftJoin(
        messages,
        and(eq(messages.orgId, orgId), eq(messages.id, approvals.messageId), isNull(messages.deletedAt)),
      )
      .where(
        and(
          eq(approvals.orgId, orgId),
          inArray(approvals.runId, approving),
          eq(approvals.status, "pending"),
          sql`${approvals.expiresAt} > now()`,
        ),
      )
      .orderBy(asc(approvals.createdAt), asc(approvals.id));
    for (const { approval: a, messageId, channelId, threadId } of pending) {
      if (!a.runId) continue;
      if (messageId && channelId && !approvalCards.has(a.runId))
        approvalCards.set(a.runId, { messageId, channelId, threadId });
      const ids = askedOf.get(a.runId) ?? new Set<string>();
      for (const id of await notifiedIds(db, a)) ids.add(id);
      askedOf.set(a.runId, ids);
    }
  }
  const questions = asking.length
    ? await db
        .select({
          runId: agentQuestions.runId,
          channelId: agentQuestions.channelId,
          threadId: agentQuestions.threadId,
          text: agentQuestions.text,
          messageId: agentQuestions.messageId,
          requestedForUserId: agentQuestions.requestedForUserId,
        })
        .from(agentQuestions)
        .leftJoin(messages, and(eq(messages.orgId, orgId), eq(messages.id, agentQuestions.messageId)))
        .where(
          and(
            eq(agentQuestions.orgId, orgId),
            inArray(agentQuestions.runId, asking),
            eq(agentQuestions.status, "open"),
            sql`${agentQuestions.expiresAt} > now()`,
            // A card still being posted has no id yet. Never link to a removed or relocated one.
            or(
              isNull(agentQuestions.messageId),
              and(
                eq(messages.channelId, agentQuestions.channelId),
                sql`${messages.threadId} is not distinct from ${agentQuestions.threadId}`,
                isNull(messages.deletedAt),
              ),
            ),
          ),
        )
        .orderBy(asc(agentQuestions.createdAt), asc(agentQuestions.id))
    : [];
  const queued = rows.filter((r) => r.status === "queued");
  const lines = queued.length
    ? await db
        .select({ id: agentWorks.id, agentId: agentWorks.agentId })
        .from(agentWorks)
        .where(
          and(
            eq(agentWorks.orgId, orgId),
            eq(agentWorks.status, "queued"),
            inArray(agentWorks.agentId, [...new Set(queued.map((q) => q.agentId))]),
          ),
        )
        .orderBy(asc(agentWorks.createdAt), asc(agentWorks.id))
    : [];
  const issueIds = rows.flatMap((r) => (r.issueId ? [r.issueId] : []));
  const numbers = issueIds.length
    ? new Map(
        (
          await db
            .select({ id: schema.issues.id, number: schema.issues.number })
            .from(schema.issues)
            .where(and(eq(schema.issues.orgId, orgId), inArray(schema.issues.id, issueIds)))
        ).map((i) => [i.id, i.number]),
      )
    : new Map<string, number>();
  // A sealed reply may have been delivered under the original request. Follow the actual visible report
  // in this channel, including after a move or continuation. A deleted result must not leave a dead link.
  const reportIds = rows.flatMap((r) => (r.resultMessageId ? [r.resultMessageId] : []));
  const reports = new Map(
    (reportIds.length
      ? await db
          .select({
            id: messages.id,
            channelId: messages.channelId,
            threadId: messages.threadId,
            body: sql<string>`case when ${messages.meta} ? 'confidential' then '' else ${messages.body} end`,
            code: sql<string | null>`${messages.meta}->'workEnd'->>'errorCode'`,
          })
          .from(messages)
          .where(and(eq(messages.orgId, orgId), inArray(messages.id, reportIds), isNull(messages.deletedAt)))
      : []
    ).map((m) => [m.id, m]),
  );
  const handedIds = rows.flatMap((r) => (r.consultationId ? [r.consultationId] : []));
  const handOffs = handedIds.length
    ? new Map(
        (
          await db
            .select({
              id: agentConsultations.id,
              agentId: agentConsultations.askerAgentId,
              runId: agentConsultations.askerRunId,
            })
            .from(agentConsultations)
            .where(and(eq(agentConsultations.orgId, orgId), inArray(agentConsultations.id, handedIds)))
        ).map((c) => [c.id, c]),
      )
    : new Map<string, { id: string; agentId: string; runId: string }>();
  for (const w of rows) {
    const run = runs.find((r) => r.workId === w.id);
    const status = w.status as WorkStatus;
    let state: WorkView["state"] = null;
    if (status === "queued") state = "queued";
    else if (status === "live" && run) {
      if (run.status === "waiting_approval") state = "waiting_approval";
      else if (run.status === "waiting_input") {
        state =
          run.code === "work_queue"
            ? "queued"
            : run.code === AGENTS_PAUSED_WAIT
              ? "agents_paused"
              : PAUSED_ON.has(run.code ?? "")
                ? "paused"
                : run.waitingMachineId || run.code
                  ? "waiting_computer"
                  : "waiting_input";
      } else state = "working";
    }
    const mine = lines.filter((l) => l.agentId === w.agentId);
    // Only one asked in the work's own conversation: a view reaches whoever reads that one.
    const asked =
      state === "waiting_input" ? questions.find((q) => q.runId === run?.id && q.channelId === w.channelId) : undefined;
    const approval = state === "waiting_approval" && run ? approvalCards.get(run.id) : undefined;
    const card = approval?.channelId === w.channelId ? approval : undefined;
    const detail = status === "failed" ? runErrorDetail(run?.error) : null;
    const stop = status === "canceled" ? personStopOf(run?.error) : null;
    const handOff = w.consultationId ? handOffs.get(w.consultationId) : undefined;
    const delivered = w.resultMessageId ? reports.get(w.resultMessageId) : undefined;
    const report = delivered?.channelId === w.channelId ? delivered : undefined;
    const resultText =
      status === "done" && report?.body ? replyExcerpt(plainLines(report.body)[0] ?? report.body, 160) : null;
    out.set(w.id, {
      id: w.id,
      agentId: w.agentId,
      channelId: w.channelId,
      title: w.title,
      status,
      state,
      how: w.how === "auto" || w.how === "handed" ? w.how : "agent",
      anchorMessageId: w.anchorMessageId,
      threadId: asked ? asked.threadId : card ? card.threadId : updatesThreadOf(w),
      homeThreadId: report ? report.threadId : workHomeThreadOf(w),
      runId: run?.id ?? null,
      requestedByUserId: w.requestedByUserId,
      startedAt: w.startedAt.toISOString(),
      finishedAt: w.finishedAt?.toISOString() ?? null,
      nextUpdateAt: w.nextUpdateAt?.toISOString() ?? null,
      lastUpdate:
        w.lastUpdateText && w.updateSeq > 0
          ? { text: w.lastUpdateText, at: w.lastUpdateAt.toISOString(), seq: w.updateSeq }
          : null,
      question: asked
        ? {
            text: plainText(asked.text, WORK_LIMITS.updateMax),
            messageId: asked.messageId,
            requestedForUserId: asked.requestedForUserId,
          }
        : null,
      approval:
        state === "waiting_approval" && run
          ? { askedOf: [...(askedOf.get(run.id) ?? [])].sort(), ...(card ? { messageId: card.messageId } : {}) }
          : null,
      plan: w.finishedAt ? settledPlan(w.plan) : w.plan,
      issue: w.issueId && numbers.has(w.issueId) ? { id: w.issueId, number: numbers.get(w.issueId) as number } : null,
      resultMessageId: report?.id ?? null,
      queuePosition: state === "queued" ? Math.max(1, mine.findIndex((l) => l.id === w.id) + 1) : null,
      pausedUntil: state === "paused" ? (run?.until ?? null) : null,
      canceledByUserId: stop?.userId ?? null,
      canceledByAgentId: stop?.agentId ?? null,
      errorCode: detail?.errorCode ?? (status === "failed" ? (report?.code ?? null) : null),
      handedBy: handOff ? { agentId: handOff.agentId, consultationId: handOff.id } : null,
      askerRunId: handOff?.runId ?? null,
      planStep: planStepOf(w.finishedAt ? settledPlan(w.plan) : w.plan),
      result: resultText && report ? { text: resultText, messageId: report.id } : null,
    });
  }
  return out;
}

export async function workView(db: Executor, orgId: string, id: string) {
  return (await workViews(db, orgId, [id])).get(id) ?? null;
}

/** A work's line quotes its latest update: the message that posted it was deleted (`text` null) or came back. */
export async function rewriteWorkUpdate(
  deps: { db: Executor; pubsub?: PubSub },
  update: Pick<Message, "orgId" | "meta">,
  text: string | null,
) {
  const { id, seq } = (update.meta.workUpdate ?? {}) as { id?: unknown; seq?: unknown };
  if (typeof id !== "string" || typeof seq !== "number") return;
  const [work] = await deps.db
    .update(agentWorks)
    .set({ lastUpdateText: text })
    .where(and(eq(agentWorks.orgId, update.orgId), eq(agentWorks.id, id), eq(agentWorks.updateSeq, seq)))
    .returning({ id: agentWorks.id });
  if (work) await announceWork(deps.pubsub, deps.db, update.orgId, id);
}

/** Tells the conversation a work changed (its line redraws) and the workspace that its agent's status moved. */
export async function announceWork(pubsub: PubSub | undefined, db: Executor, orgId: string, id: string) {
  if (!pubsub) return;
  const view = await workView(db, orgId, id);
  if (!view) return;
  await publishChannelEvent(pubsub, {
    type: "agent.work",
    channelId: view.channelId,
    threadId: view.homeThreadId,
    agentId: view.agentId,
    runId: view.runId,
    work: view,
  });
  const { announceAgentStatus } = await import("./agent-status");
  await announceAgentStatus(pubsub, orgId, view.agentId).catch(() => {});
}

type RunLike = Pick<
  AgentRun,
  | "id"
  | "orgId"
  | "agentId"
  | "channelId"
  | "threadRootId"
  | "triggerMessageId"
  | "replyInThread"
  | "background"
  | "workId"
  | "status"
> &
  Partial<Pick<AgentRun, "transcript" | "state">>;

/**
 * Whether a run may become long work (§1): a person is behind it, in a channel or DM people read,
 * not a mission's thread, not a routine's run, not work a live call waits to hear and not one that already is.
 */
export async function workEligible(db: Executor, run: RunLike): Promise<boolean> {
  if (run.workId || isTerminal(run.status)) return false;
  // Asked out loud in a call: people wait to hear it there, and its move would post lines in the call's chat.
  if (await movableRun(db, run)) return (await callOfRun(db, run)) === null;
  return Boolean(await handedHome(db, run));
}

/**
 * Where a run another agent handed work to (in an agents' DM or a task's conversation, `answersHandOffs`) reports
 * for the person behind the chain: the conversation where that person asked (`consultationOrigin`), on their
 * authority. Null when no person is behind it (a routine's chain), it answers agents only, or that conversation is
 * read on the surface now.
 */
export async function handedHome(db: Executor, run: RunLike) {
  if (run.background) return null;
  const channel = await getChannelCached(db as Database, run.orgId, run.channelId);
  if (!channel || !answersHandOffs(channel)) return null;
  // Only a run a hand-off started: one a note joined keeps its own course (`handOverWork`).
  const [started] = await db
    .select({ id: agentConsultations.id })
    .from(agentConsultations)
    .where(
      and(
        eq(agentConsultations.orgId, run.orgId),
        eq(agentConsultations.targetRunId, run.id),
        eq(agentConsultations.messageId, run.triggerMessageId),
      ),
    )
    .limit(1);
  if (!started) return null;
  const origin = await consultationOrigin(db, run.orgId, run.id);
  if (!origin) return null;
  // Only the right hand's own posts reach the surface (`queueSurfaceDelivery`): a colleague's report home would stay in
  // the app, so the result goes back to the agent that handed it, which posts it there.
  if (surfaceOn() && (await surfaceConversationNow(db, run.orgId, origin.channelId))) return null;
  const authority = await runAuthority(db, run);
  return authority.kind === "person" ? { ...origin, personId: authority.personId, consultationId: started.id } : null;
}

/** Whether a run's work may leave where it answers now (`moveRun`, `moveToBackground`). */
export async function movableRun(db: Executor, run: RunLike): Promise<boolean> {
  if (run.background) return false;
  const channel = await getChannelCached(db as Database, run.orgId, run.channelId);
  if (!channel || (channel.kind !== "channel" && channel.kind !== "dm") || isAgentOnlyDm(channel)) return false;
  const thread = replyThreadOf(run);
  if (thread && (await missionOfThread(db, run.orgId, thread))) return false;
  return (await runAuthority(db, run)).kind === "person";
}

export interface MoveInput {
  how: "agent" | "auto";
  title: string;
  /**
   * The agent's line to the people (plain text). Empty on an automatic move: the cheap model words it with the title,
   * else the apps word the server's line (`work_auto_moved`).
   */
  say?: string;
  nextUpdateMin?: number;
  plan?: WorkPlanItem[] | null;
  /** `true`: a card on the board; a number: that issue. */
  card?: boolean | number;
  description?: string;
}

/**
 * Release the conversation slot and post its status in one transaction. Background work changes scheduling only.
 * The original reply target also addresses questions, approvals, artifacts and the eventual report. The anchor
 * tracks progress, never a new conversation. Null means the run already moved or ended.
 */
export async function moveToBackground(
  deps: { db: Database; pubsub?: PubSub; context?: ContextDeps },
  runId: string,
  input: MoveInput,
  now = new Date(),
): Promise<{ work: WorkRow; anchor: Message; queued: boolean } | null> {
  const { db } = deps;
  const [current] = await db.select().from(agentRuns).where(eq(agentRuns.id, runId));
  const handedFrom = current && !current.workId ? await handedHome(db, current) : null;
  if (handedFrom) {
    // A run answering another agent: its work reports where the person asked, anchored on the hand-off.
    const handed = await handOverWork(
      deps,
      handedFrom.consultationId,
      { title: input.title, plan: input.plan ?? null },
      now,
    );
    if (!handed) return null;
    const [anchor] = await db.select().from(messages).where(eq(messages.id, handed.anchorMessageId));
    return anchor ? { work: handed, anchor: anchor as Message, queued: handed.status === "queued" } : null;
  }
  const words = await workWords(deps, runId, input.title, input.how === "auto" && !input.say);
  const title = words.title;
  const moved = await db.transaction(async (tx) => {
    const [run] = await tx.select().from(agentRuns).where(eq(agentRuns.id, runId)).for("update");
    if (!run || run.workId || isTerminal(run.status)) return null;
    // A run of a confidential thread (ADR 0190) answers there and nowhere else: an anchor of its own would be a
    // second place for what it read.
    if (await threadIsConfidential(tx, run.orgId, run.threadRootId)) return null;
    const home = replyThreadOf(run);
    const requester = (await runAuthority(tx, run)).personId;
    const next = clampNext(input.nextUpdateMin);
    const queued = await mustQueueWork(tx, run);
    const workId = Bun.randomUUIDv7();
    const say = plainText(input.say || words.say, WORK_LIMITS.sayMax);
    const locale = await lineLocale(tx, run.orgId, requester, run.id);
    const anchor = await insertMessage(tx, {
      orgId: run.orgId,
      channelId: run.channelId,
      threadId: home,
      author: { type: "agent", agentId: run.agentId, runId: run.id, hop: run.hop },
      body: say || autoMovedText(locale),
      meta: {
        longWork: { id: workId, ...(input.how === "auto" ? { auto: true } : {}) },
        // `minutes` only for phone builds whose words still promised the next update.
        ...(say ? {} : { bodyCode: "work_auto_moved", bodyParams: { minutes: String(next) } }),
      },
    });
    const [work] = await tx
      .insert(agentWorks)
      .values({
        id: workId,
        orgId: run.orgId,
        agentId: run.agentId,
        channelId: run.channelId,
        homeThreadId: home,
        anchorMessageId: anchor.id,
        ownThread: false,
        title,
        plan: input.plan ?? [],
        status: queued ? "queued" : "live",
        how: input.how,
        requestedByUserId: requester,
        lastUpdateAt: now,
        nextUpdateAt: queued ? null : new Date(now.getTime() + next * 60_000),
        startedAt: now,
      })
      .returning();
    if (!work) return null;
    await tx
      .update(agentRuns)
      .set({ workId, updatedAt: now })
      .where(and(eq(agentRuns.id, run.id), isNull(agentRuns.workId)));
    if (!queued) await scheduleCheckIn(tx, work);
    // The 15-minute card (§4) doesn't wait on a missed update: a work that reports on time gets it too.
    await enqueue(tx, {
      orgId: work.orgId,
      kind: WORK_CHECK_IN_JOB,
      payload: { workId: work.id, seq: 0, phase: "card" },
      dedupeKey: `${WORK_CHECK_IN_JOB}:${work.id}:card`,
      runAt: new Date(work.startedAt.getTime() + WORK_LIMITS.cardAfterMs),
      maxAttempts: 4,
    });
    return { work, anchor, queued, run, home };
  });
  if (!moved) return null;
  localMoves.add(runId);
  const { work, anchor, run, home } = moved;
  // A card for substantial work, or the issue the run already works on (§4).
  if (input.card !== undefined && input.card !== false) {
    await ensureWorkCard(deps, work.id, {
      number: typeof input.card === "number" ? input.card : undefined,
      description: input.description,
    }).catch(() => null);
  } else if (run.issueId) {
    await ensureWorkCard(deps, work.id, {}).catch(() => null);
  }
  if (deps.pubsub) {
    // The conversation drops the run's live bubble ("background" marks the run) and draws the anchor with its line.
    await publishChannelEvent(deps.pubsub, {
      type: "agent.idle",
      channelId: run.channelId,
      threadId: home,
      agentId: run.agentId,
      runId: run.id,
      background: true,
    });
    await publishMessageCreated(deps.pubsub, messageView(anchor));
    await announceWork(deps.pubsub, db, run.orgId, work.id);
    await deps.pubsub.publish(workTopic(run.id), { type: "run.work", runId: run.id, workId: work.id }).catch(() => {});
  }
  const [fresh] = await db.select().from(agentWorks).where(eq(agentWorks.id, work.id));
  return { work: fresh ?? work, anchor, queued: moved.queued };
}

/**
 * Work another agent handed over (`tell_agent`, or the right hand handing a task, ADR 0121 addendum): the run that
 * took the hand-off becomes background work that reports where the person behind the chain asked (`handedHome`), so
 * its updates, its questions and its report reach them as its own messages, and its card moves by itself. Anchored
 * on the hand-off's message (one per hand-off); the run keeps answering where it was handed the work. Nothing for a
 * heads-up, a run nobody is behind, one that answers agents only, or one already at work on something else.
 */
export async function handOverWork(
  deps: { db: Database; pubsub?: PubSub; context?: ContextDeps },
  consultationId: string,
  input: { title?: string; plan?: WorkPlanItem[] | null } = {},
  now = new Date(),
): Promise<WorkRow | null> {
  const { db } = deps;
  const [c] = await db.select().from(agentConsultations).where(eq(agentConsultations.id, consultationId));
  if (!c?.targetRunId) return null;
  const [note] = await db
    .select({ meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.orgId, c.orgId), eq(messages.id, c.messageId)));
  if ((note?.meta.agentNote as { headsUp?: unknown } | undefined)?.headsUp === true) return null;
  const [target] = await db.select().from(agentRuns).where(eq(agentRuns.id, c.targetRunId));
  // Only a run the hand-off started: one it joined is at work on something else, which keeps its own course.
  if (!target || target.workId || isTerminal(target.status) || target.triggerMessageId !== c.messageId) return null;
  const home = await handedHome(db, target);
  if (!home) return null;
  const title =
    plainText(input.title, WORK_LIMITS.titleMax) || plainText(c.question.split("\n")[0], WORK_LIMITS.titleMax);
  const work = await db.transaction(async (tx) => {
    const [run] = await tx.select().from(agentRuns).where(eq(agentRuns.id, target.id)).for("update");
    if (!run || run.workId || isTerminal(run.status)) return null;
    const queued = await mustQueueWork(tx, run);
    const [row] = await tx
      .insert(agentWorks)
      .values({
        orgId: run.orgId,
        agentId: run.agentId,
        channelId: home.channelId,
        // Its own reply thread where it runs: the executor posts its report there (`meta.workEnd`), copied home.
        homeThreadId: replyThreadOf(run),
        handedThreadId: home.threadId,
        anchorMessageId: c.messageId,
        ownThread: false,
        title,
        plan: input.plan ?? [],
        status: queued ? "queued" : "live",
        how: "handed",
        consultationId: c.id,
        requestedByUserId: home.personId,
        lastUpdateAt: now,
        nextUpdateAt: queued ? null : new Date(now.getTime() + WORK_LIMITS.nextDefault * 60_000),
        startedAt: now,
      })
      .onConflictDoNothing({ target: agentWorks.anchorMessageId })
      .returning();
    if (!row) return null;
    await tx
      .update(agentRuns)
      .set({ workId: row.id, updatedAt: now })
      .where(and(eq(agentRuns.id, run.id), isNull(agentRuns.workId)));
    if (!queued) await scheduleCheckIn(tx, row);
    return row;
  });
  if (!work) return null;
  localMoves.add(target.id);
  // Its card from the start (the task it was handed, or a new one): it moves with the work from here on.
  await ensureWorkCard(deps, work.id, {}).catch(() => null);
  if (deps.pubsub)
    await deps.pubsub
      .publish(workTopic(target.id), { type: "run.work", runId: target.id, workId: work.id })
      .catch(() => {});
  await announceWork(deps.pubsub, db, work.orgId, work.id);
  const [fresh] = await db.select().from(agentWorks).where(eq(agentWorks.id, work.id));
  return fresh ?? work;
}

/**
 * A person asked it to go on elsewhere (`post_message` with `move_here`): from now on the run answers at `to`'s
 * channel's top level (`replyThreadOf`: its root is its trigger), its long work's updates and report too, and every
 * later wake of it, which reads this row. A line where it was links to `to`.
 */
export async function moveRun(
  deps: { db: Database; pubsub?: PubSub },
  run: Pick<
    AgentRun,
    "id" | "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId" | "replyInThread" | "hop" | "workId"
  >,
  to: Message,
) {
  const from = { channelId: run.channelId, threadId: replyThreadOf(run), agentId: run.agentId, runId: run.id };
  const link = messageLink(run.orgId, to);
  const now = new Date();
  const line = await deps.db.transaction(async (tx) => {
    await tx
      .update(agentRuns)
      .set({ channelId: to.channelId, threadRootId: run.triggerMessageId, replyInThread: false, updatedAt: now })
      .where(eq(agentRuns.id, run.id));
    if (run.workId)
      await tx
        .update(agentWorks)
        .set({ channelId: to.channelId, homeThreadId: null, ownThread: false, updatedAt: now })
        .where(eq(agentWorks.id, run.workId));
    return insertMessage(tx, {
      orgId: run.orgId,
      channelId: from.channelId,
      threadId: from.threadId,
      author: { type: "agent", agentId: run.agentId, runId: run.id, hop: run.hop },
      body: `Continues in ${link}`,
      meta: { movedOn: true, bodyCode: "moved_on", bodyParams: { link } },
    });
  });
  localMoves.add(run.id);
  if (!deps.pubsub) return;
  await publishMessageCreated(deps.pubsub, messageView(line));
  // Live rows keep the place they started in: this one ends where it was and, unless it is long work, starts over.
  const background = run.workId ? { background: true as const } : {};
  await publishChannelEvent(deps.pubsub, { type: "agent.idle", ...from, ...background });
  if (!run.workId)
    await publishChannelEvent(deps.pubsub, {
      type: "agent.thinking",
      ...from,
      channelId: to.channelId,
      threadId: null,
    });
  await deps.pubsub.publish(workTopic(run.id), { type: "run.moved", runId: run.id }).catch(() => {});
}

/**
 * A work's title: the one given, else its thread's when a person wrote it, else a short name the org's cheap model
 * gives the conversation, in its language. Never the ask's own words (a raw message, a link, a GIF): what the apps
 * say the agent works on and what its task is called. Empty when nothing names it (the apps say "in the background").
 * `say`: on a move the server made, the same call also words the agent's line about the work (empty when it can't).
 */
async function workWords(
  deps: { db: Database; context?: ContextDeps },
  runId: string,
  given: string,
  say = false,
): Promise<{ title: string; say: string }> {
  const kept = plainText(given, WORK_LIMITS.titleMax);
  if (kept && !say) return { title: kept, say: "" };
  const [run] = await deps.db
    .select({
      orgId: agentRuns.orgId,
      rootId: agentRuns.threadRootId,
      agentId: agentRuns.agentId,
      askId: agentRuns.triggerMessageId,
    })
    .from(agentRuns)
    .where(eq(agentRuns.id, runId));
  if (!run) return { title: kept, say: "" };
  let title = kept;
  if (!title) {
    const [thread] = await deps.db
      .select({ title: schema.threads.title, auto: schema.threads.titleAuto })
      .from(schema.threads)
      .where(and(eq(schema.threads.orgId, run.orgId), eq(schema.threads.rootMessageId, run.rootId)));
    if (thread?.title?.trim() && !thread.auto) title = plainText(thread.title, WORK_LIMITS.titleMax);
  }
  if ((title && !say) || !deps.context) return { title, say: "" };
  const named = await nameWork(deps.context, { ...run, runId }).catch(() => null);
  return {
    title: title || plainText(named?.title, WORK_LIMITS.titleMax),
    say: say ? plainText(named?.say, WORK_LIMITS.sayMax) : "",
  };
}

/**
 * The anchor's words when the safety net moved the run and the cheap model couldn't word the work (stored as the
 * fallback; the apps word `work_auto_moved`). No time: the line under it says when the next update comes.
 */
export const autoMovedText = (locale: AppLocale) => serverText(locale, "chat.body.work_auto_moved");

/** The update the server posts for a silent work (stored as the fallback; the apps word `work_auto_update`). */
export const autoUpdateText = (locale: AppLocale, minutes: number) =>
  serverText(locale, "work.autoUpdate", {
    duration: serverText(locale, "work.duration.minutes", { count: String(minutes) }),
  });

async function scheduleCheckIn(tx: Executor, work: Pick<WorkRow, "id" | "orgId" | "updateSeq" | "nextUpdateAt">) {
  if (!work.nextUpdateAt) return;
  await enqueue(tx, {
    orgId: work.orgId,
    kind: WORK_CHECK_IN_JOB,
    payload: { workId: work.id, seq: work.updateSeq, phase: "nudge" },
    dedupeKey: `${WORK_CHECK_IN_JOB}:${work.id}:${work.updateSeq}:${work.nextUpdateAt.getTime()}`,
    runAt: work.nextUpdateAt,
    maxAttempts: 4,
  });
}

/**
 * When a run and its person last spoke since `since` (ADR 0121, addendum of 2026-12-20), or null: a message the run
 * posted where it answers (its replies, its `say_now` lines, its cards), a question or an approval it asked or got
 * answered, or a person's message it read as it worked. Keep the conversation's slot while they exchange
 * messages so the next one still reaches this run directly. A quiet run can yield that slot without moving
 * any of its replies.
 */
export async function lastExchange(
  db: Executor,
  run: Pick<AgentRun, "id" | "orgId" | "agentId" | "channelId">,
  since: Date,
): Promise<Date | null> {
  const from = since.toISOString();
  const [row] = rowsOf<{ at: string | Date | null }>(
    await db.execute(sql`select greatest(
      (select max(m.created_at) from ${messages} m
        where m.org_id = ${run.orgId}::uuid and m.channel_id = ${run.channelId}::uuid
          and m.author_agent_id = ${run.agentId}::uuid and m.created_at >= ${from}::timestamptz
          and m.deleted_at is null
          and (m.agent_run_id = ${run.id}::uuid or m.meta->'sayNow'->>'runId' = ${run.id})),
      (select max(greatest(q.created_at, q.answered_at)) from ${agentQuestions} q
        where q.org_id = ${run.orgId}::uuid and q.run_id = ${run.id}::uuid and (q.created_at >= ${from}::timestamptz or q.answered_at >= ${from}::timestamptz)),
      (select max(greatest(a.created_at, a.decided_at)) from ${approvals} a
        where a.org_id = ${run.orgId}::uuid and a.run_id = ${run.id}::uuid and (a.created_at >= ${from}::timestamptz or a.decided_at >= ${from}::timestamptz)),
      (select max(s.created_at) from ${agentRunSteps} s
        where s.org_id = ${run.orgId}::uuid and s.run_id = ${run.id}::uuid and s.kind = 'context' and s.created_at >= ${from}::timestamptz
          and jsonb_typeof(s.data->'steeredMessageIds') = 'array'
          and exists (select 1 from jsonb_array_elements_text(s.data->'steeredMessageIds') read(id)
            join ${messages} pm on pm.id = read.id::uuid
            where pm.org_id = ${run.orgId}::uuid and pm.author_type = 'person'))
    ) as at`),
  );
  return row?.at ? new Date(row.at) : null;
}

/** The live work a run is (its newest work row), or null. */
export async function workOfRun(db: Executor, runId: string): Promise<WorkRow | null> {
  const [row] = await db
    .select({ work: agentWorks })
    .from(agentRuns)
    .innerJoin(agentWorks, eq(agentWorks.id, agentRuns.workId))
    .where(eq(agentRuns.id, runId));
  return row?.work ?? null;
}

/** `quiet`: nothing to post, and nothing wrong either (the agent reads it as a plain answer, not a refusal). */
export type UpdateOutcome =
  | { ok: true; message: Message | null; work: WorkRow }
  | { ok: false; reason: string; quiet?: boolean; planned?: WorkRow };

/**
 * `post_update` (§3): one plain line on the anchor or in the existing thread, at least 5 min after the last unless `important` (then a
 * minute), with the next promise clamped to 5–20 min. Moves the card's plan and activity too.
 */
export async function postWorkUpdate(
  deps: { db: Database; pubsub?: PubSub },
  runId: string,
  input: {
    text: string;
    nextUpdateMin?: number;
    plan?: WorkPlanItem[] | null;
    important?: boolean;
    /** Names a work that has no title yet (a move the server made that nothing could name); else ignored. */
    title?: string;
    /** Replaces the agent's progress note (`cleanProgressNote`), even when the line isn't posted. */
    progressNote?: string | null;
  },
  now = new Date(),
): Promise<UpdateOutcome> {
  const text = plainText(input.text, WORK_LIMITS.updateMax);
  const title = plainText(input.title, WORK_LIMITS.titleMax);
  if (!text && !input.progressNote) return { ok: false, reason: "Write the update: one plain line." };
  const noted = input.progressNote ? "Note saved. " : "";
  const out = await deps.db.transaction(async (tx) => {
    const work = await workOfRun(tx, runId);
    if (!work || (work.status !== "live" && work.status !== "queued"))
      return {
        ok: false as const,
        quiet: true,
        reason:
          "Not posted: this run isn't background work, so there is no update to give. Say it in your reply (call work_in_background first for long work).",
      };
    const [locked] = await tx.select().from(agentWorks).where(eq(agentWorks.id, work.id)).for("update");
    if (!locked || (locked.status !== "live" && locked.status !== "queued"))
      return { ok: false as const, reason: "This work ended." };
    // The run can have received a confidential result after starting this work. No part of the
    // update (including title, plan or progress note) may then reach the original conversation.
    const [run] = await tx
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.orgId, locked.orgId), eq(agentRuns.workId, locked.id), eq(agentRuns.id, runId)));
    if (!run || isTerminal(run.status)) return { ok: false as const, quiet: true, reason: "This run ended." };
    if (await threadIsConfidential(tx, run.orgId, run.threadRootId))
      return { ok: false as const, quiet: true, reason: "Keep this update in the confidential thread." };
    // The note is the agent's own: saved whatever happens to the line, like the plan below.
    if (input.progressNote)
      await tx.update(agentWorks).set({ progressNote: input.progressNote }).where(eq(agentWorks.id, locked.id));
    // A note alone is saved quietly: no line for people.
    if (!text) return { ok: false as const, quiet: true, reason: "Note saved; nothing posted. Keep working." };
    const since = now.getTime() - (locked.updateSeq > 0 ? locked.lastUpdateAt.getTime() : 0);
    const gap = input.important ? WORK_LIMITS.importantGapMs : WORK_LIMITS.minGapMs;
    if (locked.updateSeq > 0 && since < gap) {
      const due = locked.nextUpdateAt ?? new Date(locked.lastUpdateAt.getTime() + WORK_LIMITS.minGapMs);
      // Agents have no clock and update after each step: the plan they sent still moves the card.
      const [planned] = input.plan
        ? await tx
            .update(agentWorks)
            .set({ plan: input.plan, updatedAt: now })
            .where(eq(agentWorks.id, locked.id))
            .returning()
        : [];
      return {
        ok: false as const,
        quiet: true,
        planned,
        reason: `${noted}${planned ? "Plan saved; the line was not posted" : "Not posted"}: your last update went out ${Math.floor(since / 60_000)} min ago, which still covers it. Keep working; the next is due at ${due.toISOString().slice(11, 16)} UTC.${input.important ? "" : " A blocker or an early result can't wait: send it with important."}`,
      };
    }
    const seq = locked.updateSeq + 1;
    const next = clampNext(input.nextUpdateMin);
    const named = title && !locked.title ? title : "";
    const message = (await progressOnAnchor(tx, locked))
      ? null
      : await insertMessage(tx, {
          orgId: locked.orgId,
          channelId: locked.channelId,
          threadId: updatesThreadOf(locked),
          author: { type: "agent", agentId: locked.agentId, runId, hop: run.hop },
          body: text,
          meta: { workUpdate: { id: locked.id, seq } },
        });
    const [updated] = await tx
      .update(agentWorks)
      .set({
        updateSeq: seq,
        lastUpdateAt: now,
        lastUpdateText: text,
        nextUpdateAt: locked.status === "live" ? new Date(now.getTime() + next * 60_000) : null,
        ...(input.plan ? { plan: input.plan } : {}),
        ...(named ? { title: named } : {}),
        updatedAt: now,
      })
      .where(and(eq(agentWorks.id, locked.id), eq(agentWorks.updateSeq, locked.updateSeq)))
      .returning();
    if (!updated) return { ok: false as const, quiet: true, reason: "Another update just landed: keep working." };
    // Its own thread had no name either (the move names it after the work), or only the cheap model's: it takes the
    // agent's.
    const renamed =
      named && locked.ownThread
        ? await tx
            .update(schema.threads)
            .set({ title: named, titleAuto: false })
            .where(
              and(
                eq(schema.threads.orgId, locked.orgId),
                eq(schema.threads.rootMessageId, locked.anchorMessageId),
                sql`(${schema.threads.title} is null or ${schema.threads.titleAuto})`,
              ),
            )
            .returning({ id: schema.threads.rootMessageId })
        : [];
    await scheduleCheckIn(tx, updated);
    // A check-in delivered before this update but not read yet would ask for the update just posted.
    await dropWorkNotices(tx, runId, { checkInsOnly: true });
    return { ok: true as const, message, work: updated, renamed: renamed.length > 0 };
  });
  if (!out.ok) {
    if ("planned" in out && out.planned) {
      if (out.planned.issueId) await setWorkIssueState(deps, out.planned, { plan: true }).catch(() => null);
      await announceWork(deps.pubsub, deps.db, out.planned.orgId, out.planned.id);
    }
    return out;
  }
  if (deps.pubsub && out.message) await publishMessageCreated(deps.pubsub, messageView(out.message));
  if (out.renamed)
    await publishChannelEvent(deps.pubsub, {
      type: "thread.updated",
      channelId: out.work.channelId,
      threadId: out.work.anchorMessageId,
      change: "title",
      state: "open",
    });
  if (out.work.issueId)
    await setWorkIssueState(deps, out.work, { update: text, plan: Boolean(input.plan) }).catch(() => null);
  await announceWork(deps.pubsub, deps.db, out.work.orgId, out.work.id);
  return out;
}

/**
 * Job `agent_work.check_in` (§3): the promised update didn't come. First a nudge only the agent reads (live on a
 * steerable turn, else at its next step) and one more look after the grace; then the server posts the update itself,
 * worded from the run's automatic status line, and promises the next in 10 min. Also gives a work going 15 min its
 * card. A work that waits on something has no timer; an update meanwhile (`update_seq` moved) makes this a no-op.
 */
export async function checkInWork(
  deps: { db: Database; pubsub?: PubSub; context?: ContextDeps },
  orgId: string,
  input: { workId: string; seq: number; phase: "nudge" | "fallback" | "card"; due?: number },
  now = new Date(),
): Promise<"none" | "nudged" | "posted"> {
  const { db } = deps;
  const [work] = await db
    .select()
    .from(agentWorks)
    .where(and(eq(agentWorks.orgId, orgId), eq(agentWorks.id, input.workId)));
  if (work?.status !== "live") return "none";
  // A live work this old gets its card whatever its updates did (§4).
  if (!work.issueId && now.getTime() - work.startedAt.getTime() >= WORK_LIMITS.cardAfterMs)
    await ensureWorkCard(deps, work.id, {}).catch(() => null);
  if (input.phase === "card" || work.updateSeq !== input.seq || !work.nextUpdateAt) return "none";
  if (work.nextUpdateAt.getTime() > now.getTime() + 1000 && input.phase === "nudge") return "none";
  // The fallback belongs to the promise it was queued for: a wait in between restarted the timer (same seq).
  if (input.phase === "fallback" && input.due !== undefined && work.nextUpdateAt.getTime() !== input.due) return "none";
  const [run] = await db
    .select(runColumns)
    .from(agentRuns)
    .where(and(eq(agentRuns.workId, work.id), eq(agentRuns.orgId, orgId)))
    .orderBy(desc(agentRuns.createdAt))
    .limit(1);
  if (!run || isTerminal(run.status)) return "none";
  // Waiting on a person, its plan or its computer: the card that stopped it is the update.
  if (run.status !== "running" && run.status !== "queued") return "none";
  if (input.phase === "nudge") {
    const due = work.nextUpdateAt.toISOString().slice(11, 16);
    const delivered = await db.transaction((tx) =>
      deliverNoticeToRun(tx, run, {
        kind: "work_check_in",
        text: `You promised an update by ${due} UTC. Post one line with post_update: what's done, what's next, when the next update comes.`,
        refs: { workId: work.id, seq: String(work.updateSeq) },
      }),
    );
    await enqueue(db, {
      orgId,
      kind: WORK_CHECK_IN_JOB,
      payload: { workId: work.id, seq: work.updateSeq, phase: "fallback", due: work.nextUpdateAt.getTime() },
      dedupeKey: `${WORK_CHECK_IN_JOB}:${work.id}:${work.updateSeq}:fallback:${work.nextUpdateAt.getTime()}`,
      runAt: new Date(now.getTime() + WORK_LIMITS.graceMs),
      maxAttempts: 4,
    });
    await publishDelivery(deps.pubsub, delivered).catch(() => {});
    if (deps.pubsub)
      await deliverLive({ db, pubsub: deps.pubsub }, run, { messageId: delivered.message.id, urgent: false });
    return "nudged";
  }
  return (await postFallbackUpdate(deps, work, run, now)) ? "posted" : "none";
}

async function postFallbackUpdate(
  deps: { db: Database; pubsub?: PubSub },
  work: WorkRow,
  run: Pick<RunRow, "id" | "hop">,
  now: Date,
) {
  const [agent] = await deps.db
    .select({ kind: schema.agents.statusKind, subject: schema.agents.statusSubject, runId: schema.agents.statusRunId })
    .from(schema.agents)
    .where(eq(schema.agents.id, work.agentId));
  const line = agent?.runId === run.id && agent.kind ? { kind: agent.kind, subject: agent.subject ?? "" } : null;
  const minutes = Math.max(1, Math.round((now.getTime() - work.startedAt.getTime()) / 60_000));
  const locale = await lineLocale(deps.db, work.orgId, work.requestedByUserId, run.id);
  const posted = await deps.db.transaction(async (tx) => {
    const seq = work.updateSeq + 1;
    const [updated] = await tx
      .update(agentWorks)
      .set({
        updateSeq: seq,
        lastUpdateAt: now,
        lastUpdateText: autoUpdateText(locale, minutes),
        nextUpdateAt: new Date(now.getTime() + WORK_LIMITS.nextDefault * 60_000),
        updatedAt: now,
      })
      .where(and(eq(agentWorks.id, work.id), eq(agentWorks.updateSeq, work.updateSeq), eq(agentWorks.status, "live")))
      .returning();
    if (!updated) return null;
    const message = (await progressOnAnchor(tx, updated))
      ? null
      : await insertMessage(tx, {
          orgId: updated.orgId,
          channelId: updated.channelId,
          threadId: updatesThreadOf(updated),
          author: { type: "agent", agentId: work.agentId, runId: run.id, hop: run.hop },
          body: autoUpdateText(locale, minutes),
          meta: {
            workUpdate: {
              id: work.id,
              seq,
              auto: true,
              minutes,
              ...(line ? { kind: line.kind, subject: line.subject } : {}),
            },
            bodyCode: "work_auto_update",
            bodyParams: { minutes: String(minutes), ...(line ? { kind: line.kind, subject: line.subject } : {}) },
          },
        });
    await scheduleCheckIn(tx, updated);
    return { message, work: updated };
  });
  if (!posted) return false;
  if (deps.pubsub && posted.message) await publishMessageCreated(deps.pubsub, messageView(posted.message));
  if (posted.work.issueId)
    await setWorkIssueState(deps, posted.work, { update: posted.work.lastUpdateText ?? "" }).catch(() => null);
  await announceWork(deps.pubsub, deps.db, work.orgId, work.id);
  return true;
}

/** The work's run stopped on something (a person, its plan, its computer, the line): no timer while it waits. */
export async function pauseWorkTimer(deps: { db: Database; pubsub?: PubSub }, run: Pick<AgentRun, "workId" | "orgId">) {
  if (!run.workId) return;
  const [w] = await deps.db
    .update(agentWorks)
    .set({ nextUpdateAt: null, updatedAt: new Date() })
    .where(and(eq(agentWorks.id, run.workId), eq(agentWorks.status, "live")))
    .returning();
  if (w?.issueId) await setWorkIssueState(deps, w, {}).catch(() => null);
  await announceWork(deps.pubsub, deps.db, run.orgId, run.workId);
}

/** Back to work after a wait: the promise starts again with 10 min. */
export async function resumeWorkTimer(
  deps: { db: Database; pubsub?: PubSub },
  run: Pick<AgentRun, "workId" | "orgId">,
  now = new Date(),
) {
  if (!run.workId) return;
  const w = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .update(agentWorks)
      .set({ nextUpdateAt: new Date(now.getTime() + WORK_LIMITS.nextDefault * 60_000), updatedAt: now })
      .where(
        and(eq(agentWorks.id, run.workId as string), eq(agentWorks.status, "live"), isNull(agentWorks.nextUpdateAt)),
      )
      .returning();
    if (row) await scheduleCheckIn(tx, row);
    return row ?? null;
  });
  if (!w) return;
  if (w.issueId) await setWorkIssueState(deps, w, {}).catch(() => null);
  await announceWork(deps.pubsub, deps.db, run.orgId, w.id);
}

/** Whether the work waits in line (its run parks at the loop top until it is released). */
export async function workQueued(db: Executor, workId: string) {
  const [w] = await db.select({ status: agentWorks.status }).from(agentWorks).where(eq(agentWorks.id, workId));
  return w?.status === "queued";
}

/**
 * The work's run ended (§3, §7): closes it once (`finished_at is null`), with its report home. A report the run
 * already posted home (`meta.workEnd`) is kept, and its own status counts (a run that ran out of steps, got stuck or
 * was cut off by its brain ends `done` but its work didn't finish); otherwise (a stop, a failure, an end with nothing
 * to say) the server posts the end there, with why and the last update. Its card moves with it and the next work in
 * line starts.
 */
export async function endWork(
  deps: { db: Database; pubsub?: PubSub; stoppedWhileRunning?: boolean },
  run: Omit<AgentRun, "profiles">,
  runStatus: "done" | "failed" | "canceled",
  now = new Date(),
): Promise<WorkRow | null> {
  if (!run.workId) return null;
  const { db } = deps;
  const ended = await db.transaction(async (tx) => {
    const [reply] = run.replyMessageId
      ? await tx
          .select({ id: messages.id, meta: messages.meta, body: messages.body, channelId: messages.channelId })
          .from(messages)
          .where(and(eq(messages.orgId, run.orgId), eq(messages.id, run.replyMessageId)))
      : [];
    const posted = reply?.meta.workEnd as { id?: unknown; status?: unknown } | undefined;
    const report = posted?.id === run.workId ? reply : undefined;
    const status = report && runStatus === "done" && posted?.status === "failed" ? "failed" : runStatus;
    const [work] = await tx
      .update(agentWorks)
      .set({ status, finishedAt: now, nextUpdateAt: null, plan: settledPlanSql, updatedAt: now })
      .where(
        and(
          eq(agentWorks.orgId, run.orgId),
          eq(agentWorks.id, run.workId as string),
          isNull(agentWorks.finishedAt),
          // A late worker may return from a canceled turn after the person has already continued the work.
          sql`(select r.id from ${agentRuns} r where r.org_id = ${run.orgId}::uuid
            and r.work_id = ${run.workId}::uuid order by r.created_at desc, r.id desc limit 1) = ${run.id}::uuid`,
        ),
      )
      .returning();
    if (!work) return null;
    let resultId = report?.id ?? null;
    let end: Message | null = null;
    let receipts = false;
    // Handed work: its report was posted where it was handed the work, which no person reads. A copy goes home, as it,
    // written to the person there (`reportsHome` in context.ts), so not folded as words to another agent.
    if (report && work.how === "handed" && report.channelId !== work.channelId) {
      const { memoryUpdates: _m, consulted: _c, stepLimit: _s, toAgent: _t, ...kept } = report.meta;
      end = await insertMessage(tx, {
        orgId: work.orgId,
        channelId: work.channelId,
        threadId: work.handedThreadId,
        author: { type: "agent", agentId: work.agentId, runId: run.id, hop: run.hop },
        body: report.body,
        meta: { ...kept, handedReport: { fromMessageId: report.id } },
      });
      resultId = end.id;
    }
    // Its request was deleted and it ended without a word: a line saying it ended would answer what nobody asks.
    if (!resultId && !(status === "done" && (await askTakenBack(tx, run)))) {
      const detail = status === "failed" ? runErrorDetail(run.error) : null;
      const minutes = Math.max(1, Math.round((now.getTime() - work.startedAt.getTime()) / 60_000));
      const stop = personStopOf(run.error);
      const byUserId = stop?.userId ?? null;
      const locale = await lineLocale(tx, work.orgId, work.requestedByUserId, run.id);
      const last = status !== "done" && work.updateSeq > 0 ? work.lastUpdateText : null;
      // "Stopped by Lodi" when the right hand stopped it at someone's word, else the person who stopped it.
      const [by] = stop?.agentId
        ? await tx.select({ name: schema.agents.name }).from(schema.agents).where(eq(schema.agents.id, stop.agentId))
        : byUserId
          ? await tx.select({ name: users.name }).from(users).where(eq(users.id, byUserId))
          : [];
      const request = flatWork(work) ? await workRequest(tx, work.orgId, work.channelId, work.id) : null;
      // A worker and the cancel endpoint can finish concurrently. Carry Continue on that one end only
      // for an interrupted turn. A canceled approval, question or queued job stays closed.
      const canceled =
        status === "canceled" && deps.stoppedWhileRunning && byUserId && run.transcript && work.how !== "handed"
          ? { byUserId, ...(stop?.agentId ? { byAgentId: stop.agentId } : {}), text: last ?? "" }
          : null;
      end = await insertMessage(tx, {
        orgId: work.orgId,
        channelId: work.channelId,
        threadId: workHomeThreadOf(work),
        author: { type: "agent", agentId: work.agentId, runId: run.id, hop: run.hop },
        body: [
          endText(locale, status, minutes, by?.name),
          last ? `${serverText(locale, "work.lastUpdate")}: ${last}` : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
        meta: {
          ...(request ? { replyTo: request } : {}),
          ...(canceled ? { canceled } : {}),
          workEnd: {
            id: work.id,
            status,
            minutes,
            ...(detail ? { errorCode: detail.errorCode } : {}),
            ...(detail?.errorParams ? { errorParams: detail.errorParams } : {}),
            ...(byUserId ? { byUserId } : {}),
            ...(last ? { lastUpdate: last } : {}),
          },
          bodyCode: `work_end_${status}`,
          bodyParams: { minutes: String(minutes), title: work.title, ...(by?.name ? { byName: by.name } : {}) },
        },
      });
      resultId = end.id;
      if (canceled) {
        await tx
          .update(agentRuns)
          .set({ replyMessageId: end.id })
          .where(and(eq(agentRuns.orgId, run.orgId), eq(agentRuns.id, run.id)));
      }
      if (work.how !== "handed") {
        // Undo belongs on the single end too, but a synthetic stop is public even if the work later
        // read confidential data. Never attach receipts from a private or different conversation.
        const [source] = await tx
          .select({ id: agentRuns.id })
          .from(agentRuns)
          .where(
            and(
              eq(agentRuns.orgId, work.orgId),
              eq(agentRuns.id, run.id),
              eq(agentRuns.channelId, work.channelId),
              sql`not ${confidentialThreadSql(sql`${agentRuns.orgId}`, sql`${agentRuns.threadRootId}`)}`,
            ),
          );
        if (source) receipts = (await linkRunActions(tx, run.orgId, run.id, end.id)) > 0;
      }
    }
    const [closed] = await tx
      .update(agentWorks)
      .set({ resultMessageId: resultId })
      .where(eq(agentWorks.id, work.id))
      .returning();
    // What people passed on to it: a person's stop and any end Continuar can't go on from follow it up now.
    const settled = await queueWorkFollowUp(
      tx,
      work,
      run.id,
      status === "canceled"
        ? "stopped"
        : status === "failed" && continuableEnd({ ...run, status: runStatus })
          ? "continued"
          : "ended",
    );
    // A channel's responsible agent may take the next step (ADR 0095): judged in a job, off this run's ending. Work
    // handed off goes back to the agent that handed it (`reportHandOffs`).
    if ((status === "done" || status === "failed") && !work.consultationId) {
      const [lead] = await tx
        .select({ id: channels.leadAgentId })
        .from(channels)
        .where(and(eq(channels.orgId, work.orgId), eq(channels.id, work.channelId)));
      if (lead?.id && lead.id !== work.agentId)
        await enqueue(tx, {
          orgId: work.orgId,
          kind: CHANNEL_LEAD_JOB,
          payload: { workId: work.id, runId: run.id },
          // Per end: Continuar ends it again in another run.
          dedupeKey: `${CHANNEL_LEAD_JOB}:${work.id}:${run.id}`,
          maxAttempts: 3,
        });
    }
    const released = await releaseQueuedWorks(tx, work.orgId);
    return { work: closed ?? work, end, released, status, settled, receipts };
  });
  if (!ended) return null;
  if (ended.end && deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(ended.end));
  if (ended.end && ended.receipts) await publishMessageActions(deps, run.orgId, ended.end.id);
  if (deps.pubsub) for (const line of ended.settled) await publishMessageCreated(deps.pubsub, messageView(line));
  if (ended.work.issueId) await setWorkIssueState(deps, ended.work, { ended: ended.status }).catch(() => null);
  await settleHandedWorkTrace(deps, ended.work).catch(() => {});
  await announceWork(deps.pubsub, db, ended.work.orgId, ended.work.id);
  for (const id of ended.released) await announceWork(deps.pubsub, db, ended.work.orgId, id);
  return ended.work;
}

/**
 * Asks passed on to the work still unread in its ending run's inbox leave it, so the inbox release doesn't hand them
 * on too: a reply turn's own message can't start a second run, and would be lost. `keep`: written on the run
 * (`unreadAsks`) for Continuar, which hands them to the run that goes on (`continueRun`).
 */
async function takeUnreadAsks(tx: Executor, work: WorkRow, runId: string, options: { keep?: boolean } = {}) {
  const [row] = await tx
    .select({ pending: agentRuns.pendingMessageIds })
    .from(agentRuns)
    .where(eq(agentRuns.id, runId))
    .for("update");
  const pending = row?.pending ?? [];
  const asks = await passedOnTo(tx, work.orgId, work.id, pending);
  if (asks.length === 0) return [];
  await tx
    .update(agentRuns)
    .set({
      pendingMessageIds: pending.filter((id) => !asks.includes(id)),
      ...(options.keep
        ? { transcript: sql`jsonb_set(${agentRuns.transcript}, '{unreadAsks}', ${JSON.stringify(asks)}::jsonb)` }
        : {}),
    })
    .where(eq(agentRuns.id, runId));
  return asks;
}

/**
 * The end of a work follows up what people passed on to it, once. Anyone else's than its asker's never reached it
 * (`heldAsks`): theirs now, at any end. Its asker's did: at an end Continuar can go on from (`continued`) they go on
 * with it (its transcript, `unreadAsks`); at a stop, what it never read (what it read stays in its transcript, for a
 * Continuar); at any other end, what its runs read (reading one doesn't mean the work did it) and what is still unread,
 * since nothing else brings the agent back to it. Past an end Continuar can go on from, the returns set for them are
 * kept by this follow-up (`settleSteeredReturns`); the lines it settled.
 */
async function queueWorkFollowUp(
  tx: Executor,
  work: WorkRow,
  runId: string,
  end: "ended" | "continued" | "stopped",
): Promise<Message[]> {
  const [anchor] = await tx
    .select({ meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.orgId, work.orgId), eq(messages.id, work.anchorMessageId)));
  const kept = anchor?.meta.heldAsks;
  const held = Array.isArray(kept) ? kept.filter((id): id is string => typeof id === "string") : [];
  if (held.length > 0)
    await tx
      .update(messages)
      .set({ meta: sql`${messages.meta} - 'heldAsks'` })
      .where(and(eq(messages.orgId, work.orgId), eq(messages.id, work.anchorMessageId)));
  let own: string[] = [];
  if (end === "continued") await takeUnreadAsks(tx, work, runId, { keep: true });
  else if (end === "stopped") own = await takeUnreadAsks(tx, work, runId);
  else {
    const reads = await tx
      .select({ data: agentRunSteps.data })
      .from(agentRunSteps)
      .innerJoin(agentRuns, eq(agentRuns.id, agentRunSteps.runId))
      .where(
        and(
          eq(agentRuns.orgId, work.orgId),
          eq(agentRuns.workId, work.id),
          eq(agentRunSteps.kind, "context"),
          sql`${agentRunSteps.data} ? 'steeredMessageIds'`,
        ),
      );
    const read = [
      ...new Set(reads.flatMap((r) => (Array.isArray(r.data.steeredMessageIds) ? r.data.steeredMessageIds : []))),
    ].filter((id): id is string => typeof id === "string");
    own = [...(await passedOnTo(tx, work.orgId, work.id, read)), ...(await takeUnreadAsks(tx, work, runId))];
  }
  const asks = [...new Set([...own, ...held])];
  if (asks.length === 0) return [];
  await enqueue(tx, {
    orgId: work.orgId,
    kind: WORK_FOLLOW_UP_JOB,
    payload: { workId: work.id, runId, messageIds: asks, ...(end === "stopped" ? { stopped: true } : {}) },
    // Per end: a work that Continuar goes on with ends again in another run, with only what came in since.
    dedupeKey: `${WORK_FOLLOW_UP_JOB}:${work.id}:${runId}`,
    maxAttempts: 4,
  });
  // At a continued end only the held asks are followed up now (the asker's own ones go on with Continuar).
  return settleSteeredReturns(tx, work, end === "continued" ? held : asks);
}

/** What a follow-up's notice quotes of one message at most. */
const ASK_QUOTE_MAX = 4000;

/**
 * Job `agent_work.follow_up`: an end of a work after people passed messages on to it. For each person who wrote them,
 * while they may still ask the agent there, an agent-only notice where the work reports quotes theirs alone
 * (`work_follow_up`) and starts or joins a run on their own authority (`authority.ts`): it does what the work left
 * undone and didn't say why, or passes. A retry, or another replica, finds the notices already written, per person.
 */
export async function followUpWork(
  deps: { db: Database; pubsub?: PubSub; context?: ContextDeps },
  orgId: string,
  input: WorkEndAsks,
): Promise<Message[]> {
  if (input.messageIds.length === 0) return [];
  // Never hold the work lock over a model call. Doubt or an unavailable judge leaves every request owed.
  const proof = await reportedAsks(deps.db, deps.context ? judgeOf(deps.context) : undefined, orgId, input).catch(
    () => null,
  );
  const delivered = await deps.db.transaction(async (tx) => {
    const [work] = await tx
      .select()
      .from(agentWorks)
      .where(and(eq(agentWorks.orgId, orgId), eq(agentWorks.id, input.workId)))
      .for("update");
    // The run whose end queued it: a Continuar since may have the work going again, but this end is over.
    const [run] = work
      ? await tx
          .select()
          .from(agentRuns)
          .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, input.runId), eq(agentRuns.workId, work.id)))
      : [];
    if (!work || !run || !isTerminal(run.status)) return [];
    const answered = await recordReportedAsks(tx, orgId, input, proof);
    const open = input.messageIds.filter((id) => !answered.has(id));
    if (!open.length) return [];
    const asks = await tx
      .select({
        id: messages.id,
        authorType: messages.authorType,
        userId: messages.authorUserId,
        channelId: messages.channelId,
        threadId: messages.threadId,
        origin: messages.origin,
        meta: messages.meta,
      })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          inArray(messages.id, open),
          eq(messages.authorType, "person"),
          isNull(messages.deletedAt),
        ),
      )
      .orderBy(asc(messages.createdAt));
    const sent = await tx
      .select({ personId: sql<string | null>`${messages.meta}->'notice'->'refs'->>'personId'` })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          inArray(messages.channelId, [...new Set([work.channelId, ...asks.map((a) => a.channelId)])]),
          gte(messages.createdAt, work.startedAt),
          sql`${messages.meta}->'notice'->>'kind' = 'work_follow_up'`,
          sql`${messages.meta}->'notice'->'refs'->>'workId' = ${work.id}`,
          sql`${messages.meta}->'notice'->'refs'->>'endRunId' = ${run.id}`,
        ),
      );
    const followed = new Set(sent.map((s) => s.personId));
    const out: { message: Message; runs: AgentRun[] }[] = [];
    // They may still ask the agent there and post there.
    const reaches = async (personId: string, channelId: string) =>
      (await eligibleChannelAgents(tx, orgId, channelId, [work.agentId], { requesterUserId: personId })).length > 0 &&
      (await personCanPost(tx, orgId, personId, channelId));
    for (const personId of new Set(asks.flatMap((a) => (a.userId ? [a.userId] : [])))) {
      if (followed.has(personId)) continue;
      const theirs = asks.filter((a) => a.userId === personId);
      const last = theirs.at(-1);
      if (!last) continue;
      // Where the work reports; when it went on where they aren't (`moveRun`), where they asked.
      const home = await reaches(personId, work.channelId);
      if (!home && (last.channelId === work.channelId || !(await reaches(personId, last.channelId)))) continue;
      const place = home
        ? { channelId: work.channelId, threadId: workHomeThreadOf(work) }
        : { channelId: last.channelId, threadId: last.threadId };
      // Their words as conversation lines ("[Bia]: …"), each with what it attached.
      const quoted = await renderSteered(
        tx,
        orgId,
        theirs.map((a) => a.id),
        { beforeStart: true },
      );
      out.push(
        await deliverNotice(tx, {
          orgId,
          agentId: work.agentId,
          ...place,
          hop: run.hop,
          stretchId: runStretchOf(run),
          // Nobody reads the body: its agent reads `meta.notice`.
          body: "Asks passed on to a background work that ended.",
          notice: {
            kind: "work_follow_up",
            // Each with its id: the run it wakes answers each one before it may pass (`passedOnAsks`). An outside post
            // beside one stays out: this text is the person's words, in no envelope, and `expand` marks who reads it.
            text: quoted
              .map(
                (q) =>
                  `(message ${q.id}) ${cutMarked(q.said, ASK_QUOTE_MAX)}${q.said === q.text ? "" : `\n(it came with an outside post: expand ${q.id} opens it)`}`,
              )
              .join("\n\n"),
            refs: {
              workId: work.id,
              asks: quoted.map((q) => q.id).join(","),
              endRunId: run.id,
              personId,
              ...(work.title ? { title: work.title } : {}),
              ...(input.stopped ? { stopped: "1" } : {}),
              ...(home ? {} : { away: "1" }),
              // Not all typed in our apps (ADR 0250): the run it wakes answers them, never learns from them as theirs.
              ...(theirs.every(asksAsPerson) ? {} : { relayed: "1" }),
              // All sent by an AI app of theirs: the answer is that app's to read (`appBehindRun`), no news for them.
              ...(theirs.every((a) => sentViaApp(a.meta)) ? { viaApp: "1" } : {}),
            },
          },
          trigger: run.trigger === "dm" ? "dm" : "mention",
        }),
      );
    }
    return out;
  });
  for (const d of delivered) await publishDelivery(deps.pubsub, d).catch(() => {});
  return delivered.map((d) => d.message);
}

/** The end's own words (`chat.body.work_end_*`, as the apps say them without a reason). */
const endText = (locale: AppLocale, status: "done" | "failed" | "canceled", minutes: number, by?: string) =>
  serverText(locale, `chat.body.work_end_${status}${status === "canceled" && by ? "By" : ""}`, {
    minutes: String(minutes),
    ...(by ? { name: by } : {}),
  });

/**
 * Releases queued works that now fit (oldest first) in the caller's transaction: each goes live with a fresh promise,
 * and its parked run is queued again. Returns the released ids.
 */
export async function releaseQueuedWorks(tx: Executor, orgId: string, now = new Date()): Promise<string[]> {
  await lockWorkCaps(tx, orgId);
  const queued = await tx
    .select()
    .from(agentWorks)
    .where(and(eq(agentWorks.orgId, orgId), eq(agentWorks.status, "queued")))
    .orderBy(asc(agentWorks.createdAt), asc(agentWorks.id))
    .for("update", { skipLocked: true });
  if (queued.length === 0) return [];
  const live = await tx
    .select({ agentId: agentWorks.agentId })
    .from(agentWorks)
    .where(and(eq(agentWorks.orgId, orgId), eq(agentWorks.status, "live")));
  const perAgent = new Map<string, number>();
  for (const l of live) perAgent.set(l.agentId, (perAgent.get(l.agentId) ?? 0) + 1);
  let total = live.length;
  const released: string[] = [];
  for (const w of queued) {
    if (total >= perOrgCap) break;
    if ((perAgent.get(w.agentId) ?? 0) >= WORK_LIMITS.perAgent) continue;
    const [row] = await tx
      .update(agentWorks)
      .set({
        status: "live",
        nextUpdateAt: new Date(now.getTime() + WORK_LIMITS.nextDefault * 60_000),
        updatedAt: now,
      })
      .where(and(eq(agentWorks.id, w.id), eq(agentWorks.status, "queued")))
      .returning();
    if (!row) continue;
    total++;
    perAgent.set(w.agentId, (perAgent.get(w.agentId) ?? 0) + 1);
    released.push(row.id);
    await scheduleCheckIn(tx, row);
    const [run] = await tx
      .select({ id: agentRuns.id })
      .from(agentRuns)
      .where(eq(agentRuns.workId, row.id))
      .orderBy(desc(agentRuns.createdAt))
      .limit(1);
    if (run) await wakeQueuedRun(tx, orgId, run.id, row.id);
  }
  return released;
}

/** The wait a queued work's run parks on, and the job that brings it back. */
export const workQueueWaitId = (workId: string) => `work_queue:${workId}`;

/** `by`: the release, or the run that parked after it was released (each its own job: dedupe keys stay). */
export async function wakeQueuedRun(
  tx: Executor,
  orgId: string,
  runId: string,
  workId: string,
  by: "release" | "parked" = "release",
) {
  await enqueue(tx, {
    orgId,
    kind: "agent_run.execute",
    payload: { runId, wait: workQueueWaitId(workId) },
    dedupeKey: `agent_run.execute:${runId}:wait:${workQueueWaitId(workId)}:${by}`,
    maxAttempts: 4,
  });
}

/** Moves made by the tool in this process, taken by the run's executor at its next step (no read needed). */
const localMoves = new Set<string>();
export const takeLocalMove = (runId: string) => localMoves.delete(runId);

/**
 * Boot sweep (§7): a live or queued work whose run is terminal gets its missing end (once, by `finished_at`), and
 * queued works that fit are released. Returns how many it closed.
 */
export async function reconcileWorks(deps: { db: Database; pubsub?: PubSub }): Promise<number> {
  const open = await deps.db
    .select({ id: agentWorks.id, orgId: agentWorks.orgId })
    .from(agentWorks)
    .where(inArray(agentWorks.status, ["live", "queued"]))
    .orderBy(asc(agentWorks.createdAt))
    .limit(500);
  let closed = 0;
  const orgs = new Set<string>();
  for (const w of open) {
    orgs.add(w.orgId);
    // One bad row never stops the sweep: the next tick tries it again.
    try {
      const [run] = await deps.db
        .select({
          ...runColumns,
          transcript: sql<AgentRun["transcript"]>`case when ${agentRuns.status} in ('done', 'failed', 'canceled')
            then ${agentRuns.transcript} end`,
        })
        .from(agentRuns)
        .where(eq(agentRuns.workId, w.id))
        .orderBy(desc(agentRuns.createdAt))
        .limit(1);
      if (run && !isTerminal(run.status)) continue;
      if (!run) {
        // Its run is gone: closed without a message (nothing to post it as).
        const [gone] = await deps.db
          .update(agentWorks)
          .set({
            status: "failed",
            finishedAt: new Date(),
            nextUpdateAt: null,
            plan: settledPlanSql,
            updatedAt: new Date(),
          })
          .where(and(eq(agentWorks.id, w.id), isNull(agentWorks.finishedAt)))
          .returning({ id: agentWorks.id });
        if (gone) {
          closed++;
          await announceWork(deps.pubsub, deps.db, w.orgId, w.id);
        }
        continue;
      }
      const status = run.status === "done" ? "done" : run.status === "canceled" ? "canceled" : "failed";
      if (await endWork(deps, run, status)) closed++;
    } catch {}
  }
  for (const orgId of orgs) {
    try {
      const released = await deps.db.transaction((tx) => releaseQueuedWorks(tx, orgId));
      for (const id of released) await announceWork(deps.pubsub, deps.db, orgId, id);
    } catch {}
  }
  return closed;
}

/**
 * At its turn's end a work's run drops the check-ins and move notes it never read (agent-only `work_check_in`
 * notices): its report, or the next turn, answers them, and they are no new input to go on with.
 */
export async function dropWorkNotices(db: Executor, runId: string, opts: { checkInsOnly?: boolean } = {}) {
  // Move notes carry `refs.kind = 'moved'`; check-ins carry their update's `refs.seq`.
  const which = opts.checkInsOnly ? sql`and m.meta->'notice'->'refs' ? 'seq'` : sql``;
  await db.execute(sql`update ${agentRuns} set pending_message_ids = coalesce(array(
      select p from unnest(${agentRuns.pendingMessageIds}) p
      where not exists (select 1 from ${messages} m where m.id = p and m.meta->'notice'->>'kind' = 'work_check_in' ${which})
    ), '{}')
    where ${agentRuns.id} = ${runId} and cardinality(${agentRuns.pendingMessageIds}) > 0`);
}

/**
 * What tells where a run answers and so which of the agent's works are its own there (`worksHereSql`). A run named
 * without its trigger (nobody behind it) reads its conversation's main timeline.
 */
type RunHere = Pick<AgentRun, "orgId" | "agentId" | "channelId"> &
  Partial<Pick<AgentRun, "threadRootId" | "triggerMessageId" | "replyInThread">>;

const placeOf = (run: RunHere) =>
  run.threadRootId && run.triggerMessageId
    ? replyThreadOf({
        threadRootId: run.threadRootId,
        triggerMessageId: run.triggerMessageId,
        replyInThread: run.replyInThread ?? false,
      })
    : null;

/**
 * The agent's works that are the run's own where it answers (addendum 2026-12-11): same conversation, and the run's
 * thread is one the work talks in, where it reports (`workHomeThreadOf`: the thread it was asked in, null for the main
 * timeline; a handed work's `handed_thread_id`) or, for a work not handed, its anchor's thread: the card's replies
 * are for the work (`forWork`, `insertMessageWithRuns`), whether its updates go there (`ownThread`) or stay on the
 * card. A work asked in another thread is that thread's.
 */
function worksHereSql(run: RunHere) {
  const here = placeOf(run);
  return and(
    eq(agentWorks.orgId, run.orgId),
    eq(agentWorks.agentId, run.agentId),
    eq(agentWorks.channelId, run.channelId),
    sql`((case when ${agentWorks.how} = 'handed' then ${agentWorks.handedThreadId} else ${agentWorks.homeThreadId} end)
      is not distinct from ${here}::uuid
      or (${agentWorks.how} <> 'handed' and ${agentWorks.anchorMessageId} = ${here}::uuid))`,
  );
}

/**
 * The works a run reaches: its own where it answers (`worksHereSql`) and, with `personId`, the person behind the run,
 * the ones they asked for in any conversation or thread they read (addendum 2026-12-10).
 */
function worksReachedSql(run: RunHere, personId?: string | null) {
  const here = worksHereSql(run);
  if (!personId) return here;
  return or(
    here,
    and(
      eq(agentWorks.orgId, run.orgId),
      eq(agentWorks.agentId, run.agentId),
      eq(agentWorks.requestedByUserId, personId),
      channelReaderSql(sql`${agentWorks.channelId}`, sql`${personId}::text`),
    ),
  );
}

/**
 * Live and queued works of an agent where a run answers (`worksHereSql`), newest first. With `personId`, the person
 * behind the run, also the ones they asked for in any conversation or thread they read: a change of plan said here
 * reaches them too.
 */
export async function liveWorksHere(
  db: Executor,
  run: RunHere & Pick<AgentRun, "id">,
  personId?: string | null,
  target?: string | null,
) {
  return db
    .select()
    .from(agentWorks)
    .where(
      and(
        worksReachedSql(run, personId),
        inArray(agentWorks.status, ["live", "queued"]),
        sql`not exists (select 1 from ${agentRuns} r where r.work_id = ${agentWorks.id} and r.id = ${run.id})`,
      ),
    )
    .orderBy(...(target ? [desc(sql`${agentWorks.id}::text = ${target}`)] : []), desc(agentWorks.createdAt))
    .limit(5);
}

/** Of each live work, the latest steps and updates a reply turn reads: what it does and found so far. */
const BRIEF_STEPS = 8;
const BRIEF_UPDATES = 3;

/** The heading of a run's context block on the agent's live works here (`workBrief`). */
export const WORK_BRIEF_HEADING = "# Your background work here";

/** Where a work elsewhere is, as the brief says it to the agent: another thread here, or another conversation. */
async function workPlace(db: Executor, w: WorkRow, run: RunHere) {
  if (w.channelId === run.channelId)
    return workHomeThreadOf(w) ? "in a separate thread" : "in the main conversation outside this thread";
  const channel = await getChannelCached(db as Database, w.orgId, w.channelId);
  const thread = workHomeThreadOf(w) ? ", in a thread" : "";
  return channel?.kind === "channel" ? `in #${channel.name}${thread}` : `in a direct message${thread}`;
}

/**
 * "# Your background work here" (§6): what a new run in the conversation knows of the agent's live works, enough to
 * answer a person about one at once (its title, plan, updates and latest steps) and to pass a change on; also the
 * ones the person behind it asked for in other conversations they read, with where each is.
 */
export async function workBrief(
  db: Executor,
  run: RunHere & Pick<AgentRun, "id"> & Partial<AuthorityRun>,
  trigger?: Pick<Message, "meta">,
) {
  // Who is behind it: a run named without its trigger has nobody, and reads its own conversation's works alone.
  const personId = run.triggerMessageId
    ? ((
        await runAuthority(db, {
          ...run,
          triggerMessageId: run.triggerMessageId,
          background: run.background ?? false,
        }).catch(() => null)
      )?.personId ?? null)
    : null;
  // Context assembly has already read this message. Keep a normal turn to the same number of round trips.
  const [source] =
    !trigger && run.triggerMessageId
      ? await db
          .select({ meta: messages.meta })
          .from(messages)
          .where(and(eq(messages.orgId, run.orgId), eq(messages.id, run.triggerMessageId)))
      : [];
  const id = (trigger ?? source)?.meta.replyToWorkId;
  const target = typeof id === "string" ? id : null;
  const list = await liveWorksHere(db, run, personId, target);
  if (list.length === 0) return null;
  // The run's own works where it answers; the person's others are told with where they are (#1870). Read with the same
  // target first and the same limit, they are a superset of the ones here in `list`.
  const here = personId ? new Set((await liveWorksHere(db, run, null, target)).map((w) => w.id)) : null;
  const now = new Date();
  // Each work's current run, newest first: parked on usage or waiting on a request, it reads nothing new until it goes on.
  const current = await db
    .select({
      id: agentRuns.id,
      orgId: agentRuns.orgId,
      threadRootId: agentRuns.threadRootId,
      workId: agentRuns.workId,
      status: agentRuns.status,
      code: sql<string | null>`${runState}->'waitingForBrain'->>'code'`,
      resetsAt: sql<string | null>`${runState}->'waitingForBrain'->>'resetsAt'`,
    })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, run.orgId),
        inArray(
          agentRuns.workId,
          list.map((w) => w.id),
        ),
      ),
    )
    .orderBy(desc(agentRuns.createdAt));
  const pauses = await Promise.all(
    list.map((w) => {
      const r = current.find((c) => c.workId === w.id);
      return r ? workHold(db, r, now) : null;
    }),
  );
  const lines = await Promise.all(
    list.map(async (w, i) => {
      const minutes = Math.max(0, Math.round((now.getTime() - w.startedAt.getTime()) / 60_000));
      const plan = w.plan.length
        ? ` Plan: ${w.plan.map((p) => `[${p.state === "done" ? "x" : p.state === "doing" ? "~" : " "}] ${p.text}`).join("; ")}.`
        : "";
      const [updates, steps] = await Promise.all([
        flatWork(w)
          ? w.lastUpdateText
            ? [{ body: w.lastUpdateText }]
            : []
          : db
              .select({ body: messages.body })
              .from(messages)
              .where(
                and(
                  eq(messages.orgId, w.orgId),
                  eq(messages.channelId, w.channelId),
                  gte(messages.createdAt, w.startedAt),
                  sql`${messages.meta}->'workUpdate'->>'id' = ${w.id}`,
                ),
              )
              .orderBy(desc(messages.createdAt))
              .limit(BRIEF_UPDATES),
        db
          .select({ kind: agentRunSteps.kind, data: agentRunSteps.data, createdAt: agentRunSteps.createdAt })
          .from(agentRunSteps)
          .innerJoin(agentRuns, eq(agentRuns.id, agentRunSteps.runId))
          .where(
            and(
              eq(agentRuns.workId, w.id),
              eq(agentRuns.orgId, w.orgId),
              // What a run of a confidential thread said between its calls may repeat what it read (ADR 0190), and
              // this is handed to the agent's other runs in the conversation.
              sql`not ${confidentialThreadSql(sql`${agentRuns.orgId}`, sql`${agentRuns.threadRootId}`)}`,
            ),
          )
          .orderBy(desc(agentRunSteps.createdAt))
          .limit(BRIEF_STEPS),
      ]);
      const told = updates.length
        ? ` Updates so far: ${updates
            .reverse()
            .map((u) => `"${cutText(u.body, 300)}"`)
            .join("; ")}.`
        : "";
      const lately = steps.reverse().flatMap((st) => {
        const line = stepLine(st.kind, st.data);
        return line ? [`${ago(now, st.createdAt)}: ${line}`] : [];
      });
      const doing = lately.length ? ` Latest steps: ${lately.join("; ")}.` : "";
      const where = !here || here.has(w.id) ? "" : `, ${await workPlace(db, w, run)}`;
      const state = w.status === "queued" ? "waiting in line" : (pauses[i]?.words ?? `${minutes} min in`);
      return `- work_id ${w.id}: ${w.title ? `"${w.title}"` : "(untitled)"} (${state}${where}).${plan}${told}${doing}`;
    }),
  );
  const paused = pauses.filter((p) => p !== null);
  return [
    WORK_BRIEF_HEADING,
    "You are already working on this in the background (each one reports where it is by itself when it ends):",
    ...lines,
    ...(target && list.some((w) => w.id === target)
      ? [
          `The person replied directly to work_id ${target}. Any change in this reply belongs to that work alone. Withdrawing its request passes the message on and the work answers. In that case don't also steer it or confirm the change.`,
        ]
      : []),
    `A work with a place in its line runs there, not here, for the person behind this message: it isn't this conversation's work, and what they say here about it goes to it the same way. A person's message here comes to you, not to the work, which keeps running: answer it now. A question about the work (how it goes, what it covers, what it found): answer from the lines above, plainly, without starting that work again. If the message changes the work (a correction, a narrower or wider scope, more detail) or asks for a next step once it is done, pass it on with ${STEER_WORK_TOOL} and tell them in one short line what it answers: the work takes it on, or, from someone who didn't ask for the work, it runs once the work ends or is stopped, as them. Never say you will do it yourself later: this turn ends here. To stop one, ${STOP_WORK_TOOL}. Anything else, answer it normally here. Never poll or wait for your own work.`,
    ...(paused.length
      ? [
          `A paused or waiting work reads nothing new until it goes on: never say it takes something on now.${paused.some((p) => p.room) ? ` If what they ask can't wait, do it here in this run and stop that work with ${STOP_WORK_TOOL}.` : ""}`,
        ]
      : []),
  ].join("\n");
}

/**
 * The person's only change went back to the work with the withdrawn request. The agent may also have
 * called steer_work for the very same change. Any other action keeps its own response. The gateway
 * records these results for model calls and computer brains alike. An attempted withdrawal isn't enough.
 */
export async function returnedToWork(db: Executor, run: AgentRun, target: string, calls: number) {
  const results = await db
    .select({
      name: sql<string>`${agentRunSteps.data}->>'name'`,
      resumed: sql<string | null>`${agentRunSteps.data}->'data'->>'returnedToWork'`,
      steered: sql<string | null>`${agentRunSteps.data}->'data'->>'steeredWork'`,
    })
    .from(agentRunSteps)
    .where(
      and(eq(agentRunSteps.orgId, run.orgId), eq(agentRunSteps.runId, run.id), eq(agentRunSteps.kind, "tool_result")),
    )
    .limit(calls + 1);
  return (
    results.length === calls &&
    results.some((r) => r.name === WITHDRAW_REQUEST_TOOL && r.resumed === target) &&
    results.every((r) =>
      r.name === WITHDRAW_REQUEST_TOOL ? r.resumed === target : r.name === STEER_WORK_TOOL && r.steered === target,
    )
  );
}

/**
 * `steer_work` (§6): the person's message (and the ones it came with) goes on, unchanged. Into the work's inbox when
 * its author asked for the work (live on a steerable turn), so it keeps their words and their authority. Anyone else's
 * never reaches the work, which acts on its asker's access: it waits on the work's anchor (`heldAsks`) and its end
 * gives them a follow-up of their own, with their own access (`queueWorkFollowUp`). `kept`: their names. `paused`:
 * the work's run is parked on usage or waits on an open request (`workHold`), so it reads them only when it goes on.
 * `gone`: no live work of the agent's here has that id.
 */
export async function steerWork(
  deps: { db: Database; pubsub?: PubSub },
  from: RunHere &
    Pick<AgentRun, "id" | "triggerMessageId" | "threadRootId" | "replyInThread" | "pendingMessageIds" | "background">,
  workId: string,
): Promise<
  | { ok: true; delivered: number; kept: string[]; paused: Awaited<ReturnType<typeof workHold>> }
  | { ok: false; reason: string; gone?: true }
> {
  const notHere = { ok: false as const, gone: true as const, reason: NO_SUCH_WORK };
  const ended = { ok: false as const, gone: true as const, reason: "That work already ended." };
  if (!isUuid(workId)) return notHere;
  // Its own where it answers, or elsewhere (another thread or conversation) one the person behind this run asked for,
  // in a conversation they read (`worksReachedSql`, as the brief lists them).
  const [here] = await deps.db
    .select()
    .from(agentWorks)
    .where(and(worksHereSql(from), eq(agentWorks.id, workId)));
  const personId = here ? null : (await runAuthority(deps.db, from)).personId;
  const [work] = here
    ? [here]
    : personId
      ? await deps.db
          .select()
          .from(agentWorks)
          .where(and(worksReachedSql(from, personId), eq(agentWorks.id, workId)))
      : [];
  if (!work) return notHere;
  if (work.status !== "live" && work.status !== "queued") return ended;
  const [target] = await deps.db
    .select(runColumns)
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, from.orgId), eq(agentRuns.workId, work.id)))
    .orderBy(desc(agentRuns.createdAt))
    .limit(1);
  if (!target) return ended;
  const ids = [from.triggerMessageId, ...from.pendingMessageIds];
  const people = await deps.db
    .select({
      id: messages.id,
      userId: messages.authorUserId,
      name: users.name,
      target: sql<string | null>`${messages.meta}->>'replyToWorkId'`,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorUserId))
    .where(and(eq(messages.orgId, from.orgId), inArray(messages.id, ids), eq(messages.authorType, "person")));
  if (people.length === 0) return { ok: false, reason: "Only a person's message can be passed on." };
  if (people.some((m) => m.target && m.target !== workId))
    return {
      ok: false,
      reason: "This message replies to a different work. Only pass it to the work the person replied to.",
    };
  let delivered = 0;
  const kept = new Set<string>();
  for (const m of people) {
    const asker =
      m.userId !== null &&
      m.userId === work.requestedByUserId &&
      (await samePrincipal(deps.db, from.orgId, m.id, target.id));
    const taken = await deps.db.transaction(async (tx) => {
      if (asker) {
        // Only into a run still at work: one that ended meanwhile never reads its inbox again.
        const [row] = await tx
          .update(agentRuns)
          .set({
            pendingMessageIds: appendToWorkInbox(m.id),
          })
          .where(and(eq(agentRuns.id, target.id), inArray(agentRuns.status, [...ACTIVE_RUN_STATUSES])))
          .returning({ id: agentRuns.id });
        if (!row) return false;
      } else {
        // Under the work's lock, as its end takes them: nothing kept after it ended is left behind.
        const [open] = await tx
          .select({ id: agentWorks.id })
          .from(agentWorks)
          .where(and(eq(agentWorks.id, work.id), isNull(agentWorks.finishedAt)))
          .for("update");
        if (!open) return false;
        await tx
          .update(messages)
          .set({
            meta: sql`jsonb_set(${messages.meta}, '{heldAsks}',
              (coalesce(${messages.meta}->'heldAsks', '[]'::jsonb) - ${m.id}::text) || jsonb_build_array(${m.id}::text))`,
          })
          .where(and(eq(messages.orgId, from.orgId), eq(messages.id, work.anchorMessageId)));
      }
      // Only the asker's own message joins this run. Other people's requests wait on the work.
      await markPassedOn(tx, from.orgId, m.id, work.id, asker ? target.id : undefined);
      return true;
    });
    if (!taken) return ended;
    // Passed on: this run doesn't answer it as its own.
    await deps.db
      .update(agentRuns)
      .set({ pendingMessageIds: sql`array_remove(${agentRuns.pendingMessageIds}, ${m.id}::uuid)` })
      .where(eq(agentRuns.id, from.id));
    if (!asker) {
      kept.add(m.name ?? "someone");
      continue;
    }
    delivered++;
    if (deps.pubsub)
      await deliverLive({ db: deps.db, pubsub: deps.pubsub }, target, { messageId: m.id, urgent: false });
  }
  const wait = (target.state as { waitingForBrain?: { code?: string; resetsAt?: string } } | null)?.waitingForBrain;
  return { ok: true, delivered, kept: [...kept], paused: await workHold(deps.db, { ...target, ...wait }) };
}

export const NO_SUCH_WORK = "No background work of yours here has that id.";

/** What an agent reads after a call named a work that isn't live here (`workId`): which ones are, if any. */
export async function liveWorksNote(db: Executor, run: AgentRun | RunRow, workId: string) {
  const live = await liveWorksHere(db, run, (await runAuthority(db, run)).personId);
  const ids = live.map((w) => w.id).filter((id) => id !== workId);
  return ids.length > 0 ? `Live here now: ${ids.join(", ")}.` : "You have no background work going here now.";
}

/**
 * The current run of a work `from` reaches, for `stop_work`: the same works the brief lists and `steer_work` takes
 * (`worksReachedSql`, with `personId` the person behind `from`). A stop, like a change of scope, must match the
 * person's direct reply. Its stop goes through `cancelRun`, which checks who may stop it.
 */
export async function workRunId(
  db: Executor,
  from: RunHere & Pick<AgentRun, "triggerMessageId" | "pendingMessageIds">,
  workId: string,
  personId: string | null,
) {
  if (!isUuid(workId)) return null;
  const [other] = await db
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, from.orgId),
        eq(messages.authorType, "person"),
        inArray(messages.id, [from.triggerMessageId, ...from.pendingMessageIds]),
        sql`${messages.meta}->>'replyToWorkId' <> ${workId}`,
      ),
    )
    .limit(1);
  if (other) return null;
  const [row] = await db
    .select({ id: agentRuns.id, status: agentRuns.status, agentId: agentWorks.agentId })
    .from(agentWorks)
    .innerJoin(agentRuns, eq(agentRuns.workId, agentWorks.id))
    .where(and(worksReachedSql(from, personId), eq(agentWorks.id, workId)))
    .orderBy(desc(agentRuns.createdAt))
    .limit(1);
  return row && !isTerminal(row.status) ? row.id : null;
}

/** Live works per agent (for the status line and presence), newest first. */
export async function liveWorksByAgent(db: Executor, orgId: string, agentIds?: string[]) {
  if (agentIds?.length === 0) return new Map<string, WorkView[]>();
  const rows = await db
    .select({ id: agentWorks.id, agentId: agentWorks.agentId })
    .from(agentWorks)
    .where(
      and(
        eq(agentWorks.orgId, orgId),
        inArray(agentWorks.status, ["live", "queued"]),
        ...(agentIds ? [inArray(agentWorks.agentId, agentIds)] : []),
      ),
    )
    .orderBy(desc(agentWorks.startedAt));
  const views = await workViews(
    db,
    orgId,
    rows.map((r) => r.id),
  );
  const out = new Map<string, WorkView[]>();
  for (const r of rows) {
    const v = views.get(r.id);
    if (v) out.set(r.agentId, [...(out.get(r.agentId) ?? []), v]);
  }
  return out;
}

/**
 * The card for a work (§4): the issue it names or the run already works on (linked, its criteria untouched), else a
 * new one assigned to the agent, visible to exactly who reads the conversation.
 */
export async function ensureWorkCard(
  deps: { db: Database; pubsub?: PubSub; context?: ContextDeps },
  workId: string,
  input: { number?: number; description?: string },
) {
  let [work] = await deps.db.select().from(agentWorks).where(eq(agentWorks.id, workId));
  if (!work || work.issueId) return work?.issueId ?? null;
  const [run] = await deps.db
    .select(runColumns)
    .from(agentRuns)
    .where(eq(agentRuns.workId, work.id))
    .orderBy(desc(agentRuns.createdAt))
    .limit(1);
  if (!run) return null;
  // A card needs a name: an unnamed work (its model failed at the move) is named now, else at its next check-in.
  if (!work.title) {
    const { title } = await workWords(deps, run.id, "");
    if (!title) return null;
    [work] = await deps.db.update(agentWorks).set({ title }).where(eq(agentWorks.id, work.id)).returning();
    if (!work) return null;
  }
  let description = input.description ? cutText(input.description.trim(), 4000) : "";
  if (!description) {
    const [ask] = await deps.db
      .select({ body: messages.body })
      .from(messages)
      .where(and(eq(messages.orgId, run.orgId), eq(messages.id, run.triggerMessageId)));
    description = ask ? replyExcerpt(ask.body, 500) : "";
  }
  return linkIssueToWork(deps, work, run, { number: input.number, description });
}

/** Continuar on a work's end (§7): the new run carries the same work, line and card, live again. */
export async function reopenWork(tx: Executor, work: Pick<WorkRow, "id" | "orgId" | "agentId">, now = new Date()) {
  const queued = await mustQueueWork(tx, work);
  const [row] = await tx
    .update(agentWorks)
    .set({
      status: queued ? "queued" : "live",
      finishedAt: null,
      resultMessageId: null,
      nextUpdateAt: queued ? null : new Date(now.getTime() + WORK_LIMITS.nextDefault * 60_000),
      updatedAt: now,
    })
    .where(and(eq(agentWorks.orgId, work.orgId), eq(agentWorks.id, work.id)))
    .returning();
  if (row && !queued) await scheduleCheckIn(tx, row);
  return row ?? null;
}
