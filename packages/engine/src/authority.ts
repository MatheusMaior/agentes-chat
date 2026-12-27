import { and, type Executor, eq, gte, inArray, schema, sql } from "@agenteschat/db";
import { caches, cachesEnabled } from "./cache";
import { threadIsConfidential } from "./confidential";
import { asksAsPerson } from "./message-origin";
import { OPEN_MISSION_STATUSES } from "./mission-limits";
import { getMembership, outsideOfMember } from "./organizations";
import { type RoutineBrief, routineBriefOf } from "./routine-brief";
import { RUN_STATE_KEYS, runState } from "./run-state";

const {
  agentMailItems,
  agentMailThreads,
  agentRuns,
  agentWorks,
  messages,
  missionParticipants,
  missions,
  routineRuns,
} = schema;

/**
 * Who is behind a run (ADR 0053, addendum of 2026-10-31): the one gate every "who asked?" check goes
 * through, on every brain. Whoever woke it, a run works within the agent's own permissions: this says on
 * whose behalf, and who hears about its approvals and pauses.
 *
 * - `person`: a person asked, directly or through a chain of agents (an agent's message counts for the
 *   person behind the run that wrote it), or work came back to a run of theirs (an answer, a note's
 *   reply, the end of a wait or of a background task, a decision on a folder or on a proposed agent, a
 *   follow-up), or they wrote on GitHub with their linked account, or a background work ended after taking on what
 *   they passed on to it, or they asked for an agent's first delivery on the onboarding, or out loud in a call, or
 *   gave a 👍 to a question it asked them (a `github_event`, `work_follow_up`, `first_delivery`, `call_ask` or
 *   `thumbs_up` notice's server-set `refs.personId`). Tools act on their behalf, within their permissions and the
 *   agent's scopes.
 * - `routine`: a routine's background run. Nobody is behind it: its creator set it up and stays
 *   accountable (notifications, approvals), but the run never acts as them. What it may do comes only
 *   from the agent's own permissions, like any run (ADR 0109), within a routine's bounds (`run-policy.ts`).
 * - `unattended`: no person at the root: the conversation run a routine's report woke, an agent's own
 *   message, work either started. It works as the agent itself, with the tools a person's run has (one a
 *   routine's report or work woke keeps within that routine's `brief`: see `run-policy.ts`); what
 *   needs a person's request (their channels, their reminders) is refused, and its approvals and pauses
 *   go to the agent's owner (or whoever holds its owner role, ADR 0085, addendum of 2026-11-21). A person writing
 *   into such a run (`steeredBy`) puts that person behind it from then on, unless outside text started it (an app's
 *   message, a plain webhook's calls).
 *
 * Message metadata alone never proves a person: only authorship and server-set links (a message's run, a
 * notice's run, the run on a task's or a folder request's line) are followed, within the workspace.
 */
export type RunAuthority =
  /**
   * `relayed`: the person's message it roots in wasn't typed in our apps (`ownTyped`): theirs to answer, not to teach.
   * `answerOnly`: the asker's DM copy of a question whose answer uses wiki content their conversation (`channelId`) may
   * not see (`wiki-dm.ts`): it only answers and changes that content, the run where they asked does the rest
   * (`run-policy.ts`), until the asker writes into it (`steeredBy`).
   * `apart`: work a member asked for in an outside meeting (`askPlace`), and all that comes of it: its answer is heard by
   * others than who reads its conversation, so it reads nothing written there but its own thread.
   */
  | { kind: "person"; personId: string; relayed?: true; apart?: true; answerOnly?: { channelId: string } }
  | { kind: "routine"; personId: null; brief: RoutineBrief | null }
  /**
   * `brief`: the routine whose report or work woke it (reasons `routine_report` and `routine`), whose bounds it keeps.
   * `appId`: the integration app whose message it answers (reason `app`).
   * `mail`, `memberId`: the email it answers and the member who wrote it (`MailRoot`).
   * `senderLeft`: that member is no member any more. The run reads as a stranger's, but what started it, and all it read
   * until then, was a member's: it goes no further (`executor.ts`).
   */
  | ({
      kind: "unattended";
      personId: null;
      reason: UnattendedReason;
      brief?: RoutineBrief | null;
      appId?: string;
      senderLeft?: true;
    } & MailRoot);

/**
 * An email to the agent's own address, as the server marked its message (`meta.mail`). `itemId`: the email that started
 * the work, so a follow-up still knows whom it may answer; `messageId`: its message in the room; `conversation`: its room
 * (which is flat) and whether a member wrote: a stranger's email never joins a run that reads the workspace, nor does its
 * run read a member's. `memberId`: the member it was proven to come from, absent for anyone else and from a run's
 * authority once they are no member or someone outside is in the conversation. `limitedMemberId`: in its place, in the root alone, for a member writing where
 * someone outside takes part. An email is not a session: it never puts that member behind the run.
 */
export interface MailRoot {
  mail?: { itemId: string; messageId: string; conversation: string };
  memberId?: string;
  limitedMemberId?: string;
}

/** Whether the member who wrote an email (`MailRoot`) has left since; back as an outside collaborator, they have too. */
export async function mailWriterLeft(
  db: Executor,
  orgId: string,
  root: Pick<MailRoot, "memberId" | "limitedMemberId">,
): Promise<boolean> {
  const writer = root.memberId ?? root.limitedMemberId;
  if (!writer) return false;
  return !(await getMembership(db, writer, orgId)) || (await outsideOfMember(db, orgId, writer)) !== null;
}

