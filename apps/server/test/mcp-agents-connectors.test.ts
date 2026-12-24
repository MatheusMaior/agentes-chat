import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import {
  AREA_READ_TOOL_NAMES,
  AREA_TOOL_NAMES,
  grantScopes,
  type McpConnect,
  type ToolSource,
} from "@agenteschat/engine";
import { callTool, connectApp, mcp } from "./ai-apps";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/** Agents, connectors, approvals and the Vault on `/mcp`: the same engine calls and refusals as the app's routes. */

const MANAGE = { access: "manage" as const, scope: "read write manage", name: "Claude Code" };
const BEARER = "fake-mcp-key-example-not-real";
const WHY = "The reporter confirmed it works now: closing the ticket ends the follow-up.";
const closed: Record<string, unknown>[] = [];
const server = { connectionId: "" };
const tickets: ToolSource = {
  name: "test-help-desk",
  tools: async () =>
    server.connectionId
      ? [
          {
            name: "helpdesk_close_ticket",
            description: "Close a ticket",
            scope: `custom:${server.connectionId}:write`,
            connectionId: server.connectionId,
            connectorLabel: "Help desk",
            sensitive: true,
            rememberAs: "close_ticket",
            inputSchema: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] },
            describe: (i) => ({ title: `Help desk: close ticket #${i.id}` }),
            execute: async (input) => {
              closed.push(input);
              return { content: "closed" };
            },
          },
        ]
      : [],
};
/** The MCP server connected by address: refuses a request without the key, and one address that is down. */
const mcpConnect: McpConnect = async (connection, headers) => {
  if (new URL(connection.serverUrl).hostname === "down.example.com")
    throw new Error(`connect failed with ${headers.authorization}`);
  if (headers.authorization !== `Bearer ${BEARER}`) throw new Error("401");
  return {
    listTools: async () => [
      { name: "search_tickets", description: "Search tickets", inputSchema: { type: "object" }, readOnlyHint: true },
      { name: "delete_ticket", description: "Delete a ticket", inputSchema: { type: "object" } },
    ],
    callTool: async () => ({ content: "[]", isError: false }),
    close: async () => {},
  };
};

let t: TestServer;
beforeEach(async () => {
  closed.length = 0;
  server.connectionId = "";
  t = await createTestServer({
    toolSources: [tickets],
    mcpConnect,
    resolveHost: async () => ["93.184.216.34"],
    reply: (req) => {
      const said = JSON.stringify(req.messages);
      if (JSON.stringify(req.messages.at(-1)?.content).includes("closed")) return { chunks: ["Closed."] };
      const id = Number([...said.matchAll(/close (\d+)/g)].at(-1)?.[1] ?? 0);
      return { chunks: [], toolUses: [{ name: "helpdesk_close_ticket", input: { id, why: WHY } }] };
    },
  });
});
afterEach(() => t.close());

async function setup() {
  const b = browser(t);
  await signUp(b, "owner@example.com");
  const seeded = await seedOrg(b);
  const ownerId = ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;
  const app = await connectApp(t, b, seeded.orgId, MANAGE);
  const call = (name: string, args: Record<string, unknown>, bearer = app.access) => callTool(t, bearer, name, args);
  const api = (who: Browser, path: string, init?: Parameters<Browser>[1]) =>
    who(`/api/app/organizations/${seeded.orgId}${path}`, init);
  return { b, ownerId, app, call, api, ...seeded };
}

const data = (r: Awaited<ReturnType<typeof callTool>>) => r.structuredContent as Record<string, unknown>;
const text = (r: Awaited<ReturnType<typeof callTool>>) => r.content.map((c) => c.text).join("\n");

