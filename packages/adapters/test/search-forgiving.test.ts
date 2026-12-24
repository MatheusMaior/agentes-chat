import { afterEach, beforeEach, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { type Database, rowsOf, schema, sql, tracingLogger } from "@agenteschat/db";
import { createTestDatabase } from "@agenteschat/db/testing";
import { PGlite } from "@electric-sql/pglite";
import { createPostgresSearchResolver, type SearchIndex } from "../src";
import { backfillFoldedSearch, foldedTsv } from "../src/search";

let db: Database;
let close: () => Promise<void>;
let index: SearchIndex;
beforeEach(async () => {
  ({ db, close } = await createTestDatabase());
  const [org] = await db.insert(schema.organizations).values({ name: "Example Co" }).returning();
  if (!org) throw new Error("no org");
  index = await createPostgresSearchResolver(db).forOrg(org.id);
  const doc = (body: string, daysAgo: number) => ({
    orgId: org.id,
    kind: "message" as const,
    sourceId: crypto.randomUUID(),
    channelIds: [],
    body,
    createdAt: new Date(Date.now() - daysAgo * 86_400_000),
  });
  // The inflected one is newer: only the exact match can put the other first.
  await index.upsert([
    doc("o anúncio da campanha foi aprovado", 3),
    doc("novos anúncios de março", 1),
    doc("reunião de planejamento na sexta", 2),
  ]);
});
afterEach(() => close());

const find = async (text: string, extra: { match?: "all" | "any"; minTextRank?: number } = {}) =>
  (await index.query({ text, visibleChannelIds: [], ...extra })).map((h) => h.snippet);

/** The statements `work` runs: Drizzle hands its logger each one and its parameters. */
async function statementsOf(work: () => Promise<unknown>) {
  const logger = tracingLogger as unknown as { logQuery: (query: string, params: unknown[]) => void };
  const statements: { query: string; params: unknown[] }[] = [];
  const log = logger.logQuery;
  logger.logQuery = (query, params) => {
    statements.push({ query, params });
    log.call(logger, query, params);
  };
  try {
    await work();
  } finally {
    logger.logQuery = log;
  }
  return statements;
}

test("a word finds its inflections, the exact form first", async () => {
  expect(await find("anúncio")).toEqual(["o anúncio da campanha foi aprovado", "novos anúncios de março"]);
  expect(await find("anúncio", { match: "any" })).toEqual([
    "o anúncio da campanha foi aprovado",
    "novos anúncios de março",
  ]);
  // Every word must still match in `all`; short words match whole only.
  expect(await find("anúncio março")).toEqual(["novos anúncios de março"]);
  expect(await find("de")).toHaveLength(2);
  // A phrase or an excluded word keeps its meaning.
  expect(await find("anúncio -março")).toEqual(["o anúncio da campanha foi aprovado"]);
});

test("accents don't matter, on either side", async () => {
  expect(await find("anuncio")).toHaveLength(2);
  expect(await find("REUNIAO")).toEqual(["reunião de planejamento na sexta"]);
  expect(await find("marco", { match: "any" })).toEqual(["novos anúncios de março"]);
  expect(await find("sêxta")).toEqual(["reunião de planejamento na sexta"]);
  // With unaccent installed it folds past Latin accents too.
  expect(rowsOf(await db.execute(sql`select search_fold('Ærø') as f`))).toEqual([{ f: "AEro" }]);
});

test("a typo finds the closest documents when the words match nothing; never in a run's context", async () => {
  expect(await find("planejamneto")).toEqual(["reunião de planejamento na sexta"]);
  expect(await find("anucio", { match: "any" })).toContain("o anúncio da campanha foi aprovado");
  expect(await find("xylofone quixotic")).toEqual([]);
  expect(await find("planejamneto", { match: "any", minTextRank: 0.01 })).toEqual([]);
});

test("the typo fallback reads the newest documents in date order, never the whole workspace's", async () => {
  const statements = await statementsOf(() => find("planejamneto"));
  const at = statements.findIndex((s) => s.query.includes("word_similarity"));
  // The statement before it in its transaction sets the planner up; replayed, the plan is the one the search gets.
  const plan = await (db as unknown as { $client: PGlite }).$client.transaction(async (tx) => {
    // Counted, so few documents look cheapest read whole and sorted, as a big workspace's do by a wrong estimate.
    await tx.exec("analyze search_documents");
    await tx.query(statements[at - 1]?.query ?? "", statements[at - 1]?.params);
    const explained = await tx.query(`explain ${statements[at]?.query}`, statements[at]?.params);
    await tx.rollback();
    return JSON.stringify(explained.rows);
  });
  expect(plan).toContain("search_documents_org_id_source_created_at_index");
});

test("without pg_trgm there is no typo fallback, and the rest works", async () => {
  await db.execute(sql`drop extension pg_trgm`);
  const [org] = await db.select().from(schema.organizations);
  if (!org) throw new Error("no org");
  index = await createPostgresSearchResolver(db).forOrg(org.id);
  expect(await find("planejamneto")).toEqual([]);
  expect(await find("anuncio")).toHaveLength(2);
});

test("`any` ranks only the newest matches; `all` still finds the older ones", async () => {
  const [org] = await db.select().from(schema.organizations);
  if (!org) throw new Error("no org");
  index = await createPostgresSearchResolver(db, { anyRankCandidates: 1 }).forOrg(org.id);
  // The exact form would rank first, but the inflected one is newer.
  expect(await find("anúncio", { match: "any" })).toEqual(["novos anúncios de março"]);
  expect(await find("anúncio")).toEqual(["o anúncio da campanha foi aprovado", "novos anúncios de março"]);

  // Memory matches among the org's own rows, and is capped the same.
  const memory = (body: string, daysAgo: number) => ({
    orgId: org.id,
    kind: "context_item" as const,
    sourceId: crypto.randomUUID(),
    channelIds: [],
    body,
    createdAt: new Date(Date.now() - daysAgo * 86_400_000),
  });
  await index.upsert([
    memory("o anúncio sai na sexta", 3),
    memory("planejamento do time", 1),
    memory("anúncios de abril", 2),
  ]);
  const memories = await index.query({ text: "anúncio", kinds: ["context_item"], visibleChannelIds: [], match: "any" });
  expect(memories.map((h) => h.snippet)).toEqual(["anúncios de abril"]);
});

test("full-text search reads the stored folded words and their index", async () => {
  const t = schema.searchDocuments;
  const explain = (where: ReturnType<typeof sql>) =>
    db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      return JSON.stringify(rowsOf(await tx.execute(sql`explain select ${t.id} from ${t} where ${where}`)));
    });
  expect(await explain(sql`${t.foldTsv} @@ to_tsquery('simple', 'anuncio:*')`)).toContain(
    "search_documents_fold_tsv_idx",
  );
  expect(await explain(sql`${t.orgId} = ${crypto.randomUUID()} and ${t.embedding} is not null`)).toContain(
    "search_documents_org_embedded_idx",
  );
  // Rows the backfill has yet to reach are still matched on their text, through its index.
  expect(await explain(sql`${t.foldTsv} is null and ${foldedTsv} @@ to_tsquery('simple', 'anuncio:*')`)).toMatch(
    /search_documents_fold_(idx|pending_idx)/,
  );
  // The trigger stores what folding the text gives, on insert and on update.
  await db.execute(sql`update ${t} set body = 'Anúncio NOVO' where body = 'novos anúncios de março'`);
  // Writes that leave the text alone keep the stored words.
  await db.execute(sql`update ${t} set channel_ids = channel_ids`);
  expect(rowsOf(await db.execute(sql`select bool_and(${t.foldTsv} = ${foldedTsv}) as same from ${t}`))).toEqual([
    { same: true },
  ]);
});