/** Whether someone outside takes part by now in the conversation of the email a member's run works on. */
async function outsiderCameIn(db: Executor, orgId: string, { mail, memberId }: MailRoot): Promise<boolean> {
  if (!mail || !memberId || !UUID.test(mail.itemId)) return false;
  const [thread] = await db
    .select({ outsider: agentMailThreads.outsider })
    .from(agentMailItems)
    .innerJoin(agentMailThreads, eq(agentMailThreads.id, agentMailItems.threadId))
    .where(and(eq(agentMailItems.orgId, orgId), eq(agentMailItems.id, mail.itemId)));
  return thread?.outsider === true;
}

/**
 * Why nobody is behind an unattended run: a routine's report woke it (`routine_report`), its chain roots in a
 * routine's background run (`routine`: the end of a task one started), an agent's own work (`agent`), or an
 * integration app's message (`app`, ADR 0251): outside text, like what a routine reads, so it keeps the same bounds.
 */
export type UnattendedReason = "routine_report" | "routine" | "agent" | "app";

/**
 * Where a chain's root message is: its channel, its thread (null when it is top-level) and itself. `viaApp`: an AI app
 * the person connected sent it in their name (`meta.via`), and reads the answer itself.
 */
export type RootAt = { channelId: string; threadId: string | null; messageId: string; viaApp?: true };

/** The conversation a root message is part of: its channel and thread (the message itself when it starts one). */
const conversationOf = (at: RootAt) => `${at.channelId}:${at.threadId ?? at.messageId}`;

