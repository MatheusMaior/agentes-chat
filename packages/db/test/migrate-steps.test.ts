import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { rowsOf, sql } from "../src";
import { migrateInSteps, migrationsFolder } from "../src/client";
import { createTestDatabase, runMigration } from "./pglite";

const migrations = readMigrationFiles({ migrationsFolder });
/** 0215 adds channel_kind's `task`, and 0229 uses it: a server from before 0215 meets both in one update. */
const beforeTask = migrations.findIndex((m) => m.sql.some((s) => s.includes("ADD VALUE 'task'")));
/** The migration that builds the outbox's indexes, and so must not hold the queue's writes while it does. */
const beforeBusy = migrations.findIndex((m) => m.sql.some((s) => s.includes('"outbox_created_idx"')));
/** The indexes it builds concurrently. */
const BUSY = "array['outbox_created_idx', 'outbox_run_jobs_idx', 'agent_run_steps_tool_calls_idx']::regclass[]";

/** Why Postgres refuses the pending migrations as Drizzle's own migrate runs them: all in one transaction. */
const refusal = (db: Parameters<typeof migrate>[0]) =>
  migrate(db, { migrationsFolder }).then(
    () => "",
    (e: Error & { cause?: Error }) => e.cause?.message ?? e.message,
  );

test("a database several versions behind migrates in one go, enum values added and used on the way", async () => {
  expect(beforeTask).toBeGreaterThan(0);
  const pg = new PGlite({ extensions: { vector } });
  const db = drizzle(pg);
  try {
    await migrateInSteps(db, migrationsFolder, beforeTask);
    expect(await refusal(db)).toContain('unsafe use of new value "task"');
    await migrateInSteps(db, migrationsFolder);
    const { rows } = await pg.query<{ n: number }>("select count(*)::int as n from drizzle.__drizzle_migrations");
    expect(rows[0]?.n).toBe(migrations.length);
  } finally {
    await pg.close();
  }
}, 180_000);

test("an index of a busy table is built in no transaction, and again when a build left it invalid", async () => {
  expect(beforeBusy).toBeGreaterThan(0);
  const pg = new PGlite({ extensions: { vector } });
  const db = drizzle(pg);
  const state = async () => {
    const { rows } = await pg.query(
      `select (select count(*)::int from drizzle.__drizzle_migrations) as applied,
              (select count(*)::int from pg_index where indexrelid = any (${BUSY}) and indisvalid) as valid`,
    );
    return rows[0];
  };
  try {
    await migrateInSteps(db, migrationsFolder, beforeBusy);
    expect(await refusal(db)).toContain("CONCURRENTLY cannot run inside a transaction block");
    await migrateInSteps(db, migrationsFolder, beforeBusy + 1);
    expect(await state()).toEqual({ applied: beforeBusy + 1, valid: 3 });
    // Builds that were cut short: their indexes are there, invalid, and the migration unrecorded.
    await pg.exec(
      `update pg_index set indisvalid = false where indexrelid = any (${BUSY});
       delete from drizzle.__drizzle_migrations where created_at = ${migrations[beforeBusy]?.folderMillis}`,
    );
    await migrateInSteps(db, migrationsFolder);
    expect(await state()).toEqual({ applied: migrations.length, valid: 3 });
  } finally {
    await pg.close();
  }
}, 180_000);

test("the run and lane indexes build concurrently, and again over a build that was cut short", async () => {
  const at = migrations.findIndex((m) => m.sql.some((s) => s.includes('"outbox_pending_kind_idx"')));
  expect(at).toBeGreaterThan(0);
  const pg = new PGlite({ extensions: { vector } });
  const db = drizzle(pg);
  const valid = async () => {
    const { rows } = await pg.query<{ n: number }>(
      `select count(*)::int as n from pg_index
        where indexrelid = any (array['audit_log_run_action_idx', 'outbox_pending_kind_idx']::regclass[]) and indisvalid`,
    );
    return rows[0]?.n;
  };
  try {
    await migrateInSteps(db, migrationsFolder, at);
    expect(await refusal(db)).toContain("CONCURRENTLY cannot run inside a transaction block");
    await migrateInSteps(db, migrationsFolder, at + 1);
    expect(await valid()).toBe(2);
    await pg.exec(
      `update pg_index set indisvalid = false
         where indexrelid = any (array['audit_log_run_action_idx', 'outbox_pending_kind_idx']::regclass[]);
       delete from drizzle.__drizzle_migrations where created_at = ${migrations[at]?.folderMillis}`,
    );
    await migrateInSteps(db, migrationsFolder);
    expect(await valid()).toBe(2);
  } finally {
    await pg.close();
  }
}, 180_000);

test("the open jobs' key index: one built by hand is kept, one a cut-short build left invalid is built again", async () => {
  const { db, close } = await createTestDatabase();
  const index = async () =>
    rowsOf<{ oid: number; valid: boolean }>(
      await db.execute(
        sql`select indexrelid::int as oid, indisvalid as valid from pg_index where indexrelid = 'outbox_open_dedupe2_idx'::regclass`,
      ),
    )[0];
  try {
    const built = await index();
    expect(built?.valid).toBe(true);
    await runMigration(db, "outbox_open_dedupe");
    expect(await index()).toEqual(built);

    await db.execute(
      sql`update pg_index set indisvalid = false where indexrelid = 'outbox_open_dedupe2_idx'::regclass`,
    );
    await runMigration(db, "outbox_open_dedupe");
    expect(await index()).toMatchObject({ valid: true });
    expect((await index())?.oid).not.toBe(built?.oid);
    const left = await db.execute(sql`select 1 from pg_class where relname = 'outbox_open_dedupe_idx'`);
    expect(rowsOf(left)).toHaveLength(0);
  } finally {
    await close();
  }
});

test("the mailbox's migration holds no two tables at once, and ends the same when it is run again", async () => {
  const at = migrations.findIndex((m) => m.sql.some((s) => s.includes('"agent_mail_spam_senders"')));
  expect(at).toBeGreaterThan(0);
  const pg = new PGlite({ extensions: { vector } });
  const db = drizzle(pg);
  const made = async () =>
    (
      await pg.query(
        `select c.relname as name, i.indisvalid as valid from pg_index i join pg_class c on c.oid = i.indexrelid
           where c.relname like 'agent_mail_%'
         union all select conname, convalidated from pg_constraint
           where conrelid in ('agent_mail_reads'::regclass, 'agent_mail_spam_senders'::regclass) order by 1`,
      )
    ).rows;
  try {
    await migrateInSteps(db, migrationsFolder, at);
    expect(await refusal(db)).toContain("CONCURRENTLY cannot run inside a transaction block");
    await migrateInSteps(db, migrationsFolder, at + 1);
    const once = await made();
    expect(once.length).toBeGreaterThan(10);
    expect(once.every((r) => (r as { valid: boolean }).valid)).toBe(true);
    await pg.exec(`delete from drizzle.__drizzle_migrations where created_at = ${migrations[at]?.folderMillis}`);
    await migrateInSteps(db, migrationsFolder, at + 1);
    expect(await made()).toEqual(once);
  } finally {
    await pg.close();
  }
}, 180_000);