test("rows from before the stored words are found the same, before and after the backfill", async () => {
  const t = schema.searchDocuments;
  const queries: [string, { match?: "all" | "any"; minTextRank?: number }][] = [
    ["anúncio", {}],
    ["anuncio", { match: "any" }],
    ["anúncio março", {}],
    ["anúncio -março", {}],
    ["REUNIAO", {}],
    ["campanha aprovado", { match: "any", minTextRank: 0.01 }],
  ];
  const all = () => Promise.all(queries.map(([text, extra]) => find(text, extra)));
  const stored = await all();
  expect(stored.flat().length).toBeGreaterThan(6);
  await db.execute(sql`update ${t} set fold_tsv = null`);
  const [org] = await db.select().from(schema.organizations);
  if (!org) throw new Error("no org");
  index = await createPostgresSearchResolver(db).forOrg(org.id);
  expect(await all()).toEqual(stored);
  // Its first batch comes back empty, as when another process filled those rows first: the others are still filled.
  let taken = true;
  const raced = new Proxy(db, {
    get(target, key) {
      if (key !== "execute" || !taken) return Reflect.get(target, key);
      taken = false;
      return async () => ({ rows: [] });
    },
  });
  const textIndex = async () =>
    rowsOf(await db.execute(sql`select 1 from pg_class where relname = 'search_documents_fold_idx'`)).length;
  expect(await textIndex()).toBe(1);
  expect(await backfillFoldedSearch(raced, 2, 0)).toBe(3);
  // No row is matched on its text any more: the index that served those is gone.
  expect(await textIndex()).toBe(0);
  expect(rowsOf(await db.execute(sql`select bool_and(${t.foldTsv} = ${foldedTsv}) as same from ${t}`))).toEqual([
    { same: true },
  ]);
  expect(await backfillFoldedSearch(db)).toBe(0);
  index = await createPostgresSearchResolver(db).forOrg(org.id);
  expect(await all()).toEqual(stored);
});

