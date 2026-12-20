import { type Executor, rowsOf, type schema, sql } from "@agenteschat/db";
import { ago } from "./format";
import { channelReaderSql, everyReaderSql } from "./task-access";
import { quotedUntrusted } from "./untrusted";

/*
 * A code session in its people's other conversations (ADR 0215 §19): an agent's session is recalled, injected or
 * listed in another conversation only when everyone who may read that conversation (`everyReaderSql`: the whole
 * workspace for a public channel, ADR 0017) also reads the session. A session only its person reads reaches their DM
 * with the agent, and nowhere anyone else reads. Never for background runs, whose work goes on (`hand_off`) to
 * conversations other people read.
 */

/** One of an agent's code sessions everyone in a conversation also reads (`sessionsReadByAll`). */
export interface SessionReadByAll {
  channelId: string;
  rootMessageId: string;
  /** The session's own agent: an agent that is only a member helps there. */
  agentId: string;
  title: string;
  repo: string;
  branch: string | null;
  plan: schema.CodeSessionPlan | null;
  prNumber: number | null;
  files: number;
  added: number;
  removed: number;
  /** When its size (`files`, `added`, `removed`) was last counted; null: never. */
  statAt: Date | null;
  updatedAt: Date;
  /** Closed: its conversation is archived. */
  archived: boolean;
  /** A run in it is queued, running or waiting on an approval. */
  working: boolean;
}

interface SessionRow {
  channel_id: string;
  root_message_id: string;
  agent_id: string;
  title: string;
  repo: string;
  branch: string | null;
  plan: unknown;
  pr_number: number | null;
  files: number | string;
  added: number | string;
  removed: number | string;
  stat_at: Date | string | null;
  updated_at: Date | string;
  archived: boolean;
  working: boolean;
}

/**
 * The code sessions `agentId` is a member of (its own and those it helps in) whose readers include everyone who may
 * read `hereId` (ADR 0215 §19), newest first, at most `limit`; `open`: closed ones left out. None where no person reads
 * `hereId` (the agents' DM), and never `hereId` itself. A person removed from a session, or gone from the workspace,
 * stops counting at once: readers come from membership. Never for background runs.
 */
export async function sessionsReadByAll(
  db: Executor,
  orgId: string,
  agentId: string,
  hereId: string,
  options: { open?: boolean; limit: number },
): Promise<SessionReadByAll[]> {
  const org = sql`${orgId}::uuid`;
  const here = sql`${hereId}::uuid`;
  const rows = rowsOf<SessionRow>(
    await db.execute(sql`with here_readers as materialized ${everyReaderSql(org, here)}
      select cs.channel_id, cs.root_message_id, cs.agent_id, cs.title, cs.repo, cs.branch, cs.plan, cs.pr_number,
        cs.files, cs.added, cs.removed, cs.stat_at, cs.updated_at, cs.archived_at is not null as archived,
        exists (select 1 from agent_runs ar where ar.org_id = cs.org_id and ar.channel_id = cs.channel_id
          and ar.status in ('queued', 'running', 'waiting_approval')) as working
      from code_sessions cs
      join channels c on c.id = cs.channel_id and c.org_id = cs.org_id
      join channel_members am on am.channel_id = cs.channel_id and am.agent_id = ${agentId}::uuid
      where cs.org_id = ${org} and c.kind = 'code' and c.deleted_at is null and cs.channel_id <> ${here}
        ${options.open ? sql`and cs.archived_at is null` : sql``}
        and exists (select 1 from here_readers)
        and not exists (select 1 from here_readers h where not ${channelReaderSql(sql`cs.channel_id`, sql`h.user_id`)})
      order by cs.updated_at desc limit ${options.limit}`),
  );
  return rows.map((r) => ({
    channelId: r.channel_id,
    rootMessageId: r.root_message_id,
    agentId: r.agent_id,
    title: r.title,
    repo: r.repo,
    branch: r.branch,
    plan: (typeof r.plan === "string" ? JSON.parse(r.plan) : r.plan) as schema.CodeSessionPlan | null,
    prNumber: r.pr_number === null ? null : Number(r.pr_number),
    files: Number(r.files),
    added: Number(r.added),
    removed: Number(r.removed),
    statAt: r.stat_at === null ? null : new Date(r.stat_at),
    updatedAt: new Date(r.updated_at),
    archived: r.archived === true,
    working: r.working === true,
  }));
}

/**
 * The conversations of `sessionsReadByAll`, closed sessions included: where an agent's recall and memory reach from
 * `hereId` besides its own conversations (ADR 0215 §19). Never for background runs.
 */
export async function sessionChannelsReadByAll(
  db: Executor,
  orgId: string,
  agentId: string,
  hereId: string,
  limit = 200,
): Promise<string[]> {
  return (await sessionsReadByAll(db, orgId, agentId, hereId, { limit })).map((s) => s.channelId);
}

/**
 * "# Your code sessions" (ADR 0215 §19): the sessions of `sessionsReadByAll` as the agent reads them on a turn, each by
 * its title with what it needs to go on (where, the plan, the pull request, the change's size, whether it is at work);
 * null when there are none. Titles are people's words: quoted.
 */
export function codeSessionsBlock(rows: SessionReadByAll[], agentId: string, now: Date): string | null {
  if (rows.length === 0) return null;
  const lines = rows.map((s) => {
    const items = s.plan && Array.isArray(s.plan.items) ? s.plan.items : [];
    const done = items.filter((i) => i.status === "done").length;
    const doing = items.find((i) => i.status === "doing");
    const current = doing ? `, now ${quotedUntrusted(doing.title, 80)}` : "";
    const parts = [
      ...(items.length > 0 ? [`plan ${done} of ${items.length} done${current}`] : []),
      ...(s.prNumber !== null ? [`PR #${s.prNumber}`] : []),
      ...(s.statAt ? [`+${s.added} −${s.removed} in ${s.files} files`] : []),
      s.working ? "working on it now" : `last changed ${ago(s.updatedAt, now.getTime())}`,
      ...(s.agentId !== agentId ? ["you help there"] : []),
    ];
    const where = `${s.repo}${s.branch ? `, branch ${s.branch}` : ""}, thread_id ${s.rootMessageId}`;
    return `- ${quotedUntrusted(s.title, 80)} (${where}): ${parts.join("; ")}`;
  });
  return [
    "# Your code sessions",
    "Code sessions you take part in that everyone here also takes part in, newest first. They are your own work: when asked about one, answer from this, and read its conversation with read_conversation (thread_id).",
    ...lines,
  ].join("\n");
}
