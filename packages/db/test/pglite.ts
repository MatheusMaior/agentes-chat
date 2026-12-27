import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { drizzle as drizzlePostgres } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { type Database, migrateInSteps, migrationsFolder } from "../src/client";
import { PGLITE_EXTENSIONS } from "../src/pglite";
import * as schema from "../src/schema";
import { tracingLogger, trackTransactions } from "../src/trace";
import { snapshotEngine } from "./engine-snapshot";

/**
 * Fresh database with all migrations applied, for tests.
 *
 * - Default: in-memory PGlite (with pgvector, unaccent and pg_trgm) inside the test process; nothing to install.
 *   Once a test closes it, it is put back as it started and serves the file's next call.
 * - With `TEST_DATABASE_URL` set: a throw-away database on a real PostgreSQL
 *   server, created per call and dropped on close (docs/adr/0003-testing-with-pglite.md).
 *
 * `pglite` is exposed for tests that exercise LISTEN/NOTIFY directly.
 */
export async function createTestDatabase(): Promise<{ db: Database; close: () => Promise<void>; pglite?: PGlite }> {
  const serverUrl = process.env.TEST_DATABASE_URL;
  if (serverUrl) return createOnServer(serverUrl);

  const client = lend((await takeIdle()) ?? (await start()));
  const db = trackTransactions(drizzlePglite(client, { schema, casing: "snake_case", logger: tracingLogger }));
  return { db: db as unknown as Database, close: () => client.close(), pglite: client };
}

/** A started Postgres, and what puts it back to its start (false: it can't be, start another). */
interface Resettable {
  pg: PGlite;
  reset: () => Promise<boolean>;
}

/** Databases that tests of this file closed. */
const idle: Resettable[] = [];
/** A started Postgres keeps a timer, so a script (the browser checks seed their server here) ends only once it really closes. */
const reusing = process.env.NODE_ENV === "test";

async function takeIdle(): Promise<Resettable | undefined> {
  // A Postgres started per test made Bun collect often. Without that, a file's tests pile up gigabytes of garbage.
  Bun.gc(false);
  for (let used = idle.pop(); used; used = idle.pop()) {
    if (await used.reset().catch(() => false)) return used;
    await used.pg.close().catch(() => undefined);
  }
}

async function start(): Promise<Resettable> {
  const pg = await PGlite.create({ extensions: PGLITE_EXTENSIONS, loadDataDir: await migratedTemplate() });
  // The libraries the schema uses, loaded before the snapshot: a database that loaded another one can't be put back.
  await pg.exec(
    ["plpgsql", "dict_snowball", ...Object.keys(PGLITE_EXTENSIONS)].map((name) => `load '${name}'`).join(";"),
  );
  const libraries = async () =>
    (await pg.query<{ n: number }>("select count(*)::int as n from pg_get_loaded_modules()")).rows[0]?.n;
  const loaded = await libraries();
  const putBack = snapshotEngine(pg);
  return {
    pg,
    reset: async () => {
      await pg.exec("rollback");
      return (await libraries()) === loaded && putBack();
    },
  };
}

/**
 * `from` as one test sees it: closed for good once that test closes it, whoever uses the database next. One that still
 * had work running, or was used for more than statements (listeners live in PGlite, outside the snapshot), really closes.
 */
function lend(from: Resettable): PGlite {
  const running = new Set<Promise<unknown>>();
  let reusable = reusing;
  let closed = false;
  return new Proxy(from.pg, {
    get(pg, key) {
      const member: unknown = Reflect.get(pg, key, pg);
      if (typeof member !== "function" || key === "constructor") return member;
      return (...args: unknown[]) => {
        if (closed) return Promise.reject(new Error("PGlite is closed"));
        if (key === "close") {
          closed = true;
          if (reusable && running.size === 0) {
            idle.push(from);
            return Promise.resolve();
          }
          // PGlite closed under a query spins forever: the whole test process hangs, and names no test. A query ends by
          // itself, a transaction left open may not.
          return Promise.race([Promise.allSettled(running), Bun.sleep(1_000)]).then(() => pg.close());
        }
        if (key !== "query" && key !== "exec" && key !== "transaction") reusable = false;
        const result: unknown = member.apply(pg, args);
        if (!(result instanceof Promise)) return result;
        running.add(result);
        return result.finally(() => running.delete(result));
      };
    },
  });
}

/**
 * Migrations run into a template database whose data directory is then loaded by every fresh database (much
 * faster than migrating each time). The template is kept in this process and in a file in the system's
 * temporary folder, named after the migrations and the PGlite version: `bun test --parallel` gives every test
 * file modules of its own, so without the file each one would migrate again.
 */
let template: Promise<Blob> | undefined;
export function migratedTemplate(): Promise<Blob> {
  template ??= loadTemplate().catch((error) => {
    // A failed build is not kept: the next database tries again.
    template = undefined;
    throw error;
  });
  return template;
}