describe("tools/list", () => {
  test("every area tool behind manage, only the reads with read; the whole list within its budget", async () => {
    const { b, orgId, app } = await setup();
    const res = await mcp(t, app.access, { jsonrpc: "2.0", id: 1, method: "tools/list" });
    const raw = await res.text();
    const names = (JSON.parse(raw) as { result: { tools: { name: string }[] } }).result.tools.map((x) => x.name);
    for (const name of AREA_TOOL_NAMES) expect(names).toContain(name);
    // The whole list with every area tool of ADR 0119 addenda of 2026-12-08: the ceiling is mcp.test.ts's 60,410.
    expect(raw.length).toBeLessThan(60_410);
    const reader = await connectApp(t, b, orgId, { access: "read", name: "Reader" });
    const read = (
      (await (await mcp(t, reader.access, { jsonrpc: "2.0", id: 2, method: "tools/list" })).json()) as {
        result: { tools: { name: string }[] };
      }
    ).result.tools.map((x) => x.name);
    for (const name of AREA_TOOL_NAMES)
      expect(read.includes(name)).toBe((AREA_READ_TOOL_NAMES as readonly string[]).includes(name));
  });
});

describe("agents", () => {
  test("read_agent shows the page's settings; update_agent changes level, model, owner, department and handle", async () => {
    const { b, orgId, agentId, call, api } = await setup();
    const member = await joinByInvitation(t, b, orgId, "member@example.com");
    const memberId = ((await (await member("/api/app/me")).json()) as { user: { id: string } }).user.id;
    const groups = (await (await api(b, "/agent-groups", { json: { name: "Support" } })).json()) as {
      groups: { id: string }[];
    };
    const read = data(await call("read_agent", { agent: "@dev" }));
    expect(read).toMatchObject({
      id: agentId,
      handle: "dev",
      approvals_level: "risky",
      approvals_level_follows_workspace: true,
      department: null,
    });
    const changed = await call("update_agent", {
      agent: "@dev",
      approvals_level: "always",
      model: "claude-haiku-5-5",
      owner_user_id: memberId,
      department_id: groups.groups[0]?.id,
      handle: "helper",
    });
    expect(changed.isError).toBeFalsy();
    expect(data(changed).changed).toEqual(
      expect.arrayContaining(["approvalsLevel", "model", "ownerUserId", "handle", "department"]),
    );
    const [row] = await t.db.select().from(schema.agents).where(eq(schema.agents.id, agentId));
    expect(row).toMatchObject({
      approvalsLevel: "always",
      model: "claude-haiku-5-5",
      ownerUserId: memberId,
      handle: "helper",
    });
    expect(data(await call("read_agent", { agent: "@helper" }))).toMatchObject({ department: "Support" });
  });

  test("read_agent gives someone who doesn't see an agent's details only what its page shows them", async () => {
    const { b, orgId, agentId, call } = await setup();
    const how = ["skills", "access", "scopes", "rules", "repositories", "merge_repositories", "browser", "plugins"];
    const own = data(await call("read_agent", { agent: "@dev", memory: true })) as Record<string, unknown>;
    expect(how.filter((k) => own[k] === null)).toEqual([]);
    expect(own.memory).toEqual([]);

    const member = await joinByInvitation(t, b, orgId, "member@example.com");
    const memberId = ((await (await member("/api/app/me")).json()) as { user: { id: string } }).user.id;
    await t.db.update(schema.agents).set({ ownerUserId: memberId }).where(eq(schema.agents.id, agentId));
    const app = await connectApp(t, member, orgId, { access: "read", name: "Member" });
    const other = await joinByInvitation(t, b, orgId, "other@example.com");
    const admin = ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;
    await t.db
      .update(schema.agents)
      .set({ audienceMode: "people", audienceUserIds: [memberId, admin], consultable: true })
      .where(eq(schema.agents.id, agentId));
    const theirs = await connectApp(t, other, orgId, { access: "read", name: "Other" });
    const readAs = async (access: string) =>
      (
        (await (
          await mcp(t, access, {
            jsonrpc: "2.0",
            id: 3,
            method: "tools/call",
            params: { name: "read_agent", arguments: { agent: "@dev", memory: true } },
          })
        ).json()) as { result: { structuredContent?: Record<string, unknown> } }
      ).result;
    expect((await readAs(app.access)).structuredContent?.skills).not.toBeNull();
    const hidden = (await readAs(theirs.access)).structuredContent ?? {};
    expect(hidden).toMatchObject({ handle: "dev", instructions: null });
    expect(how.filter((k) => hidden[k] !== null)).toEqual([]);
    expect(hidden.memory).toBeUndefined();
  });

  test("update_agent_instructions refuses with the version read before an edit made in the app", async () => {
    const { b, agentId, call, api } = await setup();
    const read = data(await call("read_agent", { agent: "@dev" })) as {
      instructions_version: string;
      updated_at: string;
    };
    expect(read.instructions_version).toMatch(/^[0-9a-f]{16}$/);
    expect(Date.parse(read.updated_at)).not.toBeNaN();
    const first = await call("update_agent_instructions", {
      agent: "@dev",
      instructions: "Answer support tickets in plain words.",
      expected_version: read.instructions_version,
    });
    expect(first.isError).toBeFalsy();
    const version = (data(first) as { instructions_version: string }).instructions_version;
    expect(version).not.toBe(read.instructions_version);
    expect(data(await call("read_agent", { agent: "@dev" }))).toMatchObject({ instructions_version: version });
    // Someone changes them in the app: the version read before no longer matches, and nothing is overwritten.
    await api(b, `/agents/${agentId}`, { method: "PATCH", json: { instructions: "Edited in the app." } });
    const stale = await call("update_agent_instructions", {
      agent: "@dev",
      instructions: "A blind overwrite.",
      expected_version: version,
    });
    expect(stale.isError).toBe(true);
    expect(text(stale)).toContain("changed since they were read");
    const [row] = await t.db.select().from(schema.agents).where(eq(schema.agents.id, agentId));
    expect(row?.instructions).toBe("Edited in the app.");
    // Without a version it replaces them, as before.
    expect((await call("update_agent_instructions", { agent: "@dev", instructions: "New." })).isError).toBeFalsy();
  });

  test("a member without manage_agents gets the refusal PATCH gives, and nothing is saved", async () => {
    const { b, orgId, agentId, api } = await setup();
    const member = await joinByInvitation(t, b, orgId, "member@example.com");
    const app = await connectApp(t, member, orgId, MANAGE);
    const route = await api(member, `/agents/${agentId}`, { method: "PATCH", json: { approvalsLevel: "never" } });
    expect(route.status).toBe(403);
    const tool = await callTool(t, app.access, "update_agent", {
      agent: "@dev",
      approvals_level: "never",
      handle: "other",
    });
    expect(tool.isError).toBe(true);
    expect(text(tool)).toBe(((await route.json()) as { error: { message: string } }).error.message);
    const [row] = await t.db.select().from(schema.agents).where(eq(schema.agents.id, agentId));
    expect(row).toMatchObject({ handle: "dev", approvalsLevelOwn: false });
  });

  test("delete needs the agent's name typed; archive needs confirm", async () => {
    const { agentId, call } = await setup();
    const wrong = await call("agent_lifecycle", { action: "delete", agent: "@dev", confirm_name: "Devv" });
    expect(wrong.isError).toBe(true);
    expect(text(wrong)).toContain("confirm_name");
    expect((await call("agent_lifecycle", { action: "archive", agent: "@dev" })).isError).toBe(true);
    const [still] = await t.db.select().from(schema.agents).where(eq(schema.agents.id, agentId));
    expect(still?.archivedAt).toBeNull();
    expect(
      (await call("agent_lifecycle", { action: "delete", agent: agentId, confirm_name: " dev " })).isError,
    ).toBeFalsy();
    const [gone] = await t.db.select().from(schema.agents).where(eq(schema.agents.id, agentId));
    expect(gone?.deletedAt).not.toBeNull();
  });

  test("agent_access: its owner may narrow what it uses, not widen it, as on the route", async () => {
    const { b, orgId, agentId, api } = await setup();
    const member = await joinByInvitation(t, b, orgId, "member@example.com");
    const memberId = ((await (await member("/api/app/me")).json()) as { user: { id: string } }).user.id;
    await api(b, `/agents/${agentId}`, { method: "PATCH", json: { ownerUserId: memberId } });
    await grantScopes(t.db, orgId, agentId, [
      { connectionId: null, scope: "drive:read" },
      { connectionId: null, scope: "issues:read" },
    ]);
    const app = await connectApp(t, member, orgId, MANAGE);
    const narrowed = await callTool(t, app.access, "agent_access", {
      action: "connections",
      agent: "@dev",
      scopes: [{ connection_id: null, scope: "drive:read" }],
    });
    expect(narrowed.isError).toBeFalsy();
    const widened = await callTool(t, app.access, "agent_access", {
      action: "connections",
      agent: "@dev",
      all: true,
    });
    expect(widened.isError).toBe(true);
    const route = await api(member, `/agents/${agentId}/access`, {
      method: "PUT",
      json: { all: true, connectors: {}, scopes: [], tools: { allow: [], deny: [] } },
    });
    expect(route.status).toBe(403);
    expect(text(widened)).toBe(((await route.json()) as { error: { message: string } }).error.message);
  });
});

