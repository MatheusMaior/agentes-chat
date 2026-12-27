import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  accessLinesAt,
  accessMatrix,
  CONNECTOR_CATALOG,
  type ConnectorDeps,
  createAgent,
  createNativeConnectorToolSource,
  decideProposal,
  duplicateAgent,
  freshGrantedKeys,
  fullToolScope,
  getAgentAccess,
  giveConnection,
  grantScopes,
  pendingConnectors,
  proposeChange,
  setAgentAccess,
  toolAccess,
} from "../src";
import { NATIVE_SERVICES } from "../src/connectors/native/services";
import { sealSecret } from "../src/crypto";
import { GIT_HOST_IDS } from "../src/git/hosts/refs";
import { type Fixture, setup } from "./fixtures";
import { runContext } from "./mail-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

/** One tool of each connector we serve: as its catalog names it, as the agent calls it, and a call of it. */
const CALLS = [
  {
    connector: "telegram",
    tool: "send_message",
    called: "telegram_send_message",
    input: { chat_id: "5150", text: "Hi" },
  },
  { connector: "x", tool: "get_my_posts", called: "x_get_my_posts", input: {} },
  { connector: "threads", tool: "get_my_posts", called: "threads_get_my_posts", input: {} },
  { connector: "meta-ads", tool: "list_ad_accounts", called: "meta_ads_list_ad_accounts", input: {} },
  { connector: "tiktok", tool: "get_profile", called: "tiktok_get_profile", input: {} },
  { connector: "clarity", tool: "live_insights", called: "clarity_live_insights", input: {} },
];

const none = { all: false, connectors: {}, scopes: [], tools: { allow: [], deny: [] } };

test("every connector we serve has its call in this file", () => {
  expect(CALLS.map((c) => c.connector).sort()).toEqual(Object.keys(NATIVE_SERVICES).sort());
});

/** A workspace with every connector of ours connected, their vendors answered in memory. */
async function world() {
  const http = (async () => Response.json({ ok: true, result: {}, data: [] })) as unknown as typeof fetch;
  f = await setup({
    toolSources: [
      {
        name: "native",
        tools: (ctx) => {
          const deps: ConnectorDeps = {
            db: f.db,
            keyWrappers: [f.keyWrapper],
            publicUrl: "https://chat.example.com",
            http,
            resolveHost: async () => ["93.184.216.34"],
          };
          return createNativeConnectorToolSource({ ...deps, artifacts: f.artifactDeps }).tools(ctx);
        },
      },
    ],
  });
  const ctx = await runContext(f);
  const ids: Record<string, string> = {};
  for (const { connector } of CALLS) ids[connector] = await connect(connector, connector);
  const at = [f.db, f.owner.id, f.org.id, f.agent.id] as const;
  return {
    ctx,
    ids,
    at,
    /** The agent's call: "ran", or the word the gateway refused it with. */
    async call(name: string, input: Record<string, unknown>) {
      const r = await f.tools?.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name, input });
      if (r?.type !== "result") throw new Error(`expected a result, got ${r?.type}`);
      return r.output.isError ? (r.output.data?.refusal ?? r.output.content) : "ran";
    },
    /** The agent's grants on the connections become these, as they are stored. */
    async store(...grants: { connectionId: string | null; scope: string }[]) {
      await f.db.delete(schema.agentScopes).where(eq(schema.agentScopes.agentId, f.agent.id));
      await grantScopes(f.db, f.org.id, f.agent.id, grants);
    },
    /** The connections' rows as they are in the database. */
    async stored(connector: string) {
      const rows = await f.db
        .select({ scope: schema.agentScopes.scope })
        .from(schema.agentScopes)
        .where(
          and(eq(schema.agentScopes.agentId, f.agent.id), eq(schema.agentScopes.connectionId, ids[connector] ?? "")),
        );
      return rows.map((r) => r.scope).sort();
    },
  };
}

async function connect(connector: string, toolPrefix: string, ownerUserId: string | null = null) {
  const id = crypto.randomUUID();
  const sealed = await sealSecret(
    f.keyWrapper,
    JSON.stringify({ accessToken: "fake-token", apiKey: "fake.fake.fake" }),
    `connector-connection|${f.org.id}|${id}`,
  );
  await f.db.insert(schema.connectorConnections).values({
    id,
    orgId: f.org.id,
    connector,
    toolPrefix,
    label: toolPrefix,
    serverUrl: CONNECTOR_CATALOG[connector]?.serverUrl ?? "",
    authType: "api_key",
    accountId: "9001",
    ownerUserId,
    secretCiphertext: sealed.ciphertext,
    wrappedDataKey: sealed.wrappedDataKey,
    kekId: sealed.kekId,
  });
  return id;
}