async function loadTemplate(): Promise<Blob> {
  const file = join(tmpdir(), `agenteschat-test-template-${templateKey()}.tar`);
  if (existsSync(file)) return new Blob([readFileSync(file)]);

  // Small log files: a database is loaded with the one being written, whole.
  const client = new PGlite({ extensions: PGLITE_EXTENSIONS, initDbStartParams: ["--wal-segsize=1"] });
  const template = drizzlePglite(client, { schema, casing: "snake_case" });
  await migrateInSteps(template, migrationsFolder);
  // Less memory to put back between tests; the default is made for a server's.
  await client.exec("alter system set shared_buffers = '16MB'");
  // With so few buffers a scan of a 4 MB table would start where the last one stopped, not at its first row.
  await client.exec("alter system set synchronize_seqscans = off");
  // Without a checkpoint every start replays the migrations' log; recycled, its old files would stay.
  await client.exec("set wal_recycle = off");
  // Postgres's own templates would go into every test's copy, and no test makes a database from them.
  for (const name of ["template1", "template0"]) {
    await client.exec(`update pg_database set datistemplate = false where datname = '${name}'`);
    await client.exec(`drop database ${name}`);
  }
  await client.exec("checkpoint");
  const dump = await client.dumpDataDir("none");
  await client.close();
  // Written beside its final name and moved there: a process starting meanwhile never reads half a file.
  const partial = `${file}.${process.pid}.${crypto.randomUUID()}`;
  writeFileSync(partial, Buffer.from(await dump.arrayBuffer()));
  renameSync(partial, file);
  return dump;
}

/**
 * What the template depends on: this file, every migration, their journal, the PGlite version this package pins, and
 * the month (its `messages` partitions are the month it was made in and the next two).
 */
function templateKey(): string {
  const hash = createHash("sha256");
  hash.update(readFileSync(new URL(import.meta.url)));
  hash.update(new Date().toISOString().slice(0, 7));
  const pins = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
    dependencies?: Record<string, string>;
    devDependencies?: Record<string, string>;
  };
  hash.update(JSON.stringify([pins.dependencies, pins.devDependencies]));
  hash.update(readFileSync(join(migrationsFolder, "meta", "_journal.json")));
  for (const name of readdirSync(migrationsFolder).sort()) {
    if (name.endsWith(".sql")) hash.update(name).update(readFileSync(join(migrationsFolder, name)));
  }
  return hash.digest("hex").slice(0, 32);
}

/**
 * Runs one migration's statements again, as the migrator does, on rows a test wrote. It is found by its name,
 * which a renumbering keeps.
 */
export async function runMigration(db: Database, name: string) {
  const file = readdirSync(migrationsFolder).find((f) => f.endsWith(`_${name}.sql`));
  if (!file) throw new Error(`No migration named ${name}`);
  const statements = readFileSync(join(migrationsFolder, file), "utf8").split("--> statement-breakpoint");
  for (const statement of statements) await db.execute(sql.raw(statement));
}

/** LISTEN/NOTIFY on a PGlite database, shaped as the Postgres pub/sub's notifier (`PgNotifier` in the adapters). */
export function pgliteNotifier(pg: PGlite) {
  return {
    async listen(channel: string, onPayload: (payload: string) => void) {
      const unsub = await pg.listen(channel, onPayload);
      return async () => unsub();
    },
    async notify(channel: string, payload: string) {
      await pg.query("select pg_notify($1, $2)", [channel, payload]);
    },
  };
}

/** The statements `read` sent to the database, each on one line. */
export async function issuedBy(read: () => Promise<unknown>) {
  const issued: string[] = [];
  const logged = tracingLogger.logQuery;
  tracingLogger.logQuery = (query?: string) => {
    issued.push((query ?? "").replace(/\s+/g, " ").trim());
    logged();
  };
  try {
    await read();
  } finally {
    tracingLogger.logQuery = logged;
  }
  return issued;
}

/**
 * A partial index's condition as the database prints it and a statement as it was sent, brought down to the same
 * words: no casts, brackets or spaces, nor the alias `s` of the indexed rows. The planner reads rows through a partial
 * index only when the statement holds the index's condition, so a test compares the two.
 */
export const conditionWords = (text: string) => text.replace(/::\w+|[()\s]|\bs\./g, "").toLowerCase();

async function createOnServer(serverUrl: string) {
  const name = `agenteschat_test_${crypto.randomUUID().replaceAll("-", "")}`;
  const admin = postgres(serverUrl, { max: 1, onnotice: () => {} });
  await admin.unsafe(`create database ${name}`);

  const url = new URL(serverUrl);
  url.pathname = `/${name}`;
  const client = postgres(url.toString(), { max: 5, onnotice: () => {} });
  const db = trackTransactions(drizzlePostgres(client, { schema, casing: "snake_case", logger: tracingLogger }));
  await migrateInSteps(db, migrationsFolder);

  return {
    db: db as unknown as Database,
    close: async () => {
      await client.end({ timeout: 5 });
      await admin.unsafe(`drop database if exists ${name} with (force)`);
      await admin.end({ timeout: 5 });
    },
  };
}