/** What a message's chain roots in. `at`: the message the walk stopped at (none when the chain couldn't be read). */
export type MessageRoot =
  /** `relayed`: that person's message wasn't typed in our apps (`ownTyped`, ADR 0250). The rest: see `RunAuthority`. */
  | {
      kind: "person";
      personId: string;
      relayed?: true;
      apart?: true;
      answerOnly?: { channelId: string };
      at?: RootAt;
    }
  /** `briefMessageId`: the routine's brief the chain started from, when known. */
  | { kind: "routine"; briefMessageId: string | null }
  /** `backgroundRunId`: the routine's run that handed it off (the notice's `refs.runId`). */
  | { kind: "routine_report"; backgroundRunId: string | null }
  /**
   * An integration app's message (ADR 0251): nobody is behind it, whoever writes into the run later. `conversation`:
   * its channel and thread (the message itself when it starts one), the one outside conversation it relays. An email's
   * is its room and who writes (`mailRootOf`).
   */
  | ({ kind: "app"; appId: string; conversation: string } & MailRoot)
  | { kind: "agent"; at?: RootAt };

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * How many links (message → its run → that run's trigger) a chain may have before it counts as nobody's: far past
 * what agents do on their own in a stretch (ADR 0089), so a long collaboration stays the person's.
 */
export const MAX_AUTHORITY_CHAIN = 1000;

type MessageLink = {
  authorType: string;
  authorUserId: string | null;
  agentRunId: string | null;
  meta: Record<string, unknown>;
  origin: schema.MessageOrigin;
  channelId: string;
  threadId: string | null;
};

/**
 * The email an app message's `meta.mail` marks; undefined for any other. Only `app` authors are asked. `fromMember`: a
 * member wrote it, in a thread someone outside takes part in; `fromAgent`: another agent of the workspace did;
 * `fromAccount`: an outside collaborator, or an account not confirmed. Their runs have a stranger's limits. The first two
 * share a conversation, which keeps the workspace's own words from everyone else's runs, and each such account has one.
 */
function mailRootOf({ channelId, messageId }: RootAt, meta: Record<string, unknown>) {
  const mail = meta.mail as Record<string, unknown> | undefined;
  if (typeof mail?.itemId !== "string") return undefined;
  const id = (value: unknown) => (typeof value === "string" && value ? value : undefined);
  const [memberId, limitedMemberId, account] = [id(mail.memberId), id(mail.fromMember), id(mail.fromAccount)];
  const writer = memberId
    ? "member"
    : limitedMemberId || mail.fromAgent === true
      ? "member-limited"
      : account
        ? `account:${account}`
        : "outsider";
  return {
    mail: { itemId: mail.itemId, messageId, conversation: `${channelId}:${writer}` },
    ...(memberId ? { memberId } : limitedMemberId ? { limitedMemberId } : {}),
  };
}

/** Whether an AI app its author connected sent the message in their name (`meta.via`). */
export const sentViaApp = (meta: Record<string, unknown>) =>
  (meta.via as { kind?: unknown } | undefined)?.kind === "app";

const noticeOf = (meta: Record<string, unknown>) =>
  meta.notice as { kind?: unknown; refs?: Record<string, unknown> } | undefined;

/**
 * The run a line brings work back to, as the server wrote it: a notice's `refs.runId` (an answer, a note's
 * reply, a wait's result, a follow-up, a decision on a proposed agent), or the run that started the task
 * (`machineTask`) or asked for the folder (`machineAccess`) the line ends. Null when it names none.
 */
export function returnsTo(meta: Record<string, unknown>): string | null {
  for (const link of [noticeOf(meta)?.refs, meta.machineTask, meta.machineAccess]) {
    const runId = (link as { runId?: unknown } | undefined)?.runId;
    if (typeof runId === "string" && UUID.test(runId)) return runId;
  }
  return null;
}

/**
 * What a message's chain roots in: a person (its author, or the person behind the run that wrote it or
 * that the work comes back to), a routine (its brief, or a run that is a routine's background work), a
 * routine's report, or nothing (an agent's own message with no run, a broken or too long chain).
 *
 * Each message's root is remembered (`caches.messageRoots`): a message's links never change, so the walk
 * stops at the first link it already knows, and a long chain costs what its newest link does. `read`: the message
 * itself, when the caller has it.
 */
export async function messageRoot(
  db: Executor,
  orgId: string,
  messageId: string,
  read?: MessageLink,
): Promise<MessageRoot> {
  const root = await readRoot(db, orgId, messageId, read);
  if (!root) return { kind: "agent" };
  // Where it stopped is for principals alone: a root a person is behind passes on as who is behind a run as is.
  if (root.kind !== "person" && root.kind !== "agent") return root;
  const { at: _at, ...rest } = root;
  return rest;
}

/**
 * The message the work of the run `messageId` woke began with, followed back like `messageRoot`: a run that a consult,
 * an answer or a follow-up started leads to the message that started it all. Null for a routine's, or when unknown.
 */
export async function rootMessageId(db: Executor, orgId: string, messageId: string): Promise<string | null> {
  const root = await readRoot(db, orgId, messageId);
  return (root && "at" in root && root.at?.messageId) || null;
}

/** The message that started a run and whether it works in the background: neither ever changes. */
async function runTrigger(db: Executor, orgId: string, runId: string) {
  return caches.runTriggers.getOrLoad(
    `${orgId}:${runId}`,
    async () => {
      const [run] = await db
        .select({ triggerMessageId: agentRuns.triggerMessageId, background: agentRuns.background })
        .from(agentRuns)
        .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
      return run;
    },
    (run) => run !== undefined,
  );
}

/** Notes a claimed run's trigger, so the messages it writes read it from memory. */
export function noteRunTrigger({
  id,
  orgId,
  triggerMessageId,
  background,
}: Pick<AuthorityRun, "id" | "orgId" | "triggerMessageId" | "background">) {
  if (cachesEnabled()) caches.runTriggers.set(`${orgId}:${id}`, { triggerMessageId, background });
}

/**
 * The person whose connected AI app sent the message a run's chain roots in, that message and its channel; null when the
 * chain roots in anything else (words they typed or sent from an outside chat, a routine, nobody).
 */
export async function appBehindRun(
  db: Executor,
  orgId: string,
  runId: string,
): Promise<{ personId: string; messageId: string; channelId: string } | null> {
  const run = await runTrigger(db, orgId, runId);
  if (!run || run.background) return null;
  const root = await readRoot(db, orgId, run.triggerMessageId);
  if (root?.kind !== "person" || !root.at?.viaApp) return null;
  return { personId: root.personId, messageId: root.at.messageId, channelId: root.at.channelId };
}

/** `messageRoot`, null when the chain is broken or too long (nobody, for authority; unknown, for a principal). */
async function readRoot(
  db: Executor,
  orgId: string,
  messageId: string,
  read?: MessageLink,
): Promise<MessageRoot | null> {
  if (!cachesEnabled()) return walkAndRemember(db, orgId, messageId, read);
  // A run's parallel reads ask for the same root at once: one walk answers them all.
  const key = `${orgId}:${messageId}`;
  let walk = walking.get(key);
  if (!walk) {
    walk = walkAndRemember(db, orgId, messageId, read).finally(() => walking.delete(key));
    walking.set(key, walk);
  }
  return walk;
}

const walking = new Map<string, Promise<MessageRoot | null>>();

async function walkAndRemember(
  db: Executor,
  orgId: string,
  messageId: string,
  read?: MessageLink,
): Promise<MessageRoot | null> {
  const walked: string[] = [];
  const found = await walkRoot(db, orgId, messageId, walked, read);
  if (found)
    for (const id of walked) await caches.messageRoots.getOrLoad(`${orgId}:${id}`, () => Promise.resolve(found));
  return found;
}

/** The walk, collecting the ids it passed in `walked`; null when the chain is broken or too long (never remembered). */
async function walkRoot(
  db: Executor,
  orgId: string,
  messageId: string,
  walked: string[],
  read?: MessageLink,
): Promise<MessageRoot | null> {
  let id = messageId;
  for (let depth = 0; depth <= MAX_AUTHORITY_CHAIN; depth++) {
    const known = caches.messageRoots.get(`${orgId}:${id}`) as MessageRoot | undefined;
    if (known) return known;
    walked.push(id);
    const [m] =
      depth === 0 && read
        ? [read]
        : ((await db
            .select({
              authorType: messages.authorType,
              authorUserId: messages.authorUserId,
              agentRunId: messages.agentRunId,
              meta: messages.meta,
              origin: messages.origin,
              channelId: messages.channelId,
              threadId: messages.threadId,
            })
            .from(messages)
            .where(and(eq(messages.orgId, orgId), eq(messages.id, id)))) as MessageLink[]);
    if (!m) return null;
    const at: RootAt = { channelId: m.channelId, threadId: m.threadId, messageId: id };
    if (m.authorType === "app") {
      const appId = (m.meta.app as { id?: unknown } | undefined)?.id;
      if (typeof appId !== "string") return { kind: "agent", at };
      const mail = mailRootOf(at, m.meta);
      return { kind: "app", appId, conversation: mail?.mail.conversation ?? conversationOf(at), ...mail };
    }
    if (m.authorType === "person") {
      // A routine's brief is written by its creator, but nobody is behind the work it starts.
      if (routineBriefOf(m.meta) || m.meta.background === true) return { kind: "routine", briefMessageId: id };
      if (!m.authorUserId) return { kind: "agent", at };
      if (sentViaApp(m.meta)) at.viaApp = true;
      return asksAsPerson(m)
        ? { kind: "person", personId: m.authorUserId, at }
        : { kind: "person", personId: m.authorUserId, relayed: true, at };
    }
    const notice = noticeOf(m.meta);
    if (notice?.kind === "routine_handoff") {
      const runId = notice.refs?.runId;
      return { kind: "routine_report", backgroundRunId: typeof runId === "string" ? runId : null };
    }
    // The asker's DM copy of a held answer (`sendHeldToDm`): theirs, answer-only. One from before it named the person
    // falls through to the run it came from, as before.
    const held = notice?.kind === "agent_note" && typeof notice.refs?.heldFrom === "string" ? notice.refs : null;
    if (held && typeof held.personId === "string" && held.personId && typeof held.heldIn === "string") {
      const answerOnly = { channelId: held.heldIn };
      return held.relayed === "1"
        ? { kind: "person", personId: held.personId, relayed: true, answerOnly, at }
        : { kind: "person", personId: held.personId, answerOnly, at };
    }
    // What happened on GitHub (`git/github-events.ts`): the member whose linked account wrote it, or who asked the
    // agent to answer it; nobody for anyone else. What a person passed on to a work that ended (`followUpWork`): that
    // person, not who asked for the work. A first delivery (`first-delivery.ts`, ADR 0264 addendum): the person who
    // asked for it as they set the agent up on the onboarding. Work asked out loud in a call (ADR 0298): who said it. A 👍
    // on a question of the agent's (`go-ahead.ts`): who gave it.
    if (
      notice?.kind === "github_event" ||
      notice?.kind === "work_follow_up" ||
      notice?.kind === "first_delivery" ||
      notice?.kind === "call_ask" ||
      notice?.kind === "thumbs_up"
    ) {
      const personId = notice.refs?.personId;
      if (typeof personId !== "string" || !personId) return { kind: "agent", at };
      const { relayed, apart } = notice.refs ?? {};
      if (notice.kind === "work_follow_up" && notice.refs?.viaApp === "1") at.viaApp = true;
      return {
        kind: "person",
        personId,
        ...(relayed === "1" ? { relayed: true } : {}),
        ...(notice.kind === "call_ask" && apart === "1" ? { apart: true } : {}),
        at,
      };
    }
    // Work that comes back to the agent continues the run it came back to, for whoever is behind that run; a
    // routine's own message roots in the routine's run that posted it.
    const runId =
      returnsTo(m.meta) ??
      m.agentRunId ??
      (await workRunOf(db, orgId, m.meta)) ??
      (await routinePostRun(db, { orgId, ...m }));
    if (!runId) return { kind: "agent", at };
    const run = await runTrigger(db, orgId, runId);
    if (!run) return null;
    if (run.background) return { kind: "routine", briefMessageId: run.triggerMessageId };
    id = run.triggerMessageId;
  }
  return null;
}

/**
 * The run behind the work a work's own notice names (a check-in, its move note: `refs.workId`, no run): the one that
 * wrote its anchor (the run that moved into it, or the one that handed it over), so a turn that notice starts is for
 * whoever asked the work.
 */
async function workRunOf(db: Executor, orgId: string, meta: Record<string, unknown>) {
  const workId = noticeOf(meta)?.refs?.workId;
  if (typeof workId !== "string" || !UUID.test(workId)) return null;
  const [row] = await db
    .select({ runId: messages.agentRunId })
    .from(agentWorks)
    .innerJoin(messages, and(eq(messages.orgId, agentWorks.orgId), eq(messages.id, agentWorks.anchorMessageId)))
    .where(and(eq(agentWorks.orgId, orgId), eq(agentWorks.id, workId)));
  return row?.runId ?? null;
}

/** The routine's background run behind a routine's own message (`hand_off`, `meta.routine`, posted with no run). */
export async function routinePostRun(
  db: Executor,
  message: { orgId: string; agentRunId: string | null; meta: Record<string, unknown> },
) {
  const routine = message.meta.routine as { runId?: unknown } | undefined;
  if (message.agentRunId || message.meta.reminder || typeof routine?.runId !== "string" || !UUID.test(routine.runId))
    return null;
  const [row] = await db
    .select({ agentRunId: routineRuns.agentRunId })
    .from(routineRuns)
    .where(and(eq(routineRuns.orgId, message.orgId), eq(routineRuns.id, routine.runId)));
  return row?.agentRunId ?? null;
}

/**
 * The agents a run's chain passed through, from `runId` back to its root (the run's agent, then each agent whose
 * message or run woke the one after it), the runs themselves, and the person's message it started from, if one did. The
 * right hand never decides a card its own run is part of (ADR 0139 §2). Null when the chain is broken or too long.
 */
export async function runChain(
  db: Executor,
  orgId: string,
  runId: string,
): Promise<{ agentIds: string[]; runIds: string[]; rootMessageId: string | null } | null> {
  const seen = new Set<string>();
  const runIds: string[] = [];
  let id: string | null = runId;
  for (let depth = 0; id && depth <= MAX_AUTHORITY_CHAIN; depth++) {
    const [run] = await db
      .select({
        agentId: agentRuns.agentId,
        triggerMessageId: agentRuns.triggerMessageId,
        background: agentRuns.background,
      })
      .from(agentRuns)
      .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, id)));
    if (!run) return null;
    seen.add(run.agentId);
    runIds.push(id);
    if (run.background) return { agentIds: [...seen], runIds, rootMessageId: null };
    const [m] = await db
      .select({
        authorType: messages.authorType,
        authorAgentId: messages.authorAgentId,
        agentRunId: messages.agentRunId,
        meta: messages.meta,
      })
      .from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.id, run.triggerMessageId)));
    if (!m) return null;
    if (m.authorType === "person") return { agentIds: [...seen], runIds, rootMessageId: run.triggerMessageId };
    if (m.authorAgentId) seen.add(m.authorAgentId);
    id =
      returnsTo(m.meta) ??
      m.agentRunId ??
      (await workRunOf(db, orgId, m.meta)) ??
      (await routinePostRun(db, { orgId, ...m }));
  }
  return id ? null : { agentIds: [...seen], runIds, rootMessageId: null };
}

