import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, desc, type Executor, eq, gt, isNull, schema, sql } from "@agenteschat/db";
import { planOnlyOwnerNameSql } from "./ai-accounts/reply";
import { aiConnectIntent, type ConnectIntent } from "./ai-intent";
import { type AgentAi, type AiStatusDeps, agentAiState, NO_AI_REASONS, orgHasAi } from "./ai-status";
import { audienceError, canTalkTo, type Speaker, speakerFor } from "./audience";
import { recordAudit } from "./audit";
import { routineBriefOfRun } from "./background";
import { BRAIN_NAMES } from "./brains/types";
import { mayStopRun, runRequester } from "./cancel";
import { requireChannelAccess } from "./channels";
import { requesterOf, startOrJoinRun } from "./dispatch";
import { queuePlanWaiting } from "./email";
import { ConflictError, ForbiddenError, NotFoundError } from "./errors";
import { publishChannelEvent, publishMessageCreated, publishRouted } from "./events";
import type { Judge } from "./judge";
import { getMessage, insertMessage, type Message, messageView } from "./messages";
import { can, type Membership, requireActiveMembership } from "./organizations";
import { type RightHandStandIn, type StandInWhy, standInWhy } from "./right-hand";
import { type RouterDeps, routeMessage } from "./router";
import { inChannelRun } from "./run-scope";
import { bodyCode } from "./run-tools";
import { type AgentRun, NO_AI, replyThreadOf, runErrorDetail, workStep } from "./runs";
import { assertAgentsOn, assertCanWork, billingHold } from "./standing";
import { redactCredentials } from "./tool-detail";
import { continueUsagePause, usagePauseCardOf } from "./usage-pause";
import { withWikiLinks } from "./wiki-links";

const { agentRunSteps, agentRuns, agents, messages, routingDecisions } = schema;

/**
 * The card's English body (the apps show `chat.body.no_ai`, `no_ai_signed_out` for a sign-in that ended, or
 * `no_ai_not_signed_in` for the computer's own sign-in that isn't there).
 */
export const NO_AI_TEXT = "I can't answer yet: I have no AI connected.";
const NO_AI_SIGNED_OUT_TEXT = "I can't answer yet: my AI is signed out.";
const noAiNotSignedInText = (own: NonNullable<AgentAi["own"]>, computer?: string) =>
  `I can't answer yet: ${BRAIN_NAMES[own]} isn't signed in on ${computer ?? "my computer"}.`;
/**
 * Why it can't think, when that's more than no AI: its computer has no such CLI or no computer at all, and for the
 * team's right hand on a plan (`rightHandNoAiReason`), why that plan can't think for this message.
 */
const REASON_TEXT: Partial<Record<NoAiCardReason, string>> = {
  cli_missing: "I can't answer yet: my AI's program isn't installed on my computer.",
  no_computer: "I can't answer yet: my AI needs a computer and I have none.",
  computer_away: "I can't answer now: the computer my plan is signed in on is away.",
  computer_failed: "I can't answer now: the computer my plan is signed in on had a problem.",
  cli_failed: "I can't answer now: my plan's AI stopped with an error.",
  plan_limit: "I can't answer now: the plan I think with reached its limit.",
  model_limit: "I can't answer now: the model I think with reached its own limit on my plan.",
  model_region: "I can't answer: the model I think with needs the Global region on in OpenCode (Settings › Privacy).",
  model_off: "I can't answer: OpenCode refused the model I think with. Turn it on in OpenCode or change my model.",
  plan_inactive:
    "I can't answer: OpenCode Go isn't active on my key's OpenCode account. Check the Go subscription in OpenCode, or connect a key from the account that has it.",
  commands_off: "I can't answer now: commands are turned off on my plan's computer.",
  plan_not_shared:
    "I can't answer you on the workspace's plan: it serves only its owner. Connect your own plan and I will.",
  plans_not_yours:
    "I can't answer you: the plans connected here serve only the people who connected them. Connect your own and I will.",
  plan_unattended:
    "I didn't answer: the request didn't come from a person, and the workspace's plan serves only its owner.",
  runner_outdated: "I can't answer now: the program on my plan's computer needs an update.",
  plan_tools: "I stopped: my plan's AI tried to use a tool outside agentes.chat.",
  account_on_hold: "I can't answer yet: Claude put the account I think with on hold.",
  plan_hold: "I kept your message. I'll answer here once the workspace has an agentes.chat plan and an AI connected.",
};
/** `plan_not_shared` naming whom the plan answers (`NoAiCard.owner`). */
const planNotSharedText = (owner: string) =>
  `I think with ${owner}'s plan, which answers only ${owner}. ${owner} or an admin can turn on "Answers other people" on my page, or connect your own plan and I'll answer.`;
