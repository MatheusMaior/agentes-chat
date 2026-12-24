import { and, desc, type Executor, eq, gt, isNull, rowsOf, type SQL, schema, sql } from "@agenteschat/db";
import { messageRoot, samePrincipal, UUID } from "./authority";
import { CONFIDENTIAL_STUB, confidentialThreadSql } from "./confidential";
import { ago, cutText, fromNow } from "./format";
import { messageLink } from "./message-links";
import { type AgentRun, replyThreadOf } from "./runs";
import { channelReaderSql, everyReaderSql } from "./task-access";
import type { ToolContext } from "./tools/types";

const { agentQuestions, agents, approvals, browserHandoffs, channels, contextProposals, messages, secretRequests } =
  schema;

/** How far back a change the agent proposed still counts as waiting on a person here. */
const OPEN_CHANGE_DAYS = 30;

/**
 * A request for a person an agent made and nobody answered yet: help on one of its screens, a secret, a question, or a
 * change it proposed (settings, apps, instructions) that waits on a person's click, in whichever conversation.
 */
export interface OpenRequest {
  id: string;
  kind: "browser" | "desktop" | "secret" | "question" | "change" | "approval";
  /** What it asked, in its words. */
  what: string;
  runId: string | null;
  channelName: string;
  channelKind: string;
  createdAt: Date;
}

type Caller = AgentRun | ToolContext;

// The prompt, listing and execution must agree. Two jobs can ask on the same timeline. Only the job
// itself or a reply addressed to it may take back one of its requests. A new ordinary turn can still
// retire an ordinary request here. A run keeps its own detached requests if its destination changes.
function requestHere(caller: Caller, askedBy: SQL, thread: SQL, card?: SQL) {
  const { orgId } = caller;
  const id = "runId" in caller ? caller.runId : caller.id;
  const runId = UUID.test(id) ? id : null;
  // Quoting someone else's work in a channel doesn't give the speaker control of its requests.
  const job = (run: SQL, actor = false) => sql`(select coalesce(r.work_id::text, ${
    actor
      ? sql`case when t.meta->>'replyToWorkId' is null then null
        when exists (select 1 from ${schema.agentWorks} w
          where w.org_id = t.org_id and w.id::text = t.meta->>'replyToWorkId'
            and w.agent_id = r.agent_id and w.channel_id = r.channel_id and w.requested_by_user_id = t.author_user_id
            and t.author_type = 'person' and t.deleted_at is null and w.finished_at is null)
        then t.meta->>'replyToWorkId' else 'unauthorized' end`
      : sql`t.meta->>'replyToWorkId'`
  })
    from ${schema.agentRuns} r join ${messages} t on t.org_id = r.org_id and t.id = r.trigger_message_id
    where r.org_id = ${orgId}::uuid and r.id = ${run})`;
  const sameCard = card
    ? sql`and (${card} is null or exists (select 1 from ${messages} c
        where c.org_id = ${orgId}::uuid and c.id = ${card} and c.channel_id = ${caller.channelId}::uuid
          and c.deleted_at is null and c.thread_id is not distinct from ${thread}))`
    : sql``;
  return sql`(${askedBy} = ${runId}::uuid or (
    ${thread} is not distinct from ${replyThreadOf(caller)}::uuid ${sameCard}
    and ${job(askedBy)} is not distinct from ${job(sql`${runId}::uuid`, true)}
  ))`;
}