/**
 * Whether someone else wrote into a run of the chain while it worked (`meta.steeredRunIds`): a person other than
 * `forUserId`, or an agent whose message isn't theirs. Their words reached the run outside the request it roots in.
 */
export async function steeredByOthers(db: Executor, orgId: string, forUserId: string, runIds: string[]) {
  const runs = await db
    .select({ channelId: agentRuns.channelId, createdAt: agentRuns.createdAt, triggerId: agentRuns.triggerMessageId })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), inArray(agentRuns.id, runIds)));
  if (runs.length === 0) return false;
  const since = new Date(Math.min(...runs.map((r) => r.createdAt.getTime())));
  // Where they were asked too: a run sent on elsewhere (`moveRun`) keeps what reached it there.
  const asked = await db
    .select({ channelId: messages.channelId })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        inArray(
          messages.id,
          runs.map((r) => r.triggerId),
        ),
      ),
    );
  const written = await db
    .select({ id: messages.id, authorType: messages.authorType, authorUserId: messages.authorUserId })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        inArray(messages.channelId, [...new Set([...runs, ...asked].map((r) => r.channelId))]),
        gte(messages.createdAt, since),
        sql`${messages.meta} -> 'steeredRunIds' ?| ${`{${runIds.join(",")}}`}::text[]`,
      ),
    );
  for (const m of written) {
    if (m.authorType === "person") {
      if (m.authorUserId !== forUserId) return true;
      continue;
    }
    const root = await messageRoot(db, orgId, m.id);
    if (root.kind !== "person" || root.personId !== forUserId) return true;
  }
  return false;
}

