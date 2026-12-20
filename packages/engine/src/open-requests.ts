import { and, desc, type Executor, eq, gt, rowsOf, schema, sql } from "@agenteschat/db";
import { UUID } from "./authority";
import { CONFIDENTIAL_STUB, confidentialThreadSql } from "./confidential";
import { ago, cutText, fromNow } from "./format";
import { messageLink } from "./message-links";
import { channelReaderSql, everyReaderSql } from "./task-access";

const { agentQuestions, approvals, browserHandoffs, channels, messages, secretRequests } = schema;

/** A request for a person an agent made and nobody answered yet: help on one of its screens, a secret, a question. */
export interface OpenRequest {
  id: string;
  kind: "browser" | "desktop" | "secret" | "question";
  /** What it asked, in its words. */
  what: string;
  runId: string | null;
  channelName: string;
  channelKind: string;
  createdAt: Date;
}

/**
 * The agent's open requests in one conversation: asked help counts only while nobody took control (then it is the
 * person's turn, not the agent's to take back). Scoped to the run's channel, like its other blocks: another
 * conversation's requests are neither listed nor withdrawable from here (people there may not see this one).
 */
function openRequestQueries(db: Executor, orgId: string, agentId: string, channelId: string) {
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
          eq(secretRequests.status, "pending"),
          gt(secretRequests.expiresAt, now),
        ),
      ),
    questions: db
      .select({
        id: agentQuestions.id,
        kind: sql<OpenRequest["kind"]>`'question'`.as("kind"),
        // Asked in a confidential thread (ADR 0190): its words stay there, and this block is read in every thread.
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
          eq(agentQuestions.status, "open"),
          gt(agentQuestions.expiresAt, now),
        ),
      ),
  };
}

/** Whether the agent has any open request in this conversation: one query, asked on every tool listing. */
export async function hasOpenRequest(db: Executor, orgId: string, agentId: string, channelId: string) {
  const q = openRequestQueries(db, orgId, agentId, channelId);
  const [row] = rowsOf<{ open: boolean }>(
    await db.execute(sql`select (exists(${q.handoffs}) or exists(${q.secrets}) or exists(${q.questions})) as open`),
  );
  return row?.open === true;
}

/** The agent's open requests in this conversation (`openRequestQueries`), oldest first. */
export async function openRequestsOf(
  db: Executor,
  orgId: string,
  agentId: string,
  channelId: string,
): Promise<OpenRequest[]> {
  // One statement: it is read before the model call on every turn with tools (packages/engine/test/budget-queries).
  const q = openRequestQueries(db, orgId, agentId, channelId);
  const rows = await q.handoffs.unionAll(q.secrets).unionAll(q.questions);
  return rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

const KIND_TEXT: Record<OpenRequest["kind"], string> = {
  browser: "help in your browser",
  desktop: "help on your desktop",
  secret: "a secret",
  question: "a question",
};

/** One request as the agent reads it: id, what, where. */
export const openRequestLine = (r: OpenRequest) =>
  `- ${r.id}: ${KIND_TEXT[r.kind]}, "${cutText(r.what, 200)}", ${r.channelKind === "dm" ? "in a DM" : `in #${r.channelName}`}`;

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
    link: messageId ? messageLink(orgId, { id: messageId, channelId: cid, threadId }) : null,
  }));
}

/** One card as the agent reads it: what, where, when; a hidden one only that it waits. */
export function openApprovalLine(a: OpenApproval, now = Date.now()) {
  const when = `asked ${ago(a.createdAt, now)}, expires ${fromNow(a.expiresAt, now)}`;
  if (!a.shown) return `- a card in a private conversation, ${when}`;
  const where = a.channelKind === "dm" ? "in a DM" : `in #${a.channelName}`;
  return `- "${cutText(a.title, 200)}" (\`${a.tool}\`), ${where}${a.link ? ` (${a.link})` : ""}, ${when}`;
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
