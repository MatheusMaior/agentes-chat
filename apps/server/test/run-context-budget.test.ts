import { afterEach, expect, test } from "bun:test";
import { and, desc, eq, isNotNull, queryTrace, schema, tracingLogger } from "@agenteschat/db";
import { enableCaches, indexSource, insertContextItem, type StageTiming } from "@agenteschat/engine";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
const counts = tracingLogger.logQuery;
afterEach(async () => {
  tracingLogger.logQuery = counts;
  enableCaches(false);
  await t.close();
});

test("a mention's context on warm caches, with every tool source of the server: its statements stay few, and none of the listing's runs twice", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, embeddings: true });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId, channelId } = await seedOrg(owner);
  await t.db
    .insert(schema.agentScopes)
    .values(["*", "browser:use"].map((scope) => ({ orgId, agentId, scope })))
    .onConflictDoNothing();
  // Memory and a wiki page the mention matches: without them no search runs, and its statements go uncounted.
  const item = await insertContextItem(t.db, {
    orgId,
    kind: "fact",
    scopeType: "agent",
    scopeId: agentId,
    agentId,
    channelIds: [channelId],
    content: "Deploy the rocket with scripts/launch.sh.",
    evidence: [{ type: "self", ref: agentId, agentId, at: new Date().toISOString() }],
    createdByKind: "agent",
    createdById: agentId,
  });
  await indexSource(t.engine.context, { orgId, kind: "context_item", sourceId: item.id });
  const page = { title: "Rocket deploy", body: "How to deploy the rocket: the pad must be clear." };
  expect((await owner(`/api/app/organizations/${orgId}/wiki/pages`, { json: page })).status).toBe(201);
  await t.drain();
  enableCaches();
  const read: { store: unknown; statement: string }[] = [];
  tracingLogger.logQuery = (query = "", params: unknown[] = []) => {
    read.push({ store: queryTrace.getStore(), statement: `${query} ${JSON.stringify(params)}` });
    counts();
  };
  const mention = async (body: string) => {
    read.length = 0;
    expect(
      (await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, { json: { body } })).status,
    ).toBe(201);
    await t.drain();
  };
  await mention("@dev warm up");
  await mention("@dev how do I deploy the rocket?");
  const prompt = JSON.stringify(t.provider.calls.at(-1));
  expect(prompt).toContain("scripts/launch.sh");
  expect(prompt).toContain("the pad must be clear");
  const [run] = await t.db
    .select({ profiles: schema.agentRuns.profiles })
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.agentId, agentId))
    .orderBy(desc(schema.agentRuns.createdAt))
    .limit(1);
  const [profile] = (run?.profiles ?? []) as { stages: StageTiming[] }[];
  const parts = Object.fromEntries(
    (profile?.stages.find((s) => s.stage === "context")?.parts ?? []).map((p) => [p.stage, p.queries]),
  );
  expect(parts.tools_granted).toBeLessThanOrEqual(24);
  expect(parts.build).toBeLessThanOrEqual(46);
  // Memory and the wiki, each by words and by vector: one statement finds the hits and reads them.
  expect(read.filter((r) => r.statement.includes('from "search_documents"'))).toHaveLength(4);
  // What several sources ask, one read answers (`ListedFor`). The claim and its trigger come before the listing.
  const claim = read.findIndex((r) => r.store && r.statement.startsWith('update "agent_runs"'));
  const listing = read
    .slice(claim)
    .filter((r) => r.store === read[claim]?.store)
    .slice(2, (parts.tools_granted ?? 0) + 1)
    .map((r) => r.statement);
  expect(listing.filter((s, i) => listing.indexOf(s) !== i)).toEqual([]);
});

/**
 * How many times `go`'s run waits on the database before its first model call: its statements are held until no other
 * comes, then answered together, so statements that go out side by side count once.
 */
async function waitsBeforeModel(go: () => Promise<void>): Promise<number> {
  const { client } = (t.db as unknown as { session: { client: { query: (...args: unknown[]) => Promise<unknown> } } })
    .session;
  const query = client.query;
  const asked = t.provider.calls.length;
  let waits = 0;
  let held: (() => Promise<() => void>)[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answer = async () => {
    const together = held;
    held = [];
    if (t.provider.calls.length === asked) waits++;
    for (const settle of await Promise.all(together.map((ask) => ask()))) settle();
  };
  client.query = (...args) => {
    if (!queryTrace.getStore()) return query.apply(client, args);
    clearTimeout(timer);
    timer = setTimeout(answer, 10);
    return new Promise((resolve, reject) => {
      held.push(() =>
        query.apply(client, args).then(
          (rows) => () => resolve(rows),
          (error) => () => reject(error),
        ),
      );
    });
  };
  try {
    await go();
  } finally {
    client.query = query;
  }
  return waits;
}

test("what a run reads for its context goes out together: few waits on the database before the model", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, embeddings: true });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const [lodi] = await t.db
    .select({ id: schema.agents.id })
    .from(schema.agents)
    .where(and(eq(schema.agents.orgId, orgId), isNotNull(schema.agents.builtin)));
  const opened = await owner(`/api/app/organizations/${orgId}/dms`, { json: { agentId: lodi?.id } });
  const dm = (await opened.json()) as { channelId: string };
  await t.drain();
  enableCaches();
  const say = async (channel: string, body: string) => {
    const path = `/api/app/organizations/${orgId}/channels/${channel}/messages`;
    expect((await owner(path, { json: { body } })).status).toBe(201);
    await t.drain();
  };
  await say(channelId, "@dev warm up");
  await say(dm.channelId, "warm up");
  const mention = await waitsBeforeModel(() => say(channelId, "@dev how do I deploy the rocket?"));
  const rightHand = await waitsBeforeModel(() => say(dm.channelId, "how do I deploy the rocket?"));
  expect(mention).toBeLessThanOrEqual(12);
  expect(rightHand).toBeLessThanOrEqual(26);
});
