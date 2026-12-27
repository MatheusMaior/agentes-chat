import { afterEach, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  CALLER_META_KEY,
  type ConnectorDeps,
  connectCustomServer,
  createAgent,
  createConnectorToolSource,
  createPermissionToolSource,
  createToolGateway,
  grantScopes,
  NEW_AGENT_DEFAULTS,
  postPersonMessage,
  saveCustomTools,
} from "../src";
import { fakeGithubMcp } from "./fake-mcp";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const SERVER = "https://tools.example.com/mcp";
const SECRET = "test-secret-".padEnd(32, "x");
const INPUT = { owner: "acme", repo: "app", pullNumber: 42 };
const WHY = "The person asked for a pull request this app reads, and I hold none of its tools.";

const NOBODY = "00000000-0000-4000-8000-000000000000";

/**
 * A server by address whose key serves only `serves`: a new agent @ops, the fixture's agent, or none here. The gateway
 * with it and `request_permission`; the connection; @ops's id.
 */
async function world(serves: "ops" | "agent" | "nobody", listed = true, access: "read" | "approval" = "read") {
  f = await setup();
  const ops = (await createAgent(f.db, f.owner.id, f.org.id, { name: "Ops", handle: "ops" }, NEW_AGENT_DEFAULTS)).id;
  const agents = [{ ops, agent: f.agent.id, nobody: NOBODY }[serves]];
  const mcp = fakeGithubMcp({ experimental: { [CALLER_META_KEY]: { agents } } });
  const deps: ConnectorDeps = {
    db: f.db,
    keyWrappers: [f.keyWrapper],
    publicUrl: "https://chat.example.com",
    resolveHost: async () => ["93.184.216.34"],
    connect: mcp.connect,
  };
  const started = await connectCustomServer(deps, f.owner.id, f.org.id, {
    serverUrl: SERVER,
    apiKey: "test-key",
    label: "Tools",
  });
  if (started.status !== "connected") throw new Error(`expected connected, got ${started.status}`);
  await saveCustomTools(deps, f.owner.id, f.org.id, started.server.id, {
    label: "Tools",
    tools: [{ name: "pull_request_read", access, label: "Read a pull request" }],
  });
  // A new connection reaches every agent: each test gives the fixture's agent what it needs.
  await f.db.delete(schema.agentScopes).where(eq(schema.agentScopes.connectionId, started.server.id));
  const connectors = createConnectorToolSource({
    ...deps,
    ...(listed ? { callerIdentity: new Map([["tools.example.com", SECRET]]) } : {}),
  });
  const gateway = createToolGateway({
    sources: [createPermissionToolSource({ servedAgents: connectors.servedAgents }), connectors],
  });
  return { mcp, gateway, connectionId: started.server.id, ops };
}

async function runContext() {
  const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "x",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
    })
    .returning();
  return {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run?.id ?? "",
    channelId: f.general.id,
    threadRootId: msg.id,
    triggerMessageId: msg.id,
  };
}

const grantsOn = async (connectionId: string) =>
  f.db
    .select()
    .from(schema.agentScopes)
    .where(and(eq(schema.agentScopes.agentId, f.agent.id), eq(schema.agentScopes.connectionId, connectionId)));

test("a listed server whose key serves another agent: request_permission refuses before any card and names that agent", async () => {
  const { gateway, connectionId } = await world("ops");
  const ctx = await runContext();

  const asked = await gateway.invoke(ctx, {
    toolUseId: "p1",
    name: "request_permission",
    input: { why: WHY, permission: `connector:${connectionId}` },
  });
  expect(asked.type).toBe("result");
  const said = asked.type === "result" ? asked.output.content : "";
  expect(said).toContain("Not turned on: Tools's key serves only @ops here, not you");
  expect(said).toContain("Hand the task to @ops with ask_agent");
  expect(await f.db.select().from(schema.approvals)).toHaveLength(0);
  expect(await grantsOn(connectionId)).toHaveLength(0);
});

test("an agent that holds a connection its key doesn't serve: the call never reaches the server and its access goes", async () => {
  const { mcp, gateway, connectionId } = await world("nobody");
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId, scope: `custom:${connectionId}:read` }]);
  const ctx = await runContext();

  const called = await gateway.invoke(ctx, { toolUseId: "t1", name: "tools_pull_request_read", input: INPUT });
  expect(called.type).toBe("result");
  const said = called.type === "result" ? called.output.content : "";
  // An agent the person can't reach is never named.
  expect(said).toContain("key serves another agent here, not you");
  expect(said).toContain("Your access to it was removed.");
  expect(mcp.calls).toHaveLength(0);
  expect(await grantsOn(connectionId)).toHaveLength(0);
});

test("the agent the key serves, and any agent of a server not listed, work as before", async () => {
  const served = await world("agent");
  const scope = `custom:${served.connectionId}:read`;
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: served.connectionId, scope }]);
  const ctx = await runContext();
  const ran = await served.gateway.invoke(ctx, { toolUseId: "t1", name: "tools_pull_request_read", input: INPUT });
  expect(ran.type === "result" && ran.output.content).toContain("PR #42");
  await f.close();

  // Not on MCP_CALLER_IDENTITY: what it declares is anyone's word, and changes nothing.
  const unlisted = await world("ops", false);
  const asked = await unlisted.gateway.invoke(await runContext(), {
    toolUseId: "p1",
    name: "request_permission",
    input: { why: WHY, permission: `connector:${unlisted.connectionId}` },
  });
  expect(asked.type === "result" ? asked.output.content : asked.type).toBe("approval");
});

test("a call that would ask a person first is refused before any card when the key serves another agent", async () => {
  const { mcp, gateway, connectionId } = await world("ops", true, "approval");
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId, scope: `custom:${connectionId}:write` }]);
  const ctx = await runContext();

  const called = await gateway.invoke(ctx, { toolUseId: "t1", name: "tools_pull_request_read", input: INPUT });
  expect(called.type).toBe("result");
  expect(called.type === "result" ? called.output.content : "").toContain("Hand the task to @ops");
  expect(await f.db.select().from(schema.approvals)).toHaveLength(0);
  expect(mcp.calls).toHaveLength(0);
  expect(await grantsOn(connectionId)).toHaveLength(0);
  const changes = await f.db
    .select({ details: schema.auditLog.details })
    .from(schema.auditLog)
    .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "agent.access_changed")));
  expect(changes.map((c) => c.details)).toContainEqual(
    expect.objectContaining({ connectionId, level: "none", reason: "key_serves_other_agents" }),
  );
});
