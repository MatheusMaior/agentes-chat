import { randomUUID } from "node:crypto";
import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, inArray, isNull, lt, ne, or, schema, sql } from "@agenteschat/db";
import { mailNote, mailOf, mailText } from "./agent-mail/prompt";
import type { SteerMessage, SteerReply } from "./brains/types";
import { changesText, type MessageChange, type ToldRun, toldStep, untoldChanges } from "./changed-messages";
import { confidentialThread, isConfidential, stubOf, thinksAsThread, unsealed } from "./confidential";
import { appWho, attachedLine, taskNotice, viaLine } from "./context";
import { publishChannelEvent } from "./events";
import { forwardedNote } from "./forwarded";
import { ACTIVE_RUN_STATUSES, BOUNDARY_IN_FLIGHT, releaseInbox, returnInFlight, stoppedToSend } from "./run-inbox";
import { type RunRow, runColumns } from "./run-state";
import { type AgentRun, addRunStep } from "./runs";
import { sayNowApplies } from "./say-now";
import { outsideContextNote } from "./surfaces/outside-posts";
import { newMessageBlock } from "./untrusted";

const { agentRuns, agentRunSteps, messages, users, agents } = schema;

/**
 * Live steering: a person's message reaches a computer brain's turn in
 * progress (Claude Code reads it at its next tool boundary, Codex on its
 * app-server at its next model request) instead of waiting for the whole CLI
 * turn to end.
 *
 * - `deliverLive` (any instance) asks the instance executing the run, over
 *   pub/sub (`steerTopic`), and waits a moment for its answer.
 * - That instance's executor listens for the whole run (`listenLiveSteering`).
 *   While a computer turn that can take messages is in flight (the brain
 *   handed `BrainIO.steerable`), it takes the run's inbox, renders the
 *   messages exactly as the loop does between turns, and hands them to the
 *   turn, each with its own `uuid` (`agent.run.delivered`, "Ada recebeu").
 * - The turn says which it read (`steer_read`): those join the transcript
 *   (`agent.run.read`, a context step). At the turn's end the ones it never
 *   confirmed go back to the inbox, so the loop reads them with the next turn:
 *   never lost, never read twice.
 * - No such turn (the model brain, a turn between steps, an older runner or
 *   CLI, Codex run as `codex exec`, Antigravity, Grok, Cursor, Devin): the
 *   messages stay in the inbox and `deliverLive` is false. A computer turn
 *   still reads them with its next call of one of our tools
 *   (`readAtToolBoundary`).
 * - A turn that becomes steerable takes what waited in the inbox at once, and
 *   one whose CLI is still starting (`no_turn`: Claude Code before its init,
 *   Codex before its thread) is asked again every `LIVE_STEER_RETRY_MS`, so a
 *   message sent in a turn's first seconds doesn't wait for the whole turn.
 */

/** Cross-instance: the instance executing the run hands it a message now (if its turn can take one). */
export const steerTopic = (runId: string) => `run-steer:${runId}`;
const steerReplyTopic = (requestId: string) => `run-steer-reply:${requestId}`;

/** How long `deliverLive` waits for the executing instance (no answer: nobody can take it now). */
export const LIVE_STEER_WAIT_MS = 3000;

/** A turn whose CLI is still starting is asked again this often, at most `LIVE_STEER_RETRIES` times. */
export const LIVE_STEER_RETRY_MS = 1000;
const LIVE_STEER_RETRIES = 30;

/**
 * Live delivery to a computer brain mid-turn (Claude Code reads a message at
 * its next tool boundary). Returns true when the message was handed to the
 * turn in progress (its read is confirmed later, `agent.run.read`); false
 * leaves it for the run's next step, as before.
 */
