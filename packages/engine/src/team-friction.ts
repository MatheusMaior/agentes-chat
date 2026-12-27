import { type Database, rowsOf, sql } from "@agenteschat/db";
import { accessRefusalSql, failureFingerprintSql, TOOL_CALL } from "./agent-audit";
import { type AccountNameRow, accountDisplayName } from "./ai-accounts/name";
import { agentOwnerIds } from "./audience";
import type { TeamWatchProblem } from "./team-watch";

/**
 * "Atritos da equipe": where the team trips over itself in a way only a person can fix, read from what the server
 * already stores, with no model call. Each is one more cause of the right hand's team watch (`team-watch.ts`), told
 * once to the one person who can fix it, as a plain row that rings no device.
 *
 * - `access_gap`: a connected app refused the same call (same input, same words) for lack of access at least
 *   `GAP_TIMES` times today, in two runs or more. The agent hears it as a wall in its tool result
 *   (`repeatedFailureNote`); its owner hears it here.
 * - `always_candidate`: a person approved one agent's actions `ALWAYS_TIMES` times this week and refused none, where
 *   "Aprovar sempre" is offered. It only names the pattern: the approval level stays theirs.
 * - `routines_orphaned`: an archived agent's dashboard routines stopped with it (their widgets say it, nobody's inbox).
 * - `plan_limit`: one AI account made two agents or more wait at its limit today. Told once a week at most.
 *
 * What the agents can fix themselves (asking a teammate again, polling, a mention that reached nobody) is theirs: they
 * are told at the source (`unreachedNote`, `repeatedFailureNote`), never a person's inbox.
 *
 * Rows carry names and counts, never a message's or a call's text. Confidential runs' audit rows (no reason kept) and
 * calls in a person's own connection are left out. Waits for a computer are never read here.
 */

export const FRICTION_CAUSES = ["access_gap", "always_candidate", "routines_orphaned", "plan_limit"] as const;
export type FrictionCause = (typeof FRICTION_CAUSES)[number];

export const GAP_TIMES = 3;
export const ALWAYS_TIMES = 3;
/** An archive's routines are left this long for whoever archived it to hand them on. */
const ORPHAN_GRACE = "1 hour";
/** A plan's limit is a new episode once a week: a team at its 5-hour window every day hears it weekly. */
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

type AgentRow = { id: string; name: string; ownerUserId: string | null; ownerRoleId: string | null };