/** The person behind a message (see `messageRoot`), or null. */
export async function personOfMessage(db: Executor, orgId: string, messageId: string): Promise<string | null> {
  const root = await messageRoot(db, orgId, messageId);
  return root.kind === "person" ? root.personId : null;
}

/**
 * The person an agent's run works for, while they still belong to the workspace (a run stays its message's author's for
 * good): an agent working for someone reaches what they reach (ADR 0151).
 */
export async function runPerson(db: Executor, orgId: string, runId: string | undefined) {
  const person = runId ? (await runAuthorityById(db, orgId, runId)).personId : null;
  return person && (await getMembership(db, person, orgId)) ? person : null;
}

/** The run fields the gate reads. */
export type AuthorityRun = {
  id: string;
  orgId: string;
  triggerMessageId: string;
  background: boolean;
  transcript?: Record<string, unknown> | null;
  /** Its `state` copy of the transcript's status keys, read when no transcript is given. */
  state?: Record<string, unknown> | null;
};

/**
 * Only these keys of a run's transcript, in its place in a select: a transcript holds the whole conversation (tens of
 * KB), and the lookups that read a key or two would otherwise ship and parse all of it. Keys that are all in its
 * `state` copy are read there, without decompressing the transcript.
 */
export const transcriptKeys = (...keys: string[]) => {
  const from = keys.every((k) => (RUN_STATE_KEYS as readonly string[]).includes(k)) ? runState : agentRuns.transcript;
  return sql<Record<string, unknown> | null>`jsonb_build_object(${sql.join(
    keys.map((k) => sql`${k}::text, ${from}->${k}::text`),
    sql`, `,
  )})`;
};

/** The person who wrote into an unattended run while it worked (`Transcript.steeredBy`), if any. */
export const steeredByOf = (transcript: Record<string, unknown> | null | undefined) =>
  typeof transcript?.steeredBy === "string" ? transcript.steeredBy : null;

/**
 * The person behind a run they wrote into (`steeredBy`), `relayed` when what they wrote wasn't typed in our apps
 * (`Transcript.steeredRelayed`, ADR 0250): a token's or a bridge's words steered in teach and grant nothing either.
 * `steeredRelayed` isn't in the `state` copy, so without the whole transcript it is read alone, only for a steered run.
 */
async function steeredAuthority(
  db: Executor,
  run: Pick<AuthorityRun, "id" | "orgId">,
  personId: string,
  transcript: Record<string, unknown> | null | undefined,
): Promise<RunAuthority> {
  let relayed = transcript?.steeredRelayed === true;
  if (!relayed && !Array.isArray(transcript?.messages)) {
    const [row] = await db
      .select({ relayed: sql<boolean | null>`(${agentRuns.transcript}->>'steeredRelayed')::boolean` })
      .from(agentRuns)
      .where(and(eq(agentRuns.orgId, run.orgId), eq(agentRuns.id, run.id)));
    relayed = row?.relayed === true;
  }
  return relayed ? { kind: "person", personId, relayed: true } : { kind: "person", personId };
}