/** `cli_failed` with what the plan's CLI said (`NoAiCard.why`). */
const cliFailedText = (why: string) => `I can't answer now: my plan's AI stopped with an error (${why}).`;
/** `plan_tools` with the tool the plan's AI reached for (`NoAiCard.why`). */
const planToolsText = (why: string) => `I stopped: my plan's AI tried to use a tool outside agentes.chat (${why}).`;

/**
 * `plan_hold`: no word on its AI: a billing hold stopped the run, and the card keeps the message for after the plan.
 * `plan_unattended`: the right hand's run nobody is behind, on a plan that answers only its owner: no one's own plan
 * would answer it, so the card never says to connect one.
 */
export const NO_AI_CARD_REASONS = [...NO_AI_REASONS, "plan_hold", "plan_unattended"] as const;
export type NoAiCardReason = (typeof NO_AI_CARD_REASONS)[number];

/** A conversation gets the card again only after this long (per agent; once while the organization has no AI). */
export const NO_AI_CARD_EVERY_MS = 6 * 3600_000;

/** `meta.noAi` of a card: whose it is, who asked, why, and the Connect step the message asked for. */
export interface NoAiCard extends ConnectIntent {
  agentId: string;
  forUserId: string | null;
  reason: NoAiCardReason;
  /** With `not_signed_in`: the computer's own sign-in of this CLI isn't there, not an account's (`AgentAi.own`). */
  own?: AgentAi["own"];
  /** With `own`: the name of the computer it isn't signed in on. */
  computer?: string;
  /** With `model_limit`, `model_region` and `model_off`: the model's name the line says ("Kimi K2"). */
  model?: string;
  /**
   * The cause the line names. With `cli_failed`: what the plan's CLI said (`cliWords`). With `plan_tools`: the tool it
   * reached for (`stoppedForTools`).
   */
  why?: string;
  /**
   * With `plans_not_yours`: whose the workspace's plans are, and what they are ("Claude"). With `plan_not_shared`:
   * whom the plan answers alone (`planOnlyOwnerNameSql`); absent where that names no one.
   */
  owner?: string;
  plan?: string;
  /** The run that couldn't think (deleted when "Responder agora" starts it again). */
  runId: string;
  /** A routine's run, said where the routine reports: "Responder agora" runs the routine again. */
  routineId?: string;
}

export const noAiCardOf = (m: Pick<Message, "authorType" | "meta">): NoAiCard | null => {
  const card = m.meta.noAi as Partial<NoAiCard> | undefined;
  return m.authorType === "agent" && card && typeof card.agentId === "string" ? (card as NoAiCard) : null;
};

async function agentOwnerName(db: Executor, run: Pick<AgentRun, "orgId" | "agentId">) {
  const [row] = await db
    .select({ name: planOnlyOwnerNameSql("agents") })
    .from(agents)
    .where(and(eq(agents.orgId, run.orgId), eq(agents.id, run.agentId)));
  return row?.name ?? undefined;
}

async function agentComputerName(db: Executor, run: Pick<AgentRun, "orgId" | "agentId">) {
  const { agents, machines } = schema;
  const [row] = await db
    .select({ name: machines.name })
    .from(agents)
    .innerJoin(machines, and(eq(machines.orgId, agents.orgId), eq(machines.id, agents.machineId)))
    .where(and(eq(agents.orgId, run.orgId), eq(agents.id, run.agentId)));
  return row?.name;
}

