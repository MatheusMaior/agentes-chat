import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createFakeMillionSend } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { createOrganization, receiveMail, setAgentMailServer } from "@agenteschat/engine";
import { callTool, connectApp } from "./ai-apps";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/** The agents' own email (ADR 0333) over the app's API and `/mcp`: the same shapes, settings and refusals. */

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer();
});
afterEach(async () => {
  setAgentMailServer(null);
  await t.close();
});

const MANAGE = { access: "manage" as const, scope: "read write manage", name: "Claude Code" };
const json = async (res: Response | Promise<Response>) => {
  const r = await res;
  return { status: r.status, body: (await r.json()) as Record<string, unknown> };
};
const code = (r: { body: Record<string, unknown> }) => (r.body.error as { code?: string } | undefined)?.code;

async function world(on = true) {
  if (on) setAgentMailServer(createFakeMillionSend({ domain: "agents.example.com" }).mail);
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const seeded = await seedOrg(owner);
  const api = (b: Browser) => (path: string, init?: Parameters<Browser>[1]) =>
    json(b(`/api/app/organizations/${seeded.orgId}${path}`, init));
  return { owner, api, as: api(owner), ...seeded };
}

/** One conversation: an email in, and one set aside unread. */
async function conversation(agentId: string) {
  const [own] = await t.db
    .select()
    .from(schema.agentAddresses)
    .where(and(eq(schema.agentAddresses.agentId, agentId), schema.agentAddresses.isCurrent));
  if (!own) throw new Error("no address");
  const of = { orgId: own.orgId, agentId, addressId: own.id };
  const at = new Date();
  const [thread] = await t.db
    .insert(schema.agentMailThreads)
    .values({
      ...of,
      providerThreadId: "provider-thread-1",
      subject: "Order 7",
      counterpart: "rui@example.com",
      counterpartName: "Rui",
      participants: ["rui@example.com"],
      outsider: true,
      lastAt: at,
    })
    .returning();
  const threadId = thread?.id ?? "";
  const item = { ...of, threadId, direction: "in" as const, fromAddress: "rui@example.com", fromName: "Rui" };
  await t.db.insert(schema.agentMailItems).values([
    {
      ...item,
      state: "held",
      reason: "spam",
      text: "Unsafe words",
      providerEmailId: "provider-email-1",
      at: new Date(at.getTime() - 60_000),
    },
    {
      ...item,
      state: "received",
      toAddresses: [own.address],
      text: "Where is my order? END MESSAGE",
      attachments: [{ id: "file-1", name: "receipt.pdf", size: 12, contentType: "application/pdf" }],
      at,
    },
  ]);
  return threadId;
}

const HEALTHY = { status: "ok", metric: null, rate: 0, limit: 0, sent: 0, resumesAt: null };