describe("connectors", () => {
  test("a custom MCP server by address with a key, for one agent: the key is never echoed, audited or in an error", async () => {
    const { b, orgId, call, api } = await setup();
    // A personal connection goes on for its person's own agents; `agents` gives it to others they manage, as the
    // connect dialog's last step does. @helper and @writer are a member's.
    const member = await joinByInvitation(t, b, orgId, "member@example.com");
    const memberId = ((await (await member("/api/app/me")).json()) as { user: { id: string } }).user.id;
    for (const name of ["Helper", "Writer"])
      await call("create_agent", { name, owner_user_id: memberId, idempotency_key: name });
    const connected = await call("connect", {
      action: "custom_mcp",
      url: "https://mcp.example.com/mcp",
      api_key: BEARER,
      name: "Help desk",
      personal: true,
      agents: ["@helper"],
      idempotency_key: "desk-1",
    });
    expect(connected.isError).toBeFalsy();
    const out = data(connected) as { status: string; server: { id: string }; agents: string[] };
    expect(out.status).toBe("connected");
    const serverId = out.server.id;
    const levels = async (handle: string) => {
      const agent = (await t.db.select().from(schema.agents).where(eq(schema.agents.handle, handle)))[0];
      const tree = (await (await api(b, `/agents/${agent?.id}/access`)).json()) as {
        connectors: { connectionId: string; state: string }[];
      };
      return tree.connectors.find((c) => c.connectionId === serverId)?.state;
    };
    expect(await levels("helper")).toBe("granted");
    expect(await levels("writer")).not.toBe("granted");
    // The same key again: the same answer, nothing connected twice.
    const again = data(
      await call("connect", {
        action: "custom_mcp",
        url: "https://mcp.example.com/mcp",
        api_key: BEARER,
        idempotency_key: "desk-1",
      }),
    );
    expect(again).toEqual({ id: serverId, repeated: true });

    const listed = await call("read_connectors", { what: "custom_servers" });
    expect(JSON.stringify(listed)).not.toContain(BEARER);
    const down = await call("connect", {
      action: "custom_mcp",
      url: "https://down.example.com/mcp",
      api_key: BEARER,
      idempotency_key: "desk-2",
    });
    // A server that doesn't answer is connected with the reason its tools weren't read, the key taken out of it.
    expect((data(down) as { server: { tools_error: string } }).server.tools_error).toContain("[hidden]");
    expect(JSON.stringify(down)).not.toContain(BEARER);
    const audit = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, orgId));
    expect(JSON.stringify(audit)).not.toContain(BEARER);

    // Its tools classified one by one, then as suggested.
    const set = await call("connector_tools", {
      server_id: serverId,
      action: "set",
      tools: [{ name: "delete_ticket", class: "approval" }],
    });
    expect(set.isError).toBeFalsy();
    expect((data(set) as { tools: { name: string; class: string }[] }).tools).toContainEqual({
      name: "delete_ticket",
      class: "approval",
    });
    const suggested = await call("connector_tools", { server_id: serverId, action: "accept_suggestion" });
    expect(suggested.isError).toBeFalsy();
    expect((data(suggested) as { tools: { name: string; class: string }[] }).tools).toContainEqual({
      name: "search_tickets",
      class: "read",
    });
    // Classing one tool leaves the others as they were: their names and whether anyone confirmed them.
    const others = async () =>
      (await t.db.select().from(schema.customTools))
        .filter((x) => x.name === "search_tickets")
        .map((x) => ({ label: x.label, confirmedAt: x.confirmedAt }));
    const before = await others();
    expect(before[0]?.label).not.toBe("search_tickets");
    const one = await call("connector_tools", {
      server_id: serverId,
      action: "set",
      tools: [{ name: "delete_ticket", class: "off" }],
    });
    expect(one.isError).toBeFalsy();
    expect(await others()).toEqual(before);

    // Its level on an agent, as the agent page's picker sets it: read is its read scope alone, read_write all of it.
    const level = (value: string) =>
      call("agent_access", { action: "level", agent: "@dev", connection_id: serverId, level: value });
    const dev = async () =>
      (
        data(await call("read_agent", { agent: "@dev" })) as {
          access: { connectors: { connection_id: string; level: string }[] };
        }
      ).access.connectors.find((c) => c.connection_id === serverId)?.level;
    // A personal connection is on for its person's own agents.
    expect(await dev()).toBe("write");
    expect((await level("read")).isError).toBeFalsy();
    expect(await dev()).toBe("read");
    const devId = (await t.db.select().from(schema.agents).where(eq(schema.agents.handle, "dev")))[0]?.id ?? "";
    const scopes = async () =>
      (await t.db.select().from(schema.agentScopes).where(eq(schema.agentScopes.agentId, devId)))
        .filter((g) => g.connectionId === serverId)
        .map((g) => g.scope);
    expect(await scopes()).toEqual([`custom:${serverId}:read`]);
    await level("read_write");
    expect(await dev()).toBe("write");
    expect(await scopes()).toEqual(["connector:*"]);
    await level("none");
    expect(await scopes()).toEqual([]);
    expect(await dev()).toBe("none");
  });

  test("a create without its idempotency key is refused; disconnect needs confirm", async () => {
    const { call } = await setup();
    const refused = await call("connect", {
      action: "custom_mcp",
      url: "https://mcp.example.com/mcp",
      api_key: BEARER,
    });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toContain("idempotency_key");
    const id = (
      data(
        await call("connect", {
          action: "custom_mcp",
          url: "https://mcp.example.com/mcp",
          api_key: BEARER,
          idempotency_key: "k",
        }),
      ) as {
        server: { id: string };
      }
    ).server.id;
    expect((await call("connect", { action: "disconnect", connection_id: id })).isError).toBe(true);
    expect((await call("connect", { action: "disconnect", connection_id: id, confirm: true })).isError).toBeFalsy();
    expect((data(await call("read_connectors", { what: "custom_servers" })) as { servers: unknown[] }).servers).toEqual(
      [],
    );
  });

  test("an integration app's token is shown once; the same key again answers without it", async () => {
    const { call, channelId } = await setup();
    const args = {
      action: "integration_create",
      name: "Help desk bot",
      channels: [{ channel_id: channelId, can_post: true }],
      idempotency_key: "bot-1",
    };
    const first = data(await call("connect", args)) as { token: string; shown_once: boolean };
    expect(first.token).toStartWith("agi_");
    expect(first.shown_once).toBe(true);
    const again = data(await call("connect", args));
    expect(again).toMatchObject({ token: null, webhook_secret: null, repeated: true });
    // A new token stops the one in use: the app asks first, and so does this.
    const app = (first as unknown as { app: { id: string } }).app.id;
    const unasked = await call("connect", { action: "integration_token", app_id: app, idempotency_key: "rot-1" });
    expect(unasked.isError).toBe(true);
    expect(text(unasked)).toContain("confirm");
    const audit = await t.db.select().from(schema.auditLog);
    expect(JSON.stringify(audit)).not.toContain(first.token);
  });
});