export async function deliverLive(
  deps: { db: Database; pubsub: PubSub; waitMs?: number },
  run: Pick<RunRow, "id" | "status">,
  input: { messageId: string; urgent: boolean },
): Promise<boolean> {
  if (run.status !== "running") return false;
  const requestId = randomUUID();
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const end = (delivered: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      off();
      resolve(delivered);
    };
    const off = deps.pubsub.subscribe(steerReplyTopic(requestId), (e) => end(e.delivered === true));
    const timer = setTimeout(() => end(false), deps.waitMs ?? LIVE_STEER_WAIT_MS);
    deps.pubsub
      .publish(steerTopic(run.id), {
        type: "run.steer",
        runId: run.id,
        requestId,
        messageId: input.messageId,
        ...(input.urgent ? { urgent: true } : {}),
      })
      .catch(() => end(false));
  });
}

/**
 * The executing side before its listener (`listenLiveSteering`) exists: from the claim on, this instance answers
 * "no turn" at once, so a person's send never waits `LIVE_STEER_WAIT_MS` while the run is still starting. Only an
 * instance that owns the run may answer: another one running it would race this false against its true.
 */
export function answerNoTurn(pubsub: PubSub, runId: string): () => void {
  return pubsub.subscribe(steerTopic(runId), (e) => {
    if (e.type !== "run.steer" || typeof e.requestId !== "string") return;
    pubsub.publish(steerReplyTopic(e.requestId), { type: "run.steer.reply", delivered: false }).catch(() => {});
  });
}

/** A message taken from the inbox, as the run reads it. */
export interface SteeredText {
  id: string;
  text: string;
  /** `text` without the outside posts beside it (`meta.outsideContext`): what quotes or judges the request reads. */
  said: string;
}

/**
 * What a background work reads under a message passed on to it with `steer_work` (`meta.steeredWorkIds`): only its
 * asker's reach it (`steerWork`, `workTakesPersonMessage`).
 */
export const PASSED_ON_NOTE =
  "This is now part of your work: do what it asks before you finish, and say in your report what you did with it, or why not.";

/**
 * After a message the triage was sure corrects or adds to the task, where people read the conversation as it goes
 * (`steerTriage.line`, `steering.ts`): the agent may tell them how it takes it (ADR 0207 addendum of 2026-11-24).
 */
export const SAY_HOW_YOU_TAKE_IT = "Before you go on, tell them in one short line with say_now how you take this.";

/** The messages of `runId`'s inbox the agent may answer with a line of its own as it takes them in. */
async function linesAllowed(db: Executor, runId: string, ids: string[]): Promise<Set<string>> {
  const rows = await db
    .select({ messageId: sql<string | null>`${agentRunSteps.data}->'steerTriage'->>'messageId'` })
    .from(agentRunSteps)
    .where(
      and(
        eq(agentRunSteps.runId, runId),
        eq(agentRunSteps.kind, "context"),
        sql`${agentRunSteps.data}->'steerTriage'->'line' = 'true'::jsonb`,
      ),
    );
  return new Set(rows.map((r) => r.messageId).filter((id): id is string => id !== null && ids.includes(id)));
}

/** How a message sent while the run worked starts, as the agent reads it (`renderSteered`). */
export const NEW_MESSAGE_LEAD = "[New message from ";

/**
 * Messages people (or events) sent while the run worked, oldest first, as the
 * agent reads them: "[New message from Ada, while you were working]: …", or
 * the notice a task or event carries. Deleted ones are left out. `beforeStart`:
 * read before its first model call (the rest of a burst, ADR 0112), they
 * are plain conversation lines, "[Ada]: …", part of the same request. `workId`:
 * the reading run's own background work, which reads what was passed on to it
 * as part of its job. `runId`: the reading run, whose triage may let it say how it takes a message
 * (`SAY_HOW_YOU_TAKE_IT`).
 */
