import type { PubSub } from "@agenteschat/adapters";
import {
  and,
  type Database,
  desc,
  type Executor,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  or,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { announceAgentStatus } from "./agent-status";
import { agentsOnlyIn, viewerFacts } from "./agent-work";
import { managesAgent, ownsAgent, REACH_COLUMNS } from "./audience";
import { mailFed, messageRoot, runAuthority, samePrincipal } from "./authority";
import { askStillOpen, unrequested } from "./brakes";
import { caches } from "./cache";
import { requireChannelAccess } from "./channels";
import { confidentialThreadSql } from "./confidential";
import { handOffsFrom, sentOpen } from "./consultations";
import { getChannelCached } from "./context";
import { publishDelivery } from "./delivery";
import { eligibleChannelAgents } from "./dispatch";
import { isAgentOnlyDm } from "./dms";
import { ConflictError, ForbiddenError, NotFoundError } from "./errors";
import { publishMessageCreated } from "./events";
import { cutText, cutTextEnd, numberRefs } from "./format";
import type { Judge } from "./judge";
import { getMessage, insertMessage, type Message, messageView } from "./messages";
import { isWithdrawnHandoff } from "./open-requests";
import { can, getMembership } from "./organizations";
import { enqueue } from "./outbox";
import { isMailRoomKey } from "./routine-brief";
import { personCanPost } from "./routine-state";
import { deliverNoticeToRun, lateNoticeSent } from "./run-resume";
import { runColumns } from "./run-state";
import { type AgentRun, replyThreadOf } from "./runs";
import { runStretchOf } from "./stretch";
import { channelReaderSql } from "./task-access";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";
import { handedHome, STEER_WORK_TOOL } from "./works";

/**
 * Agents follow through (ADR 0037, round 3): a run that ends right after a decision without a word gets
 * one more turn with the result (`decisionNudge`); a conversation run that ends with work it said it would do
 * still undone and nothing set to bring it back is caught by one judge call, in any language
 * (`followThroughVerdict`, ADR 0089), and told once to do it (`FOLLOW_THROUGH_NUDGE`); and an agent comes back to a
 * conversation by itself (`follow_up`): a notice line there now, and at its time a notice that wakes the agent in
 * that conversation (`wakeFollowUp`).
 */

const { agentRuns, agentRunSteps, agents, agentWorks, channels, messages, outbox, routines, users } = schema;

export const FOLLOW_UP_TOOL = "follow_up";
export const CANCEL_FOLLOW_UP_TOOL = "cancel_follow_up";
/** The outbox job that wakes the agent at a follow-up's time. */
export const FOLLOW_UP_JOB = "agent.follow_up";
/** How often a follow-up held by an unanswered question looks again. */
export const ASK_HOLD_MS = 10 * 60_000;
/**
 * How near and how far ahead one goes, how many one run sets, how many wait at once in one conversation. Nearer than
 * `minMinutes` it is a pause in the agent's own work, not a wait on something outside it. Two naming the same alert or
 * pull request less than `mergeMinutes` apart are one (`twinFollowUp`).
 */
export const FOLLOW_UP_LIMITS = {
  minMinutes: 3,
  maxMinutes: 24 * 60,
  perRun: 2,
  perConversation: 3,
  mergeMinutes: 10,
} as const;
/** A line notes were merged into keeps this much of them, its first words first. */
const MERGED_NOTE_MAX = 3000;

export type FollowUpState = "pending" | "done" | "canceled";

const str = (v: unknown) => (typeof v === "string" ? v : "");
/** An ISO 8601 time that says its offset ("Z", "-03:00"). */
const WITH_OFFSET = /(?:z|[+-]\d{2}:?\d{2})$/i;

// ── After a decision ─────────────────────────────────────────────────────────

/**
 * What a run reads when it ended its turn right after a decision without telling anyone what came of it. The
 * results come last: one may be an outside envelope (`<external_data>`), and nothing it is told may follow it.
 */
export const decisionNudge = (decided: string) =>
  [
    "A person decided what you were waiting on, and you ended your turn without telling them anything. Go on with the task with the result below now (call the tools you need), then tell them the outcome. If the result isn't what you needed (empty, a placeholder, an error), say so and what you'll do instead.",
    "What they decided and what came back:",
    decided,
  ].join("\n");

// ── Promises at the end of a run ─────────────────────────────────────────────

export type FollowThroughVerdict = "done" | "waiting" | "unkept";

/**
 * One judge call on a run's last message: it finished, it waits on a person for something specific
 * (legitimate), or it stopped with a promise or work left that nothing will bring it back to.
 */
export async function followThroughVerdict(
  judge: Judge,
  input: { orgId: string; agentId: string; runId: string; request: string; reply: string },
): Promise<FollowThroughVerdict> {
  const answers = await judge.ask({
    orgId: input.orgId,
    agentId: input.agentId,
    runId: input.runId,
    kind: "follow_through",
    state: { request: cutText(input.request, 2000), reply: cutTextEnd(input.reply, 3000) },
    questions: {
      verdict: {
        type: "choice",
        instructions:
          "An AI agent in a team chat was asked `request` and ended its turn with `reply`, its last message. It won't act again until someone writes to it or something it set up wakes it. Did it finish, does it wait on a person for something specific, or did it stop with work it said it would do still undone?",
        criteria: {
          done: "The reply gives the result or the answer, or says plainly what it couldn't do. Offers that wait for a yes ('want me to…?', 'if you want, I can…') and 'let me know if…' count as done.",
          waiting:
            "To go on it needs something specific from a person (a decision, an answer, an approval, access, a file) and asks for it, or an approval card it asked for will wake it.",
          unkept:
            "It says it will do more itself, later or next (check again, send the numbers, report when something finishes, continue after a build or an approval), but it stopped without doing it and nothing it set up brings it back.",
        },
      },
    },
  });
  const a = answers.verdict;
  const unkept = a?.probabilities?.unkept ?? (a?.choice === "unkept" ? 1 : 0);
  if (unkept >= 0.6) return "unkept";
  return a?.choice === "waiting" ? "waiting" : "done";
}

/** What a run reads when it ended with work it said it would do still undone and nothing keeps it. */
export const FOLLOW_THROUGH_NUDGE =
  "You ended saying you would do more, and nothing you set up brings you back to it. Do it now with your tools and tell them what came of it. Only if it waits on something outside you (a build, a deploy, a job still running), set a follow_up to come back to it.";

/**
 * The same, for a run in an agents' DM answering another agent (ADR 0095): its last message goes back as the
 * answer, and nothing wakes it there again.
 */
export const FOLLOW_THROUGH_NUDGE_DM =
  "You ended saying you would do more, and nothing brings you back to it: your answer goes back as it is. Do it now with your tools, then answer with what came of it. If it has to wait (a build, a deploy, a job still running), don't wait for it in this turn: set a follow_up to come back to it, then answer with where it stands. If a part needs another agent, hand it on with tell_agent: what comes of it goes back with your answer.";

/**
 * What a mission's run reads, once, when it ended waiting on a person without a card: asked in a card, the thread
 * shows the mission waits on them, the answer resumes the session, and the mission doesn't go on by itself meanwhile.
 */
export const MISSION_ASK_NUDGE =
  "You ended waiting on a person, but you didn't ask them in a card. Ask now, directly: ask_user with one clear question (request_secret for a credential or a key, a blocking ask_decision for a choice between options, browser_ask_person or desktop_ask_person for a sign-in, a QR code or a code once the page or app is at that step), mark the plan item waiting_you with update_plan, then end your turn. Don't repeat the question in your text.";

// ── Coming back by itself (`follow_up`) ──────────────────────────────────────

/** A follow-up notice's refs: the run that set it, when, the people's words for it, and its state. */
const refsOf = (m: Pick<Message, "meta">) =>
  ((m.meta.notice as { refs?: Record<string, string> } | undefined)?.refs ?? {}) as Record<string, string>;

const isFollowUpLine = (m: Pick<Message, "meta">) =>
  (m.meta.notice as { kind?: unknown } | undefined)?.kind === "follow_up" && !refsOf(m).wake;

/** Where a run's follow-ups wait: a conversation and its thread (null: its main timeline). */
type ReturnPlace = { channelId: string; threadId: string | null };

/**
 * The follow-ups still waiting in a place (all set in the last day: none goes further ahead). In a thread that is
 * the thread's; in the main timeline (a channel's, a DM's) it is the person's: `personId`, who is behind the run
 * (null: nobody), keeps other people's follow-ups there out.
 */
async function pendingFollowUps(
  db: Executor,
  run: Pick<AgentRun, "orgId" | "agentId">,
  place: ReturnPlace,
  personId: string | null,
) {
  const threadId = place.threadId;
  return db
    .select({ id: messages.id, runId: sql<string>`${messages.meta}->'notice'->'refs'->>'runId'` })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, run.orgId),
        eq(messages.channelId, place.channelId),
        threadId
          ? eq(messages.threadId, threadId)
          : and(
              isNull(messages.threadId),
              sql`coalesce(${messages.meta}->'notice'->'refs'->>'personId', '') = ${personId ?? ""}`,
            ),
        eq(messages.authorAgentId, run.agentId),
        isNull(messages.deletedAt),
        gt(messages.createdAt, new Date(Date.now() - (FOLLOW_UP_LIMITS.maxMinutes + 60) * 60_000)),
        sql`${messages.meta}->'notice'->>'kind' = 'follow_up'`,
        sql`${messages.meta}->'notice'->'refs'->>'state' = 'pending'`,
      ),
    );
}