/** Asked help counts only while nobody took control. The prompt and withdraw_request also select the destination. */
function openRequestQueries(db: Executor, caller: Caller) {
  const { orgId, agentId, channelId } = caller;
  const now = new Date();
  const place = { channelName: channels.name, channelKind: channels.kind };
  return {
    handoffs: db
      .select({
        id: browserHandoffs.id,
        kind: sql<OpenRequest["kind"]>`${browserHandoffs.screen}::text`.as("kind"),
        what: sql<string>`${browserHandoffs.instructions}`.as("what"),
        runId: sql<string | null>`${browserHandoffs.runId}`.as("run_id"),
        createdAt: browserHandoffs.createdAt,
        ...place,
      })
      .from(browserHandoffs)
      .innerJoin(messages, and(eq(messages.orgId, browserHandoffs.orgId), eq(messages.id, browserHandoffs.id)))
      .innerJoin(channels, eq(channels.id, messages.channelId))
      .where(
        and(
          eq(browserHandoffs.orgId, orgId),
          eq(browserHandoffs.agentId, agentId),
          eq(messages.channelId, channelId),
          isNull(messages.deletedAt),
          requestHere(caller, sql`${browserHandoffs.runId}`, sql`${messages.threadId}`),
          eq(browserHandoffs.kind, "ask"),
          sql`(${browserHandoffs.status} = 'pending' or (${browserHandoffs.status} = 'active' and ${browserHandoffs.controllerUserId} is null))`,
          gt(browserHandoffs.expiresAt, now),
        ),
      ),
    secrets: db
      .select({
        id: secretRequests.id,
        kind: sql<OpenRequest["kind"]>`'secret'`.as("kind"),
        what: sql<string>`${secretRequests.name} || ': ' || ${secretRequests.purpose}`.as("what"),
        runId: sql<string | null>`${secretRequests.runId}`.as("run_id"),
        createdAt: secretRequests.createdAt,
        ...place,
      })
      .from(secretRequests)
      .innerJoin(channels, eq(channels.id, secretRequests.channelId))
      .where(
        and(
          eq(secretRequests.orgId, orgId),
          eq(secretRequests.agentId, agentId),
          eq(secretRequests.channelId, channelId),
          requestHere(
            caller,
            sql`${secretRequests.runId}`,
            sql`${secretRequests.threadId}`,
            sql`${secretRequests.messageId}`,
          ),
          eq(secretRequests.status, "pending"),
          gt(secretRequests.expiresAt, now),
        ),
      ),
    questions: db
      .select({
        id: agentQuestions.id,
        kind: sql<OpenRequest["kind"]>`'question'`.as("kind"),
        // Keep confidential question text off the general request list (ADR 0190).
        what: sql<string>`case when ${confidentialThreadSql(sql`${agentQuestions.orgId}`, sql`${agentQuestions.threadId}`)}
          then ${CONFIDENTIAL_STUB} else ${agentQuestions.text} end`.as("what"),
        runId: sql<string | null>`${agentQuestions.runId}`.as("run_id"),
        createdAt: agentQuestions.createdAt,
        ...place,
      })
      .from(agentQuestions)
      .innerJoin(channels, eq(channels.id, agentQuestions.channelId))
      .where(
        and(
          eq(agentQuestions.orgId, orgId),
          eq(agentQuestions.agentId, agentId),
          eq(agentQuestions.channelId, channelId),
          requestHere(
            caller,
            sql`${agentQuestions.runId}`,
            sql`${agentQuestions.threadId}`,
            sql`${agentQuestions.messageId}`,
          ),
          eq(agentQuestions.status, "open"),
          gt(agentQuestions.expiresAt, now),
        ),
      ),
    /** Its approval cards asked in this conversation: `openApprovalsOf` lists them, with the workspace's others. */
    approvals: db
      .select({
        id: approvals.id,
        kind: sql<OpenRequest["kind"]>`'approval'`.as("kind"),
        what: sql<string>`${approvals.title}`.as("what"),
        runId: sql<string | null>`${approvals.runId}`.as("run_id"),
        createdAt: approvals.createdAt,
        ...place,
      })
      .from(approvals)
      .innerJoin(messages, and(eq(messages.orgId, approvals.orgId), eq(messages.id, approvals.messageId)))
      .innerJoin(channels, eq(channels.id, approvals.channelId))
      .where(
        and(
          eq(approvals.orgId, orgId),
          eq(approvals.agentId, agentId),
          eq(approvals.channelId, channelId),
          requestHere(caller, sql`${approvals.runId}`, sql`${messages.threadId}`),
          eq(approvals.status, "pending"),
          gt(approvals.expiresAt, now),
        ),
      ),
    // Waiting for a person's click: not decided yet, or left out by the review for a person to apply (`leftOutByReview`).
    changes: db
      .select({
        id: contextProposals.id,
        kind: sql<OpenRequest["kind"]>`'change'`.as("kind"),
        what: sql<string>`${contextProposals.target}::text || coalesce(' of ' || ${agents.name}, '')`.as("what"),
        runId: sql<string | null>`null::uuid`.as("run_id"),
        createdAt: contextProposals.createdAt,
        // No one conversation: its card goes where it was asked (null, which a union with the enum takes).
        channelName: sql<string>`null`.as("channel_name"),
        channelKind: sql<(typeof channels.$inferSelect)["kind"]>`null`.as("channel_kind"),
      })
      .from(contextProposals)
      .leftJoin(agents, eq(agents.id, contextProposals.agentId))
      .where(
        and(
          eq(contextProposals.orgId, orgId),
          eq(contextProposals.proposedByAgentId, agentId),
          openChangeSql,
          gt(contextProposals.createdAt, new Date(now.getTime() - OPEN_CHANGE_DAYS * 86_400_000)),
        ),
      ),
  };
}

