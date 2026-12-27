import { and, type Database, desc, eq, gt, inArray, isNull, schema, sql } from "@agenteschat/db";
import { agentsOnlyIn } from "./agent-work";
import { caches } from "./cache";
import { creditStopSql, wentOnSql, workStep } from "./runs";

const { agentRuns, agentRunSteps, messages } = schema;

/** How long a task that stopped for lack of credit is still offered to go on. */
export const CREDIT_STOP_MS = 7 * 24 * 3600_000;
/** Of the whole workspace's, the latest read; what one person sees of them has its own maximum (`taskManager`). */
const CREDIT_STOPS_MAX = 500;

/**
 * A routine's run goes on as "Run now", from the start: only the latest firing, and only when it had done nothing that
 * would be done twice (what a CLI did in its session leaves no step). An event's firing can't be repeated: its event
 * went with it. One a person turned off since stays off; a one-time routine is off once it fired.
 */
export const routineMayRunAgain = () => sql`(agent_runs.brain_session_id is null
  and not exists (select 1 from ${agentRunSteps} where ${agentRunSteps.runId} = agent_runs.id and ${workStep(false)})
  and exists (
    select 1 from routine_runs rr join routines rt on rt.id = rr.routine_id and rt.deleted_at is null
      and (rt.active or rt.paused_reason is not null or rt.trigger_type = 'once')
    where rr.agent_run_id = agent_runs.id and rr.trigger <> 'event' and rr.status not in ('reported', 'silent')
      and not exists (select 1 from routine_runs nx where nx.routine_id = rr.routine_id and nx.at > rr.at
        and (nx.agent_run_id is not null or nx.status = 'queued'))))`;

/** The message that asked is still there, and its agent ended no later turn well in that thread. */
const askStillStands = () => sql`(${messages.id} is not null and ${messages.deletedAt} is null
  and not exists (select 1 from agent_runs nx where nx.thread_root_id = agent_runs.thread_root_id
    and nx.agent_id = agent_runs.agent_id and nx.status = 'done' and nx.created_at > agent_runs.finished_at))`;

/** What tells one ask from another: the same words about another file or another quoted message ask something else. */
const ask = {
  channelId: messages.channelId,
  threadId: messages.threadId,
  userId: messages.authorUserId,
  words: sql<string | null>`md5(nullif(${messages.body}, ''))`,
  about: sql<string | null>`concat(${messages.meta}->'artifacts', ${messages.meta}->'replyTo')`,
};
type Ask = { [k in keyof typeof ask]: string | null };
const askKey = (a: Ask) => [a.channelId, a.threadId, a.userId, a.words, a.about].join("|");

type Stop = Ask & { askId: string; finishedAt: Date | null };
/**
 * The ones of these nobody asked again since they stopped: the same person, the same words in the same place (each
 * message of a main timeline is its own thread). Asked again, that ask's run is the one that stands. One read of their
 * channels since the oldest.
 */
async function notAskedAgain<T extends Stop>(db: Database, orgId: string, stops: T[]): Promise<T[]> {
  const asks = stops.filter((s) => s.channelId && s.userId && s.words);
  if (asks.length === 0) return stops;
  const all = (k: "channelId" | "userId" | "words") => [...new Set(asks.map((a) => a[k] as string))];
  const ended = (stop: Stop) => stop.finishedAt?.getTime() ?? 0;
  const later = await db
    .select({ ...ask, id: messages.id, at: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        inArray(messages.channelId, all("channelId")),
        gt(messages.createdAt, new Date(Math.min(...asks.map(ended)))),
        inArray(messages.authorUserId, all("userId")),
        inArray(ask.words, all("words")),
        isNull(messages.deletedAt),
      ),
    );
  const again = new Map<string, typeof later>();
  for (const message of later) {
    const same = again.get(askKey(message));
    if (same) same.push(message);
    else again.set(askKey(message), [message]);
  }
  return stops.filter((s) => !again.get(askKey(s))?.some((m) => m.id !== s.askId && m.at.getTime() > ended(s)));
}

/** Another agent asked it, or it was among agents alone: the one that asked heard it failed and went on without it. */
const betweenAgents = () => sql`(exists (select 1 from agent_consultations ac where ac.target_run_id = agent_runs.id)
  or exists (select 1 from channels c where c.id = agent_runs.channel_id and ${agentsOnlyIn("c")}))`;

/**
 * The workspace's runs that stopped for lack of credit and that a person's Continue can take on, the latest first. Not
 * one another run went on from, one of an archived agent or about a task finished since, nor a mission's turn (the
 * mission has its own way on).
 */
export const creditStops = (db: Database, orgId: string) =>
  caches.orgReads.getOrLoad(`${orgId}:credit-stops`, async () => {
    const rows = await db
      .select({
        ...ask,
        id: agentRuns.id,
        askId: agentRuns.triggerMessageId,
        background: agentRuns.background,
        finishedAt: agentRuns.finishedAt,
        // Asked of the rows read alone, after the limit.
        stands: sql<boolean>`case when agent_runs.background then ${routineMayRunAgain()} else ${askStillStands()} end`,
      })
      .from(agentRuns)
      .leftJoin(messages, and(eq(messages.orgId, agentRuns.orgId), eq(messages.id, agentRuns.triggerMessageId)))
      .where(
        and(
          eq(agentRuns.orgId, orgId),
          eq(agentRuns.status, "failed"),
          gt(agentRuns.finishedAt, new Date(Date.now() - CREDIT_STOP_MS)),
          creditStopSql(),
          sql`not ${wentOnSql(sql`agent_runs.id`)}`,
          sql`exists (select 1 from agents a where a.id = agent_runs.agent_id and a.archived_at is null)`,
          sql`not exists (select 1 from issues i where i.id = agent_runs.issue_id and i.status in ('done', 'canceled'))`,
          sql`(agent_runs.background or not (${betweenAgents()} or exists (select 1 from missions mi
            where mi.org_id = agent_runs.org_id and mi.thread_root_id = agent_runs.thread_root_id)))`,
        ),
      )
      .orderBy(desc(agentRuns.finishedAt))
      .limit(CREDIT_STOPS_MAX);
    const standing = rows.filter((r) => r.stands);
    const asked = await notAskedAgain(
      db,
      orgId,
      standing.filter((r) => !r.background),
    );
    const kept = new Set(asked.map((r) => r.id));
    return standing.filter((r) => r.background || kept.has(r.id)).map((r) => r.id);
  }) as Promise<string[]>;