export async function renderSteered(
  db: Executor,
  orgId: string,
  ids: string[],
  options: {
    beforeStart?: boolean;
    workId?: string | null;
    /** The reading run thinks through the Model Gateway: its thread, and what it thinks with (`thinksAsThread`). */
    unseal?: { threadRootId: string; thinksWith: string | undefined };
    runId?: string;
    /**
     * The outside posts beside a message whole. Unset, a long one reads as its start, with the id `expand` reopens it
     * by: what goes into a turn at work is cut to a size, and a post would push the messages after it out.
     */
    wholePosts?: boolean;
  } = {},
): Promise<SteeredText[]> {
  if (ids.length === 0) return [];
  const stored = await db
    .select({
      id: messages.id,
      threadId: messages.threadId,
      authorType: messages.authorType,
      origin: messages.origin,
      body: messages.body,
      meta: messages.meta,
      name: sql<string | null>`coalesce(${users.name}, ${agents.name})`,
      createdAt: messages.createdAt,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorUserId))
    .leftJoin(agents, eq(agents.id, messages.authorAgentId))
    .where(and(eq(messages.orgId, orgId), inArray(messages.id, ids), isNull(messages.deletedAt)));
  // A confidential message (ADR 0190): its words only for a run of its own thread that the lock holds and that
  // thinks with what first read the thread. For any other reader the stub, with nothing of its meta (a notice's
  // text is there).
  const own = options.unseal;
  const mine = (m: { id: string; threadId: string | null }) =>
    own !== undefined && (m.threadId === own.threadRootId || m.id === own.threadRootId);
  const thread =
    own && stored.some((m) => isConfidential(m.meta) && mine(m))
      ? await confidentialThread(db, orgId, own.threadRootId)
      : null;
  const reads = thread !== null && thinksAsThread(thread, own?.thinksWith);
  const rows = stored.map((m) => (!isConfidential(m.meta) ? m : reads && mine(m) ? unsealed(m) : stubOf(m)));
  // Messages written in one transaction share its time (a report's notices): their ids keep the order.
  rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
  const sayHow =
    options.runId && !options.beforeStart
      ? await linesAllowed(db, options.runId, ids).catch(() => new Set<string>())
      : new Set<string>();
  // One line takes all that wait (`linesOwed`, `say-now.ts`): asked once, after the last of them.
  const askAfter = rows.filter((m) => sayHow.has(m.id)).at(-1)?.id;
  return rows.map((m) => {
    const mail = mailOf(m);
    const name = mail ? appWho(mail.app) : (m.name ?? "someone");
    const body = mail ? `${mailText(m.body)}\n(${mailNote(mail)})` : m.body;
    const works = m.meta.steeredWorkIds;
    const passedOn = Boolean(options.workId) && Array.isArray(works) && works.includes(options.workId);
    const line = passedOn
      ? `${NEW_MESSAGE_LEAD}${name}, passed on to your background work, while you were working]: ${body}`
      : options.beforeStart
        ? `[${name}]: ${body}`
        : `${NEW_MESSAGE_LEAD}${name}, while you were working]: ${body}`;
    const notice = taskNotice({ body: m.body, meta: m.meta }, true, false, true);
    const cut = options.wholePosts ? {} : { cutFor: m.id };
    const posts = notice ? "" : [outsideContextNote(m.meta, cut), forwardedNote(m, cut)].filter(Boolean).join("\n");
    const after = passedOn ? `\n${PASSED_ON_NOTE}` : m.id === askAfter ? `\n${SAY_HOW_YOU_TAKE_IT}` : "";
    // A background task that ended while it worked: the notice with its result, as news for a run already at work.
    const bridged = (m.meta.via as { kind?: unknown } | undefined)?.kind === "surface";
    const said = notice ?? `${line}${attachedLine(m)}${bridged ? viaLine(m, name) : ""}`;
    return {
      id: m.id,
      text: `${said}${posts ? `\n${posts}` : ""}${notice ? "" : after}`,
      said: `${said}${notice ? "" : after}`,
    };
  });
}

/**
 * A person's message waits at most this long for its triage (`steerTriage`, `steering.ts`) before a tool boundary
 * reads it anyway (`readAtToolBoundary`): by then a separate request has left the inbox and a stop has ended the run.
 */
export const BOUNDARY_TRIAGE_MS = 10_000;

/** How long a tool boundary waits for the turn to take live what waits: its call holds the CLI meanwhile. */
const BOUNDARY_LIVE_WAIT_MS = 1000;