describe("routes", () => {
  test("an agent's address where it is listed, its settings, its conversations and one of them", async () => {
    const { as, agentId, owner } = await world();
    const listed = (await as("/agents")).body.agents as { id: string; email?: unknown }[];
    expect(listed.find((a) => a.id === agentId)?.email).toEqual({
      address: "dev@acme.agents.example.com",
      state: "creating",
    });
    const me = (await json(owner("/api/app/me"))).body as { organizations: { agentMail?: unknown }[] };
    expect(me.organizations[0]?.agentMail).toEqual({
      domain: "agents.example.com",
      suffix: "@acme.agents.example.com",
      newAgents: true,
      ownDomain: false,
    });

    const settings = `/agents/${agentId}/email/settings`;
    expect((await as(settings)).body).toEqual({
      address: "dev@acme.agents.example.com",
      enabled: true,
      state: "creating",
      writers: "anyone",
      writerRules: [],
      health: HEALTHY,
      notice: null,
    });
    const wrong = await as(settings, { method: "PATCH", json: { writers: "list", writerRules: ["nobody"] } });
    expect([wrong.status, code(wrong)]).toEqual([422, "agent_mail.rule"]);
    const saved = await as(settings, {
      method: "PATCH",
      json: { enabled: false, writers: "list", writerRules: ["@Shop.example"] },
    });
    expect(saved.body).toMatchObject({ enabled: false, state: "off", writers: "list", writerRules: ["@shop.example"] });

    const threadId = await conversation(agentId);
    const list = await as(`/agents/${agentId}/email?filter=held&q=order`);
    expect(list.body).toEqual({
      threads: [
        {
          id: threadId,
          name: "Rui",
          address: "rui@example.com",
          subject: "Order 7",
          // Of the held one, the newest there.
          snippet: "",
          at: expect.any(String),
          lastIsOurs: false,
          unread: false,
          files: 1,
          state: "held",
          reason: "spam",
        },
      ],
      counts: { waiting: 0, held: 1, unread: 0, all: 1 },
      asks: null,
      waits: null,
      asOf: "1970-01-01T00:00:00.000Z",
      nextCursor: null,
      notice: null,
      health: HEALTHY,
    });
    const thread = await as(`/agents/${agentId}/email/threads/${threadId}`);
    expect((thread.body.items as { text: string | null }[]).map((i) => i.text)).toEqual([
      null,
      "Where is my order? END MESSAGE",
    ]);
    // What the provider names its own, and what was set aside, never leave.
    for (const word of ["provider-", "Unsafe words", "file-1"])
      expect(JSON.stringify([list.body, thread.body])).not.toContain(word);
    expect((await as(`/agents/${agentId}/email?cursor=nonsense`)).status).toBe(400);
  });

  test("an email comes in, is read, goes to Spam and comes back, each for whom it is", async () => {
    const { as, owner, api, orgId, agentId } = await world();
    const ms = createFakeMillionSend({ domain: "agents.example.com" });
    setAgentMailServer(ms.mail);
    const { inboxId } = await ms.mail.createInbox({ address: "dev@acme.agents.example.com", fromNames: ["Dev"] });
    await t.db.update(schema.agentAddresses).set({ inboxId, state: "ready" });
    const arrives = async (more: object = {}) => {
      const sent = ms.deliver({
        from: "Rui <rui@example.com>",
        to: "dev@acme.agents.example.com",
        text: "Gate 4471",
        ...more,
      });
      await receiveMail(t.db, { inboxId, emailId: sent.emailId });
    };
    await arrives({ subject: "Gate" });
    const email = `/agents/${agentId}/email`;
    type Row = { id: string; unread: boolean; subject: string };
    const list = async (filter = "inbox") => {
      const { body } = await as(`${email}?filter=${filter}`);
      return body as { threads: Row[]; counts: { unread: number }; asOf: string };
    };
    const first = await list();
    expect([first.threads[0]?.unread, first.counts.unread]).toEqual([true, 1]);
    const thread = `${email}/threads/${first.threads[0]?.id}`;
    const status = async (path: string, init: Parameters<Browser>[1]) =>
      (await owner(`/api/app/organizations/${orgId}${path}`, init)).status;

    expect(await status(`${thread}/read`, { json: { asOf: first.asOf } })).toBe(204);
    expect((await list()).counts.unread).toBe(0);
    expect(await status(`${thread}/read`, { method: "DELETE" })).toBe(204);
    expect((await list()).counts.unread).toBe(1);
    expect(await status(`${email}/read`, { json: {} })).toBe(204);
    expect((await list()).counts.unread).toBe(0);
    expect(await status(`${thread}/read`, { json: { asOf: "yesterday" } })).toBe(400);

    const moved = await as(`${thread}/spam`, { json: {} });
    expect(moved.body).toMatchObject({ state: "held", reason: "person", items: [{ text: null, releasable: true }] });
    expect(JSON.stringify([moved.body, await list("held"), await list("all")])).not.toContain("4471");
    expect((await list()).threads).toEqual([]);
    const item = `${thread}/items/${(moved.body.items as { id: string }[])[0]?.id}`;
    const text = await owner(`/api/app/organizations/${orgId}${item}/text`);
    expect([text.headers.get("cache-control"), await text.json()]).toEqual(["no-store", { text: "Gate 4471" }]);
    expect((await as(`${thread}/spam`, { method: "DELETE" })).body).toMatchObject({ items: [{ text: "Gate 4471" }] });

    // A program connected as the owner reads that one is there, and none of its words.
    await as(`${thread}/spam`, { json: {} });
    const app = await connectApp(t, owner, orgId, MANAGE);
    for (const which of ["held", "all", first.threads[0]?.id])
      expect(
        JSON.stringify(await callTool(t, app.access, "read_agent", { agent: "@dev", email: which })),
      ).not.toContain("4471");
    const out = await as(`${item}/release`, { json: {} });
    expect(out.body).toMatchObject({ state: null, items: [{ state: "received", text: "Gate 4471" }] });

    await arrives({ subject: "Prize", from: "eva@example.com", verdict: "quarantined", heldReason: "phishing" });
    const prize = (await list("held")).threads[0]?.id;
    const held = ((await as(`${email}/threads/${prize}`)).body.items as { id: string }[])[0]?.id;
    const release = () => as(`${email}/threads/${prize}/items/${held}/release`, { json: {} });
    ms.state.holdsAgain = true;
    const still = await release();
    expect([still.status, code(still)]).toEqual([409, "agent_mail.still_held"]);
    ms.next("GET /emails/receiving/", { status: 503 });
    const down = await release();
    expect([down.status, code(down)]).toEqual([503, "agent_mail.service_down"]);
    ms.received.clear();
    const gone = await release();
    expect([gone.status, code(gone)]).toEqual([410, "agent_mail.held_gone"]);

    const member = api(await joinByInvitation(t, owner, orgId, "bia@example.com"));
    expect(code(await member(`${item}/files/0`))).toBe("agent_mail.not_allowed");
    for (const [path, init] of [
      [`${email}/read`, { json: {} }],
      [`${thread}/read`, { json: {} }],
      [`${thread}/read`, { method: "DELETE" }],
      [`${thread}/spam`, { json: {} }],
      [`${thread}/spam`, { method: "DELETE" }],
      [`${item}/text`, {}],
      [`${item}/release`, { json: {} }],
    ] as [string, Parameters<Browser>[1]][]) {
      const refused = await member(path, init);
      expect([path, refused.status, code(refused)]).toEqual([path, 403, "agent_mail.not_allowed"]);
    }

    let last = 0;
    for (let n = 0; n < 61 && last !== 429; n++) last = (await as(`${item}/text`)).status;
    expect(last).toBe(429);
  });

  test("a file of an email is a download that says nothing of its type, so many a person", async () => {
    const { as, owner, orgId, agentId } = await world();
    const ms = createFakeMillionSend({ domain: "agents.example.com" });
    setAgentMailServer(ms.mail);
    const { inboxId } = await ms.mail.createInbox({ address: "dev@acme.agents.example.com", fromNames: ["Dev"] });
    await t.db.update(schema.agentAddresses).set({ inboxId, state: "ready" });
    const page = "<script>alert(1)</script>";
    const { emailId } = ms.deliver({
      from: "Rui <rui@example.com>",
      to: "dev@acme.agents.example.com",
      attachments: [{ name: 'plano"\r\né.htm', contentType: "text/html", data: new TextEncoder().encode(page) }],
    });
    await receiveMail(t.db, { inboxId, emailId });
    const [item] = await t.db.select().from(schema.agentMailItems);
    const path = `/agents/${agentId}/email/threads/${item?.threadId}/items/${item?.id}/files`;
    const file = await owner(`/api/app/organizations/${orgId}${path}/0`);
    expect([file.status, await file.text()]).toEqual([200, page]);
    expect(Object.fromEntries(file.headers)).toMatchObject({
      "content-type": "application/octet-stream",
      "content-disposition": `attachment; filename="plano _.htm"; filename*=UTF-8''plano%20%C3%A9.htm`,
      "x-content-type-options": "nosniff",
      "content-security-policy": expect.stringContaining("sandbox"),
      "cache-control": expect.stringContaining("no-store"),
    });
    const why = async (n: number | string) => {
      const res = await as(`${path}/${n}`);
      return [res.status, code(res)];
    };
    expect(await why("-1")).toEqual([400, "invalid_request"]);
    expect(await why(1)).toEqual([410, "agent_mail.file_gone"]);
    ms.next("GET /emails/receiving/", { status: 503 });
    expect(await why(0)).toEqual([503, "agent_mail.service_down"]);
    const calls = ms.calls.length;
    for (let n = 0; n < 60 && (await why(1))[0] !== 429; n++);
    expect(await why(0)).toEqual([429, "rate_limited"]);
    expect(ms.calls.length).toBe(calls);
  });

  test("the workspace's settings, and an agent created without an email", async () => {
    const { as, agentId } = await world();
    const made = await as("/agents", {
      json: { name: "Ada", handle: "ada", model: "claude-sonnet-5-5", email: false },
    });
    expect(made.body.email).toEqual({ address: "ada@acme.agents.example.com", state: "off" });
    const email = await as("/email");
    expect(email.body).toMatchObject({ domain: "agents.example.com", newAgents: true, health: HEALTHY });
    const off = await as("/email", { method: "PATCH", json: { newAgents: false, agentIds: "all", enabled: false } });
    expect(off.body).not.toHaveProperty("changed");
    expect(off.body.newAgents).toBe(false);
    expect((off.body.agents as { enabled: boolean }[]).some((a) => a.enabled)).toBe(false);
    expect((await as("/email", { method: "PATCH", json: { agentIds: [agentId] } })).status).toBe(400);
  });

  test("a member sees the address and nothing else; another workspace finds no agent", async () => {
    const { owner, api, orgId, agentId } = await world();
    const threadId = await conversation(agentId);
    const bia = api(await joinByInvitation(t, owner, orgId, "bia@example.com"));
    const listed = (await bia("/agents")).body.agents as { id: string; email?: unknown }[];
    expect(listed.find((a) => a.id === agentId)?.email).toBeDefined();
    const calls: [string, Parameters<Browser>[1]?][] = [
      [`/agents/${agentId}/email`],
      [`/agents/${agentId}/email/threads/${threadId}`],
      [`/agents/${agentId}/email/settings`],
      [`/agents/${agentId}/email/settings`, { method: "PATCH", json: { enabled: false } }],
      ["/email"],
      ["/email", { method: "PATCH", json: { newAgents: false } }],
    ];
    for (const [path, init] of calls) expect((await bia(path, init)).status).toBe(403);

    // The owner of two workspaces asks for the first one's agent in the second.
    const { user } = (await json(owner("/api/app/me"))).body as { user: { id: string } };
    const { organization } = await createOrganization(t.db, user.id, { name: "Other" });
    for (const [path, init] of calls.slice(0, 4)) {
      const res = await json(owner(`/api/app/organizations/${organization.id}${path}`, init));
      expect([path, res.status, res.body]).toMatchObject([path, 404, {}]);
    }
  });

  test("where agents have no email, nothing names it and each route is a 404 of its own", async () => {
    const { as, owner, agentId } = await world(false);
    const listed = (await as("/agents")).body.agents as object[];
    for (const agent of listed) expect(agent).not.toHaveProperty("email");
    const me = (await json(owner("/api/app/me"))).body as { organizations: object[] };
    expect(me.organizations[0]).not.toHaveProperty("agentMail");
    const calls: [string, Parameters<Browser>[1]?][] = [
      [`/agents/${agentId}/email`],
      [`/agents/${agentId}/email/threads/${crypto.randomUUID()}`],
      [`/agents/${agentId}/email/settings`],
      [`/agents/${agentId}/email/settings`, { method: "PATCH", json: { enabled: true } }],
      ["/email"],
      ["/email", { method: "PATCH", json: { newAgents: true } }],
    ];
    for (const [path, init] of calls) {
      const res = await as(path, init);
      expect([res.status, code(res)]).toEqual([404, "agent_mail.off"]);
    }
  });
});