/** The tool as the agent's access tree lists it: what a screen reads and sends back. */
async function listed(at: readonly [Fixture["db"], string, string, string], connectionId: string, tool: string) {
  const c = (await getAgentAccess(...at)).connectors.find((x) => x.connectionId === connectionId);
  const words = tool.replaceAll("_", " ");
  const found = c?.scopes.flatMap((s) => s.tools).find((t) => t.label.toLowerCase() === words);
  if (!found) throw new Error(`the tree lists no ${tool}`);
  return found;
}

test("the tree, the matrix and the run's prompt name each tool as the agent calls it", async () => {
  const { ctx, ids, at, store } = await world();
  await store(...Object.values(ids).map((connectionId) => ({ connectionId, scope: "connector:*" })));
  const called = (await f.tools?.granted(ctx)) ?? [];
  const tree = await getAgentAccess(...at);
  const matrix = await accessMatrix(f.db, f.owner.id, f.org.id);
  for (const { connector } of CALLS) {
    const names = called.filter((t) => t.connectionId === ids[connector]).map((t) => t.name);
    expect(names).toHaveLength(Object.keys(CONNECTOR_CATALOG[connector]?.tools ?? {}).length);
    const branch = tree.connectors.find((c) => c.connectionId === ids[connector]);
    expect(branch?.scopes.flatMap((s) => s.tools.map((t) => t.name)).sort()).toEqual(names.sort());
    const columns = matrix.tools.filter((t) => t.connectionId === ids[connector]).map((t) => t.name);
    expect(columns.sort()).toEqual(names);
  }
  // What the prompt says of apps the agent can't use: none of these, all of them in the run.
  const offered = new Set(called.map((t) => t.name));
  expect(await pendingConnectors(f.db, f.org.id, offered, { agentId: f.agent.id })).toEqual([]);
});

test("the git tools keep the catalog's own names, whatever their connection's prefix", async () => {
  const { at } = await world();
  for (const host of GIT_HOST_IDS) {
    const id = await connect(host, `${host}_2`);
    const ours = Object.entries(CONNECTOR_CATALOG[host]?.tools ?? {}).flatMap(([name, t]) => (t.ours ? [name] : []));
    expect(ours.length).toBeGreaterThan(0);
    const names = (await getAgentAccess(...at)).connectors
      .find((c) => c.connectionId === id)
      ?.scopes.flatMap((s) => s.tools.map((t) => t.name));
    expect(names).toEqual(expect.arrayContaining(ours));
    expect(fullToolScope({ connector: host, toolPrefix: `${host}_2` }, `deny:${ours[0]}`)).toBe(`deny:${ours[0]}`);
  }
});