/**
 * Another follow-up of the agent still to come, anywhere, for the same person (or nobody), due less than
 * `FOLLOW_UP_LIMITS.mergeMinutes` from `due` and naming one of the same alert or pull request numbers (`numberRefs`):
 * two lines that would wake the agent twice for the same thing at about the same time, its runs then working side by
 * side. Only a conversation's own return (`refs.own`, not a routine's resume); for a person, only where they read;
 * never in a confidential thread (ADR 0190). Locked: its wake waits.
 */
async function twinFollowUp(
  tx: Executor,
  run: Pick<AgentRun, "orgId" | "agentId">,
  input: { due: number; refs: string[]; personId: string | null },
) {
  if (input.refs.length === 0) return null;
  const refs = sql`${messages.meta}->'notice'->'refs'`;
  const rows = await tx
    .select({ id: messages.id, channelId: messages.channelId, threadId: messages.threadId, meta: messages.meta })
    .from(messages)
    .where(
      and(
        sql`${messages.id} in ${queuedWakes(run.orgId)}`,
        eq(messages.orgId, run.orgId),
        eq(messages.authorAgentId, run.agentId),
        isNull(messages.deletedAt),
        gt(messages.createdAt, new Date(Date.now() - RETURN_LIVES_MS)),
        sql`${messages.meta}->'notice'->>'kind' = 'follow_up'`,
        sql`${refs}->>'state' = 'pending' and ${refs}->>'own' = '1'`,
        sql`coalesce(${refs}->>'personId', '') = ${input.personId ?? ""}`,
        sql`not exists (select 1 from ${agentRuns} br where br.id = (${refs}->>'runId')::uuid and br.background)`,
        sql`(${messages.threadId} is null or not ${confidentialThreadSql(sql`${messages.orgId}`, sql`${messages.threadId}`)})`,
        input.personId ? channelReaderSql(sql`${messages.channelId}`, sql`${input.personId}::text`) : undefined,
      ),
    )
    .for("update");
  return (
    rows.find((r) => {
      const refs = refsOf(r);
      const near = Math.abs(Date.parse(refs.at ?? "") - input.due) < FOLLOW_UP_LIMITS.mergeMinutes * 60_000;
      return near && numberRefs(`${refs.about ?? ""}\n${noteOf(r)}`).some((n) => input.refs.includes(n));
    }) ?? null
  );
}

/** A follow-up line's note, for the agent. */
const noteOf = (m: Pick<Message, "meta">) => str((m.meta.notice as { text?: unknown } | undefined)?.text);

/** Reminders of the agent that run it in this conversation at their time (`schedule_reminder` with `ask_agent`). */
const wakingReminders = (db: Executor, run: Pick<AgentRun, "orgId" | "agentId" | "channelId">, since?: Date) =>
  db
    .select({ id: routines.id })
    .from(routines)
    .where(
      and(
        eq(routines.orgId, run.orgId),
        eq(routines.agentId, run.agentId),
        eq(routines.triggerType, "once"),
        eq(routines.active, true),
        isNull(routines.deletedAt),
        isNotNull(routines.nextRunAt),
        since ? gte(routines.createdAt, since) : undefined,
        sql`${routines.target}->>'channelId' = ${run.channelId}`,
        sql`${routines.target}->>'reminder' = 'false'`,
      ),
    )
    .limit(1);

/**
 * The run passed a message on to the work with `steer_work`, whichever conversation the work reports to. Its call's
 * result says it did: the call's step is written before the tool's checks run, so a refused one has one too.
 */
const steeredBy = (runId: SQL, workId: SQL) =>
  sql`exists (select 1 from ${agentRunSteps} s join ${agentRunSteps} r on r.run_id = s.run_id and r.kind = 'tool_result'
      and r.data->>'toolUseId' = s.data->>'toolUseId' and r.data->>'isError' is distinct from 'true'
    where s.run_id = ${runId} and s.kind = 'tool_call'
      and s.data->>'name' = ${STEER_WORK_TOOL} and s.data->'input'->>'work_id' = ${workId})`;