/** Who is behind a run (see `RunAuthority`). `trigger`: its trigger message, when the caller has read it. */
export async function runAuthority(db: Executor, run: AuthorityRun, trigger?: MessageLink): Promise<RunAuthority> {
  if (run.background) {
    const [brief] = trigger
      ? [trigger]
      : await db
          .select({ meta: messages.meta })
          .from(messages)
          .where(and(eq(messages.orgId, run.orgId), eq(messages.id, run.triggerMessageId)));
    return { kind: "routine", personId: null, brief: routineBriefOf(brief?.meta) };
  }
  const root = await messageRoot(db, run.orgId, run.triggerMessageId, trigger);
  if (root.kind === "person") {
    const steeredBy = root.answerOnly ? steeredByOf(run.transcript ?? run.state) : null;
    return steeredBy ? steeredAuthority(db, run, steeredBy, run.transcript ?? run.state) : root;
  }
  if (root.kind === "app") {
    const { appId, mail } = root;
    // Read now: someone who left the workspace since they wrote is a stranger to a follow-up, or to a run still going.
    const senderLeft = await mailWriterLeft(db, run.orgId, root);
    // And with someone outside in the conversation since, the run may read their words: it gets a stranger's limits.
    const member = root.memberId && !senderLeft && !(await outsiderCameIn(db, run.orgId, root));
    return {
      kind: "unattended",
      personId: null,
      reason: "app",
      appId,
      ...(mail && { mail }),
      ...(member && { memberId: root.memberId }),
      ...(senderLeft && { senderLeft: true as const }),
    };
  }
  const unsteered: RunAuthority =
    root.kind === "agent"
      ? { kind: "unattended", personId: null, reason: "agent" }
      : { kind: "unattended", personId: null, reason: root.kind, brief: await feedingBrief(db, run.orgId, root) };
  // A person writing into it never puts them behind what outside text started (`steeredBy`): an app's message, a
  // plain webhook's calls (`fedByWebhook`), which anyone holding the address writes, or an email or a connector's
  // event (`fedByInbound`). A support conversation can't borrow the authority of a teammate who wrote a line into it.
  if (fedByWebhook(unsteered) || fedByInbound(unsteered)) return unsteered;
  const steeredBy = steeredByOf(run.transcript ?? run.state);
  return steeredBy ? steeredAuthority(db, run, steeredBy, run.transcript ?? run.state) : unsteered;
}

/** The brief of the routine a chain roots in (its own, or the one whose run handed off the report); null when gone. */
export async function feedingBrief(
  db: Executor,
  orgId: string,
  root: Extract<MessageRoot, { kind: "routine" | "routine_report" }>,
): Promise<RoutineBrief | null> {
  if (root.kind === "routine") {
    if (!root.briefMessageId) return null;
    const [m] = await db
      .select({ meta: messages.meta })
      .from(messages)
      .where(and(eq(messages.orgId, orgId), eq(messages.id, root.briefMessageId)));
    return routineBriefOf(m?.meta);
  }
  if (!root.backgroundRunId || !UUID.test(root.backgroundRunId)) return null;
  const [row] = await db
    .select({ meta: messages.meta })
    .from(agentRuns)
    .innerJoin(messages, and(eq(messages.orgId, agentRuns.orgId), eq(messages.id, agentRuns.triggerMessageId)))
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, root.backgroundRunId), eq(agentRuns.background, true)));
  return routineBriefOf(row?.meta);
}

/**
 * Whether what a routine read feeds this run: a routine's own run, or a run nobody is behind that its report or its
 * work woke. Such text may come from outside (inbound mail, a webhook, the web) through the routine, so the run
 * never sends a credential, its writes to connected apps and its mail sends always ask a person (ADR 0038, 0053 §3),
 * except the routine's own actions on its own run and on the runs its report or the job's own work coming back woke
 * (`onOwnJob`).
 * A run an integration app's message or an email woke (reason `app`, ADR 0251) is fed the same way: by someone outside.
 */
export const fedByRoutine = (authority: RunAuthority | null): boolean =>
  authority?.kind === "routine" || (authority?.kind === "unattended" && authority.reason !== "agent");

/**
 * Whether a plain webhook's calls feed this run (`RoutineBrief.webhook`): the routine's own run, or one its report or
 * work woke. Anyone holding the address wrote what it reads, so it acts for nobody (ADR 0144, 0137 §13 addenda): not
 * its creator's mail, Vault, memory or rules, and it asks before reaching the web.
 */
export const fedByWebhook = (authority: RunAuthority | null): boolean =>
  !!authority && authority.kind !== "person" && fedByRoutine(authority) && authority.brief?.webhook === true;

/**
 * Whether a widget's update carries words of someone it doesn't run as (`RoutineBrief.widget.mixed`): nobody's own
 * things serve what another person wrote, so it reads only what its agent reads for nobody in particular.
 */
export const mixedWidget = (authority: RunAuthority | null): boolean =>
  !!authority && authority.kind !== "person" && fedByRoutine(authority) && authority.brief?.widget?.mixed === true;

