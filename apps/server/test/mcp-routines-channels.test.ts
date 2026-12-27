import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { and, eq, schema } from "@agenteschat/db";
import {
  AREA_READ_TOOL_NAMES,
  createConversationArtifact,
  isTrustedMessage,
  messageRoot,
  routineTriggerOf,
} from "@agenteschat/engine";
import { callTool, connectApp, mcp } from "./ai-apps";
import { type Browser, browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

/** Routines, channels, members, DMs and threads on `/mcp` (ADR 0119 addendum of 2026-12-08): the app's calls, as the person. */

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ reply: () => ({ chunks: ["Done."] }) });
});
afterEach(() => t.close());

const MANAGE = { access: "manage" as const, scope: "read write manage", name: "Claude" };
type Data = Record<string, unknown>;
type Result = Awaited<ReturnType<typeof callTool>>;

const textOf = (r: Result) => r.content[0]?.text ?? "";

/** A connection's tool calls: `ok` throws on an error result, so a failing call names itself. */
function tools(bearer: string) {
  const call = (name: string, args: Data) => callTool(t, bearer, name, args);
  const ok = async <T = Data>(name: string, args: Data) => {
    const r = await call(name, args);
    if (r.isError) throw new Error(`${name}: ${textOf(r)}`);
    return r.structuredContent as T;
  };
  return { call, ok };
}

/** The owner's workspace with @helper, an agent in #help-desk, both made through the MCP. */
async function setup() {
  const b = browser(t);
  await signUp(b, "owner@example.com");
  const seeded = await seedOrg(b);
  const app = await connectApp(t, b, seeded.orgId, MANAGE);
  const { call, ok } = tools(app.access);
  const helper = await ok<{ id: string }>("create_agent", { name: "Helper", handle: "helper" });
  const desk = await ok<{ id: string }>("create_channel", { name: "help-desk", agents: ["helper"] });
  const api = (path: string, init?: Parameters<Browser>[1]) => b(`/api/app/organizations/${seeded.orgId}${path}`, init);
  return { b, api, ...seeded, app, call, ok, helperId: helper.id, deskId: desk.id };
}

/** A call from another service: no cookie, no Origin. */
const post = (url: string, body: string, headers: Record<string, string> = {}) =>
  t.app.request(new URL(url).pathname, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7", ...headers },
    body,
  });
const sign = (secret: string, body: string) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;

async function routeRefusal(res: Response) {
  expect(res.status).toBeGreaterThanOrEqual(400);
  return ((await res.json()) as { error: { message: string } }).error.message;
}

