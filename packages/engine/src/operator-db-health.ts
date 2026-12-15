import { type Database, rowsOf, sql, sqlFingerprint } from "@agenteschat/db";

/**
 * What this server's database is doing, for the operator API (ADR 0056): from Postgres' statistics views alone, never
 * a table's rows. A statement leaves as its fingerprint, every literal and comment taken out (`sqlFingerprint`).
 * Postgres shows a role the state and statement of its own sessions alone, unless it holds pg_read_all_stats.
 */

/** Sessions and lock waits read at most: the longest first. */
export const OPERATOR_DB_HEALTH_ROWS = 100;

export async function operatorDbHealth(db: Database, now = new Date()) {
  const sessions = rowsOf<{
    pid: number;
    application: string;
    state: string | null;
    waitEventType: string | null;
    waitEvent: string | null;
    querySeconds: number | null;
    xactSeconds: number | null;
    blockedBy: number[];
    query: string | null;
  }>(
    await db.execute(sql`
      select pid, coalesce(application_name, '') as "application", state, wait_event_type as "waitEventType",
        wait_event as "waitEvent", extract(epoch from now() - query_start)::float8 as "querySeconds",
        extract(epoch from now() - xact_start)::float8 as "xactSeconds", pg_blocking_pids(pid) as "blockedBy", query
      from pg_stat_activity
      where datname = current_database() and pid <> pg_backend_pid() and backend_type = 'client backend'
        and state is distinct from 'idle'
      order by coalesce(xact_start, query_start) nulls last
      limit ${OPERATOR_DB_HEALTH_ROWS}`),
  );
  const locks = rowsOf<{
    pid: number;
    blockedBy: number[];
    lockType: string;
    mode: string;
    relation: string | null;
    waitSeconds: number | null;
  }>(
    await db.execute(sql`
      select l.pid, pg_blocking_pids(l.pid) as "blockedBy", l.locktype as "lockType", l.mode, c.relname as relation,
        extract(epoch from now() - l.waitstart)::float8 as "waitSeconds"
      from pg_locks l left join pg_class c on c.oid = l.relation
      where not l.granted
      order by l.waitstart nulls last
      limit ${OPERATOR_DB_HEALTH_ROWS}`),
  );
  const connections = rowsOf<{ application: string; state: string | null; count: number }>(
    await db.execute(sql`
      select coalesce(application_name, '') as "application", state, count(*)::int as count
      from pg_stat_activity
      where datname = current_database() and backend_type = 'client backend'
      group by 1, 2
      order by 3 desc`),
  );
  const replication = rowsOf<{
    application: string;
    state: string | null;
    lagBytes: number | null;
    replayLagSeconds: number | null;
  }>(
    await db.execute(sql`
      select coalesce(application_name, '') as "application", state,
        case when pg_is_in_recovery() then null
          else pg_wal_lsn_diff(pg_current_wal_lsn(), replay_lsn)::float8 end as "lagBytes",
        extract(epoch from replay_lag)::float8 as "replayLagSeconds"
      from pg_stat_replication`),
  );
  return {
    at: now.toISOString(),
    sessions: sessions.map(({ query, ...session }) => ({
      ...session,
      fingerprint: query ? sqlFingerprint(query) : null,
    })),
    locks,
    connections,
    replication,
  };
}