/** A proposal that still waits on a person: undecided, or left out by its review for whoever may to apply. */
export const openChangeSql = sql`(${contextProposals.status} = 'pending' or (${contextProposals.status} = 'rejected'
  and ${contextProposals.decidedByUserId} is null and ${contextProposals.review} is not null
  and cardinality(${contextProposals.itemIds}) = 0))`;

/**
 * A request a run waits on for an answer (help, a secret, a question): not a proposed change, which no run waits on,
 * nor an approval, which is a decision.
 */
export type AskRequest = OpenRequest & { kind: Exclude<OpenRequest["kind"], "change" | "approval"> };
export const isAsk = (r: OpenRequest): r is AskRequest => r.kind !== "change" && r.kind !== "approval";

/**
 * Whether the agent has any open request in this conversation: one query, asked on every tool listing. For an email's
 * run it may be one that run can't take back (`askedHere`).
 */
export async function hasOpenRequest(db: Executor, caller: Caller) {
  const q = openRequestQueries(db, caller);
  const [row] = rowsOf<{ open: boolean }>(
    await db.execute(
      sql`select (exists(${q.handoffs}) or exists(${q.secrets}) or exists(${q.questions}) or exists(${q.changes})
        or exists(${q.approvals})) as open`,
    ),
  );
  return row?.open === true;
}