/** Everything rubbing in the workspace now, as team watch problems. */
export async function frictionProblems(db: Database, orgId: string, now: Date): Promise<TeamWatchProblem[]> {
  const at = sql`${now.toISOString()}::timestamptz`;
  const day = sql`(${at} - interval '1 day')`;
  const team = rowsOf<AgentRow>(
    await db.execute(sql`select a.id, a.name, a.owner_user_id as "ownerUserId", a.owner_role_id as "ownerRoleId"
      from agents a where a.org_id = ${orgId} and a.archived_at is null and a.deleted_at is null`),
  );
  const byId = new Map(team.map((a) => [a.id, a]));
  const ids = `{${team.map((a) => a.id).join(",")}}`;
  const out: TeamWatchProblem[] = [];
  // access_gap: a connected app's own refusal for lack of access (no gateway refusal: those say their way out), the
  // same call with the same words, today.
  const gaps = rowsOf<{ tool: string; connector: string; key: string; agents: string[]; since: string }>(
    await db.execute(sql`select a.target_id as tool, min(a.details->>'connector') as connector,
        md5(${failureFingerprintSql(sql`a.details->>'reason'`)} || coalesce(a.details->>'input', '')) as key,
        array_agg(distinct a.actor_id) as agents, min(a.created_at) as since
      from audit_log a
      where a.org_id = ${orgId} and a.action = ${TOOL_CALL} and a.actor_type = 'agent'
        and a.outcome in ('failed', 'refused') and a.created_at > ${day}
        and a.details->>'connector' is not null and a.details->>'refusal' is null
        and a.details->>'confidential' is null and a.details->>'personalOf' is null
        and ${accessRefusalSql(sql`a.details->>'reason'`)}
      group by a.target_id, 3
      having count(*) >= ${GAP_TIMES} and count(distinct a.run_id) >= 2`),
  );
  for (const g of gaps) {
    const agents = g.agents.flatMap((id) => (byId.has(id) ? [byId.get(id) as AgentRow] : []));
    if (agents.length === 0) continue;
    const one = agents.length === 1 ? agents[0] : undefined;
    out.push({
      cause: "access_gap",
      id: `${g.tool}:${g.key}`,
      // The app as people know it ("Sentry"), never the tool's id.
      name: g.connector,
      // The same wall is told once: a gap that stays is no news the next day.
      episode: g.key,
      since: new Date(g.since),
      ripe: true,
      // One agent's: its owners. Several agents': whoever manages the team.
      to: one ? await agentOwnerIds(db, orgId, one) : null,
      orElse: "manage_agents",
      ...(one ? { source: { agentId: one.id } } : {}),
    });
  }

  // plan_limit: one account's limit stopping two agents or more today.
  const limits = rowsOf<AccountNameRow & { id: string; by: string | null; since: string }>(
    await db.execute(sql`select ma.id, ma.kind, ma.label, ma.named, ma.provider, ma.plan, ma.email, ma.created_by as "ownerId",
        ma.created_by as by, min(m.created_at) as since
      from messages m
      join agents a on a.id = m.author_agent_id
      join machine_accounts ma on ma.id = a.brain_account_id and ma.org_id = ${orgId}
      where m.org_id = ${orgId} and m.author_agent_id = any(${ids}::uuid[]) and m.created_at > ${day}
        and m.deleted_at is null and m.meta->'usageWait'->>'code' = 'plan_limit'
        -- The right hand waits on each person's own plan, not on its row's account.
        and a.builtin is null
      group by ma.id, ma.kind, ma.label, ma.named, ma.provider, ma.plan, ma.email, ma.created_by
      having count(distinct m.author_agent_id) >= 2`),
  );
  for (const p of limits)
    out.push({
      cause: "plan_limit",
      id: p.id,
      name: accountDisplayName(p),
      ownName: accountDisplayName(p, p.by),
      episode: String(Math.floor(new Date(p.since).getTime() / WEEK_MS)),
      since: new Date(p.since),
      ripe: true,
      to: p.by,
      orElse: "configure",
      source: { accountId: p.id },
    });

  // always_candidate: one agent's actions approved again and again by the same person this week, none refused,
  // "Aprovar sempre" offered.
  const always = rowsOf<{ agent: string; by: string; since: string }>(
    await db.execute(sql`select ap.agent_id as agent, ap.decided_by_user_id as by, min(ap.decided_at) as since
      from approvals ap
      where ap.org_id = ${orgId} and ap.status = 'approved' and ap.decided_by_user_id is not null
        and ap.decided_at > ${at} - interval '7 days'
        and not exists (select 1 from approvals r where r.org_id = ap.org_id and r.agent_id = ap.agent_id
          and r.status = 'refused' and r.decided_at > ${at} - interval '7 days')
      group by ap.agent_id, ap.decided_by_user_id
      having count(*) >= ${ALWAYS_TIMES} and bool_or(ap.approve_always is not null)`),
  );
  for (const c of always) {
    const a = byId.get(c.agent);
    if (!a) continue;
    out.push({
      cause: "always_candidate",
      id: a.id,
      name: a.name,
      // Told once: a person who keeps approving by hand chose to.
      episode: "once",
      since: new Date(c.since),
      ripe: true,
      to: c.by,
      needs: "approve_actions",
      source: { agentId: a.id },
    });
  }

  // routines_orphaned: the dashboard routines of an archived agent, still paused by it, however long ago: its row
  // closes only once they are handed on or removed. Their widgets say it, no inbox does (`notifyRoutinePaused` leaves
  // a widget's to its widget); other routines' people heard it then.
  const orphans = rowsOf<{ id: string; name: string; since: string }>(
    await db.execute(sql`select a.id, a.name, a.archived_at as since from routines rt
      join agents a on a.id = rt.agent_id and a.org_id = rt.org_id
      where rt.org_id = ${orgId} and rt.deleted_at is null and not rt.active and rt.paused_reason = 'agent_archived'
        and rt.target->>'type' = 'widget' and a.archived_at < ${at} - interval '${sql.raw(ORPHAN_GRACE)}'
      group by a.id, a.name, a.archived_at`),
  );
  for (const o of orphans)
    out.push({
      cause: "routines_orphaned",
      id: o.id,
      name: o.name,
      episode: String(new Date(o.since).getTime()),
      since: new Date(o.since),
      ripe: true,
      to: null,
      orElse: "manage_routines",
      source: { agentId: o.id },
    });

  return out;
}