test("memory and the wiki match among the org's own rows: same hits, and never the words' index of every workspace", async () => {
  const [org] = await db.select().from(schema.organizations);
  if (!org) throw new Error("no org");
  const doc = (kind: "context_item" | "wiki", body: string) => ({
    orgId: org.id,
    kind,
    sourceId: crypto.randomUUID(),
    channelIds: [],
    body,
    createdAt: new Date(),
  });
  await index.upsert([
    doc("context_item", "a campanha de março precisa de aprovação"),
    doc("context_item", "o anúncio novo sai na sexta"),
    doc("context_item", "planejamento trimestral do time"),
    doc("wiki", "Como aprovar um anúncio: a campanha passa pelo jurídico"),
  ]);
  const text = "o anúncio da campanha de março sai na sexta?";
  const ofKind = async (kind: "context_item" | "wiki", extra: { minTextRank?: number } = {}) => {
    const only = await index.query({ text, kinds: [kind], visibleChannelIds: [], match: "any", ...extra });
    // With messages among the kinds the words' index is still read: the same rows, ranked the same, come back.
    const mixed = await index.query({ text, kinds: [kind, "message"], visibleChannelIds: [], match: "any", ...extra });
    expect(only.length).toBeGreaterThan(0);
    expect(only.map((h) => h.sourceId)).toEqual(mixed.filter((h) => h.kind === kind).map((h) => h.sourceId));
  };
  await ofKind("context_item");
  await ofKind("wiki", { minTextRank: 0.01 });

  const statements = await statementsOf(() =>
    index.query({ text, kinds: ["context_item"], visibleChannelIds: [], match: "any" }),
  );
  const ranked = statements.find((s) => s.query.includes("select hit.id"));
  if (!ranked) throw new Error("no full-text statement");
  // A table this small needs no index: with the others gone and scans off, the words' index is the only way left.
  const plan = await (db as unknown as { $client: PGlite }).$client.transaction(async (tx) => {
    await tx.exec(`drop index search_documents_org_id_kind_index;
      drop index search_documents_org_id_kind_source_created_at_index;
      alter table search_documents drop constraint "search_documents_kind_sourceId_unique";
      set local enable_seqscan = off`);
    const explained = await tx.query(`explain ${ranked.query}`, ranked.params);
    await tx.rollback();
    return explained.rows;
  });
  expect(JSON.stringify(plan)).not.toMatch(/search_documents_fold_(tsv_)?idx/);
});

test("without unaccent the migration still folds Latin accents", async () => {
  const bare = new PGlite();
  try {
    const migration = readFileSync(new URL("../../db/migrations/0421_search_fold.sql", import.meta.url), "utf8");
    // Its first statement: the rest builds the index of a table a bare database doesn't have.
    await bare.exec(migration.split("--> statement-breakpoint")[0] ?? "");
    const { rows } = await bare.query<{ folded: string; extensions: string[] }>(
      `select search_fold('Anúncio São Paulo, Ærø, Łódź') as folded,
        array(select extname from pg_extension order by extname)::text[] as extensions`,
    );
    expect(rows[0]).toEqual({ folded: "Anuncio Sao Paulo, Æro, Lodz", extensions: ["plpgsql"] });
  } finally {
    await bare.close();
  }
});