/**
 * Whatever run set it, the agent comes back to this conversation by itself: a follow-up still to come (the person's,
 * in the main timeline), a reminder that runs it here, work in this particular thread, or work this run passed a
 * message on to (`steer_work`). Independent jobs sharing a main timeline say nothing about a fresh request. Only for a
 * promise already made: `wakesLater` alone decides whether a turn is judged at all, or every turn beside a running
 * work would go unread.
 */
export async function comesBackHere(db: Executor, run: AgentRun) {
  const { personId } = await runAuthority(db, run);
  const threadId = replyThreadOf(run);
  const [followUps, reminders, works] = await Promise.all([
    pendingFollowUps(db, run, { channelId: run.channelId, threadId }, personId),
    wakingReminders(db, run),
    run.workId
      ? []
      : db
          .select({ id: agentWorks.id })
          .from(agentWorks)
          .where(
            and(
              eq(agentWorks.orgId, run.orgId),
              eq(agentWorks.agentId, run.agentId),
              eq(agentWorks.channelId, run.channelId),
              or(
                sql`(case when ${agentWorks.how} = 'handed' then ${agentWorks.handedThreadId} is not distinct from ${threadId}::uuid
                  else coalesce(${agentWorks.homeThreadId}, ${agentWorks.anchorMessageId}) = ${threadId}::uuid end)`,
                steeredBy(sql`${run.id}::uuid`, sql`${agentWorks.id}::text`),
              ),
              inArray(agentWorks.status, ["queued", "live"]),
            ),
          )
          .limit(1),
  ]);
  return followUps.length > 0 || reminders.length > 0 || works.length > 0;
}

/**
 * Whether something other than its own returns (`runReturns`) brings the agent back here by itself, keeping its
 * promise: a question or work it or an earlier run of it asked or handed off from this conversation that is still out
 * (`ask_agent`, `tell_agent`, the last day: what comes of it wakes the agent here), a wait it stopped waiting on
 * whose result hasn't come, or a reminder it set to do the work then (`schedule_reminder` with `ask_agent`). In an
 * agents' DM only what this run handed on counts: what another run there handed on goes back with that run's answer.
 */
export async function wakesLater(
  db: Executor,
  run: Pick<
    AgentRun,
    "id" | "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId" | "replyInThread" | "createdAt"
  >,
  detachedWaits: { waitId: string }[] = [],
) {
  const channel = await getChannelCached(db, run.orgId, run.channelId);
  const [handedOff, reminder] = await Promise.all([
    channel && isAgentOnlyDm(channel)
      ? sentOpen(db, run)
      : handOffsFrom(db, run, { openOnly: true }).then((rows) => rows.length > 0),
    wakingReminders(db, run, run.createdAt),
  ]);
  if (handedOff || reminder.length > 0) return true;
  for (const d of detachedWaits)
    if (!(await lateNoticeSent(db, run, d.waitId)) && !(await isWithdrawnHandoff(db, run.orgId, d.waitId))) return true;
  return false;
}

/** A return a run set (`follow_up`) that is still to come: its line, when, and the note it left itself. */
export interface RunReturn {
  id: string;
  at: string;
  note: string;
}

/**
 * The returns this run set that are still to come, wherever they wait: a wait, or a pause the turn's end cancels
 * (`readReturns`). Found by their queued wakes, as the bar's (`orgReturns`): by the agent alone, the read would be
 * all it wrote this month.
 */
export async function runReturns(
  db: Executor,
  run: Pick<AgentRun, "id" | "orgId" | "agentId" | "createdAt">,
): Promise<RunReturn[]> {
  const rows = await db
    .select({
      id: messages.id,
      at: sql<string | null>`${messages.meta}->'notice'->'refs'->>'at'`,
      note: sql<string | null>`${messages.meta}->'notice'->>'text'`,
    })
    .from(messages)
    .where(
      and(
        sql`${messages.id} in ${queuedWakes(run.orgId)}`,
        eq(messages.orgId, run.orgId),
        eq(messages.authorAgentId, run.agentId),
        gte(messages.createdAt, run.createdAt),
        isNull(messages.deletedAt),
        sql`${messages.meta}->'notice'->>'kind' = 'follow_up'`,
        sql`${messages.meta}->'notice'->'refs'->>'runId' = ${run.id}`,
        sql`${messages.meta}->'notice'->'refs'->>'state' = 'pending'`,
      ),
    );
  return rows.map((r) => ({ id: r.id, at: r.at ?? "", note: r.note ?? "" }));
}

/**
 * Cancels the returns this run set that are still to come: a pause in work it goes on with (`readReturns`), so
 * nothing the person has to hear of (`refs.pause`: the task manager leaves it out).
 */
export const cancelRunReturns = async (
  deps: { db: Database; pubsub?: PubSub },
  run: Pick<AgentRun, "id" | "orgId" | "agentId" | "createdAt">,
) =>
  cancelOwn(
    deps,
    run,
    (await runReturns(deps.db, run)).map((r) => r.id),
    { pause: "1" },
  );

/**
 * A work ended and its follow-up (`work_follow_up`) brings the agent back with `asks`, what was passed on to it: a
 * return still to come that a run set after passing its message on (`steer_work`) is kept by that, so it is done now
 * rather than waking the agent a second time at its time. The lines it settled.
 */
export async function settleSteeredReturns(
  tx: Executor,
  work: { id: string; orgId: string; agentId: string; channelId: string },
  asks: string[],
) {
  const runId = sql`(${messages.meta}->'notice'->'refs'->>'runId')::uuid`;
  const lines = await tx
    .select({ id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, work.orgId),
        eq(messages.channelId, work.channelId),
        eq(messages.authorAgentId, work.agentId),
        isNull(messages.deletedAt),
        gt(messages.createdAt, new Date(Date.now() - RETURN_LIVES_MS)),
        sql`${messages.meta}->'notice'->>'kind' = 'follow_up'`,
        sql`${messages.meta}->'notice'->'refs'->>'state' = 'pending'`,
        sql`exists (select 1 from ${agentRuns} r where r.id = ${runId} and r.org_id = ${work.orgId}::uuid
          and r.trigger_message_id = any(${`{${asks.join(",")}}`}::uuid[]))`,
        steeredBy(runId, sql`${work.id}::text`),
      ),
    );
  const settled: Message[] = [];
  for (const line of lines) {
    const row = await settle(tx, { id: line.id, orgId: work.orgId }, "done");
    if (row) settled.push(row);
  }
  return settled;
}