/** What the executing instance hears when the bridge handed a run's messages to its turn (`readAtToolBoundary`). */
const BOUNDARY_EVENT = "run.steer.boundary";

/** And when it told the turn of messages that changed (`changesAtBoundary`). */
const CHANGES_EVENT = "run.steer.changes";

/**
 * Any computer brain, live steering or not (Antigravity, Grok, Cursor and Devin never take messages mid-turn), reads
 * what waits in its run's inbox with the result of its next call of one of our tools (the runner's MCP bridge): a
 * person who writes during a long turn is read in seconds, by the agent itself on its own plan, instead of at the
 * turn's end. A person's message is taken once its triage said how, or after `BOUNDARY_TRIAGE_MS`; anything else at
 * once. The people's messages it takes get one acknowledgement between them: one line of its own (`say_now`), or
 * the fast reply that already answered one of them. A turn that takes messages live gets them that way, as messages
 * sent to it, and nothing on the result: a notice (a colleague's reply) was never offered to it so before. Any other
 * reads each in a block of the server's own (`newMessageBlock`). Taken messages wait on the run (`BOUNDARY_IN_FLIGHT`)
 * until the executing instance confirms them as a live read (`run.steer.boundary`); unconfirmed, the turn's end or the stale-run sweep puts them back in the inbox, and the run's
 * ending folds them into it (`transitionRun`). Returns the text to add to the tool's result, or null.
 */
export async function readAtToolBoundary(
  deps: { db: Database; pubsub?: PubSub },
  runId: string,
  now = new Date(),
): Promise<string | null> {
  const [peek] = await deps.db
    .select({
      id: agentRuns.id,
      orgId: agentRuns.orgId,
      status: agentRuns.status,
      triggerMessageId: agentRuns.triggerMessageId,
      threadRootId: agentRuns.threadRootId,
      agentId: agentRuns.agentId,
      channelId: agentRuns.channelId,
      pendingMessageIds: agentRuns.pendingMessageIds,
      changes: untoldChanges(),
    })
    .from(agentRuns)
    .where(eq(agentRuns.id, runId));
  if (peek?.status !== "running") return null;
  const changed = peek.changes.length > 0 ? await changesAtBoundary(deps, peek) : null;
  const read = peek.pendingMessageIds.length > 0 ? await inboxAtBoundary(deps, peek, now) : null;
  return [changed, read].filter(Boolean).join("\n\n") || null;
}

/**
 * What changed of the messages the turn already read (`untoldChanges`), whatever the brain: a live turn is handed new
 * messages only. The executing instance hears of it to keep the same words in the run's transcript.
 */
async function changesAtBoundary(deps: { db: Database; pubsub?: PubSub }, run: ToldRun) {
  const told = await deps.db.transaction(async (tx) => {
    const own = eq(agentRuns.id, run.id);
    // Read once the lock is held: two calls that end together would both find the same change untold. Not `for update`,
    // which a step being written beside this one waits for (its foreign key), as this one's number may wait for it.
    await tx.select({ id: agentRuns.id }).from(agentRuns).where(own).for("no key update");
    const [row] = await tx.select({ changes: untoldChanges() }).from(agentRuns).where(own);
    const changes = row?.changes ?? [];
    if (changes.length === 0) return null;
    const told = await changesText(tx, run, changes);
    // `live`: only this turn read it, so a turn sent again in its place is told it again (`cutTurnContext`).
    await addRunStep(tx, run, "context", { ...toldStep(changes, told), live: true });
    return told.text ? { text: told.text, changes } : null;
  });
  if (!told) return null;
  await deps.pubsub
    ?.publish(steerTopic(run.id), { type: CHANGES_EVENT, runId: run.id, changes: told.changes })
    .catch(() => {});
  return newMessageBlock(told.text);
}