describe.each(CALLS)("$connector", ({ connector, tool, called, input }) => {
  test("one tool turned off, however it is said, is refused, and turned on again it runs", async () => {
    const { ids, at, call, store, stored } = await world();
    const connectionId = ids[connector] as string;
    const whole = { ...none, connectors: { [connectionId]: true } };
    const off = (name: string) => ({ ...whole, tools: { allow: [], deny: [{ connectionId, name }] } });
    await setAgentAccess(...at, whole);
    expect(await call(called, input)).toBe("ran");
    // A screen sends back the name its tree lists; an app opened before the names were one, the catalog's.
    for (const name of [(await listed(at, connectionId, tool)).name, tool, called]) {
      await setAgentAccess(...at, off(name));
      expect(await call(called, input)).toBe("noAccess");
      expect((await listed(at, connectionId, tool)).state).toBe("denied");
      expect(await stored(connector)).toEqual(["connector:*", `deny:${called}`]);
      await setAgentAccess(...at, whole);
      expect(await call(called, input)).toBe("ran");
    }
    // Stored by the bare name long ago: it holds with nobody touching it, and the next save keeps it.
    await store({ connectionId, scope: "connector:*" }, { connectionId, scope: `deny:${tool}` });
    expect(await call(called, input)).toBe("noAccess");
    expect((await listed(at, connectionId, tool)).state).toBe("denied");
    await giveConnection(...at, connectionId);
    expect(await stored(connector)).toEqual(["connector:*", `deny:${called}`]);
    expect(await call(called, input)).toBe("noAccess");
  });

  test("one tool given alone, however it is said, runs, and only that one", async () => {
    const { ctx, ids, at, call, store, stored } = await world();
    const connectionId = ids[connector] as string;
    for (const name of [(await listed(at, connectionId, tool)).name, tool, called]) {
      await setAgentAccess(...at, { ...none, tools: { allow: [{ connectionId, name }], deny: [] } });
      expect(await call(called, input)).toBe("ran");
      expect(await stored(connector)).toEqual([`tool:${called}`]);
    }
    await store({ connectionId, scope: `tool:${tool}` });
    expect(await call(called, input)).toBe("ran");
    expect(((await f.tools?.granted(ctx)) ?? []).map((t) => t.name)).toEqual([called]);
  });

  test("every bare name stored on its connection is that connection's tool, and no other's", async () => {
    const { ctx, ids, store } = await world();
    const connectionId = ids[connector] as string;
    const everything = Object.values(ids).map((id) => ({ connectionId: id, scope: "connector:*" }));
    const granted = async () => ((await f.tools?.granted(ctx)) ?? []).map((t) => t.name);
    await store(...everything);
    const all = await granted();
    const bare = Object.keys(CONNECTOR_CATALOG[connector]?.tools ?? {});
    await store(...everything, ...bare.map((name) => ({ connectionId, scope: `deny:${name}` })));
    const mine = new Set(bare.map((name) => `${called.slice(0, -tool.length)}${name}`));
    expect(await granted()).toEqual(all.filter((name) => !mine.has(name)));
    await store(...bare.map((name) => ({ connectionId, scope: `tool:${name}` })));
    expect(await granted()).toEqual(all.filter((name) => mine.has(name)));
  });
});

test("an agent's change to a teammate's tools, by its name in the tree or in words, is the call it stops", async () => {
  const { ids, at, call } = await world();
  const asker = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ada", handle: "ada", role: "Ops", instructions: "Be brief." },
    { model: "claude-sonnet-5-5" },
  );
  for (const { connector, tool, called, input } of CALLS) {
    const app = { id: `connector:${ids[connector]}`, label: connector };
    for (const name of [called, tool, tool.replaceAll("_", " ")]) {
      await setAgentAccess(...at, { ...none, connectors: { [ids[connector] as string]: true } });
      const lines = await accessLinesAt(f.db, f.org.id, [
        { app, on: true, tools: [{ name, on: false }], keepLevel: true },
      ]);
      const { proposals } = await proposeChange(
        { db: f.db, pubsub: f.pubsub, judge: f.context.judge },
        {
          orgId: f.org.id,
          agentId: asker.id,
          target: "agent_instructions",
          agentIds: [],
          access: [{ agentId: f.agent.id, lines }],
          change: "",
          rationale: "",
          requesterId: f.owner.id,
        },
      );
      expect(proposals).toHaveLength(1);
      await decideProposal(f.db, f.owner.id, f.org.id, proposals[0]?.id ?? "", "accept");
      expect(await call(called, input)).toBe("noAccess");
    }
  }
});

test("a second account of an app is its own: the bare name turns off the one it is stored on", async () => {
  const { ctx, ids, store } = await world();
  const own = await connect("telegram", "telegram_2", f.owner.id);
  const team = { connectionId: ids.telegram as string, scope: "connector:*" };
  await store(team, { connectionId: own, scope: "connector:*" }, { connectionId: own, scope: "deny:send_message" });
  const keys = await freshGrantedKeys(f.db, f.org.id, f.agent.id);
  const scope = "telegram:messages.write";
  expect(toolAccess(keys, { name: "telegram_2_send_message", scope, connectionId: own })).toBe("denied");
  expect(toolAccess(keys, { name: "telegram_send_message", scope, connectionId: team.connectionId })).toBe("inherited");
  expect(((await f.tools?.granted(ctx)) ?? []).map((t) => t.name)).toContain("telegram_send_message");
});

test("a copy of an agent goes without the tools stored as turned off for it by their bare names", async () => {
  const { ids, store } = await world();
  await store(
    { connectionId: null, scope: "*" },
    ...CALLS.map(({ connector, tool }) => ({ connectionId: ids[connector] as string, scope: `deny:${tool}` })),
  );
  const { agent } = await duplicateAgent({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.agent.id, {
    name: "Copy",
  });
  const keys = await freshGrantedKeys(f.db, f.org.id, agent.id);
  for (const { connector, called } of CALLS)
    expect(toolAccess(keys, { name: called, scope: "", connectionId: ids[connector] })).toBe("denied");
});