/** Cancels these lines still pending as the agent's own (`agent:<id>`); how many it canceled. */
async function cancelOwn(
  deps: { db: Executor; pubsub?: PubSub },
  run: Pick<AgentRun, "orgId" | "agentId">,
  ids: string[],
  extra: Record<string, string> = {},
) {
  const lines: Message[] = [];
  for (const id of ids) {
    const row = await settle(deps.db, { id, orgId: run.orgId }, "canceled", `agent:${run.agentId}`, extra);
    if (row) lines.push(row);
  }
  for (const line of lines) await publishLine(deps.pubsub, line);
  if (lines.length > 0) await announceAgentStatus(deps.pubsub, run.orgId, run.agentId);
  return lines.length;
}

/**
 * Moves a pending follow-up line to `state`; null when it isn't pending anymore. A canceled one keeps when, for the task
 * manager's "Terminadas hoje", and who (`by`: a person's id, `agent:<id>`; none when its time found it can't come).
 */
const settle = (
  tx: Executor,
  line: Pick<Message, "id" | "orgId">,
  state: FollowUpState,
  by?: string,
  extra: Record<string, string> = {},
) =>
  patchPending(tx, line, {
    state,
    ...(state === "canceled" ? { canceledAt: new Date().toISOString() } : {}),
    ...(by ? { canceledBy: by } : {}),
    ...extra,
  });

/** Merges `patch` into a pending follow-up line's refs; null when it isn't pending anymore. */
async function patchPending(tx: Executor, line: Pick<Message, "id" | "orgId">, patch: Record<string, string>) {
  const [row] = await tx
    .update(messages)
    .set({
      meta: sql`jsonb_set(${messages.meta}, '{notice,refs}', coalesce(${messages.meta}->'notice'->'refs', '{}'::jsonb) || ${JSON.stringify(patch)}::jsonb)`,
    })
    .where(
      and(
        eq(messages.orgId, line.orgId),
        eq(messages.id, line.id),
        sql`${messages.meta}->'notice'->'refs'->>'state' = 'pending'`,
      ),
    )
    .returning();
  return row ?? null;
}

const refused = (content: string): ToolOutput => ({ content, isError: true });

/** A refused `follow_up`, said so the agent never tells people it will come back when nothing brings it back. */
const notSet = (why: string): ToolOutput =>
  refused(
    `Follow-up NOT set: ${why} Until one is set, nothing brings you back here: don't say you will come back, and if the people expect it, tell them the check is not set.`,
  );

/** The line shows up, or changes in place (the apps replace a message they have by its id). */
const publishLine = async (pubsub: PubSub | undefined, line: Message) => {
  if (pubsub) await publishMessageCreated(pubsub, messageView(line));
};

/**
 * The run a tool call belongs to: a conversation's run or a routine's background work (the run policy lets a
 * routine set its own resume, which wakes it where it reports: `deliverNoticeToRun`), never a mission task.
 * `confidential`: its lines live where it answers, under its thread's root (`replyThreadOf`, ADR 0190).
 */
async function conversationRun(ctx: ToolContext) {
  if (!ctx.runId || ctx.bridge?.taskId) return null;
  const [run] = await ctx.db
    .select(runColumns)
    .from(agentRuns)
    .where(and(eq(agentRuns.id, ctx.runId), eq(agentRuns.orgId, ctx.orgId), eq(agentRuns.agentId, ctx.agentId)));
  return run ? { ...run, confidential: ctx.confidential === true } : null;
}

/**
 * Where a run's follow-ups wait and whom they are for: its own conversation, for the person behind it. A run another
 * agent handed work to, in an agents' DM no person reads, comes back where the person behind the hand-off asked
 * (`handedHome`), its agent taking part there; with no such place (nobody behind it, or its agent isn't there) it
 * comes back in the agents' DM itself, so its answer goes to the agent that asked instead of that agent polling.
 * `own`: it wakes this agent only, where its run answers (a routine's: where it reports), not to answer an agent:
 * only these merge with another naming the same thing (`twinFollowUp`).
 */
async function returnPlaceOf(
  db: Database,
  run: NonNullable<Awaited<ReturnType<typeof conversationRun>>>,
): Promise<ReturnPlace & { personId: string | null; own: boolean }> {
  const channel = await getChannelCached(db, run.orgId, run.channelId);
  // A routine's room is no agents' DM: its resume wakes it where it reports.
  if (!channel || !isAgentOnlyDm(channel) || run.background)
    return {
      channelId: run.channelId,
      threadId: replyThreadOf(run),
      personId: (await runAuthority(db, run)).personId,
      own: true,
    };
  const home = await handedHome(db, run);
  const there = home
    ? await eligibleChannelAgents(db, run.orgId, home.channelId, [run.agentId], { requesterUserId: home.personId })
    : [];
  if (home && there.length > 0)
    return { channelId: home.channelId, threadId: home.threadId, personId: home.personId, own: false };
  return { channelId: run.channelId, threadId: replyThreadOf(run), personId: null, own: false };
}

/**
 * `follow_up` and `cancel_follow_up`, for every agent (no scope; a routine's background run may set one to come
 * back to work it is blocked on, besides firing again on its own schedule). Setting one posts its line in the run's
 * conversation (a `follow_up` notice that wakes nobody, `refs.state` `pending`) and queues the job that
 * wakes the agent there at its time (`wakeFollowUp`).
 */