async function inboxAtBoundary(
  deps: { db: Database; pubsub?: PubSub },
  peek: Pick<RunRow, "id" | "orgId" | "status" | "pendingMessageIds">,
  now: Date,
): Promise<string | null> {
  const runId = peek.id;
  const cutoff = new Date(now.getTime() - BOUNDARY_TRIAGE_MS);
  const last = peek.pendingMessageIds.at(-1);
  // The live path takes the whole inbox: not while one of them still waits for its triage.
  if (deps.pubsub && last && (await readyNow(deps.db, peek, cutoff)).length === peek.pendingMessageIds.length) {
    const live = { db: deps.db, pubsub: deps.pubsub, waitMs: BOUNDARY_LIVE_WAIT_MS };
    if (await deliverLive(live, peek, { messageId: last, urgent: false })) return null;
  }
  const taken = await deps.db.transaction(async (tx) => {
    const [run] = await tx.select(runColumns).from(agentRuns).where(eq(agentRuns.id, runId)).for("update");
    if (run?.status !== "running" || run.pendingMessageIds.length === 0) return null;
    const settled = await readyNow(tx, run, cutoff);
    const ready = new Set(settled.map((m) => m.id));
    const ids = run.pendingMessageIds.filter((id) => ready.has(id));
    if (ids.length === 0) return null;
    const people = settled.filter((m) => m.authorType === "person").map((m) => m.id);
    // Under the run's lock, as the fast reply posts (`postReply`): one acknowledgement for all it takes, never two.
    // A step for each keeps the fast reply away from every one of them (`answersItself`, `talker.ts`); `line`: they
    // are owed one `say_now` line between them (`linesOwed`), unless a fast reply already answered one.
    if (people.length > 0) {
      const answered = await fastReplied(tx, run.id, people);
      const line = !answered && (await sayNowApplies(tx, run).catch(() => false));
      if (answered || line)
        for (const messageId of people)
          await addRunStep(tx, run, "context", { steerTriage: { messageId, sure: false, line }, reason: "boundary" });
    }
    // Rendered before they leave the inbox: a failure here leaves them for the next step, never lost.
    const rows = await renderSteered(tx, run.orgId, ids, { workId: run.workId, runId: run.id });
    await tx
      .update(agentRuns)
      .set({
        pendingMessageIds: run.pendingMessageIds.filter((id) => !ready.has(id)),
        transcript: sql`coalesce(${agentRuns.transcript}, '{}'::jsonb) || jsonb_build_object(${BOUNDARY_IN_FLIGHT}::text,
          coalesce(${agentRuns.transcript} -> ${BOUNDARY_IN_FLIGHT}::text, '[]'::jsonb) || ${JSON.stringify(ids)}::jsonb)`,
      })
      .where(eq(agentRuns.id, run.id));
    return rows;
  });
  if (!taken?.length) return null;
  await deps.pubsub?.publish(steerTopic(runId), { type: BOUNDARY_EVENT, runId }).catch(() => {});
  return taken.map((r) => newMessageBlock(r.text)).join("\n\n");
}

/**
 * The messages of a run's inbox its turn may read now. A triage that says "after the task" or "for someone else" is
 * written before the message leaves the inbox.
 */
const readyNow = (db: Executor, run: Pick<RunRow, "id" | "orgId" | "pendingMessageIds">, cutoff: Date) =>
  db
    .select({ id: messages.id, authorType: messages.authorType, createdAt: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, run.orgId),
        inArray(messages.id, run.pendingMessageIds),
        or(
          ne(messages.authorType, "person"),
          lt(messages.createdAt, cutoff),
          sql`exists (select 1 from ${agentRunSteps} where ${agentRunSteps.runId} = ${run.id}
              and ${agentRunSteps.data}->'steerTriage'->>'messageId' = ${messages.id}::text
              and coalesce(${agentRunSteps.data}->>'reason', '') not in ('queue', 'elsewhere'))`,
        ),
      ),
    );

/** The agent's fast reply (`talker.ts`) already answered one of these messages on this run. */
async function fastReplied(db: Executor, runId: string, messageIds: string[]) {
  const [row] = await db
    .select({ id: agentRunSteps.id })
    .from(agentRunSteps)
    .where(and(eq(agentRunSteps.runId, runId), inArray(sql`${agentRunSteps.data}->'talkerReply'->>'to'`, messageIds)))
    .limit(1);
  return row !== undefined;
}