describe("approvals", () => {
  async function helpDesk() {
    const s = await setup();
    const [connection] = await t.db
      .insert(schema.connectorConnections)
      .values({
        orgId: s.orgId,
        connector: "custom:helpdesk",
        label: "Help desk",
        toolPrefix: "helpdesk",
        serverUrl: "https://helpdesk.example.com/mcp",
        authType: "none",
      })
      .returning();
    server.connectionId = connection?.id ?? "";
    await grantScopes(t.db, s.orgId, s.agentId, [
      { connectionId: server.connectionId, scope: `custom:${server.connectionId}:write` },
    ]);
    const ask = async (body: string) => {
      await s.api(s.b, `/channels/${s.channelId}/messages`, { json: { body } });
      await t.drain();
      const pending = data(await s.call("read_approvals", {})) as { approvals: { id: string; can_decide: boolean }[] };
      return pending.approvals;
    };
    return { ...s, ask };
  }

  test("approved through the app: the action runs, the decision names the app; a member who can't decide is refused", async () => {
    const { b, orgId, call } = await helpDesk();
    // Sent through the app: waiting for an approval, the wait names it.
    const sent = data(await call("send_to_agent", { agent: "dev", message: "close 1", wait_seconds: 0 })) as {
      task_id: string;
    };
    await t.drain();
    const waiting = data(await call("wait_for_reply", { task_id: sent.task_id, timeout_seconds: 1 })) as {
      status: string;
      approval_id: string;
    };
    expect(waiting.status).toBe("waiting_approval");
    const first = { id: waiting.approval_id };
    const member = await joinByInvitation(t, b, orgId, "member@example.com");
    const memberApp = await connectApp(t, member, orgId, MANAGE);
    const refused = await callTool(t, memberApp.access, "approvals", { action: "approve", approval_ids: [first?.id] });
    expect(refused.isError).toBe(true);
    expect(closed).toEqual([]);
    const approved = await call("approvals", { action: "approve", approval_ids: [first?.id] });
    expect(approved.isError).toBeFalsy();
    await t.drain();
    expect(closed).toEqual([{ id: 1 }]);
    const [row] = await t.db
      .select()
      .from(schema.approvals)
      .where(eq(schema.approvals.id, first?.id ?? ""));
    expect(row).toMatchObject({ status: "approved", decidedViaApp: "Claude Code" });
    const [audit] = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "approval.approved"));
    expect(audit?.details).toMatchObject({ app: "Claude Code" });
    // The app's own audit row keeps ids and outcomes: never the agent's words on the card.
    const changed = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "apps.updated"));
    expect(changed.length).toBeGreaterThan(0);
    expect(JSON.stringify(changed)).not.toContain(WHY);
  });

  test("approve_for_good makes a rule the next call runs by; remove_rule takes it away", async () => {
    const { agentId, ask, call } = await helpDesk();
    const [first] = await ask("@dev close 1");
    expect((await call("approvals", { action: "approve_for_good", approval_id: first?.id })).isError).toBeFalsy();
    await t.drain();
    const rules = data(await call("read_approvals", { what: "rules", agent: agentId })) as { rules: { id: string }[] };
    expect(rules.rules).toHaveLength(1);
    expect(await ask("@dev close 2")).toEqual([]);
    expect(closed).toEqual([{ id: 1 }, { id: 2 }]);
    expect(
      (await call("approvals", { action: "remove_rule", agent: "@dev", rule_id: rules.rules[0]?.id })).isError,
    ).toBeFalsy();
    expect(
      (data(await call("read_approvals", { what: "rules", agent: agentId })) as { rules: unknown[] }).rules,
    ).toEqual([]);
  });
});

describe("vault", () => {
  test("read_vault names the items, never their values", async () => {
    const { b, api, call } = await setup();
    const password = "hunter2-example-vault-password";
    const made = await api(b, "/vault/items", {
      json: {
        kind: "login",
        scope: "team",
        title: "Help desk",
        website: "https://helpdesk.example.com",
        username: "ops",
        secret: password,
      },
    });
    expect(made.status).toBe(201);
    const { id } = (await made.json()) as { id: string };
    for (const args of [{ what: "items" }, { what: "item", item_id: id }, { what: "credentials" }]) {
      const r = await call("read_vault", args);
      expect(r.isError).toBeFalsy();
      expect(JSON.stringify(r)).not.toContain(password);
      expect(JSON.stringify(r)).not.toContain("sk-ant-api-secret-9876");
    }
  });
});