export function createFollowUpToolSource(deps: { pubsub?: PubSub }): ToolSource {
  const tools: ToolDefinition[] = [
    {
      name: FOLLOW_UP_TOOL,
      description:
        'Come back here by yourself once something outside you is ready or due (a CI run or a deploy to check again, the numbers once a job ends): you are woken here with your note and the conversation, to do it and tell the people. Use it instead of promising to come back, never to pause work you can do now. `minutes` from now, or `at` (ISO 8601 with its offset), 3 minutes to 24 hours ahead. `note`: what to do then, for yourself. `about`: a few words in the people\'s language for the line they see ("ver o CI", "check the deploy").',
      scope: "",
      inputSchema: {
        type: "object",
        properties: {
          minutes: { type: "integer", minimum: FOLLOW_UP_LIMITS.minMinutes, maximum: FOLLOW_UP_LIMITS.maxMinutes },
          at: { type: "string", minLength: 10, maxLength: 40 },
          note: { type: "string", minLength: 1, maxLength: 1000 },
          about: { type: "string", minLength: 1, maxLength: 80 },
        },
        required: ["note", "about"],
        additionalProperties: false,
      },
      describe: (input) => ({ title: `Follow up: ${str(input.about)}` }),
      async execute(input, ctx) {
        const run = await conversationRun(ctx);
        if (!run) return notSet("Only a conversation's run can come back to it.");
        const place = await returnPlaceOf(ctx.db, run);
        const now = Date.now();
        const given = str(input.at).trim();
        // A time without its offset would be read in the server's zone, not the person's.
        const due = given
          ? WITH_OFFSET.test(given)
            ? Date.parse(given)
            : Number.NaN
          : now + Number(input.minutes ?? 0) * 60_000;
        if (!Number.isFinite(due) || (!given && !input.minutes))
          return notSet("Say when: `minutes` from now, or `at` as an ISO 8601 time with its offset.");
        // A past time is a wrong time (often its offset), not work to do now.
        if (due <= now) return notSet("That time has passed: check it and its offset.");
        if (due < now + FOLLOW_UP_LIMITS.minMinutes * 60_000)
          return notSet(
            `Too soon: a follow-up waits on something outside you, ${FOLLOW_UP_LIMITS.minMinutes} minutes ahead at least. Nothing outside holds the work? Go on with it now.`,
          );
        if (due > now + FOLLOW_UP_LIMITS.maxMinutes * 60_000)
          return notSet(
            "At most 24 hours ahead. For later, schedule_reminder: a plain reminder to the person, or with ask_agent when they asked you to do something then. For recurring checks, a routine.",
          );
        const note = str(input.note).trim();
        const about = str(input.about).trim();
        const at = new Date(due).toISOString();
        const { personId } = place;
        const line = await ctx.db.transaction(async (tx) => {
          // A routine's resume, a hand-off's return and a confidential thread's keep their own.
          const twin =
            run.confidential || run.background || !place.own
              ? null
              : await twinFollowUp(tx, run, { due, refs: numberRefs(`${about}\n${note}`), personId });
          if (twin) {
            // Waiting here too, it takes this note as well; words never go on to another conversation.
            const here = twin.channelId === place.channelId && twin.threadId === place.threadId;
            const before = noteOf(twin);
            if (here && !before.includes(note)) {
              const text = cutText(`${before}\n\n${note}`, MERGED_NOTE_MAX);
              await tx
                .update(messages)
                .set({
                  body: text,
                  meta: sql`jsonb_set(${messages.meta}, '{notice,text}', ${JSON.stringify(text)}::jsonb)`,
                })
                .where(and(eq(messages.orgId, run.orgId), eq(messages.id, twin.id)));
            }
            return { twin, here };
          }
          const pending = await pendingFollowUps(tx, run, place, personId);
          if (pending.filter((p) => p.runId === run.id).length >= FOLLOW_UP_LIMITS.perRun) return "run" as const;
          if (pending.length >= FOLLOW_UP_LIMITS.perConversation) return "conversation" as const;
          const message = await insertMessage(tx, {
            orgId: run.orgId,
            channelId: place.channelId,
            threadId: place.threadId,
            author: {
              type: "agent",
              agentId: run.agentId,
              runId: null,
              hop: run.hop,
              stretchId: runStretchOf(run),
              forRunId: run.id,
            },
            body: note,
            meta: {
              notice: {
                kind: "follow_up",
                text: note,
                refs: {
                  runId: run.id,
                  at,
                  about,
                  state: "pending",
                  ...(personId ? { personId } : {}),
                  ...(place.own ? { own: "1" } : {}),
                },
              },
            },
          });
          await enqueue(tx, {
            orgId: run.orgId,
            kind: FOLLOW_UP_JOB,
            payload: { messageId: message.id },
            dedupeKey: `${FOLLOW_UP_JOB}:${message.id}`,
            runAt: new Date(due),
            maxAttempts: 4,
          });
          return message;
        });
        if (line === "run") return notSet(`This run already set ${FOLLOW_UP_LIMITS.perRun} follow-ups.`);
        if (line === "conversation")
          return notSet(
            `${FOLLOW_UP_LIMITS.perConversation} follow-ups already wait in this conversation: cancel one first (cancel_follow_up) or do it now.`,
          );
        if ("twin" in line) {
          const { twin, here } = line;
          const when = refsOf(twin).at ?? "";
          const channel = here ? null : await getChannelCached(ctx.db, run.orgId, twin.channelId);
          const where = channel
            ? returnPlace({ channel_kind: channel.kind, channel_name: channel.name, thread_id: twin.threadId })
            : "here";
          return {
            content: here
              ? `Merged into follow-up ${twin.id}, due ${when} here for the same alert or pull request: your note was added to it, and you'll be woken once then, with both.`
              : `Merged into follow-up ${twin.id}, due ${when} ${where} for the same alert or pull request: you'll be woken once then, there, with its own note. Nothing was set here: if the people here wait for the result, tell them where it will come.`,
            data: { followUp: { id: twin.id, at: when, merged: true } },
          };
        }
        await publishLine(deps.pubsub, line);
        // The lists say "retorno às …" for it now (`pendingReturns`).
        await announceAgentStatus(deps.pubsub, run.orgId, run.agentId);
        const betweenAgents = place.channelId === run.channelId && !personId;
        const where =
          place.channelId === run.channelId
            ? "here"
            : "where the person behind this asked, which they read: answer the agent that asked now, with where it stands,";
        const after = betweenAgents
          ? "What you say then goes to the agent that asked."
          : "People see when on its line: don't write the time.";
        return {
          content: `Follow-up ${line.id} set for ${at}: you'll be woken ${where} then with your note. ${after}`,
          data: { followUp: { id: line.id, at } },
        };
      },
    },
    {
      name: CANCEL_FOLLOW_UP_TOOL,
      description:
        'Cancel your follow-ups still waiting: the one `id` names (from follow_up or "# Your returns still to come"), or all of them here. When the person says there is no need, or it\'s done already.',
      scope: "",
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", minLength: 36, maxLength: 36 } },
        additionalProperties: false,
      },
      describe: () => ({ title: "Cancel follow-up" }),
      async execute(input, ctx) {
        const run = await conversationRun(ctx);
        if (!run) return refused("Only a conversation's run has follow-ups.");
        const id = str(input.id);
        const place = await returnPlaceOf(ctx.db, run);
        const authority = await runAuthority(ctx.db, run);
        const personId = place.personId ?? authority.personId;
        const waiting = (await pendingFollowUps(ctx.db, run, place, place.personId)).filter((p) => !id || p.id === id);
        // An email's room holds a member's returns and a stranger's: each cancels its own.
        const its = await Promise.all(
          waiting.map((p) => !mailFed(authority) || samePrincipal(ctx.db, run.orgId, run.triggerMessageId, p.runId)),
        );
        const pending: { id: string }[] = waiting.filter((_, i) => its[i]);
        // One of its returns in another conversation, for the same person: done or moot here, it ends there too.
        if (pending.length === 0 && id && personId && (await cancelsElsewhere(ctx.db, run, personId, id)))
          pending.push({ id });
        if (pending.length === 0) return refused(id ? "No such follow-up waits here." : "No follow-up waits here.");
        const n = await cancelOwn(
          { db: ctx.db, pubsub: deps.pubsub },
          run,
          pending.map((p) => p.id),
        );
        return { content: `Canceled ${n} follow-up${n === 1 ? "" : "s"}.` };
      },
    },
  ];
  return { name: "follow-ups", tools: async () => tools };
}