/** What tool boundaries handed the run's turn and nobody confirmed yet (`BOUNDARY_IN_FLIGHT`), left in place. */
async function heldInFlight(db: Database, runId: string): Promise<string[]> {
  const [row] = await db
    .select({ held: sql<unknown>`${agentRuns.transcript} -> ${BOUNDARY_IN_FLIGHT}::text` })
    .from(agentRuns)
    .where(eq(agentRuns.id, runId));
  return Array.isArray(row?.held) ? row.held.filter((id): id is string => typeof id === "string") : [];
}

/** These are confirmed read: off the run's `BOUNDARY_IN_FLIGHT` (a boundary may have added more since). */
async function dropInFlight(db: Database, runId: string, ids: string[]) {
  const gone = sql`array[${sql.join(
    ids.map((id) => sql`${id}`),
    sql`, `,
  )}]::text[]`;
  const left = sql`(${agentRuns.transcript} -> ${BOUNDARY_IN_FLIGHT}::text) - ${gone}`;
  await db
    .update(agentRuns)
    .set({
      transcript: sql`case when ${left} = '[]'::jsonb then ${agentRuns.transcript} - ${BOUNDARY_IN_FLIGHT}::text
        else jsonb_set(${agentRuns.transcript}, array[${BOUNDARY_IN_FLIGHT}::text], ${left}) end`,
    })
    .where(and(eq(agentRuns.id, runId), sql`${agentRuns.transcript} ? ${BOUNDARY_IN_FLIGHT}::text`));
}

/** The run fields `releaseInbox` needs. */
type InboxRun = Pick<
  AgentRun,
  "id" | "orgId" | "agentId" | "channelId" | "threadRootId" | "triggerMessageId" | "replyInThread" | "trigger"
>;

/**
 * Puts taken messages back at the front of the run's inbox (read with its next step). A run that
 * ended meanwhile (stopped while its turn ran) hands them on at once, as every ending does, unless it was stopped
 * to read a message: that one restarts from it. `queued`: ones already back in the inbox, handled the same way.
 */
export async function returnToInbox(
  db: Database,
  pubsub: PubSub | undefined,
  run: InboxRun,
  ids: string[],
  queued: string[] = [],
) {
  if (ids.length + queued.length === 0) return;
  const list = sql`array[${sql.join(
    ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  )}]::uuid[]`;
  const state = { status: agentRuns.status, background: agentRuns.background, createdAt: agentRuns.createdAt };
  const [row] = ids.length
    ? await db
        .update(agentRuns)
        .set({ pendingMessageIds: sql`${list} || ${agentRuns.pendingMessageIds}` })
        .where(eq(agentRuns.id, run.id))
        .returning(state)
    : await db.select(state).from(agentRuns).where(eq(agentRuns.id, run.id));
  if (row && !(ACTIVE_RUN_STATUSES as readonly string[]).includes(row.status)) {
    // Stopped to read a message ("Parar e mandar"): its worker starts it again from that message with what it knows,
    // then hands on the rest (the executor's `stopCanceled`). Handing them on here would answer in a run that
    // knows nothing of this one.
    if (!row.background && (await stoppedToSend(db, { ...run, createdAt: row.createdAt }))) return;
    // The "stop" that ended it needs no answer (`stopRun` marks it).
    const stops = await db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, run.orgId),
          inArray(messages.id, [...ids, ...queued]),
          sql`${messages.meta}->'stopOfRunIds' @> to_jsonb(${run.id}::text)`,
        ),
      );
    const exclude = stops.map((m) => m.id);
    await releaseInbox(db, pubsub, run, { reason: "interrupted", ...(exclude.length ? { exclude } : {}) });
  }
}

type Steer = (messages: SteerMessage[]) => Promise<SteerReply>;

type LiveSteerLog = { warn(message: string, data?: Record<string, unknown>): void };