/** Agents with a card (`code`: of that kind) in this conversation within `NO_AI_CARD_EVERY_MS`. */
async function cardsPosted(
  db: Executor,
  run: Pick<AgentRun, "orgId" | "channelId">,
  threadId: string | null,
  code: string = NO_AI,
) {
  const rows = await db
    .select({ agentId: messages.authorAgentId })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, run.orgId),
        eq(messages.channelId, run.channelId),
        threadId ? eq(messages.threadId, threadId) : isNull(messages.threadId),
        gt(messages.createdAt, new Date(Date.now() - NO_AI_CARD_EVERY_MS)),
        isNull(messages.deletedAt),
        sql`${messages.meta}->>'bodyCode' = ${code}`,
      ),
    );
  return rows.map((r) => r.agentId);
}

/**
 * The agent says it can't answer for want of an AI, where the run replies, with Connect (`meta.noAi`): a routine's
 * run (but a widget's, which its widget says) where the routine reports. Once per agent and conversation every 6
 * hours, and once per conversation while the whole organization has no AI; every time for a message from the outside
 * chat kept on a billing hold and for a routine's run a person started by hand (they wait for its answer). A person's
 * message is read by Jev for the Connect step it asks for, outside the transaction (a slow call must not hold its
 * lock). Null when it wasn't repeated.
 */
export async function postNoAiCard(
  deps: AiStatusDeps & { db: Database; pubsub: PubSub; judge?: Judge | null },
  given: AgentRun,
  reason: NoAiCardReason,
  own?: AgentAi["own"],
  model?: string,
  why?: string,
  notYours?: Pick<AgentAi, "owner" | "plan">,
): Promise<Message | null> {
  const { db } = deps;
  const brief = given.background ? await routineBriefOfRun(db, given) : null;
  if (given.background && (!brief || brief.widget)) return null;
  // A routine works in its room, which no person reads: the card goes where it reports.
  const run: AgentRun = brief
    ? {
        ...given,
        channelId: brief.deliverTo.channelId,
        threadRootId: brief.deliverTo.threadId ?? given.triggerMessageId,
        replyInThread: false,
      }
    : given;
  const threadId = replyThreadOf(run);
  // A message from the outside chat gets its card every time when its way out is a plan or an AI to connect: there
  // the card is the only way to them, and its view link is short-lived (`planViewLinks`, `connectAiViewLinks`), so a
  // missed one is never 6 hours of silence.
  const { surfaceNoAiReason, surfaceOfRun } = await import("./surfaces/deliveries");
  const everyTime = brief
    ? brief.trigger === "manual"
    : (reason === "plan_hold" || surfaceNoAiReason({ reason, own }) !== null) &&
      (await surfaceOfRun(db, run.orgId, run.id)) !== null;
  const posted = everyTime ? [] : await cardsPosted(db, run, threadId);
  if (posted.includes(run.agentId)) return null;
  const orgHasNoAi = !everyTime && !(await orgHasAi(deps, run.orgId));
  const repeated = (agentIds: (string | null)[]) =>
    !everyTime && (agentIds.includes(run.agentId) || (agentIds.length > 0 && orgHasNoAi));
  if (repeated(posted)) return null;
  const trigger = await getMessage(db, run.orgId, run.triggerMessageId);
  const forUserId = trigger ? await requesterOf(db, trigger) : null;
  // On a billing hold nothing reads the message: no model call before a plan.
  const intent: ConnectIntent =
    trigger?.authorType === "person" && reason !== "plan_hold" && !brief
      ? await aiConnectIntent(deps.judge, { orgId: run.orgId, agentId: run.agentId, runId: run.id, text: trigger.body })
      : { intent: "task" };
  const card = await db.transaction(async (tx) => {
    // The agents of one message fail together: they take turns here, so the organization gets one card.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`no-ai-card:${run.channelId}:${threadId ?? ""}`}))`);
    if (!everyTime && repeated(await cardsPosted(tx, run, threadId))) return null;
    const computer = own ? await agentComputerName(tx, run) : undefined;
    const planOwner = reason === "plan_not_shared" ? await agentOwnerName(tx, run) : undefined;
    const noAi: NoAiCard = {
      agentId: run.agentId,
      forUserId,
      reason,
      ...(own ? { own } : {}),
      ...(computer ? { computer } : {}),
      ...(model ? { model } : {}),
      ...(why && (reason === "cli_failed" || reason === "plan_tools") ? { why } : {}),
      ...(reason === "plans_not_yours" && notYours?.owner ? { owner: notYours.owner, plan: notYours.plan } : {}),
      ...(planOwner ? { owner: planOwner } : {}),
      ...intent,
      runId: run.id,
      ...(brief ? { routineId: brief.routineId } : {}),
    };
    return insertMessage(tx, {
      orgId: run.orgId,
      channelId: run.channelId,
      threadId,
      author: { type: "agent", agentId: run.agentId, runId: run.id, hop: run.hop },
      body: own
        ? noAiNotSignedInText(own, computer)
        : noAi.why
          ? (reason === "plan_tools" ? planToolsText : cliFailedText)(noAi.why)
          : planOwner
            ? planNotSharedText(planOwner)
            : (REASON_TEXT[reason] ?? (reason === "not_signed_in" ? NO_AI_SIGNED_OUT_TEXT : NO_AI_TEXT)),
      meta: { ...bodyCode(NO_AI), noAi },
    });
  });
  if (!card) return null;
  if (reason === "plan_hold" && (await billingHold(db, run.orgId)) === "payment") await queuePlanWaiting(db, run.orgId);
  const [view] = await withWikiLinks(db, run.orgId, [messageView(card)]);
  if (view) await publishMessageCreated(deps.pubsub, view);
  return card;
}