/**
 * Job `agent.follow_up`: a follow-up's time came. Its line moves to `done` and a `follow_up` notice for the run
 * that set it (`refs.wake`) goes to its conversation: while that run is still active it reads it at its next step,
 * else it starts a run of the agent there (or joins one working for the same person), which reads the note and
 * the conversation since. A canceled or deleted line, or a run that is gone, wakes nobody. Held on an answer, the
 * line gets `refs.held` once.
 */
export async function wakeFollowUp(deps: { db: Database; pubsub?: PubSub }, orgId: string, messageId: string) {
  const woke = await deps.db.transaction(async (tx) => {
    const [line] = await tx
      .select()
      .from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.id, messageId)))
      .for("update");
    if (!line || line.deletedAt || !isFollowUpLine(line) || refsOf(line).state !== "pending") return null;
    const refs = refsOf(line);
    const [run] = await tx
      .select()
      .from(agentRuns)
      .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, refs.runId ?? "")));
    // A hand-off's run set it where the person behind the hand-off reads (`returnPlaceOf`) and wakes there; any other
    // run wakes where it answers now, moved there (`moveRun`) or not.
    const dm = run && line.channelId !== run.channelId ? await getChannelCached(tx, orgId, run.channelId) : null;
    const home =
      run && dm && isAgentOnlyDm(dm) && !run.background
        ? { channelId: line.channelId, threadId: line.threadId }
        : undefined;
    let here = run ? await stillHere(tx, run, home?.channelId ?? run.channelId) : false;
    // Work nobody asked for that asked the person something they haven't answered waits for their answer, not the
    // clock (ADR 0131 §1): the line stays pending and looks again later; a day past its time it is canceled. What a
    // person asked for comes back at its time.
    if (here && run && unrequested(await runAuthority(tx, run)) && (await askStillOpen(tx, run))) {
      const due = Date.parse(refs.at ?? "") || line.createdAt.getTime();
      if (Date.now() < due + FOLLOW_UP_LIMITS.maxMinutes * 60_000) {
        await enqueue(tx, {
          orgId,
          kind: FOLLOW_UP_JOB,
          payload: { messageId: line.id },
          dedupeKey: `${FOLLOW_UP_JOB}:${line.id}:${Date.now()}`,
          runAt: new Date(Date.now() + ASK_HOLD_MS),
          maxAttempts: 4,
        });
        // Held (`pendingReturns`): the first time, the open bars, the chip and the lists hear it.
        const held = refs.held ? null : await patchPending(tx, line, { held: "1" });
        return held ? { line: held, delivered: null } : null;
      }
      here = false;
    }
    const settled = await settle(tx, line, here ? "done" : "canceled");
    if (!settled || !run || !here) return settled ? { line: settled, delivered: null } : null;
    // Woken in an agents' DM no person reads: what it says then goes to the agent that handed it the work
    // (`noteReply`), which would otherwise never hear it.
    const lineDm = !home && !run.background ? await getChannelCached(tx, orgId, line.channelId) : null;
    const [asker] =
      lineDm && isAgentOnlyDm(lineDm)
        ? await tx
            .select({ runId: schema.agentConsultations.askerRunId })
            .from(schema.agentConsultations)
            .where(and(eq(schema.agentConsultations.orgId, orgId), eq(schema.agentConsultations.targetRunId, run.id)))
            .orderBy(desc(schema.agentConsultations.createdAt))
            .limit(1)
        : [];
    const delivered = await deliverNoticeToRun(
      tx,
      run,
      {
        kind: "follow_up",
        text: noteOf(line) || line.body,
        refs: {
          runId: run.id,
          followUpId: line.id,
          at: refs.at ?? "",
          about: refs.about ?? "",
          wake: "1",
          ...(asker ? { askerRunId: asker.runId } : {}),
        },
      },
      home ? { home } : {},
    );
    return { line: settled, delivered };
  });
  if (!woke) return null;
  await publishLine(deps.pubsub, woke.line);
  if (woke.line.authorAgentId) await announceAgentStatus(deps.pubsub, orgId, woke.line.authorAgentId);
  if (woke.delivered) await publishDelivery(deps.pubsub, woke.delivered).catch(() => {});
  return woke.delivered?.message ?? null;
}

/**
 * At a follow-up's time the agent is still in the conversation its line waits in and may answer the person behind
 * the run that set it, who can still post there: neither changed since (a removal doesn't cancel the line, its time
 * does).
 */
async function stillHere(tx: Executor, run: AgentRun, channelId: string) {
  // An agents' DM no person reads (`returnPlaceOf`'s last place): its agent is all it needs.
  const channel = await getChannelCached(tx, run.orgId, channelId);
  if (channel && isAgentOnlyDm(channel)) {
    // In an email's room it comes back for who wrote: nobody, once that member left the workspace.
    const root = isMailRoomKey(channel.dmKey) ? await messageRoot(tx, run.orgId, run.triggerMessageId) : null;
    if (root?.kind === "app" && root.memberId && !(await getMembership(tx, root.memberId, run.orgId))) return false;
    return (await eligibleChannelAgents(tx, run.orgId, channelId, [run.agentId])).length > 0;
  }
  const personId = (await runAuthority(tx, run)).personId;
  const agents = await eligibleChannelAgents(
    tx,
    run.orgId,
    channelId,
    [run.agentId],
    personId ? { requesterUserId: personId } : {},
  );
  return agents.length > 0 && (!personId || (await personCanPost(tx, run.orgId, personId, channelId)));
}

/**
 * Who may cancel a return (ADR 0037, amended 2026-11-13): the person it is for (who is behind the run that set it), the
 * agent's owner (`owns`: or who holds its owner role, ADR 0085, addendum of 2026-11-21), and admins (who manage
 * agents). Everyone else who reads the conversation sees it without the control.
 */
export const mayCancelReturn = (
  line: { personId: string | null; owns: boolean },
  userId: string,
  managesAgents: boolean,
) => managesAgents || line.personId === userId || line.owns;

/** Whether `userId`, who reads the line's conversation (`workspace`, their membership), may cancel it. */
async function mayCancelLine(
  db: Executor,
  userId: string,
  workspace: Awaited<ReturnType<typeof requireChannelAccess>>["workspace"],
  line: Pick<Message, "authorAgentId" | "meta">,
) {
  const [agent] = line.authorAgentId
    ? await db.select(REACH_COLUMNS).from(agents).where(eq(agents.id, line.authorAgentId))
    : [];
  const owns = !!agent && ownsAgent(agent, userId, workspace.roleIds);
  // An admin's override is who manages that agent (ADR 0085 addendum of 2026-11-17), not any holder of the key.
  const manages = agent ? managesAgent(agent, userId, workspace) : can(workspace, "manage_agents");
  return mayCancelReturn({ personId: refsOf(line).personId ?? null, owns }, userId, manages);
}