/** Whether a routine's run acts for nobody, not even its creator (`fedByWebhook`, `mixedWidget`). */
export const actsForNobody = (authority: RunAuthority | null): boolean =>
  fedByWebhook(authority) || mixedWidget(authority);

/**
 * Whether text from outside the team that isn't a plain webhook's feeds this run (`RoutineBrief.inbound`): an email its
 * routine's mailbox received, or a connector's event; the routine's own run, or one its report or work woke. Its reads
 * of other people's records ask (`outsideText`), and a person writing into it never puts them behind it.
 */
export const fedByInbound = (authority: RunAuthority | null): boolean =>
  !!authority && authority.kind !== "person" && fedByRoutine(authority) && authority.brief?.inbound === true;

/**
 * A run an integration app's message started (ADR 0251), or a stranger's email: someone outside wrote what feeds it and
 * reads its reply, so it also keeps the workspace's own data out of reach unless a person approves (ADR 0252).
 */
export const fromApp = (authority: RunAuthority | null): authority is Extract<RunAuthority, { kind: "unattended" }> =>
  authority?.kind === "unattended" && authority.reason === "app" && !authority.memberId;

/** A run an email to the agent's own address started, a member's or a stranger's: nobody reads the room it works in. */
export const mailFed = (
  authority: RunAuthority | null,
): authority is Extract<RunAuthority, { kind: "unattended" }> & Required<Pick<MailRoot, "mail">> =>
  authority?.kind === "unattended" && authority.mail !== undefined;

/** `mailFed`, by someone not proven to be a member: a person approves whatever it reads or changes, at every level. */
export const strangerMail = (authority: RunAuthority | null): boolean => mailFed(authority) && !authority.memberId;

/** The one outside conversation a run an app's message started relays (`MessageRoot` `app`); null for any other run. */
export async function appConversationOfRun(db: Executor, orgId: string, runId: string): Promise<string | null> {
  if (!UUID.test(runId)) return null;
  const [run] = await db
    .select({ triggerMessageId: agentRuns.triggerMessageId })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
  const root = run ? await messageRoot(db, orgId, run.triggerMessageId) : null;
  return root?.kind === "app" ? root.conversation : null;
}

/** `runAuthorityById` of a run already read: its trigger and `background` never change, who wrote into it is read now. */
export async function authorityOfRun(
  db: Executor,
  { id, orgId, triggerMessageId, background }: Pick<AuthorityRun, "id" | "orgId" | "triggerMessageId" | "background">,
): Promise<RunAuthority> {
  const authority = await runAuthority(db, { id, orgId, triggerMessageId, background });
  const steerable =
    authority.kind === "unattended"
      ? authority.reason !== "app" && !fedByWebhook(authority) && !fedByInbound(authority)
      : authority.kind === "person" && Boolean(authority.answerOnly);
  if (!steerable) return authority;
  // `steeredBy` (read off the run's state copy) only for a run no person is behind yet, or only to answer.
  const [steered] = await db
    .select({ transcript: transcriptKeys("steeredBy") })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, id)));
  const steeredBy = steeredByOf(steered?.transcript);
  return steeredBy ? steeredAuthority(db, { id, orgId }, steeredBy, null) : authority;
}

/** Who is behind a run, by its id (the tool context's `runId`); unattended when the run is gone. */
export async function runAuthorityById(db: Executor, orgId: string, runId: string): Promise<RunAuthority> {
  if (!UUID.test(runId)) return { kind: "unattended", personId: null, reason: "agent" };
  const [run] = await db
    .select({
      id: agentRuns.id,
      orgId: agentRuns.orgId,
      triggerMessageId: agentRuns.triggerMessageId,
      background: agentRuns.background,
    })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
  return run ? authorityOfRun(db, run) : { kind: "unattended", personId: null, reason: "agent" };
}

/**
 * Who answers for a run's requests (approvals, questions, failures): the person behind it, else the
 * routine's creator. Null for an unattended run: the caller falls back to the agent's owner (`agentOwnerIds`).
 */
export const accountablePerson = (authority: RunAuthority): string | null =>
  authority.kind === "person"
    ? authority.personId
    : authority.kind === "routine"
      ? (authority.brief?.creatorUserId ?? null)
      : null;

/**
 * Whom a run serves (ADR 0053 §9, addendum of 2026-12-10): `person:<id>` for a person's request (through any chain of
 * agents); for a routine's work and what it woke, the routine, and with its webhook calls grouped (ADR 0106, "Group
 * calls by") the routine and that group, so each outside conversation is its own; an integration app's message, the
 * app and the conversation it relays (ADR 0251); `agent:<conversation>` for the agent's own work nobody is behind (a
 * GitHub event from outside, what the agent started alone), one per conversation it started in; `mission:<id>` for an
 * open mission's work in its home thread, and for what its owner or a deciding participant writes there. Nothing joins,
 * steers into or is answered by a run of another principal: the agent works on it in a run of its own. Null when it
 * can't be read (a broken chain, a routine's brief gone) or whoever wrote the email has left the workspace: such a
 * message joins nothing and nothing joins such a run.
 *
 * `origin`: a person's principal also names who may read where their request started (`person:<id>@<audience>`,
 * `audienceOf`), for the agents' DM, where one consulted run answers every question it read: a private channel's
 * question and a public one's of the same person, or a confidential thread's and its channel's, each get their own.
 */