/** The agent's open requests in this conversation (`openRequestQueries`), oldest first. */
export async function openRequestsOf(db: Executor, caller: Caller): Promise<OpenRequest[]> {
  // One statement: it is read before the model call on every turn with tools (packages/engine/test/budget-queries).
  const q = openRequestQueries(db, caller);
  const rows = await q.handoffs.unionAll(q.secrets).unionAll(q.questions).unionAll(q.changes);
  return (await askedHere(db, caller, rows)).sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/**
 * An email's run, a teammate's it asked included, has only what its own conversation asked for: whoever wrote may not
 * have the agent take back anything else. A proposed change names no run, so it has none.
 */
async function askedHere(db: Executor, caller: Caller, rows: OpenRequest[]) {
  const { orgId, triggerMessageId } = caller;
  const root = rows.length > 0 ? await messageRoot(db, orgId, triggerMessageId) : null;
  if (root?.kind !== "app" || !root.mail) return rows;
  const own = "runId" in caller ? caller.runId : caller.id;
  const its = await Promise.all(
    rows.map((r) => r.runId !== null && (r.runId === own || samePrincipal(db, orgId, triggerMessageId, r.runId))),
  );
  return rows.filter((_, i) => its[i]);
}

/** One of the agent's open requests `withdraw_request` may take back from this conversation. */
export async function openRequestHere(db: Executor, caller: Caller, id: string): Promise<OpenRequest | undefined> {
  const cards = await askedHere(db, caller, await openRequestQueries(db, caller).approvals);
  return [...(await openRequestsOf(db, caller)), ...cards].find((r) => r.id === id);
}

const KIND_TEXT: Record<OpenRequest["kind"], string> = {
  browser: "help in your browser",
  desktop: "help on your desktop",
  secret: "a secret",
  question: "a question",
  change: "a change you proposed, waiting for a person's click",
  approval: "an approval",
};

/** One request as the agent reads it: id, what, where (a proposed change has no one place: its card goes where asked). */
export const openRequestLine = (r: OpenRequest) =>
  `- ${r.id}: ${KIND_TEXT[r.kind]}, "${cutText(r.what, 200)}"${
    r.kind === "change" ? "" : `, ${r.channelKind === "dm" ? "in a DM" : `in #${r.channelName}`}`
  }`;

export const WITHDRAW_REQUEST_TOOL = "withdraw_request";

export const WITHDRAW_RULE =
  "When the person picks another way, the need goes away, or you got what you needed another way, withdraw the request at once with `withdraw_request`: people stop waiting on it.";

/** An approval card the agent asked for and nobody decided yet, anywhere in the workspace. */
export interface OpenApproval {
  id: string;
  title: string;
  tool: string;
  channelName: string;
  channelKind: string;
  /** The decision card may be inside a thread even if its channel is a DM. */
  inThread: boolean;
  /** The card's permalink; null for a card with no message. */
  link: string | null;
  createdAt: Date;
  expiresAt: Date;
  /**
   * False when its thread is confidential (ADR 0190), or when someone who reads this run's conversation may not read
   * the one it was asked in (ADR 0017), or when no person reads this one (what is said there may reach whoever joins
   * later): then only that a card waits is said, not what or where.
   */
  shown: boolean;
  /** Asked in this conversation: the agent may take it back from here, by its id. */
  here: boolean;
}

/** The most approval cards the block lists; it reads one more to say older ones wait too. */
export const MAX_OPEN_APPROVALS = 8;

/**
 * The agent's own pending approval cards across the workspace, newest first: one statement on the approvals'
 * `(org_id, status, created_at)` index. Whether each may be described here is decided in it too, for the few rows read.
 */
export async function openApprovalsOf(
  db: Executor,
  orgId: string,
  agentId: string,
  channelId: string,
  caller?: Caller,
): Promise<OpenApproval[]> {
  const rows = await db
    .select({
      id: approvals.id,
      title: approvals.title,
      tool: approvals.tool,
      channelId: approvals.channelId,
      messageId: approvals.messageId,
      threadId: messages.threadId,
      channelName: channels.name,
      channelKind: channels.kind,
      createdAt: approvals.createdAt,
      expiresAt: approvals.expiresAt,
      shown: sql<boolean>`(not ${confidentialThreadSql(sql`${approvals.orgId}`, sql`${approvals.threadRootId}`)}
        and (${approvals.channelId} = ${channelId}::uuid
          or (${channels.kind} = 'channel' and ${channels.visibility} = 'public')
          or (exists (select 1 from ${everyReaderSql(sql`${orgId}::uuid`, sql`${channelId}::uuid`)} h)
            and not exists (select 1 from ${everyReaderSql(sql`${orgId}::uuid`, sql`${channelId}::uuid`)} h
              where not ${channelReaderSql(sql`${approvals.channelId}`, sql`h.user_id`)}))))`,
      here: caller
        ? sql<boolean>`(${approvals.channelId} = ${channelId}::uuid
            and ${requestHere(caller, sql`${approvals.runId}`, sql`${messages.threadId}`)})`
        : sql<boolean>`false`,
    })
    .from(approvals)
    .innerJoin(channels, eq(channels.id, approvals.channelId))
    .leftJoin(messages, and(eq(messages.orgId, approvals.orgId), eq(messages.id, approvals.messageId)))
    .where(
      and(
        eq(approvals.orgId, orgId),
        eq(approvals.status, "pending"),
        eq(approvals.agentId, agentId),
        gt(approvals.expiresAt, new Date()),
      ),
    )
    .orderBy(desc(approvals.createdAt))
    .limit(MAX_OPEN_APPROVALS + 1);
  return rows.map(({ channelId: cid, messageId, threadId, ...r }) => ({
    ...r,
    shown: r.shown === true,
    here: r.here === true,
    inThread: threadId !== null && threadId !== messageId,
    link: messageId ? messageLink(orgId, { id: messageId, channelId: cid, threadId }) : null,
  }));
}

/** One card as the agent reads it: what, where, when; a hidden one only that it waits. */
export function openApprovalLine(a: OpenApproval, now = Date.now()) {
  const when = `asked ${ago(a.createdAt, now)}, expires ${fromNow(a.expiresAt, now)}`;
  if (!a.shown) return `- a card in a private conversation, ${when}`;
  const where =
    a.channelKind === "dm"
      ? a.inThread
        ? "in a DM thread"
        : "in a DM"
      : a.inThread
        ? `in a thread in #${a.channelName}`
        : `in #${a.channelName}`;
  return `- ${a.here ? `${a.id}: ` : ""}"${cutText(a.title, 200)}" (\`${a.tool}\`), ${where}${a.link ? ` (${a.link})` : ""}, ${when}`;
}

/** "# Your open requests", read every turn; null with none. */
export function openRequestsBlock(rows: OpenRequest[], cards: OpenApproval[] = [], now = Date.now()): string | null {
  if (rows.length === 0 && cards.length === 0) return null;
  return [
    "# Your open requests",
    ...(rows.length > 0
      ? ["What you asked people for and nobody answered yet:", ...rows.map(openRequestLine), WITHDRAW_RULE]
      : []),
    ...(cards.length > 0
      ? [
          "Your approval cards nobody decided yet, in the whole workspace, newest first. A person decides each on its card and it expires by itself: when someone asks about one, point to it instead of asking for the same action again.",
          ...(cards.some((c) => c.shown && c.here)
            ? [
                "One with an id was asked here: when the person no longer wants it, take it back with `withdraw_request`.",
              ]
            : []),
          ...cards.slice(0, MAX_OPEN_APPROVALS).map((a) => openApprovalLine(a, now)),
          ...(cards.length > MAX_OPEN_APPROVALS ? ["- and older ones"] : []),
        ]
      : []),
  ].join("\n");
}

/**
 * What a run reads, once, when it reached its answer with requests it made and stopped waiting on still open (a
 * person wrote meanwhile and it went on): it withdraws what it no longer needs, deterministically, without a judge.
 * "" with none.
 */
export function openRequestNudge(rows: OpenRequest[]): string {
  if (rows.length === 0) return "";
  return [
    "Your answer was posted. These requests of yours are still open, and people still see them waiting:",
    ...rows.map(openRequestLine),
    "If you no longer need one (the person chose another way, or you got it done otherwise), withdraw it now with `withdraw_request`. Either way, then end your turn without writing anything.",
  ].join("\n");
}

/** A wait that is help the agent withdrew: no result comes back for it. */
export async function isWithdrawnHandoff(db: Executor, orgId: string, waitId: string) {
  if (!UUID.test(waitId)) return false;
  const [row] = await db
    .select({ id: browserHandoffs.id })
    .from(browserHandoffs)
    .where(
      and(eq(browserHandoffs.orgId, orgId), eq(browserHandoffs.id, waitId), eq(browserHandoffs.status, "withdrawn")),
    );
  return Boolean(row);
}