/**
 * A run's `cancel_follow_up` of a return of its agent set in another conversation for the person behind the run, who
 * reads that conversation and may cancel it there (`mayCancelReturn`), as they could themselves.
 */
async function cancelsElsewhere(db: Database, run: Pick<AgentRun, "orgId" | "agentId">, personId: string, id: string) {
  const line = await getMessage(db, run.orgId, id).catch(() => null);
  if (!line || line.deletedAt || !isFollowUpLine(line) || refsOf(line).state !== "pending") return false;
  if (line.authorAgentId !== run.agentId || refsOf(line).personId !== personId) return false;
  const access = await requireChannelAccess(db, personId, run.orgId, line.channelId).catch(() => null);
  return Boolean(access && (await mayCancelLine(db, personId, access.workspace, line)));
}

/** A person cancels a follow-up (the bar's list, the task manager): who may (`mayCancelReturn`), reading its conversation. */
export async function cancelFollowUp(
  deps: { db: Database; pubsub?: PubSub },
  userId: string,
  orgId: string,
  messageId: string,
): Promise<void> {
  const line = await getMessage(deps.db, orgId, messageId);
  if (!line || line.deletedAt || !isFollowUpLine(line))
    throw new NotFoundError("Follow-up not found", "follow_up.not_found");
  const { workspace } = await requireChannelAccess(deps.db, userId, orgId, line.channelId);
  if (!(await mayCancelLine(deps.db, userId, workspace, line)))
    throw new ForbiddenError(
      "Only the person it is for, the agent's owner or an admin can cancel this follow-up",
      "follow_up.not_yours",
    );
  const row = await settle(deps.db, line, "canceled", userId);
  if (!row) throw new ConflictError("This follow-up already came or was canceled", "follow_up.not_pending");
  await publishLine(deps.pubsub, row);
  if (line.authorAgentId) await announceAgentStatus(deps.pubsub, orgId, line.authorAgentId);
}

// ── Returns, as the apps list them ───────────────────────────────────────────

/**
 * A return still to come (a `follow_up` line whose wake is queued), as one person sees it: the bar above the composer
 * ("Ada retorna às 00:32"), the lists' "retorno às 00:32", the thread's chip and the task manager's "Retornos".
 */
export interface PendingReturn {
  messageId: string;
  agentId: string;
  channelId: string;
  channelKind: "channel" | "dm" | "task" | "file" | "code";
  /** A channel's name; null for a DM or a task's conversation. */
  channelName: string | null;
  /** Null: the conversation's main timeline. */
  threadId: string | null;
  /** When it comes (ISO). */
  at: string;
  /** The agent's words for it, in the people's language (1 to 80 characters). */
  about: string;
  /** The run that set it, and its reply once posted: where "Ver a mensagem" lands. */
  runId: string;
  replyMessageId: string | null;
  /**
   * Its wake found what the agent asked there still unanswered, and it waits for the answer (ADR 0131 §1: `refs.held`).
   * A wake that is only late (a queue backlog, a retry) isn't held.
   */
  held: boolean;
  canCancel: boolean;
}

/** A return canceled since a given time (the task manager's "Terminadas hoje"). */
export interface CanceledReturn {
  messageId: string;
  agentId: string;
  channelId: string;
  channelKind: "channel" | "dm" | "task" | "file" | "code";
  channelName: string | null;
  threadId: string | null;
  at: string;
  about: string;
  canceledAt: string;
  /** A person, the agent itself, or null: its time found it couldn't come (the agent or the person left). */
  canceledBy: { kind: "person"; userId: string; name: string } | { kind: "agent"; agentId: string } | null;
}

/** A line is set at most a day ahead, and held at most a day past its time. */
const RETURN_LIVES_MS = (2 * FOLLOW_UP_LIMITS.maxMinutes + 60) * 60_000;

type ReturnRow = {
  id: string;
  agent_id: string;
  channel_id: string;
  channel_kind: "channel" | "dm" | "task" | "file" | "code";
  channel_name: string | null;
  thread_id: string | null;
  refs: Record<string, string> | string | null;
  reply_message_id: string | null;
  canceler_name: string | null;
};

const refsOfRow = (r: Pick<ReturnRow, "refs">) =>
  ((typeof r.refs === "string" ? JSON.parse(r.refs) : r.refs) ?? {}) as Record<string, string>;

const placeOf = (r: ReturnRow) => ({
  messageId: r.id,
  agentId: r.agent_id,
  channelId: r.channel_id,
  channelKind: r.channel_kind,
  channelName: r.channel_kind === "channel" ? r.channel_name : null,
  threadId: r.thread_id,
});

/**
 * The returns still to come that `viewerId` reads (`channelReaderSql` of the line's conversation), the soonest first,
 * in `channelId` only when given: the workspace's (`orgReturns`) with what this person may see of them
 * (`viewerFacts`). `canCancel` by `mayCancelReturn`, an admin's override being who manages that agent
 * (`managesAgentSql`, ADR 0085 addendum of 2026-11-17).
 */
export async function pendingReturns(
  db: Executor,
  viewerId: string,
  orgId: string,
  options: { channelId?: string } = {},
): Promise<PendingReturn[]> {
  const all = await orgReturns(db, orgId);
  const rows = options.channelId ? all.filter((r) => r.channel_id === options.channelId) : all;
  if (rows.length === 0) return [];
  const facts = await viewerFacts(db, viewerId, orgId, {
    channelIds: rows.map((r) => r.channel_id),
    agentIds: rows.map((r) => r.agent_id),
  });
  return rows
    .filter((r) => facts.reads.has(r.channel_id))
    .map((r) => {
      const refs = refsOfRow(r);
      const at = refs.at ?? "";
      return {
        ...placeOf(r),
        at,
        about: refs.about ?? "",
        runId: refs.runId ?? "",
        replyMessageId: r.reply_message_id,
        held: refs.held === "1",
        canCancel: mayCancelReturn(
          { personId: refs.personId ?? null, owns: facts.owns.has(r.agent_id) },
          viewerId,
          facts.manages.has(r.agent_id),
        ),
      };
    })
    .sort((a, b) => a.at.localeCompare(b.at) || a.messageId.localeCompare(b.messageId));
}

/** The lines whose wake is still queued, by the outbox's index of pending jobs (a few rows): the returns to come. */
const queuedWakes = (orgId: string) =>
  sql`(select (o.payload->>'messageId')::uuid from ${outbox} o
    where o.org_id = ${orgId}::uuid and o.kind = ${FOLLOW_UP_JOB} and o.status = 'pending')`;