describe("routines", () => {
  test("a signed webhook routine made through the MCP alone: the secret once, then calls must be signed", async () => {
    const { ok, call, deskId, helperId } = await setup();
    const args = {
      agent: "@helper",
      instructions: "Answer the new ticket.",
      name: "New tickets",
      channel_id: deskId,
      trigger: "webhook",
      methods: ["POST"],
      group_by: "conversation.id",
      signature: "generate",
      idempotency_key: "hook-1",
    };
    type Made = {
      id: string;
      existing: boolean;
      agent_id: string;
      posts_in: unknown;
      webhook: { address: string; methods: string[]; group_by: string; signed: boolean; secret: string | null };
      shown_once?: boolean;
    };
    const made = await ok<Made & { webhook: { shown_once: boolean } }>("create_routine", args);
    expect(made).toMatchObject({ existing: false, agent_id: helperId, posts_in: { channel_id: deskId } });
    expect(made.webhook).toMatchObject({
      methods: ["POST"],
      group_by: "conversation.id",
      signed: true,
      shown_once: true,
    });
    const secret = made.webhook.secret as string;
    expect(secret.length).toBeGreaterThan(20);

    const again = await ok<Made>("create_routine", args);
    expect(again).toMatchObject({ id: made.id, existing: true });
    expect(again.webhook.secret).toBeNull();
    expect((await t.db.select().from(schema.routines)).length).toBe(1);

    const got = await ok<Data>("routine_webhook", { routine_id: made.id, action: "get" });
    expect(got).toMatchObject({ address: made.webhook.address, signed: true });
    expect(JSON.stringify(got)).not.toContain(secret);

    const body = JSON.stringify({ conversation: { id: "c-1" }, text: "My order is late." });
    const signed = await post(made.webhook.address, body, { "x-agentes-signature": sign(secret, body) });
    expect(signed.status).toBe(202);
    expect(((await signed.json()) as { runId: string }).runId).toBeTruthy();
    expect((await post(made.webhook.address, body)).status).toBe(401);

    // A pasted secret replacing one asks first, is write-only, and neither secret nor address is in any audit row.
    const pasted = "whsec-made-up-for-tests-0001";
    const paste = { routine_id: made.id, action: "paste_secret", secret: pasted };
    expect(textOf(await call("routine_webhook", paste))).toContain("confirm true");
    const pastedResult = await ok<Data>("routine_webhook", { ...paste, confirm: true });
    expect(JSON.stringify(pastedResult)).not.toContain(pasted);
    const paused = await ok<{ address: string }>("update_routine", { routine_id: made.id, action: "pause" });
    expect(paused.address).toBe(made.webhook.address);
    const audit = JSON.stringify(await t.db.select().from(schema.auditLog));
    expect(audit).not.toContain(secret);
    expect(audit).not.toContain(pasted);
    expect(audit).not.toContain(new URL(made.webhook.address).pathname);
  });

  test("routine_webhook: a new secret answered once per key, a new address ends the old one, a test call runs", async () => {
    const { ok, call } = await setup();
    const made = await ok<{ id: string; webhook: { address: string } }>("create_routine", {
      agent: "helper",
      instructions: "Look at the call.",
      trigger: "webhook",
    });
    const first = await ok<{ secret: string; shown_once: boolean }>("routine_webhook", {
      routine_id: made.id,
      action: "new_secret",
      idempotency_key: "s-1",
    });
    expect(first.shown_once).toBe(true);
    const repeat = await ok<{ secret: string | null; repeated: boolean }>("routine_webhook", {
      routine_id: made.id,
      action: "new_secret",
      idempotency_key: "s-1",
    });
    expect(repeat).toMatchObject({ secret: null, repeated: true });
    expect(textOf(await call("routine_webhook", { routine_id: made.id, action: "test" }))).toContain("idempotency_key");
    // The same key on another call is refused, not answered with the first call's result.
    const reused = await call("routine_webhook", {
      routine_id: made.id,
      action: "new_secret",
      idempotency_key: "s-1",
      confirm: true,
    });
    expect(textOf(reused)).toContain("another call");
    const move = { routine_id: made.id, action: "new_address", idempotency_key: "a-1" };
    expect(textOf(await call("routine_webhook", move))).toContain("confirm true");
    const moved = await ok<{ address: string }>("routine_webhook", { ...move, confirm: true });
    expect(moved.address).not.toBe(made.webhook.address);
    const again = await ok<{ address: string | null; repeated: boolean }>("routine_webhook", {
      ...move,
      confirm: true,
    });
    expect(again).toMatchObject({ address: null, repeated: true });
    expect(textOf(await call("routine_webhook", { routine_id: made.id, action: "remove_secret" }))).toContain(
      "confirm true",
    );
    const removed = await ok<{ signed: boolean }>("routine_webhook", {
      routine_id: made.id,
      action: "remove_secret",
      confirm: true,
    });
    expect(removed.signed).toBe(false);
    const tested = await ok<{ run_id: string }>("routine_webhook", {
      routine_id: made.id,
      action: "test",
      idempotency_key: "t-1",
    });
    expect(tested.run_id).toBeTruthy();
  });

  test("every trigger: schedule, once, event, posts, name and time zone; email and MillionSend reach the engine", async () => {
    const { ok, call, deskId } = await setup();
    const daily = await ok<Data & { trigger: { type: string; timezone: string } }>("create_routine", {
      agent: "helper",
      instructions: "Sum up the queue.",
      name: "Morning queue",
      schedule: "0 9 * * *",
      timezone: "America/New_York",
      posts: "every_time",
      channel_id: deskId,
    });
    expect(daily).toMatchObject({ name: "Morning queue", posts: "every_time", trigger: { type: "schedule" } });
    expect(daily.trigger.timezone).toBe("America/New_York");
    const at = new Date(Date.now() + 3 * 86_400_000).toISOString();
    const once = await ok<Data>("create_routine", {
      agent: "helper",
      instructions: "Close the old tickets.",
      trigger: "once",
      at,
    });
    expect(once).toMatchObject({ trigger: { type: "once" }, posts: "when_new" });
    const event = await ok<Data>("create_routine", {
      agent: "helper",
      instructions: "Triage the task.",
      trigger: "event",
      event: "issue.created",
      posts: "when_new",
    });
    expect(event).toMatchObject({ trigger: { type: "event", event: "issue.created" } });
    expect(textOf(await call("create_routine", { agent: "helper", instructions: "x", trigger: "event" }))).toContain(
      "needs event",
    );

    // Mail and MillionSend need a mailbox or a connection the agent reads: the engine refuses an unknown one, nothing saved.
    const before = (await t.db.select().from(schema.routines)).length;
    const unknown = crypto.randomUUID();
    expect(
      (await call("create_routine", { agent: "helper", instructions: "x", trigger: "email", mailbox_id: unknown }))
        .isError,
    ).toBe(true);
    expect(
      (
        await call("create_routine", {
          agent: "helper",
          instructions: "x",
          trigger: "millionsend_email",
          connection_id: unknown,
        })
      ).isError,
    ).toBe(true);
    expect((await t.db.select().from(schema.routines)).length).toBe(before);
    // The flat fields are the route's trigger.
    expect(
      routineTriggerOf({ trigger: "email", mailbox_id: unknown, folder: "Support", from: ["@example.com"] }, false),
    ).toEqual({
      type: "email",
      accountId: unknown,
      folder: "Support",
      filter: { from: ["@example.com"], subject: undefined, text: undefined },
    });
    expect(
      routineTriggerOf({ trigger: "millionsend_email", connection_id: unknown, to: "help@example.com" }, false),
    ).toEqual({
      type: "connector",
      connectionId: unknown,
      event: "millionsend.email.received",
      inboxId: null,
      filter: { to: "help@example.com", from: undefined, subject: undefined },
    });
    expect(routineTriggerOf({ name: "x" } as never, true)).toBeUndefined();

    const preview = await ok<{ ok: boolean; next_runs: string[] }>("read_routines", { schedule: "0 9 * * *" });
    expect(preview.ok).toBe(true);
    expect(preview.next_runs.length).toBe(5);
    const list = await ok<{ routines: { id: string }[] }>("read_routines", { agent: "helper" });
    expect(list.routines.map((r) => r.id).sort()).toEqual([daily.id, once.id, event.id].sort() as string[]);
    const one = await ok<{ instructions: { untrusted_text: string }; recent_runs: unknown[] }>("read_routines", {
      routine_id: daily.id,
    });
    expect(one.instructions.untrusted_text).toBe("Sum up the queue.");
  });

  test("update_routine: edit, pause, resume, duplicate, run now; delete only with confirm", async () => {
    const { ok, call } = await setup();
    const made = await ok<{ id: string }>("create_routine", {
      agent: "helper",
      instructions: "Sum up the queue.",
      schedule: "0 9 * * *",
    });
    const id = made.id;
    const edited = await ok<Data>("update_routine", {
      routine_id: id,
      action: "edit",
      name: "Queue summary",
      posts: "every_time",
      trigger: "webhook",
      methods: ["POST", "PUT"],
    });
    expect(edited).toMatchObject({ name: "Queue summary", posts: "every_time", trigger: { type: "webhook" } });
    expect(await ok<Data>("update_routine", { routine_id: id, action: "pause" })).toMatchObject({ active: false });
    expect(await ok<Data>("update_routine", { routine_id: id, action: "resume" })).toMatchObject({ active: true });
    expect(textOf(await call("update_routine", { routine_id: id, action: "duplicate" }))).toContain("idempotency_key");
    const copy = await ok<{ id: string; copied_from: string }>("update_routine", {
      routine_id: id,
      action: "duplicate",
      idempotency_key: "dup-1",
    });
    expect(copy.copied_from).toBe(id);
    const copyAgain = await ok<{ id: string; repeated: boolean }>("update_routine", {
      routine_id: id,
      action: "duplicate",
      idempotency_key: "dup-1",
    });
    expect(copyAgain).toMatchObject({ id: copy.id, repeated: true });
    await ok("update_routine", { routine_id: id, action: "run_now", idempotency_key: "run-1" });
    expect(await t.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, id))).toHaveLength(1);

    const refused = await call("update_routine", { routine_id: id, action: "delete" });
    expect(refused.isError).toBe(true);
    expect(textOf(refused)).toContain("Past runs stay in the history");
    const [still] = await t.db.select().from(schema.routines).where(eq(schema.routines.id, id));
    expect(still?.deletedAt).toBeNull();
    expect(await ok<Data>("update_routine", { routine_id: id, action: "delete", confirm: true })).toMatchObject({
      deleted: true,
    });
  });

  test("a member without the right gets the app's own refusal", async () => {
    const { b, ok, orgId } = await setup();
    const made = await ok<{ id: string }>("create_routine", {
      agent: "helper",
      instructions: "Look at the call.",
      trigger: "webhook",
    });
    const member = await joinByInvitation(t, b, orgId, "member@example.com");
    const app = await connectApp(t, member, orgId, MANAGE);
    const { call } = tools(app.access);
    const base = `/api/app/organizations/${orgId}/routines/${made.id}`;
    const cases: [Data, Promise<Response>][] = [
      [{ action: "pause" }, member(base, { method: "PATCH", json: { active: false } })],
      [{ action: "delete", confirm: true }, member(base, { method: "DELETE" })],
    ];
    for (const [args, route] of cases) {
      const res = await call("update_routine", { routine_id: made.id, ...args });
      expect(res.isError).toBe(true);
      expect(textOf(res)).toContain(await routeRefusal(await route));
    }
    const hook = await call("routine_webhook", { routine_id: made.id, action: "get" });
    expect(textOf(hook)).toContain(await routeRefusal(await member(`${base}/hook`)));
    const [routine] = await t.db.select().from(schema.routines).where(eq(schema.routines.id, made.id));
    expect([routine?.active, routine?.deletedAt]).toEqual([true, null]);
  });
});