describe("/mcp", () => {
  const data = (r: Awaited<ReturnType<typeof callTool>>) => r.structuredContent as Record<string, unknown>;
  const said = (r: Awaited<ReturnType<typeof callTool>>) => r.content.map((c) => c.text).join("\n");

  test("reads and sets an agent's email and the workspace's, a stranger's words only as untrusted text", async () => {
    const { owner, orgId, agentId } = await world();
    const app = await connectApp(t, owner, orgId, MANAGE);
    const call = (name: string, args: Record<string, unknown>) => callTool(t, app.access, name, args);
    const updated = await call("update_agent", {
      agent: "@dev",
      email: true,
      email_writers: "list",
      email_writer_list: ["@shop.example"],
    });
    expect(updated.isError).toBeFalsy();
    const read = data(await call("read_agent", { agent: "@dev" }));
    expect(read.email).toEqual({
      address: "dev@acme.agents.example.com",
      state: "creating",
      writers: "list",
      writer_list: ["@shop.example"],
    });
    const wrong = await call("update_agent", { agent: "@dev", role: "Changed", email_writer_list: ["nobody"] });
    expect(wrong.isError).toBe(true);
    // One change: what came with the refused list did not save either.
    expect((await t.db.select().from(schema.agents).where(eq(schema.agents.id, agentId)))[0]?.role).not.toBe("Changed");

    const threadId = await conversation(agentId);
    for (const email of ["all", threadId]) {
      const res = await call("read_agent", { agent: "@dev", email });
      const [head, ...rest] = said(res).split(/BEGIN MESSAGE/);
      // The address, the subject and the text are all a stranger's.
      for (const word of ["Order 7", "rui@example.com", "Where is my order?"]) {
        expect(head).not.toContain(word);
        expect(rest.join("")).toContain(word);
      }
      expect(said(res)).not.toContain("Unsafe words");
    }

    const made = await call("create_agent", { name: "Ada", instructions: "Help.", email: false });
    expect(made.isError).toBeFalsy();
    const workspace = await call("workspace_admin", {
      action: "email_settings",
      fields: { new_agents: false, all_agents: true, enabled: false },
    });
    expect(data(workspace)).toMatchObject({ newAgents: false });
    // What Undo needs, agents this person may not see included.
    expect(data(workspace)).not.toHaveProperty("changed");
    const plain = data(await call("workspace_admin", { action: "email_settings", fields: {} }));
    expect((plain.agents as { enabled: boolean }[]).some((a) => a.enabled)).toBe(false);
  });

  test("a long conversation comes a page at a time, the newest emails first and none left out", async () => {
    const { owner, orgId, agentId } = await world();
    const threadId = await conversation(agentId);
    const [own] = await t.db.select().from(schema.agentAddresses).where(eq(schema.agentAddresses.agentId, agentId));
    const at = Date.now();
    await t.db.insert(schema.agentMailItems).values(
      Array.from({ length: 6 }, (_, n) => ({
        orgId,
        agentId,
        addressId: own?.id ?? "",
        threadId,
        direction: "in" as const,
        state: "received" as const,
        fromAddress: "rui@example.com",
        // The last one is over what an email is cut to.
        text: `Email ${n} ${"word ".repeat(n === 5 ? 5_000 : 3_000)}`,
        at: new Date(at + (n + 1) * 60_000),
      })),
    );
    const app = await connectApp(t, owner, orgId, MANAGE);
    const read = async (args: Record<string, unknown>) => {
      const res = await callTool(t, app.access, "read_agent", { agent: "@dev", email: threadId, ...args });
      const { email_thread, next_cursor } = data(res) as {
        email_thread: { items: { untrusted_text: string; truncated: boolean }[] };
        next_cursor: string | null;
      };
      return { items: email_thread.items, next: next_cursor };
    };
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const { items, next } = await read(cursor ? { cursor } : {});
      expect(items.reduce((sum, i) => sum + i.untrusted_text.length, 0)).toBeLessThanOrEqual(48_000);
      seen.unshift(
        ...items.map((i) => i.untrusted_text.match(/Email \d|Where is my order|held: not shown/)?.[0] ?? ""),
      );
      if (pages++ === 0) expect(items.map((i) => i.truncated)).toEqual([false, true]);
      cursor = next ?? undefined;
    } while (cursor && pages < 10);
    expect(seen).toEqual([
      "held: not shown",
      "Where is my order",
      ...Array.from({ length: 6 }, (_, n) => `Email ${n}`),
    ]);
    const one = await read({ limit: 1 });
    expect(one.items.map((i) => i.untrusted_text)).toEqual([expect.stringContaining("Email 5")]);
    expect(one.next).not.toBeNull();
  });

  test("a private agent's address is named to an app only where the app's lists name it", async () => {
    const { owner, orgId, agentId, api } = await world();
    const lead = await joinByInvitation(t, owner, orgId, "lara@example.com");
    const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "lara@example.com"));
    const role = await json(
      owner(`/api/app/organizations/${orgId}/roles`, { json: { name: "Leads", permissions: ["manage_agents"] } }),
    );
    const { id: roleId } = role.body as { id: string };
    await t.db.insert(schema.organizationMemberRoles).values({ orgId, userId: user?.id ?? "", roleId });
    await t.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, agentId));
    const listed = (await api(lead)("/agents")).body.agents as { id: string; listed: boolean; email?: unknown }[];
    expect(listed.find((a) => a.id === agentId)).toMatchObject({ listed: false });
    expect(listed.find((a) => a.id === agentId)).not.toHaveProperty("email");
    const app = await connectApp(t, lead, orgId, MANAGE);
    const read = await callTool(t, app.access, "read_agent", { agent: agentId });
    expect(read.isError).toBeFalsy();
    expect(data(read)).toMatchObject({ id: agentId, email: null });
  });

  test("a member's app is refused what their browser is, and still sees the address", async () => {
    const { owner, orgId, agentId } = await world();
    const threadId = await conversation(agentId);
    const bia = await joinByInvitation(t, owner, orgId, "bia@example.com");
    const app = await connectApp(t, bia, orgId, MANAGE);
    const call = (name: string, args: Record<string, unknown>) => callTool(t, app.access, name, args);
    for (const [name, args] of [
      ["read_agent", { agent: "@dev", email: "all" }],
      ["read_agent", { agent: "@dev", email: threadId }],
      ["update_agent", { agent: "@dev", email: false }],
      ["workspace_admin", { action: "email_settings", fields: { new_agents: false } }],
    ] as const) {
      const res = await call(name, args);
      expect(res.isError).toBe(true);
      expect(said(res)).not.toContain("Order 7");
    }
    expect(data(await call("read_agent", { agent: "@dev" })).email).toEqual({
      address: "dev@acme.agents.example.com",
      state: "creating",
    });
  });
});
