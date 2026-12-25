import { type Database, eq, lt, schema, sql } from "@agenteschat/db";

const { serverTasks } = schema;

/**
 * Runs `task` unless a process already finished it on this database, and records it once it has: a one-off left from
 * an upgrade (a backfill) runs once per database, never at every start of every process, and an installation that
 * upgrades later still gets it. A task that throws, or resolves `false` (nothing it could do yet), runs again at the
 * next start. Two processes may both run it before either records it: such a task stands being run twice.
 */
export async function onceOnDatabase(db: Database, name: string, task: () => Promise<unknown>): Promise<boolean> {
  const key = `once:${name}`;
  const [done] = await db.select({ name: serverTasks.name }).from(serverTasks).where(eq(serverTasks.name, key));
  if (done) return false;
  if ((await task()) === false) return false;
  await db.insert(serverTasks).values({ name: key, ranAt: new Date() }).onConflictDoNothing();
  return true;
}

/**
 * Takes this database's turn of a sweep: true, with its time recorded, when no process started it within `gapMs`. One
 * statement, so of the processes that ask at once only one gets it.
 */
export async function claimSweep(db: Database, name: string, gapMs: number, now = new Date()): Promise<boolean> {
  const rows = await db
    .insert(serverTasks)
    .values({ name: `sweep:${name}`, ranAt: now })
    .onConflictDoUpdate({
      target: serverTasks.name,
      set: { ranAt: now },
      setWhere: lt(serverTasks.ranAt, new Date(now.getTime() - gapMs)),
    })
    .returning({ name: serverTasks.name });
  return rows.length > 0;
}

/** Whether a process ever took a turn of a sweep on this database. */
export async function sweptBefore(db: Database, name: string): Promise<boolean> {
  const [row] = await db
    .select({ name: serverTasks.name })
    .from(serverTasks)
    .where(eq(serverTasks.name, `sweep:${name}`));
  return !!row;
}

/**
 * Gives Postgres's planner the tables' sizes and contents (`ANALYZE`), at most once every `gapMs`. Only the built-in
 * database needs it: a Postgres server's autovacuum does it by itself. PGlite has none, and a planner that takes every
 * table for nearly empty reads a whole month of messages again for each row of a join.
 */
export async function analyzeDatabase(db: Database, gapMs: number): Promise<boolean> {
  if (!(await claimSweep(db, "analyze", gapMs))) return false;
  await db.execute(sql`analyze`);
  return true;
}

/**
 * Runs `task` unless another process is running it: past `leaseMs` that one is taken for dead or stuck, so two may then
 * overlap.
 */
export async function oneAtATime(db: Database, name: string, leaseMs: number, task: () => Promise<void>) {
  if (!(await claimSweep(db, name, leaseMs))) return;
  try {
    await task();
  } finally {
    await db
      .update(serverTasks)
      .set({ ranAt: new Date(0) })
      .where(eq(serverTasks.name, `sweep:${name}`));
  }
}