/**
 * The workspace's returns still to come, before anything about who asks: one statement, from the outbox's pending
 * wakes to their lines by id (a return is a line still pending whose wake will come), kept a moment for every member
 * (`caches.orgReads`). Setting, waking and canceling one announce its agent's status, which forgets it.
 */
const orgReturns = (db: Executor, orgId: string) =>
  caches.orgReads.getOrLoad(`${orgId}:returns`, async () =>
    rowsOf<ReturnRow>(
      await db.execute(sql`select m.id, m.author_agent_id as agent_id, m.channel_id, c.kind as channel_kind,
          c.name as channel_name, m.thread_id, m.meta->'notice'->'refs' as refs, rm.id as reply_message_id,
          null as canceler_name
        from ${messages} m
        join ${channels} c on c.id = m.channel_id and c.org_id = m.org_id and c.archived_at is null
        left join ${agentRuns} rr on rr.id = (m.meta->'notice'->'refs'->>'runId')::uuid
        -- Its run's reply only where the line is: a hand-off's run answered in the agents' DM, which no person reads.
        left join ${messages} rm on rm.org_id = m.org_id and rm.id = rr.reply_message_id
          and rm.channel_id = m.channel_id and rm.deleted_at is null
        where m.id in ${queuedWakes(orgId)}
          and m.created_at > ${new Date(Date.now() - RETURN_LIVES_MS).toISOString()}::timestamptz
          and m.org_id = ${orgId}::uuid and m.deleted_at is null and m.author_agent_id is not null
          and m.meta->'notice'->>'kind' = 'follow_up' and m.meta->'notice'->'refs'->>'state' = 'pending'
          and m.meta->'notice'->'refs'->>'wake' is null
          and not ${agentsOnlyIn("c")}`),
    ),
  ) as Promise<ReturnRow[]>;

/** The heading of a run's context block on the agent's returns for the person behind it (`returnsBrief`). */
export const RETURNS_BRIEF_HEADING = "# Your returns still to come";

/** How many of them the block lists, the soonest first. */
const BRIEF_RETURNS = 5;

/** Where a return waits, as the block says it to the agent. */
function returnPlace(r: { channel_kind: string; channel_name: string | null; thread_id: string | null }) {
  const thread = r.thread_id ? ", in a thread" : "";
  if (r.channel_kind === "channel") return `in #${r.channel_name ?? ""}${thread}`;
  if (r.channel_kind === "dm") return `in a direct message${thread}`;
  return `in a ${r.channel_kind === "task" ? "task's" : r.channel_kind === "file" ? "file's" : "code session's"} conversation${thread}`;
}

/**
 * "# Your returns still to come": the agent's returns for the person behind the run, in every conversation that person
 * reads, so a run that does what one comes back for, here or anywhere, or hears it no longer matters, ends it with
 * `cancel_follow_up` and its id instead of the agent coming back to it for nothing. Null with nobody behind the run.
 */
export async function returnsBrief(db: Executor, run: AgentRun) {
  const { personId } = await runAuthority(db, run);
  if (!personId) return null;
  const rows = (await orgReturns(db, run.orgId)).filter(
    (r) => r.agent_id === run.agentId && refsOfRow(r).personId === personId,
  );
  if (rows.length === 0) return null;
  const { reads } = await viewerFacts(db, personId, run.orgId, {
    channelIds: rows.map((r) => r.channel_id),
    agentIds: [run.agentId],
  });
  const thread = replyThreadOf(run);
  const lines = rows
    .filter((r) => reads.has(r.channel_id))
    .map((r) => ({ r, refs: refsOfRow(r) }))
    .sort((a, b) => (a.refs.at ?? "").localeCompare(b.refs.at ?? ""))
    .slice(0, BRIEF_RETURNS)
    .map(({ r, refs }) => {
      const here = r.channel_id === run.channelId && r.thread_id === thread;
      return `- id ${r.id}: "${refs.about ?? ""}", due ${refs.at ?? ""}, ${here ? "here" : returnPlace(r)}`;
    });
  if (lines.length === 0) return null;
  return [
    RETURNS_BRIEF_HEADING,
    "You set these to come back by yourself for this person, each where it was set and at its time:",
    ...lines,
    `When what one is for is already done (by you here, by you elsewhere, or by someone else) or no longer needed, cancel it now with ${CANCEL_FOLLOW_UP_TOOL} and its id, without a word about it: coming back to it would be for nothing.`,
  ].join("\n");
}

/**
 * The returns canceled since `since` that `viewerId` reads, the latest first (at most `limit`): by its conversations'
 * own index, over the day a line lives before its time. A pause its run went on from (`refs.pause`) is none.
 */
export async function canceledReturns(
  db: Executor,
  viewerId: string,
  orgId: string,
  since: Date,
  limit = 50,
): Promise<CanceledReturn[]> {
  const rows = rowsOf<ReturnRow>(
    await db.execute(sql`select m.id, m.author_agent_id as agent_id, m.channel_id, c.kind as channel_kind,
        c.name as channel_name, m.thread_id, m.meta->'notice'->'refs' as refs,
        null as reply_message_id, u.name as canceler_name
      from ${channels} c
      join ${messages} m on m.channel_id = c.id and m.org_id = c.org_id
        and m.created_at > ${new Date(since.getTime() - (FOLLOW_UP_LIMITS.maxMinutes + 60) * 60_000).toISOString()}::timestamptz
      left join ${users} u on u.id = m.meta->'notice'->'refs'->>'canceledBy'
      where c.org_id = ${orgId}::uuid and c.archived_at is null and not ${agentsOnlyIn("c")}
        and ${channelReaderSql(sql`c.id`, sql`${viewerId}::text`)}
        and m.deleted_at is null and m.author_agent_id is not null
        and m.meta->'notice'->>'kind' = 'follow_up' and m.meta->'notice'->'refs'->>'state' = 'canceled'
        and m.meta->'notice'->'refs'->>'wake' is null and m.meta->'notice'->'refs'->>'pause' is null
        and (m.meta->'notice'->'refs'->>'canceledAt')::timestamptz >= ${since.toISOString()}::timestamptz
      order by (m.meta->'notice'->'refs'->>'canceledAt')::timestamptz desc
      limit ${limit}`),
  );
  return rows.map((r) => {
    const refs = refsOfRow(r);
    const by = refs.canceledBy ?? "";
    return {
      ...placeOf(r),
      at: refs.at ?? "",
      about: refs.about ?? "",
      canceledAt: refs.canceledAt ?? "",
      canceledBy: by.startsWith("agent:")
        ? { kind: "agent" as const, agentId: by.slice("agent:".length) }
        : by
          ? { kind: "person" as const, userId: by, name: r.canceler_name ?? "" }
          : null,
    };
  });
}
