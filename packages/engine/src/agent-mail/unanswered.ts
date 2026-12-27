import { and, type Database, type Executor, eq, isNull, or, rowsOf, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { type Agent, getAgent } from "../agents";
import { strangerCardReader } from "../consultations";
import {
  type NotificationDeps,
  type NotificationLatest,
  type NotificationSource,
  notify,
  resolveNotifications,
  rewriteNotification,
} from "../notifications";
import { micros } from "../operator-paging";
import { getMembership } from "../organizations";
import { personLocale } from "../requester";
import { agentMailFor, currentAddress } from "./addresses";
import { LEFT_OUT, unansweredGroup } from "./limits";
import { isNewTo, readsEmail } from "./views";

/**
 * The one line in the inbox of who decides for an agent: how many conversations with somebody outside wait without an
 * answer because of whom the agent answers (ADR 0333). Read from the emails each time, so it says what is true now
 * whatever moved it, and whoever moves it only has to call `tellUnanswered`.
 */

const { agentMailItems, agentMailReads, notifications } = schema;

/** Two of these at once may cross: each looks again after what it wrote, and the last one is right. */
const LOOKS = 3;

/** Who the line is for: whom the agent's cards about strangers' email go to, if they may read its email. */
async function readerOf(
  db: Database,
  orgId: string,
  agentId: string,
): Promise<{ agent: Agent; userId: string } | null> {
  if (!agentMailFor(orgId)) return null;
  const agent = await getAgent(db, orgId, agentId);
  if (!agent || agent.archivedAt || !(await currentAddress(db, agentId))?.enabled) return null;
  const userId = await strangerCardReader(db, orgId, agent, async (id) =>
    readsEmail(agent, id, await getMembership(db, id, orgId)),
  );
  return userId ? { agent, userId } : null;
}

type Waiting = { count: number; threadId: string | null; upTo: string | null };

/**
 * The conversations with an email left out that this person hasn't read and nothing has answered. One marked unread by
 * hand isn't among them: it was read. `upTo`: when the newest of those emails came in.
 */
async function waitingFor(db: Executor, { id: agentId, orgId }: Agent, userId: string): Promise<Waiting> {
  const i = agentMailItems;
  const found = await db.execute(sql`select count(distinct i.thread_id)::int as count,
      (array_agg(i.thread_id order by i.stored_at desc))[1] as "threadId", ${micros(sql`max(i.stored_at)`)} as "upTo"
    from ${i} i left join ${agentMailReads} r on r.thread_id = i.thread_id and r.user_id = ${userId}
    where i.agent_id = ${agentId} and i.stored_at is not null and i.state = 'received' and i.run_id is null
      and ${LEFT_OUT} = any(i.flags) and ${isNewTo(userId, orgId)}
      and not exists (select 1 from ${i} o where o.thread_id = i.thread_id and o.direction = 'out'
        and o.state not in ('sending', 'failed') and (o.answers_id = i.id or o.at >= i.at))`);
  return rowsOf<Waiting>(found)[0] ?? { count: 0, threadId: null, upTo: null };
}

/**
 * Makes the agent's line say what is so now: written, changed or taken away. A new one only for an email that came in
 * after all that the last one of theirs counted, so what somebody read or put aside never brings it back.
 */
export async function tellUnanswered(deps: NotificationDeps, orgId: string, agentId: string): Promise<void> {
  for (let look = 0; look < LOOKS && (await settle(deps, orgId, agentId)); look++);
}

/** One look; returns whether it wrote anything. */
async function settle(deps: NotificationDeps, orgId: string, agentId: string): Promise<boolean> {
  const { db } = deps;
  const groupKey = unansweredGroup(agentId);
  const reader = await readerOf(db, orgId, agentId);
  const now = reader && { ...reader, ...(await waitingFor(db, reader.agent, reader.userId)) };
  const rows = await db
    .select()
    .from(notifications)
    .where(
      and(
        eq(notifications.orgId, orgId),
        eq(notifications.groupKey, groupKey),
        or(isNull(notifications.doneAt), eq(notifications.userId, reader?.userId ?? "")),
      ),
    )
    .orderBy(sql`${notifications.createdAt} desc, ${notifications.id} desc`);
  const open = rows.filter((row) => !row.doneAt);
  const theirs = now?.count ? open.find((row) => row.userId === now.userId) : undefined;
  const over = open.filter((row) => row !== theirs).map((row) => row.id);
  if (over.length > 0) await resolveNotifications(deps, orgId, { ids: over });
  if (!now?.count || !now.upTo) return over.length > 0;

  const { agent, userId, count, threadId, upTo } = now;
  const last = rows.find((row) => row.userId === userId);
  const told = String((last?.latest as NotificationLatest | undefined)?.upTo ?? "");
  const isNews = upTo > told;
  const source: NotificationSource = { agentId, ...(count === 1 && threadId ? { mailThreadId: threadId } : {}) };
  const latest: NotificationLatest = {
    text: serverText(await personLocale(db, userId), "agentEmail.unansweredNotice", {
      name: agent.name,
      count: String(count),
    }),
    upTo: isNews ? upTo : told,
  };
  if (theirs) {
    const same = theirs.count === count && theirs.source.mailThreadId === source.mailThreadId;
    if (same && !isNews) return over.length > 0;
    await rewriteNotification(deps, theirs.id, { count, source, latest, unread: isNews, quiet: true });
    return true;
  }
  if (!isNews) return over.length > 0;
  const [made] = await notify(deps, {
    orgId,
    userIds: [userId],
    kind: "mail_unanswered",
    groupKey,
    actor: { type: "agent", id: agentId },
    source,
    latest,
    quiet: true,
  });
  if (made && count > 1) await rewriteNotification(deps, made.id, { count, source, latest, quiet: true });
  return true;
}

/** `tellUnanswered` where a line is there to change, for what happens often and seldom has one. */
export async function settleUnanswered(deps: NotificationDeps, orgId: string, agentId: string): Promise<void> {
  const [open] = await deps.db
    .select({ id: notifications.id })
    .from(notifications)
    .where(
      and(
        eq(notifications.kind, "mail_unanswered"),
        eq(notifications.groupKey, unansweredGroup(agentId)),
        isNull(notifications.doneAt),
      ),
    )
    .limit(1);
  if (open) await tellUnanswered(deps, orgId, agentId);
}

/**
 * Every line that is open, looked at again: whoever decides for an agent, or may read its email, changes in many places
 * that know nothing of it, and so does what is kept of the emails. Returns how many there were.
 */
export async function settleAllUnanswered(deps: NotificationDeps): Promise<number> {
  // ponytail: a few queries for each open line every pass; one query for all of them once servers have thousands.
  const open = await deps.db
    .selectDistinct({ orgId: notifications.orgId, agentId: sql<string>`${notifications.source}->>'agentId'` })
    .from(notifications)
    .where(and(eq(notifications.kind, "mail_unanswered"), isNull(notifications.doneAt)));
  for (const { orgId, agentId } of open) await tellUnanswered(deps, orgId, agentId);
  return open.length;
}