describe("channels", () => {
  test("create with a role audience and members; add, remove, rename, topic, archive, unarchive", async () => {
    const { b, ok, call, orgId, helperId } = await setup();
    const member = await joinByInvitation(t, b, orgId, "member@example.com");
    const memberId = ((await (await member("/api/app/me")).json()) as { user: { id: string } }).user.id;
    const people = await ok<{ people: { id: string }[]; roles: { id: string; name: string }[] }>("list_people", {});
    expect(people.people.map((p) => p.id)).toContain(memberId);
    const role = people.roles[0] as { id: string };
    const made = await ok<{ id: string }>("create_channel", {
      name: "Billing Questions",
      private: true,
      audience_role_ids: [role.id],
      people: [memberId],
      agents: ["helper"],
    });
    const [row] = await t.db.select().from(schema.channels).where(eq(schema.channels.id, made.id));
    expect([row?.name, row?.visibility, row?.audienceRoleIds]).toEqual(["billing-questions", "private", [role.id]]);
    const members = await ok<{ members: { id: string }[] }>("read_channel", { channel_id: made.id, what: "members" });
    expect(members.members.map((m) => m.id).sort()).toEqual([helperId, memberId, (await ownerOf(b)) as string].sort());

    const remove = { channel_id: made.id, action: "remove", people: [memberId], agents: ["helper"] };
    expect(textOf(await call("channel_members", remove))).toContain("confirm true");
    await ok("channel_members", { ...remove, confirm: true });
    const after = await ok<{ members: { id: string }[] }>("read_channel", { channel_id: made.id, what: "members" });
    expect(after.members.map((m) => m.id)).toEqual([await ownerOf(b)]);
    await ok("channel_members", { channel_id: made.id, action: "add", people: [memberId], agents: ["helper"] });

    const edited = await ok<{ name: string; topic: { untrusted_text: string } }>("update_channel", {
      channel_id: made.id,
      action: "edit",
      name: "billing",
      topic: "Questions about invoices",
    });
    expect(edited.name).toBe("billing");
    expect(edited.topic.untrusted_text).toBe("Questions about invoices");
    const open = { channel_id: made.id, action: "edit", private: false };
    expect(textOf(await call("update_channel", open))).toContain("confirm true");
    expect(await ok<{ visibility: string }>("update_channel", { ...open, confirm: true })).toMatchObject({
      visibility: "public",
    });
    await ok("update_channel", { channel_id: made.id, action: "archive" });
    const archived = await ok<{ channels: { id: string }[] }>("list_channels", { kind: "archived" });
    expect(archived.channels.map((c) => c.id)).toContain(made.id);
    await ok("update_channel", { channel_id: made.id, action: "unarchive" });
    expect((await ok<{ channels: { id: string }[] }>("list_channels", {})).channels.map((c) => c.id)).toContain(
      made.id,
    );
  });

  test("create with its responsible agent and threads, as update_channel's edit sets them", async () => {
    const { ok, helperId } = await setup();
    const made = await ok<{ id: string }>("create_channel", {
      name: "escalations",
      private: true,
      lead_agent: "helper",
      reply_in_threads: true,
    });
    const [row] = await t.db.select().from(schema.channels).where(eq(schema.channels.id, made.id));
    expect(row).toMatchObject({ visibility: "private", leadAgentId: helperId, replyInThreads: true });
  });

  test("delete needs the channel's name typed; #general is never archived", async () => {
    const { ok, call, deskId, channelId } = await setup();
    const none = await call("update_channel", { channel_id: deskId, action: "delete" });
    expect(textOf(none)).toContain("confirm_name");
    const wrong = await call("update_channel", { channel_id: deskId, action: "delete", confirm_name: "help" });
    expect(wrong.isError).toBe(true);
    const [kept] = await t.db.select().from(schema.channels).where(eq(schema.channels.id, deskId));
    expect(kept?.deletedAt).toBeNull();
    await ok("update_channel", { channel_id: deskId, action: "delete", confirm_name: "help-desk" });
    const [gone] = await t.db.select().from(schema.channels).where(eq(schema.channels.id, deskId));
    expect(gone?.deletedAt).not.toBeNull();
    const general = await call("update_channel", { channel_id: channelId, action: "archive" });
    expect(textOf(general)).toContain("#general can't be archived");
  });

  test("a member who doesn't manage channels gets the app's refusal", async () => {
    const { b, orgId, deskId } = await setup();
    const member = await joinByInvitation(t, b, orgId, "member@example.com");
    const app = await connectApp(t, member, orgId, MANAGE);
    const { call } = tools(app.access);
    const base = `/api/app/organizations/${orgId}/channels/${deskId}`;
    const deleted = await call("update_channel", { channel_id: deskId, action: "delete", confirm_name: "help-desk" });
    expect(textOf(deleted)).toContain(
      await routeRefusal(await member(`${base}/delete`, { json: { name: "help-desk" } })),
    );
    const renamed = await call("update_channel", { channel_id: deskId, action: "edit", name: "desk" });
    expect(textOf(renamed)).toContain(
      await routeRefusal(await member(base, { method: "PATCH", json: { name: "desk" } })),
    );
  });
});