export interface LiveSteeringHooks {
  /** Takes the run's inbox (the loop's own: the same messages are never taken twice). */
  take(): Promise<string[]>;
  /** The background work the run is now (`renderSteered`): it may move there mid-turn. */
  workId?(): string | null;
  /** Handed to the turn (not read yet): a "stop and send" for them has nothing more to do. */
  onHanded?(ids: string[]): void;
  /** Back in the inbox (never confirmed read). */
  onReturned?(ids: string[]): void;
  /** The turn read these (oldest first): they join the conversation. */
  onRead(read: SteeredText[]): Promise<void> | void;
  /** The turn was told of messages that changed since it read them. */
  onChanged?(changes: MessageChange[]): Promise<void> | void;
}

export interface LiveSteering {
  /** `BrainIO.steerable`: the turn in flight can take messages (null: it ended). */
  steerable(steer: Steer | null): void;
  /** `steer_read` from the turn. */
  read(uuids: string[]): void;
  /** The turn ended: no more handoffs; what it never confirmed goes back to the inbox. Returns those ids. */
  endTurn(): Promise<string[]>;
  /** The run is done here. */
  close(): void;
}

/**
 * The executing side, for one run: answers `deliverLive` requests while the
 * run executes here (false at once when no turn can take a message).
 */
