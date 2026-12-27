import { afterEach, beforeEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({
    env: { ALLOW_SIGNUP: "true" },
    reply: () => ({ chunks: ["done"], usage: { inputTokens: 100, outputTokens: 10 } }),
  });
});
afterEach(() => t.close());

test("agent messages carry model, tokens and cost; include=replies summarizes threads", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  const root = (await (await api(`/channels/${channelId}/messages`, { json: { body: "@dev status?" } })).json()) as {
    id: string;
  };
  await t.drain();
  await api(`/channels/${channelId}/messages`, { json: { body: "valeu", threadId: root.id } });
  await api(`/channels/${channelId}/messages`, { json: { body: "até mais", threadId: root.id } });
  await api(`/channels/${channelId}/messages`, { json: { body: "sem thread" } });

  type Msg = {
    id: string;
    body: string;
    author: { type: string };
    usage?: { model: string; inputTokens: number; outputTokens: number; costUsd?: number };
    replies?: { count: number; lastAt: string | null; latest: { body: string }[] };
  };
  // Asked in the channel: the agent answers in the main timeline.
  const plain = (await (await api(`/channels/${channelId}/messages`)).json()) as { messages: Msg[] };
  const reply = plain.messages.find((m) => m.author.type === "agent");
  expect(reply?.usage).toMatchObject({ model: "claude-sonnet-5-5", inputTokens: 100, outputTokens: 10 });
  // Everyone in the channel reads it: tokens, never money.
  expect(reply?.usage).not.toHaveProperty("costUsd");
  expect(plain.messages.find((m) => m.id === root.id)?.usage).toBeUndefined();

  expect(plain.messages.every((m) => m.replies === undefined)).toBe(true);
  const top = (await (await api(`/channels/${channelId}/messages?include=replies`)).json()) as { messages: Msg[] };
  const summary = top.messages.find((m) => m.id === root.id)?.replies;
  expect(summary?.count).toBe(2);
  expect(summary?.latest.map((m) => m.body)).toEqual(["valeu", "até mais"]);
  expect(summary?.lastAt).toBeTruthy();
  const others = top.messages.filter((m) => m.id !== root.id);
  expect(others.map((m) => m.body)).toEqual(["done", "sem thread"]);
  for (const m of others) expect(m.replies).toEqual({ count: 0, lastAt: null, latest: [] });
});

test("quote reply over HTTP: meta.replyTo from the server, other channels refused; reactions come with the list", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  const post = (channel: string, json: Record<string, unknown>) => api(`/channels/${channel}/messages`, { json });
  const original = (await (await post(channelId, { body: "o build quebrou" })).json()) as { id: string };
  const res = await post(channelId, { body: "já vi", replyTo: original.id, meta: { replyTo: { excerpt: "forjado" } } });
  expect(res.status).toBe(201);
  const reply = (await res.json()) as { meta: { replyTo?: { messageId: string; excerpt: string } } };
  // The client's own `meta` is ignored: the server quotes the real message.
  expect(reply.meta.replyTo).toMatchObject({ messageId: original.id, excerpt: "o build quebrou" });
  expect(reply.meta).not.toHaveProperty("untyped");
  // Words a button sends are kept as such.
  const tapped = (await (await post(channelId, { body: "Sim", untyped: true })).json()) as typeof reply;
  expect(tapped.meta).toMatchObject({ untyped: true });

  const other = (await (await api("/channels", { json: { name: "random" } })).json()) as { id: string };
  const wrong = await post(other.id, { body: "oi", replyTo: original.id });
  expect(wrong.status).toBe(400);
  expect(((await wrong.json()) as { error: { code: string } }).error.code).toBe("message.reply_not_found");
  // No text and no files: refused.
  expect((await post(channelId, { body: "  " })).status).toBe(400);

  await api(`/messages/${original.id}/reactions`, { json: { reaction: "🎉" } });
  const list = (await (await api(`/channels/${channelId}/messages`)).json()) as {
    messages: { id: string; reactions?: { reaction: string; count: number }[] }[];
  };
  expect(list.messages.find((m) => m.id === original.id)?.reactions).toMatchObject([{ reaction: "🎉", count: 1 }]);
});