describe("conversations", () => {
  test("send_message: a manage connection's message is the person's own words, a write one's stays relayed", async () => {
    const { b, ok, orgId, channelId } = await setup();
    const writer = tools((await connectApp(t, b, orgId, { access: "write", scope: "read write" })).access);
    const rows = [];
    for (const [send, key] of [
      [ok, "manage-1"],
      [writer.ok, "write-1"],
    ] as const) {
      const { message_id } = await send<{ message_id: string }>("send_message", {
        text: "Weekly report",
        channel_id: channelId,
        idempotency_key: key,
      });
      const [row] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, message_id));
      rows.push([row?.origin, row?.meta.ownWords, row?.meta.readOutside]);
    }
    expect(rows).toEqual([
      ["mcp", true, undefined],
      ["mcp", undefined, true],
    ]);
  });

  test("a card or a block answered through a connection says so, and counts as a message sent through it does", async () => {
    const { b, ok, orgId, deskId, helperId } = await setup();
    const writer = tools((await connectApp(t, b, orgId, { access: "write", scope: "read write" })).access);
    const helper = { type: "agent" as const, agentId: helperId, channelId: deskId, threadId: null };
    const questions = [{ question: "Refund the order?", options: [{ label: "Yes" }, { label: "No" }] }];
    const rows = [];
    for (const [send, key] of [
      [ok, "manage"],
      [writer.ok, "write"],
    ] as const) {
      const card = await createConversationArtifact(t.engine.artifacts, helper, orgId, {
        title: `Refund ${key}`,
        content: { kind: "choices", questions },
      });
      const block = await createConversationArtifact(t.engine.artifacts, helper, orgId, {
        title: `Seats ${key}`,
        content: { kind: "block", html: "<p>3 seats</p>" },
      });
      for (const args of [
        { action: "answer", block_id: card.id, option_ids: [0] },
        { action: "reply_block", block_id: block.id, text: "3 seats" },
      ]) {
        const { message_id } = await send<{ message_id: string }>("chat_actions", {
          ...args,
          idempotency_key: `${key}-${args.action}`,
        });
        const [row] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, message_id));
        const via = row?.meta.via as { kind?: string } | undefined;
        const root = await messageRoot(t.db, orgId, message_id);
        rows.push([
          row?.origin,
          via?.kind,
          row && isTrustedMessage(row),
          root?.kind === "person" && root.relayed === true,
        ]);
      }
    }
    expect(rows).toEqual([
      ["mcp", "app", true, false],
      ["mcp", "app", true, false],
      ["mcp", "app", false, true],
      ["mcp", "app", false, true],
    ]);
  });

  test("send_message DMs a person; join, leave with confirm, react, pin, a thread", async () => {
    const { b, ok, call, orgId, deskId, channelId } = await setup();
    const member = await joinByInvitation(t, b, orgId, "member@example.com");
    const memberId = ((await (await member("/api/app/me")).json()) as { user: { id: string } }).user.id;
    expect(textOf(await call("send_message", { text: "hi", person: memberId }))).toContain("idempotency_key");
    const sent = await ok<{ message_id: string; channel_id: string }>("send_message", {
      text: "The invoices are out.",
      person: memberId,
      idempotency_key: "dm-1",
    });
    const again = await ok<{ message_id: string; repeated: boolean }>("send_message", {
      text: "The invoices are out.",
      person: memberId,
      idempotency_key: "dm-1",
    });
    expect(again).toMatchObject({ message_id: sent.message_id, repeated: true });
    const [message] = await t.db.select().from(schema.messages).where(eq(schema.messages.id, sent.message_id));
    expect([message?.origin, (message?.meta.via as { name: string } | undefined)?.name]).toEqual(["mcp", "Claude"]);
    const dms = await ok<{ dms: { id: string; with: { id: string } }[] }>("list_channels", { kind: "dms" });
    expect(dms.dms.find((d) => d.id === sent.channel_id)?.with.id).toBe(memberId);

    const leave = { action: "leave", channel_id: deskId };
    expect(textOf(await call("chat_actions", leave))).toContain("confirm true");
    await ok("chat_actions", { ...leave, confirm: true });
    await ok("chat_actions", { action: "join", channel_id: deskId });

    const posted = await ok<{ message_id: string }>("send_message", {
      text: "Pinned note",
      channel_id: channelId,
      idempotency_key: "general-1",
    });
    const reacted = await ok<{ reactions: unknown[] }>("chat_actions", {
      action: "react",
      message_id: posted.message_id,
      emoji: "+1",
    });
    expect(reacted.reactions.length).toBe(1);
    await ok("chat_actions", { action: "pin", channel_id: channelId, message_id: posted.message_id });
    const pins = await ok<{ pins: { message_id: string; untrusted_text: string }[] }>("read_channel", {
      channel_id: channelId,
      what: "pins",
    });
    expect(pins.pins.map((p) => [p.message_id, p.untrusted_text])).toEqual([[posted.message_id, "Pinned note"]]);
    const thread = await ok<{ id: string; title: string }>("chat_actions", {
      action: "thread_create",
      channel_id: channelId,
      from_message_id: posted.message_id,
      to_message_id: posted.message_id,
      text: "Billing follow-up",
      idempotency_key: "thread-1",
    });
    expect(thread.title).toBe("Billing follow-up");
    await ok("chat_actions", { action: "thread_follow", thread_id: thread.id });
    // An audit row keeps a change's ids and outcomes, never what was written: people who can't see the thread read it.
    expect(JSON.stringify(await t.db.select().from(schema.auditLog))).not.toContain("Billing follow-up");
    const audit = await t.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, orgId), eq(schema.auditLog.action, "apps.message_sent")));
    expect(audit.length).toBe(2);
  });

  test("a read-scope grant lists none of the write or manage tools added here", async () => {
    const { b, orgId } = await setup();
    const app = await connectApp(t, b, orgId, { access: "read" });
    const listed = (
      (await (await mcp(t, app.access, { jsonrpc: "2.0", id: 1, method: "tools/list" })).json()) as {
        result: { tools: { name: string }[] };
      }
    ).result.tools.map((x) => x.name);
    expect(AREA_READ_TOOL_NAMES).toEqual(expect.arrayContaining(["read_routines", "read_channel", "list_people"]));
    for (const name of ["create_routine", "update_routine", "routine_webhook", "update_channel", "channel_members"])
      expect(listed).not.toContain(name);
    for (const name of ["chat_actions", "send_message"]) expect(listed).not.toContain(name);
    for (const name of AREA_READ_TOOL_NAMES) expect(listed).toContain(name);
  });

  test("a read-scope grant reads a webhook routine without its address: the address works as a key", async () => {
    const { b, orgId, ok } = await setup();
    const made = await ok<{ id: string; webhook: { address: string } }>("create_routine", {
      agent: "helper",
      instructions: "Look at the call.",
      trigger: "webhook",
    });
    expect(made.webhook.address).toBeTruthy();
    const reader = tools((await connectApp(t, b, orgId, { access: "read", name: "Reader" })).access);
    const read = await reader.ok<{ address: string | null }>("read_routines", { routine_id: made.id });
    expect(read.address).toBeNull();
    expect(JSON.stringify(await reader.ok("read_routines", {}))).not.toContain(new URL(made.webhook.address).pathname);
  });
});

async function ownerOf(b: Browser) {
  return ((await (await b("/api/app/me")).json()) as { user: { id: string } }).user.id;
}