/** `bodyCode` of the right hand's line that another AI answered for its plan (`postStandInLine`). */
export const STAND_IN_LINE = "right_hand_stand_in";

const STAND_IN_WHY: Record<StandInWhy, (plan: string) => string> = {
  needsComputer: (plan) => `The ${plan} account needs a computer`,
  away: (plan) => `The computer the ${plan} account is on is away`,
  notShared: (plan) => `The ${plan} account serves only whoever connected it`,
  limit: (plan) => `The ${plan} account reached its limit`,
  cant: (plan) => `The ${plan} account can't think right now`,
};

const standInText = (s: Pick<RightHandStandIn, "via" | "plan" | "viaKind">, why: StandInWhy) =>
  `${STAND_IN_WHY[why](s.plan)}, so I answered with ${
    s.viaKind === "key" ? "the workspace's API key (billed by use)" : `the ${s.via} account`
  }.`;

/**
 * The right hand answered with another AI than its plan (`rightHandStandIn`): one quiet line under its reply says with
 * what and why, with "See accounts" in the apps. Once per conversation every `NO_AI_CARD_EVERY_MS`. It rides on
 * `meta.noAi` (with `standIn`) so the apps draw it where a no-AI card goes; it is never one (`bodyCode` is its own).
 * Another plan of the same maker answering is the usual failover, at no extra cost: no line.
 */