test("edit, versions, delete and Undo over HTTP: for who wrote it, and versions for who reads the channel", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const at = (path: string) => `/api/app/organizations/${orgId}${path}`;
  const said = (await (
    await owner(at(`/channels/${channelId}/messages`), { json: { body: "o prazo é sexta" } })
  ).json()) as {
    id: string;
  };
  const one = at(`/messages/${said.id}`);
  const edited = await owner(one, { method: "PATCH", json: { body: "o prazo é segunda" } });
  expect(edited.status).toBe(200);
  expect(await edited.json()).toMatchObject({ body: "o prazo é segunda", editedAt: expect.any(String) });
  const { versions } = (await (await owner(`${one}/versions`)).json()) as { versions: { body: string; at: string }[] };
  expect(versions.map((v) => v.body)).toEqual(["o prazo é segunda", "o prazo é sexta"]);

  const stranger = browser(t);
  await signUp(stranger, "stranger@example.com");
  // As for an id of nothing: the answer never says that the message exists.
  for (const id of [said.id, crypto.randomUUID()])
    for (const [path, init] of [
      ["", { method: "PATCH", json: { body: "x" } }],
      ["", { method: "DELETE" }],
      ["/restore", { json: {} }],
      ["/versions", {}],
    ] as const)
      expect((await stranger(at(`/messages/${id}${path}`), init)).status).toBe(404);

  expect((await owner(one, { method: "DELETE" })).status).toBe(204);
  expect((await owner(one, { method: "DELETE" })).status).toBe(204);
  expect((await owner(`${one}/versions`)).status).toBe(404);
  expect((await owner(one, { method: "PATCH", json: { body: "x" } })).status).toBe(404);
  const listed = async () =>
    ((await (await owner(at(`/channels/${channelId}/messages`))).json()) as { messages: { body: string }[] }).messages;
  expect(await listed()).toEqual([]);
  const back = await owner(`${one}/restore`, { json: {} });
  expect(back.status).toBe(200);
  expect(await listed()).toMatchObject([{ body: "o prazo é segunda" }]);
});

test("forwarding over HTTP: the message as the server has it, with the comment apart; an unknown one is refused", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  const post = (channel: string, json: Record<string, unknown>) => api(`/channels/${channel}/messages`, { json });
  const original = (await (await post(channelId, { body: "o build quebrou" })).json()) as { id: string };
  const other = (await (await api("/channels", { json: { name: "random" } })).json()) as { id: string };

  const res = await post(other.id, {
    body: "vejam",
    forward: original.id,
    meta: { forwarded: { body: "forjado" } },
  });
  expect(res.status).toBe(201);
  const sent = (await res.json()) as { body: string; meta: { forwarded?: Record<string, unknown> } };
  expect(sent.body).toBe("vejam");
  expect(sent.meta.forwarded).toMatchObject({ messageId: original.id, body: "o build quebrou" });
  expect((await post(other.id, { body: "", forward: original.id })).status).toBe(201);

  // Deleted where it was written, it goes from where it was passed on; Undo brings it back there too.
  const passed = async () =>
    (
      (await (await api(`/channels/${other.id}/messages`)).json()) as { messages: { meta: typeof sent.meta }[] }
    ).messages.map((m) => m.meta.forwarded);
  expect((await api(`/messages/${original.id}`, { method: "DELETE" })).status).toBe(204);
  const gone = { messageId: original.id, authorName: "", body: "", deleted: true };
  expect(await passed()).toMatchObject([gone, gone]);
  expect((await post(other.id, { body: "", forward: original.id })).status).toBe(404);
  expect((await api(`/messages/${original.id}/restore`, { json: {} })).status).toBe(200);
  expect(await passed()).toMatchObject([{ body: "o build quebrou" }, { body: "o build quebrou" }]);

  const unknown = await post(other.id, { body: "", forward: crypto.randomUUID() });
  expect(unknown.status).toBe(404);
  expect(((await unknown.json()) as { error: { code: string } }).error.code).toBe("message.forward_not_found");
});

test("a reply says who paid: a plan by its safe name and owner, or the workspace's key, never an email", async () => {
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  await api(`/channels/${channelId}/messages`, { json: { body: "@dev status?" } });
  await t.drain();
  const paidBy = async () => {
    const list = (await (await api(`/channels/${channelId}/messages`)).json()) as {
      messages: { author: { type: string }; usage?: { paidBy?: { plan: string | null; owner: string | null } } }[];
    };
    return list.messages.find((m) => m.author.type === "agent")?.usage?.paidBy;
  };
  expect(await paidBy()).toEqual({ plan: null, owner: null });

  const [person] = await t.db.select().from(schema.users).where(eq(schema.users.email, "owner@example.com"));
  const [machine] = await t.db.insert(schema.machines).values({ orgId, kind: "connected", name: "mac" }).returning();
  if (!person || !machine) throw new Error("not seeded");
  const accountId = crypto.randomUUID();
  await t.db.insert(schema.machineAccounts).values({
    id: accountId,
    orgId,
    machineId: machine.id,
    kind: "claude_code",
    label: "Studio",
    email: "owner@example.com",
    plan: "max",
    createdBy: person.id,
  });
  await t.db.update(schema.usageRecords).set({
    billedTo: "plan",
    provider: "claude_code",
    credentialId: null,
    machineId: machine.id,
    brainAccountId: accountId,
  });
  expect(await paidBy()).toEqual({ plan: "Studio · Max", owner: person.name });
  await t.db.update(schema.machineAccounts).set({ label: "owner@example.com" });
  expect(await paidBy()).toEqual({ plan: "Claude · Max", owner: person.name });
});