export function listenLiveSteering(
  deps: { db: Database; pubsub: PubSub; retryMs?: number; log?: LiveSteerLog },
  run: InboxRun,
  threadId: string | null,
  hooks: LiveSteeringHooks,
): LiveSteering {
  const where = { channelId: run.channelId, threadId, agentId: run.agentId, runId: run.id };
  let steer: Steer | null = null;
  /** This turn can't take messages (an older CLI): not asked again until the next turn. */
  let refused = false;
  /** Handed to the turn in flight and not confirmed yet, by uuid. */
  const handed = new Map<string, SteeredText>();
  let chain: Promise<unknown> = Promise.resolve();
  const reads = new Set<Promise<unknown>>();
  let retry: ReturnType<typeof setTimeout> | undefined;
  let retries = 0;
  const stopRetry = () => {
    clearTimeout(retry);
    retry = undefined;
  };

  /**
   * Hands the run's inbox to `turn` while it is still the turn in flight. `messageId`: the one a send asks
   * about (true when it was handed); null flushes whatever waits.
   */
  const deliver = async (turn: Steer | null, messageId: string | null, urgent: boolean): Promise<boolean> => {
    if (messageId && [...handed.values()].some((h) => h.id === messageId)) return true;
    if (!turn || turn !== steer || refused) return false;
    const ids = await hooks.take();
    if (ids.length === 0) return false;
    const rows = await renderSteered(deps.db, run.orgId, ids, { workId: hooks.workId?.() ?? null, runId: run.id });
    if (rows.length === 0) return false;
    const sent = rows.map((r) => ({ row: r, uuid: randomUUID() }));
    const reply = await turn(
      sent.map(({ row, uuid }) => ({ uuid, text: row.text, ...(urgent && row.id === messageId ? { urgent } : {}) })),
    ).catch((): SteerReply => ({ status: "no_turn" }));
    const ok = new Set(reply.status === "accepted" ? reply.accepted : []);
    if (reply.status === "unsupported") refused = true;
    const back = sent.filter((s) => !ok.has(s.uuid)).map((s) => s.row.id);
    const taken = sent.filter((s) => ok.has(s.uuid));
    for (const s of taken) handed.set(s.uuid, s.row);
    // Deleted meanwhile (not rendered): dropped, as the loop drops them.
    await returnToInbox(deps.db, deps.pubsub, run, back);
    if (back.length) hooks.onReturned?.(back);
    if (reply.status === "no_turn" && back.length) retryLater(turn);
    if (taken.length === 0) return false;
    const takenIds = taken.map((s) => s.row.id);
    hooks.onHanded?.(takenIds);
    await publishChannelEvent(deps.pubsub, { type: "agent.run.delivered", ...where, messageIds: takenIds });
    return messageId !== null && takenIds.includes(messageId);
  };

  // One at a time: each takes the inbox whole.
  const flush = (turn: Steer) => {
    chain = chain.then(() => deliver(turn, null, false)).catch(() => {});
  };
  const retryLater = (turn: Steer) => {
    if (retry || turn !== steer || retries >= LIVE_STEER_RETRIES) return;
    retries++;
    retry = setTimeout(() => {
      retry = undefined;
      flush(turn);
    }, deps.retryMs ?? LIVE_STEER_RETRY_MS);
  };

  /** The turn read these (oldest first): they join the conversation, and the apps hear it. */
  const confirm = (rows: SteeredText[]) => {
    if (rows.length === 0) return;
    const done = Promise.resolve(hooks.onRead(rows))
      .then(() =>
        publishChannelEvent(deps.pubsub, { type: "agent.run.read", ...where, messageIds: rows.map((r) => r.id) }),
      )
      .catch(() => {});
    reads.add(done);
    done.finally(() => reads.delete(done));
  };

  const off = deps.pubsub.subscribe(steerTopic(run.id), (e) => {
    if (e.type === BOUNDARY_EVENT) {
      // Everything in flight, not only this event's: an earlier event that never came is confirmed with it. Off the
      // run only once they joined the transcript: a failure before leaves them for the turn's end to put back.
      chain = chain
        .then(async () => {
          const ids = await heldInFlight(deps.db, run.id);
          if (ids.length === 0) return;
          hooks.onHanded?.(ids);
          const rows = await renderSteered(deps.db, run.orgId, ids, {
            workId: hooks.workId?.() ?? null,
            runId: run.id,
          });
          if (rows.length) await hooks.onRead(rows);
          await dropInFlight(deps.db, run.id, ids);
          if (rows.length)
            await publishChannelEvent(deps.pubsub, {
              type: "agent.run.read",
              ...where,
              messageIds: rows.map((r) => r.id),
            });
        })
        .catch((error) => deps.log?.warn("live steering: a tool boundary's messages not read", warned(run, error)));
      return;
    }
    if (e.type === CHANGES_EVENT) {
      const changes = e.changes as MessageChange[];
      chain = chain.then(() => hooks.onChanged?.(changes)).catch(() => {});
      return;
    }
    if (e.type !== "run.steer" || typeof e.requestId !== "string" || typeof e.messageId !== "string") return;
    const { requestId, messageId } = e;
    const urgent = e.urgent === true;
    const next = chain.then(async () => {
      const delivered = await deliver(steer, messageId, urgent).catch(() => false);
      await deps.pubsub.publish(steerReplyTopic(requestId), { type: "run.steer.reply", delivered }).catch(() => {});
    });
    chain = next.catch(() => {});
  });

  return {
    steerable(next) {
      if (next !== steer) {
        stopRetry();
        retries = 0;
      }
      steer = next;
      if (next) {
        refused = false;
        flush(next);
      }
    },
    read(uuids) {
      const rows = uuids.flatMap((u) => {
        const row = handed.get(u);
        handed.delete(u);
        return row ? [row] : [];
      });
      confirm(rows);
    },
    async endTurn() {
      steer = null;
      stopRetry();
      await chain;
      await Promise.all([...reads]);
      // A tool boundary's handoff whose event never came here: the turn may have read them, but they're never lost.
      const unheard = await deps.db
        .transaction((tx) => returnInFlight(tx, run.id))
        .catch((error) => {
          deps.log?.warn("live steering: a tool boundary's messages not put back", warned(run, error));
          return [] as string[];
        });
      const kept = [...handed.values()].map((r) => r.id);
      const left = [...unheard, ...kept];
      handed.clear();
      await returnToInbox(deps.db, deps.pubsub, run, kept, unheard).catch((error) =>
        deps.log?.warn("live steering: unread messages not put back", warned(run, error)),
      );
      if (left.length) hooks.onReturned?.(left);
      return left;
    },
    close() {
      steer = null;
      stopRetry();
      off();
    },
  };
}

const warned = (run: InboxRun, error: unknown) => ({ runId: run.id, orgId: run.orgId, error: String(error) });
