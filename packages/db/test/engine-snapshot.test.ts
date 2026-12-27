import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import { sql } from "../src/index";
import { createTestDatabase } from "./pglite";

setDefaultTimeout(30_000);

// In-memory only: a real server's database is made and dropped per call.
const inMemory = test.skipIf(!!process.env.TEST_DATABASE_URL);

const databases = async () => {
  const made = await createTestDatabase();
  if (!made.pglite) throw new Error("needs PGlite");
  return { ...made, pglite: made.pglite };
};

/** Everything Postgres keeps: its memory, its stack, every file and what it has open. */
function fingerprint(pglite: PGlite) {
  const engine = pglite.Module as unknown as {
    HEAPU8: Uint8Array;
    ___stack_pointer: { value: number };
    FS: {
      root: Node;
      streams: ({ path: string; position: number } | null)[];
      analyzePath: (path: string) => { object: Node };
    };
  };
  interface Node {
    contents?: Uint8Array | Int8Array | Record<string, Node> | null;
    usedBytes?: number;
    mtime?: number;
  }
  const files: Record<string, string> = {};
  const walk = (node: Node, path: string) => {
    if (node.contents && !ArrayBuffer.isView(node.contents)) {
      for (const [name, child] of Object.entries(node.contents)) walk(child, `${path}/${name}`);
      return;
    }
    // Found by its path too: the filesystem looks names up in a table of its own.
    const found = path.startsWith("/pglite/data/") ? engine.FS.analyzePath(path).object === node : true;
    files[path] =
      `${found} ${node.mtime} ${node.usedBytes} ${Bun.hash(node.contents?.subarray(0, node.usedBytes) ?? "")}`;
  };
  walk(engine.FS.root, "");
  return {
    memory: Bun.hash(engine.HEAPU8),
    stack: engine.___stack_pointer.value,
    files,
    open: engine.FS.streams.map((stream) => stream && [stream.path, stream.position]),
  };
}

inMemory("a closed database serves the next test exactly as it started", async () => {
  const first = await databases();
  const engine = first.pglite.Module;
  const started = fingerprint(first.pglite);
  expect(Object.keys(started.files).length).toBeGreaterThan(1000);

  await first.db.execute(sql`create table left_behind (id serial primary key, name text, spot vector(3))`);
  await first.db.execute(
    sql`insert into left_behind (name, spot) select repeat('x', 3000), '[1,2,3]' from generate_series(1, 2000)`,
  );
  await first.db.execute(sql`create index on left_behind using hnsw (spot vector_l2_ops)`);
  await first.db.execute(sql`insert into users (id, name, email) values ('u1', 'Ana', 'ana@example.com')`);
  await first.db.execute(sql`truncate users cascade`);
  await first.db.execute(sql`drop table left_behind`);
  await first.db.execute(sql`create temp table also_left as select 1 as id`);
  await first.db.execute(sql`set statement_timeout = '7s'`);
  await first.db.execute(sql`prepare kept as select 1`);
  await first.db.execute(sql`select pg_advisory_lock(7)`);
  await first.db.execute(sql`alter system set work_mem = '9MB'`);
  await first.db.execute(sql`checkpoint`);
  for (let i = 0; i < 20; i++) await first.db.execute(sql`select 1 / 0`).catch(() => undefined);
  await first.pglite.exec("begin; delete from users");
  expect(Bun.deepEquals(fingerprint(first.pglite), started)).toBe(false);
  await first.close();

  const second = await databases();
  expect(second.pglite.Module).toBe(engine);
  expect(fingerprint(second.pglite)).toEqual(started);
  expect((await second.pglite.query("select id from users")).rows).toEqual([]);
  await second.close();
});

inMemory("databases open together are apart, and a closed one refuses its test's late statements", async () => {
  const one = await databases();
  const two = await databases();
  expect(one.pglite.Module).not.toBe(two.pglite.Module);
  await one.close();
  await expect(one.pglite.query("select 1")).rejects.toThrow("PGlite is closed");
  await expect(one.close()).rejects.toThrow("PGlite is closed");
  expect((await two.pglite.query("select 1 as n")).rows).toEqual([{ n: 1 }]);
  await two.close();
});

inMemory(
  "a database is not reused after a listener, another library, or with a transaction still running",
  async () => {
    const uses: ((pglite: PGlite) => unknown)[] = [
      (pglite) => pglite.listen("news", () => undefined),
      (pglite) => pglite.exec("select convert('é', 'UTF8', 'LATIN2')"),
      (pglite) => void pglite.transaction(() => new Promise(() => undefined)).catch(() => undefined),
    ];
    for (const use of uses) {
      const used = await databases();
      const engine = used.pglite.Module;
      await use(used.pglite);
      await used.close();
      const next = await databases();
      expect(next.pglite.Module).not.toBe(engine);
      await next.close();
    }
  },
);

inMemory("a script ends once it has closed its database", async () => {
  const script = `const { createTestDatabase } = await import(${JSON.stringify(join(import.meta.dir, "pglite.ts"))});
    await (await createTestDatabase()).close();`;
  const run = Bun.spawn([process.execPath, "-e", script], {
    env: { ...process.env, NODE_ENV: undefined },
    timeout: 20_000,
  });
  expect(await run.exited).toBe(0);
});

inMemory("a database closed under a query and a transaction lets both finish first", async () => {
  const { pglite, close } = await databases();
  const query = pglite.query<{ n: number }>("select 1 as n");
  const transaction = pglite.transaction(async (tx) => {
    await tx.query("select 1");
    return (await tx.query<{ n: number }>("select 2 as n")).rows;
  });
  await close();
  expect((await query).rows).toEqual([{ n: 1 }]);
  expect(await transaction).toEqual([{ n: 2 }]);
});