export async function postStandInLine(
  deps: { db: Database; pubsub: PubSub },
  run: AgentRun,
  standIn: Pick<RightHandStandIn, "via" | "plan" | "code" | "viaKind" | "sameMaker">,
): Promise<Message | null> {
  if (standIn.viaKind === "plan" && standIn.sameMaker) return null;
  const { db } = deps;
  const threadId = replyThreadOf(run);
  const why = standInWhy(standIn.code);
  const line = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`stand-in:${run.channelId}:${threadId ?? ""}`}))`);
    // A run that ended without a reply (it only acted, or chose to stay quiet) has nothing for the line to sit under.
    const [reply] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, run.orgId),
          eq(messages.channelId, run.channelId),
          eq(messages.authorAgentId, run.agentId),
          eq(messages.agentRunId, run.id),
          isNull(messages.deletedAt),
        ),
      )
      .limit(1);
    if (!reply) return null;
    if ((await cardsPosted(tx, run, threadId, STAND_IN_LINE)).includes(run.agentId)) return null;
    const trigger = await getMessage(tx, run.orgId, run.triggerMessageId);
    return insertMessage(tx, {
      orgId: run.orgId,
      channelId: run.channelId,
      threadId,
      author: { type: "agent", agentId: run.agentId, runId: run.id, hop: run.hop },
      body: standInText(standIn, why),
      meta: {
        ...bodyCode(STAND_IN_LINE, { via: standIn.via, plan: standIn.plan, why, viaKind: standIn.viaKind }),
        noAi: {
          agentId: run.agentId,
          forUserId: trigger ? await requesterOf(tx, trigger) : null,
          reason: standIn.code,
          intent: "task",
          standIn: { via: standIn.via, plan: standIn.plan, why, viaKind: standIn.viaKind },
          runId: run.id,
        },
      },
    });
  });
  if (!line) return null;
  const [view] = await withWikiLinks(db, run.orgId, [messageView(line)]);
  if (view) await publishMessageCreated(deps.pubsub, view);
  return line;
}

export interface AnswerNowDeps extends AiStatusDeps {
  db: Database;
  pubsub?: PubSub;
  /** The router of `message.posted`; null when routing is off. */
  router?: RouterDeps | null;
}

type Answering = { agentId: string; runId: string }[];

/** Runs with what starting one again reads of it: its agent and who asked. */
export const answerable = (db: Database) =>
  db
    .select({ run: agentRuns, agent: agents, requester: runRequester })
    .from(agentRuns)
    .innerJoin(agents, eq(agents.id, agentRuns.agentId))
    .leftJoin(messages, and(eq(messages.id, agentRuns.triggerMessageId), eq(messages.orgId, agentRuns.orgId)));

/**
 * The runs a "Responder agora" is about: for a card, its agent's newest run in that conversation; for a
 * person's message, the runs it started. A kept message's card: every run that message started.
 */
async function answeringRuns(db: Database, message: Message, card: NoAiCard | null) {
  const started = (triggerId: string) =>
    answerable(db).where(and(eq(agentRuns.orgId, message.orgId), eq(agentRuns.triggerMessageId, triggerId)));
  if (!card) return started(message.id);
  const newest = await answerable(db)
    .where(
      and(
        eq(agentRuns.orgId, message.orgId),
        eq(agentRuns.agentId, card.agentId),
        eq(agentRuns.channelId, message.channelId),
        eq(agentRuns.background, false),
        // Where the card is: its thread, or the main timeline (a run asked there has its trigger as its root).
        message.threadId ? eq(agentRuns.threadRootId, message.threadId) : inChannelRun(sql`${agentRuns}`),
      ),
    )
    .orderBy(desc(agentRuns.createdAt))
    .limit(1);
  // A kept message's agents share one card (`postNoAiCard`): every one of them was asked, and answers after the plan.
  return card.reason === "plan_hold" && newest[0] ? started(newest[0].run.triggerMessageId) : newest;
}

type AnsweringRun = Awaited<ReturnType<typeof answerable>>[number];

const forbidden = () =>
  new ForbiddenError("Only who asked, the agent's owner or an admin can do this", "run.answer_forbidden");
const stillMissing = () => new ConflictError("There is still no AI connected", "ai.still_missing");
const notRestartable = () =>
  new ConflictError("This reply had already started, so it can't start over: ask again", "run.not_restartable");

/**
 * `redo`: the turn was thrown away whole (`plan_tools`), so a call that only looked doesn't count. A run that goes on
 * from another's conversation had worked before its first step: the steps are on the run it goes on from.
 */
export async function didWork(db: Executor, runId: string, redo = false) {
  const [step] = await db
    .select({ id: agentRunSteps.id })
    .from(agentRunSteps)
    .where(and(eq(agentRunSteps.runId, runId), workStep(!redo)))
    .limit(1);
  if (step) return true;
  // A computer brain's own commands leave no step, only their count.
  const [run] = await db
    .select({
      goesOn: sql<boolean>`${agentRuns.transcript}->'goesOn' is not null`,
      calls: sql<number>`coalesce((${agentRuns.transcript}->>'executedCalls')::int, 0)`,
    })
    .from(agentRuns)
    .where(eq(agentRuns.id, runId));
  return Boolean(run?.goesOn) || (!redo && (run?.calls ?? 0) > 0);
}

/**
 * The message's receipt follows the new run at once, on every device: until a worker claims it, nothing else names the
 * message, and the line under it would still say the old run failed.
 */
export async function announceRestart(pubsub: PubSub | undefined, run: AgentRun) {
  const { channelId } = run;
  const who = { agentId: run.agentId, runId: run.id };
  await publishChannelEvent(pubsub, { type: "agent.thinking", channelId, threadId: replyThreadOf(run), ...who });
  await publishChannelEvent(pubsub, { type: "message.claimed", channelId, messageId: run.triggerMessageId, ...who });
}

interface RestartOptions {
  /** `didWork`'s: the turn was thrown away whole. */
  redo?: boolean;
  /**
   * The caller goes on from a run that worked instead of refusing it, so one that thought in a CLI's session counts as
   * one: what the CLI did by itself there (its shell, its edits) leaves no step.
   */
  goesOn?: boolean;
}

/**
 * Starts a failed run again on the person's own message, in one transaction: the old run is deleted (it did nothing;
 * its steps go with it, its usage records stay, and its error code and masked text stay in the audit's details), so
 * `(trigger_message_id, agent_id)` stays unique and the requester, authority, hop and budget checks are the normal
 * ones. When another call got there first, the run it started (null if none); `worked` when the run had done
 * something, and stays.
 */
async function restartFailedRun(
  deps: AnswerNowDeps,
  userId: string,
  failed: AgentRun,
  { redo = false, goesOn = false }: RestartOptions = {},
) {
  const trigger = await getMessage(deps.db, failed.orgId, failed.triggerMessageId);
  if (!trigger || trigger.deletedAt) return null;
  // A failed run gets no more steps, so this still holds in the transaction below.
  if (goesOn && failed.brainSessionId && failed.transcript) return "worked" as const;
  if (await didWork(deps.db, failed.id, redo)) return "worked" as const;
  const started = await deps.db.transaction(async (tx) => {
    const [gone] = await tx
      .delete(agentRuns)
      .where(and(eq(agentRuns.id, failed.id), eq(agentRuns.status, "failed")))
      .returning({ id: agentRuns.id });
    if (!gone) return null;
    // A person's click: an agent's message it answers starts a stretch of its own (ADR 0089). It answers where the
    // failed run did (ADR 0214).
    const next = await startOrJoinRun(tx, trigger, failed.agentId, failed.trigger, {
      after: failed,
      ...(trigger.hop >= 1 ? { granted: Bun.randomUUIDv7() } : {}),
    });
    if (!next) return null;
    const runId = "created" in next ? next.created.id : next.joined;
    await recordAudit(tx, {
      orgId: failed.orgId,
      actor: { type: "person", id: userId },
      action: failed.error === NO_AI ? "run.answered_after_connect" : "run.retried",
      target: { type: "agent_run", id: runId },
      details: {
        oldRunId: failed.id,
        agentId: failed.agentId,
        messageId: trigger.id,
        ...(failed.error
          ? {
              errorCode: runErrorDetail(failed.error)?.errorCode ?? null,
              error: redactCredentials(failed.error).slice(0, 1000),
            }
          : {}),
      },
    });
    return { runId, created: "created" in next ? next.created : null };
  });
  if (!started) return current(deps.db, failed);
  await tellRestarted(deps, failed, started);
  return { agentId: failed.agentId, runId: started.runId };
}

/** `announceRestart`, or that the message went into the agent's task already at work: said as one sent into it is. */
export async function tellRestarted(
  deps: { db: Database; pubsub?: PubSub },
  old: Pick<AgentRun, "orgId" | "agentId" | "triggerMessageId">,
  started: { runId: string; created: AgentRun | null },
) {
  if (started.created) await announceRestart(deps.pubsub, started.created);
  else {
    // Into the agent's task already at work: said as a message sent into it is.
    const [task] = await deps.db
      .select({
        channelId: agentRuns.channelId,
        threadRootId: agentRuns.threadRootId,
        triggerMessageId: agentRuns.triggerMessageId,
        replyInThread: agentRuns.replyInThread,
      })
      .from(agentRuns)
      .where(and(eq(agentRuns.orgId, old.orgId), eq(agentRuns.id, started.runId)));
    if (task)
      await publishChannelEvent(deps.pubsub, {
        type: "agent.run.steered",
        channelId: task.channelId,
        threadId: replyThreadOf(task),
        messageId: old.triggerMessageId,
        agentId: old.agentId,
        runId: started.runId,
      });
  }
}

/** What answers `(trigger, agent)` now that another call restarted the failed run: a second click returns it. */
async function current(db: Executor, failed: AgentRun) {
  const [run] = await db
    .select({ id: agentRuns.id, status: agentRuns.status })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, failed.orgId),
        eq(agentRuns.triggerMessageId, failed.triggerMessageId),
        eq(agentRuns.agentId, failed.agentId),
      ),
    )
    .limit(1);
  return run && run.status !== "failed" ? { agentId: failed.agentId, runId: run.id } : null;
}

/**
 * Routes a message again whose decision was `no_ai`: the decision is deleted and `routeMessage` called
 * directly (enqueueing `message.posted` again would do nothing: its dedupe key is still in the outbox).
 * Null when there is no such decision (any more).
 */
async function rerouteNoAiMessage(deps: AnswerNowDeps, userId: string, membership: Membership, message: Message) {
  if (!deps.router) return null;
  const noAiDecision = and(
    eq(routingDecisions.orgId, message.orgId),
    eq(routingDecisions.messageId, message.id),
    eq(routingDecisions.error, NO_AI),
  );
  const [decision] = await deps.db.select({ id: routingDecisions.id }).from(routingDecisions).where(noAiDecision);
  if (!decision) return null;
  if (message.authorUserId !== userId && !can(membership, "manage_agents")) throw forbidden();
  if (!(await orgHasAi(deps, message.orgId))) throw stillMissing();
  const deleted = await deps.db.delete(routingDecisions).where(noAiDecision).returning({ id: routingDecisions.id });
  if (deleted.length === 0) return null;
  // Asked for this very message: decided alone, at once.
  const res = await routeMessage({ ...deps.router, quietMs: 0 }, { orgId: message.orgId, messageId: message.id });
  await publishRouted(deps.pubsub, message, {
    strategy: res.seenBy ? "router" : "none",
    seenBy: res.seenBy ?? [],
    runs: res.runs,
    ...(res.reason ? { reason: res.reason } : {}),
    ...(res.decidedBy ? { decidedBy: res.decidedBy } : {}),
  });
  return res.runs.map((r) => ({ agentId: r.agentId, runId: r.id }));
}

/** "Responder agora" on a routine's card: once its agent can think, the routine runs again now ("Executar agora"). */
async function runRoutineAgain(deps: AnswerNowDeps, userId: string, orgId: string, card: NoAiCard) {
  const [agent] = await deps.db
    .select()
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, card.agentId)));
  if (!agent || (await agentAiState(deps, agent, undefined, undefined, true)).state === "no_ai") throw stillMissing();
  const { runRoutineNow } = await import("./routines");
  if (deps.pubsub && card.routineId)
    await runRoutineNow({ db: deps.db, pubsub: deps.pubsub }, userId, orgId, card.routineId);
  return { runs: [] };
}

/**
 * Starts these failed runs again, each on the message that asked it (`restartFailedRun`): only those `userId` answers for
 * (`mayStopRun`), whose agent can think now and still answers who asked; with none left, why is thrown. `worked`: the
 * ones that had done something, untouched.
 */
export async function restartRuns(
  deps: AnswerNowDeps,
  userId: string,
  orgId: string,
  membership: Membership,
  failed: AnsweringRun[],
  options: RestartOptions = {},
): Promise<{ runs: Answering; worked: AgentRun[] }> {
  const allowed: AnsweringRun[] = [];
  // Each with its agent's row (`r.agent`): who manages it is read from there, not once more a run.
  for (const r of failed) {
    const owner = { ownerUserId: r.agent.ownerUserId, ownerRoleId: r.agent.ownerRoleId };
    if (await mayStopRun(deps.db, userId, membership, { ...r, ...owner })) allowed.push(r);
  }
  if (allowed.length === 0) throw forbidden();
  const ready: AnsweringRun[] = [];
  for (const r of allowed) if ((await agentAiState(deps, r.agent, r.run)).state !== "no_ai") ready.push(r);
  if (ready.length === 0) throw stillMissing();
  // Who the agent answers may have narrowed since (an agent moved onto a plan answers only its owner until they
  // turn on Atende outras pessoas, ADR 0059 §5):
  // a run starts again only for someone it still answers.
  // …and whose roles still let them talk to agents (`talk_to_agents`, ADR 0085).
  const talks = new Map<string | null, Speaker>();
  for (const r of ready)
    if (!talks.has(r.requester)) talks.set(r.requester, await speakerFor(deps.db, orgId, r.requester));
  const heard = ready.filter((r) =>
    canTalkTo(r.agent, r.requester, talks.get(r.requester) ?? { talks: false, roleIds: [] }),
  );
  const [first] = ready;
  // The refusal speaks to whoever pressed it: their own check only when they asked, else whom the agent answers.
  if (heard.length === 0 && first)
    throw await audienceError(deps.db, first.agent, first.requester === userId ? userId : null);
  const runs: Answering = [];
  const worked: AgentRun[] = [];
  for (const r of heard) {
    const started = await restartFailedRun(deps, userId, r.run, options);
    if (started === "worked") worked.push(r.run);
    else if (started) runs.push(started);
  }
  return { runs, worked };
}

/**
 * "Responder agora" (`POST …/messages/{id}/answer-now`, ADR 0061), once an AI is connected. The id is a
 * no-AI card (its agent's newest run in that conversation) or the person's message (the runs it started,
 * else its `no_ai` routing decision). A failed `no_ai` run that did nothing starts again on the person's
 * own message (one that did something: 409 `run.not_restartable`); a `no_ai` decision is routed again. On the
 * person's own message any failed run that did nothing starts again the same way ("Tentar de novo": no second
 * copy of the message); a failed one it can't restart (long work, background) isn't returned. The
 * same people as "Continuar" (`mayStopRun`). 409 `ai.still_missing` while there's still none;
 * 403 `audience.*` when the agent no longer answers who asked; pressed again, it returns what answers the
 * message.
 */
export async function answerNow(
  deps: AnswerNowDeps,
  userId: string,
  orgId: string,
  messageId: string,
): Promise<{ runs: Answering }> {
  const message = await getMessage(deps.db, orgId, messageId);
  if (!message || message.deletedAt) throw new NotFoundError("Message not found");
  const usage = message.authorType === "agent" ? usagePauseCardOf(message.meta) : null;
  // A long-work pause card may sit in an agents' DM (the paused run answers another agent), which no person is a
  // member of: people open it from where they asked. Who may press it is the run's rule alone (`mayContinueRun`), as
  // for its "Don't run it" (`cancelRun`) and the task manager's line (`continuePausedRuns`).
  const membership = usage
    ? await requireActiveMembership(deps.db, userId, orgId)
    : (await requireChannelAccess(deps.db, userId, orgId, message.channelId)).membership;
  // Refused here, first: a key saved earlier reads as ready, and the restarted run would only be refused again.
  await assertCanWork(deps.db, orgId);
  await assertAgentsOn(deps.db, orgId);
  if (usage) return continueUsagePause(deps, userId, membership, message, usage);
  const card = noAiCardOf(message);
  if (card?.routineId) return runRoutineAgain(deps, userId, orgId, card);
  const found = await answeringRuns(deps.db, message, card);
  // "Tentar de novo" on a person's own message restarts any failed run of theirs; elsewhere only `no_ai` ones.
  const retried = !card && message.authorType === "person";
  const failed = found.filter(
    (r) => r.run.status === "failed" && !r.run.background && (r.run.error === NO_AI || (retried && !r.run.workId)),
  );
  if (failed.length > 0) {
    const { runs, worked } = await restartRuns(deps, userId, orgId, membership, failed, {
      redo: card?.reason === "plan_tools",
    });
    if (runs.length === 0 && worked.length > 0) throw notRestartable();
    return { runs };
  }
  if (!card && message.authorType === "person") {
    const rerouted = await rerouteNoAiMessage(deps, userId, membership, message);
    if (rerouted) return { runs: rerouted };
  }
  // A failed run left here (long work, a background run) doesn't answer: an empty list sends the words again.
  return {
    runs: found.filter((r) => r.run.status !== "failed").map((r) => ({ agentId: r.run.agentId, runId: r.run.id })),
  };
}