export async function messagePrincipal(
  db: Executor,
  orgId: string,
  messageId: string,
  options: PrincipalOptions = {},
): Promise<string | null> {
  const root = await readRoot(db, orgId, messageId);
  if (!root) return null;
  if (root.kind === "person") {
    const mission = root.at ? await missionPrincipal(db, orgId, root.at, root.personId) : null;
    if (mission) return mission;
    return options.origin && root.at
      ? `person:${root.personId}@${await audienceOf(db, orgId, root.at)}`
      : `person:${root.personId}`;
  }
  if (root.kind === "agent") {
    if (!root.at) return null;
    return (await missionPrincipal(db, orgId, root.at, null)) ?? `agent:${conversationOf(root.at)}`;
  }
  if (root.kind === "app") {
    // The run of a member who has left is a stranger's: no email of the members still there joins it.
    if (await mailWriterLeft(db, orgId, root)) return null;
    return `app:${root.appId}:${root.conversation}`;
  }
  const brief = await feedingBrief(db, orgId, root);
  if (!brief || !UUID.test(brief.routineRunId)) return null;
  const [fired] = await db
    .select({ line: sql<string | null>`${routineRuns.event}->>'line'` })
    .from(routineRuns)
    .where(and(eq(routineRuns.orgId, orgId), eq(routineRuns.id, brief.routineRunId)));
  if (!fired) return null;
  // The group is text from outside: JSON keeps one group's value from reading as another's.
  return fired.line ? `routine:${brief.routineId}:${JSON.stringify(fired.line)}` : `routine:${brief.routineId}`;
}

export type PrincipalOptions = { origin?: boolean };

/**
 * Who may read where a root message is: its channel, or, in a confidential thread (ADR 0190), that thread alone, whose
 * words stay there.
 */
async function audienceOf(db: Executor, orgId: string, at: RootAt) {
  const thread = at.threadId ?? at.messageId;
  return (await threadIsConfidential(db, orgId, thread)) ? `${at.channelId}:${thread}` : at.channelId;
}

/**
 * `mission:<id>` when `at` is inside an open mission's home thread (not its first message, which started it) and
 * nobody is behind it (`personId` null: the mission's own notices and turns), or the person is its owner or decides in
 * it (`missionRole`): their words there steer the mission's turn. Null otherwise.
 */
export async function missionPrincipal(
  db: Executor,
  orgId: string,
  at: Pick<RootAt, "channelId" | "threadId">,
  personId: string | null,
) {
  if (!at.threadId) return null;
  const [mission] = await db
    .select({ id: missions.id, ownerId: missions.ownerId })
    .from(missions)
    .where(
      and(
        eq(missions.orgId, orgId),
        eq(missions.channelId, at.channelId),
        eq(missions.threadRootId, at.threadId),
        inArray(missions.status, [...OPEN_MISSION_STATUSES]),
      ),
    );
  if (!mission) return null;
  return personId === null || (await actsInMission(db, mission, personId)) ? `mission:${mission.id}` : null;
}

/** Whether the person owns the mission or decides in it (`missionRole` owner or `decide`). */
async function actsInMission(db: Executor, mission: { id: string; ownerId: string | null }, personId: string) {
  if (mission.ownerId === personId) return true;
  const [p] = await db
    .select({ role: missionParticipants.role })
    .from(missionParticipants)
    .where(and(eq(missionParticipants.missionId, mission.id), eq(missionParticipants.userId, personId)));
  return p?.role === "decide";
}

/**
 * Whom a run serves (`messagePrincipal` of its trigger). One a person wrote into while nobody was behind it
 * (`steeredBy`) serves two: null, unless its chain roots in that person anyway, or it is a mission's turn and they
 * own the mission or decide in it.
 */
export async function runPrincipal(
  db: Executor,
  orgId: string,
  runId: string,
  options: PrincipalOptions = {},
): Promise<string | null> {
  if (!UUID.test(runId)) return null;
  const [run] = await db
    .select(principalColumns)
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, runId)));
  return run ? principalOfRun(db, orgId, run, options) : null;
}

/** What `principalOfRun` reads of a run, in its place in a select. */
export const principalColumns = { triggerMessageId: agentRuns.triggerMessageId, steered: transcriptKeys("steeredBy") };

/** `runPrincipal` of a run already read (`principalColumns`). */
export async function principalOfRun(
  db: Executor,
  orgId: string,
  run: { triggerMessageId: string; steered: Record<string, unknown> | null },
  options: PrincipalOptions = {},
): Promise<string | null> {
  const principal = await messagePrincipal(db, orgId, run.triggerMessageId, options);
  const steeredBy = steeredByOf(run.steered);
  if (!steeredBy || principal === null) return principal;
  if (principal === `person:${steeredBy}` || principal.startsWith(`person:${steeredBy}@`)) return principal;
  if (principal.startsWith("mission:")) {
    const [mission] = await db
      .select({ id: missions.id, ownerId: missions.ownerId })
      .from(missions)
      .where(and(eq(missions.orgId, orgId), eq(missions.id, principal.slice("mission:".length))));
    if (mission && (await actsInMission(db, mission, steeredBy))) return principal;
  }
  return null;
}

/** Whether `messageId` is for the principal run `runId` serves: both read, and the same. */
export async function samePrincipal(
  db: Executor,
  orgId: string,
  messageId: string,
  runId: string,
  options: PrincipalOptions = {},
) {
  const ofMessage = await messagePrincipal(db, orgId, messageId, options);
  return ofMessage !== null && ofMessage === (await runPrincipal(db, orgId, runId, options));
}
