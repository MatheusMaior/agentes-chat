import { afterEach, expect, test } from "bun:test";
import {
  createFakeDatabaseDriver,
  createFakeMillionSend,
  createFakeVoiceService,
  DatabaseError,
} from "@agenteschat/adapters";
import {
  MACHINE_PROTOCOL_VERSION,
  type MachineRequest,
  type RunnerPause,
  type ServerFrame,
} from "@agenteschat/adapters/machine-protocol";
import { eq, schema } from "@agenteschat/db";
import { forgetVoiceConfig, setAgentMailServer } from "@agenteschat/engine";
import { PGlite } from "@electric-sql/pglite";
import { callTool, connectApp } from "./ai-apps";
import {
  type Browser,
  browser,
  createTestServer,
  joinByInvitation,
  pairComputer,
  seedOrg,
  signUp,
  type TestServer,
} from "./harness";

/** The workspace's area tools on `/mcp` (ADR 0119 addendum on parity): tasks, knowledge, administration, computers. */

let t: TestServer;
let pg: PGlite | undefined;
afterEach(async () => {
  await t?.close();
  await pg?.close();
  pg = undefined;
});

// biome-ignore lint/suspicious/noExplicitAny: tool results are JSON read by the assertions.
type Json = any;
type Result = { ok: boolean; data: Record<string, Json>; text: string };

async function start(options: Parameters<typeof createTestServer>[0] = {}) {
  t = await createTestServer({ reply: () => ({ chunks: ["On it."] }), ...options });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const seeded = await seedOrg(owner);
  const app = await connectApp(t, owner, seeded.orgId, { access: "manage", scope: "read write manage" });
  const api = (b: Browser) => (path: string, init?: Parameters<Browser>[1]) =>
    b(`/api/app/organizations/${seeded.orgId}${path}`, init);
  return { owner, app, api, ...seeded };
}

/** One area tool's action as an app calls it. */
async function act(
  bearer: string,
  tool: string,
  action: string,
  fields: Record<string, unknown> = {},
  extra: Record<string, unknown> = {},
): Promise<Result> {
  const r = await callTool(t, bearer, tool, { action, fields, ...extra });
  return { ok: !r.isError, data: (r.structuredContent ?? {}) as Record<string, Json>, text: r.content[0]?.text ?? "" };
}

const read = async (bearer: string, what: string, args: Record<string, unknown> = {}) =>
  ((await callTool(t, bearer, "read_workspace", { what, ...args })).structuredContent ?? {}) as Record<string, Json>;

const auditText = async (orgId: string) =>
  JSON.stringify(await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, orgId)));

test("tasks and reminders: create once per key, change, comment, ask an agent, delete only when confirmed", async () => {
  const { app, agentId, channelId, orgId } = await start();
  const bearer = app.access;

  const unkeyed = await act(bearer, "work", "create", { title: "Answer the help desk" });
  expect(unkeyed.ok).toBe(false);
  expect(unkeyed.text).toContain("idempotency_key");

  const made = await act(bearer, "work", "create", { title: "Answer the help desk" }, { idempotency_key: "task-1" });
  expect(made.ok).toBe(true);
  const id = made.data.id as string;
  const again = await act(bearer, "work", "create", { title: "Answer the help desk" }, { idempotency_key: "task-1" });
  expect(again.data).toMatchObject({ id, repeated: true });
  expect((await read(bearer, "tasks")).items).toHaveLength(1);

  expect(
    (await act(bearer, "work", "update", { task_id: id, title: "Answer #help-desk", status: "in_progress" })).ok,
  ).toBe(true);
  expect((await act(bearer, "work", "comment", { task_id: id, text: "Started" }, { idempotency_key: "c-1" })).ok).toBe(
    true,
  );
  expect((await act(bearer, "work", "ask_agent", { task_id: id, agent: agentId }, { idempotency_key: "a-1" })).ok).toBe(
    true,
  );
  const task = (await read(bearer, "task", { id })).task;
  expect(task).toMatchObject({ title: "Answer #help-desk", status: "in_progress" });
  // The audit row a key is kept in holds ids and outcomes: what the task says stays with who may read it.
  const audit = JSON.stringify(
    (await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, orgId))).filter((r) =>
      r.action.startsWith("apps."),
    ),
  );
  expect(audit).toContain('"key":"task-1"');
  expect(audit).not.toContain("Answer the help desk");
  expect(audit).not.toContain("Started");
  expect(task.assignees[0]).toMatchObject({ type: "agent", id: agentId });

  const refused = await act(bearer, "work", "delete", { task_id: id });
  expect(refused.ok).toBe(false);
  expect(refused.text).toContain("confirm: true");
  expect((await read(bearer, "tasks")).items).toHaveLength(1);
  expect((await act(bearer, "work", "delete", { task_id: id }, { confirm: true })).ok).toBe(true);
  expect((await read(bearer, "tasks")).items).toHaveLength(0);

  const at = new Date(Date.now() + 3_600_000).toISOString();
  const reminder = await act(
    bearer,
    "work",
    "remind",
    { channel_id: channelId, at, text: "Check the queue" },
    { idempotency_key: "r-1" },
  );
  expect(reminder.ok).toBe(true);
  expect((await read(bearer, "reminders")).reminders).toHaveLength(1);
  expect((await act(bearer, "work", "cancel_reminder", { id: reminder.data.id })).ok).toBe(true);
  expect((await read(bearer, "reminders")).reminders).toHaveLength(0);

  const unknown = await act(bearer, "work", "update", { task_id: id, colour: "red" });
  expect(unknown.text).toContain("describe_actions");
  const fields = (await callTool(t, bearer, "describe_actions", { tool: "work" })).structuredContent as {
    fields: { properties: Record<string, unknown> };
  };
  expect(Object.keys(fields.fields.properties)).toContain("task_id");
}, 30_000);

test("knowledge: wiki rename, restore and audience; skill lock, delete and restore; a file's whole life", async () => {
  const { app, api, owner } = await start();
  const bearer = app.access;
  const me = ((await (await owner("/api/app/me")).json()) as { user: { id: string } }).user.id;

  await callTool(t, bearer, "create_wiki_page", { title: "Help desk", body: "How we answer." });
  expect((await act(bearer, "knowledge", "wiki_rename", { slug: "help-desk", title: "Help desk guide" })).ok).toBe(
    true,
  );
  await callTool(t, bearer, "delete_wiki_page", { page: "Help desk guide" });
  expect((await act(bearer, "knowledge", "wiki_restore", { slug: "help-desk-guide" })).ok).toBe(true);
  expect((await act(bearer, "knowledge", "wiki_audience", { slug: "help-desk-guide", user_ids: [me] })).ok).toBe(true);
  const page = (await (await api(owner)("/wiki/pages/help-desk-guide")).json()) as { audience: unknown };
  expect(page.audience).toMatchObject({ userIds: [me] });

  const skill = (
    await callTool(t, bearer, "create_skill", {
      markdown: "Answer politely.",
      name: "help-desk-tone",
      description: "How to answer people.",
    })
  ).structuredContent as { id: string };
  expect((await act(bearer, "knowledge", "skill_edit", { skill: skill.id, locked: true })).data).toMatchObject({
    locked: true,
  });
  expect((await act(bearer, "knowledge", "skill_delete", { skill: skill.id })).ok).toBe(false);
  expect((await act(bearer, "knowledge", "skill_delete", { skill: skill.id }, { confirm: true })).ok).toBe(true);
  expect((await act(bearer, "knowledge", "skill_restore", { skill: skill.id })).ok).toBe(true);
  const one = (await callTool(t, bearer, "list_skills", { skill: "help-desk-tone" })).structuredContent as {
    skill: { version: number };
  };
  expect(one.skill.version).toBeGreaterThan(0);

  const file = await act(
    bearer,
    "knowledge",
    "file_create",
    { title: "Replies", text: "# Replies" },
    { idempotency_key: "f-1" },
  );
  expect(file.ok).toBe(true);
  const fileId = file.data.id as string;
  expect((await act(bearer, "knowledge", "file_rename", { file_id: fileId, title: "Canned replies" })).ok).toBe(true);
  expect((await act(bearer, "knowledge", "file_delete", { file_id: fileId })).text).toContain("confirm: true");
  expect((await act(bearer, "knowledge", "file_delete", { file_id: fileId }, { confirm: true })).data).toMatchObject({
    in_trash: true,
  });
  expect((await act(bearer, "knowledge", "file_restore", { file_id: fileId })).ok).toBe(true);
  await act(bearer, "knowledge", "file_delete", { file_id: fileId }, { confirm: true });
  const purge = await act(bearer, "knowledge", "file_purge", { file_id: fileId });
  expect(purge.text).toContain('"Canned replies"');
  expect((await act(bearer, "knowledge", "file_purge", { file_id: fileId }, { confirm: true })).ok).toBe(true);
  expect((await api(owner)(`/artifacts/${fileId}`)).status).toBe(404);
}, 30_000);

test("the links of a file, a task, the Vault and a wiki page open the app's own pages", async () => {
  const { app, orgId } = await start();
  const bearer = app.access;
  const at = (url: unknown) => {
    const u = new URL(String(url));
    return u.pathname + u.search;
  };
  const text = Buffer.from("one\n  two\n").toString("base64");
  const file = await act(
    bearer,
    "knowledge",
    "file_upload",
    { name: "notes.txt", base64: text, mime: "text/plain" },
    { idempotency_key: "link-file" },
  );
  expect(at(file.data.url)).toBe(`/org/${orgId}/drive?artifact=${file.data.id}`);
  const read1 = await read(bearer, "file", { id: file.data.id });
  expect(at(read1.url)).toBe(at(file.data.url));
  const task = await act(bearer, "work", "create", { title: "Water the plants" }, { idempotency_key: "link-task" });
  expect(at(task.data.url)).toBe(`/org/${orgId}/issues/${task.data.number}`);
  const vault = (await callTool(t, bearer, "read_vault", { what: "items" })).structuredContent as { url: string };
  expect(at(vault.url)).toBe(`/org/${orgId}/settings/vault`);
  const page = (await callTool(t, bearer, "create_wiki_page", { title: "Onboarding", body: "Day one." }))
    .structuredContent as { url: string };
  expect(at(page.url)).toBe(`/org/${orgId}/wiki/onboarding`);
}, 30_000);

test("a long file is read in parts: each says how much is left and where to go on", async () => {
  const { app } = await start();
  const bearer = app.access;
  const lines = Array.from({ length: 9_000 }, (_, i) => `Line ${i}.`).join("\n\n");
  const made = await act(
    bearer,
    "knowledge",
    "file_create",
    { title: "Long", text: lines },
    { idempotency_key: "long-1" },
  );
  expect(made.data.content.markdown.truncated).toBe(true);
  let whole = "";
  let cursor: string | undefined;
  do {
    const part = await read(bearer, "file", { id: made.data.id, ...(cursor ? { cursor } : {}) });
    const { untrusted_text, truncated } = part.file.content.markdown;
    whole += untrusted_text;
    expect(truncated === true).toBe(part.next_cursor !== undefined);
    cursor = part.next_cursor;
  } while (cursor);
  expect(whole).toBe(lines);
}, 30_000);

test("a person's use as an app reads it: a real charge has an amount, a plan's use only its part", async () => {
  const { app, orgId, agentId } = await start();
  const [owner] = await t.db
    .select()
    .from(schema.organizationMembers)
    .where(eq(schema.organizationMembers.orgId, orgId));
  const spend = (billedTo: string, costNanoUsd: number) =>
    t.db.insert(schema.usageRecords).values({
      orgId,
      agentId,
      personId: owner?.userId,
      billedTo,
      provider: "anthropic",
      model: "claude-sonnet-5-5",
      requestedModel: "claude-sonnet-5-5",
      inputTokens: 1_000_000,
      outputTokens: 0,
      costNanoUsd,
    });
  await spend("org", 2e9);
  const person = async () => {
    const { person_usage: usage } = await read(app.access, "person_usage");
    expect(usage).not.toHaveProperty("totalUsd");
    expect(usage.totalPaidUsd).toBe(2);
    return usage.people[0];
  };
  expect(await person()).toMatchObject({ costUsd: 2, paidUsd: 2 });
  await spend("plan", 0);
  const mixed = await person();
  expect(mixed).toMatchObject({ paidUsd: 2, percentOfTotal: 100 });
  expect(mixed).not.toHaveProperty("costUsd");
  expect(mixed).not.toHaveProperty("monthUsd");
});

test("administration: roles with the app's own refusals, invitations by email, usage limits", async () => {
  const { app, api, owner, orgId } = await start();
  const bearer = app.access;
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  const memberId = ((await (await member("/api/app/me")).json()) as { user: { id: string } }).user.id;

  const role = await act(
    bearer,
    "workspace_admin",
    "role_create",
    { name: "Help desk", permissions: ["create_tasks"] },
    { idempotency_key: "role-1" },
  );
  expect(role.ok).toBe(true);
  const assigned = await act(bearer, "workspace_admin", "member_roles", {
    user_id: memberId,
    role_ids: [role.data.id],
  });
  expect(assigned.data.role_ids).toEqual([role.data.id]);

  // A member without manage_roles: the app's route and the tool refuse with the same words.
  const memberApp = await connectApp(t, member, orgId, { access: "manage", scope: "read write manage" });
  const viaApp = (await (await api(member)("/roles", { json: { name: "Mine" } })).json()) as {
    error: { message: string };
  };
  const viaTool = await act(
    memberApp.access,
    "workspace_admin",
    "role_create",
    { name: "Mine" },
    { idempotency_key: "x" },
  );
  expect(viaTool.ok).toBe(false);
  expect(viaTool.text).toBe(viaApp.error.message);

  await t.drain();
  t.email.sent.length = 0;
  const invited = await act(
    bearer,
    "workspace_admin",
    "invite",
    { email: "newcomer@example.com" },
    { idempotency_key: "inv-1" },
  );
  expect(invited.data).toMatchObject({ email: "newcomer@example.com", shown_once: true });
  const url = invited.data.url as string;
  const repeat = await act(
    bearer,
    "workspace_admin",
    "invite",
    { email: "newcomer@example.com" },
    { idempotency_key: "inv-1" },
  );
  expect(repeat.data).toMatchObject({ id: invited.data.id, repeated: true, url: null });
  expect(JSON.stringify(repeat.data)).not.toContain(url);
  await t.drain();
  expect(t.email.sent.map((m) => m.to[0])).toEqual(["newcomer@example.com"]);
  expect(
    (
      await act(
        bearer,
        "workspace_admin",
        "invite_resend",
        { invitation_id: invited.data.id },
        { idempotency_key: "rs" },
      )
    ).ok,
  ).toBe(true);
  await t.drain();
  expect(t.email.sent).toHaveLength(2);
  expect((await act(bearer, "workspace_admin", "invite_revoke", { invitation_id: invited.data.id })).ok).toBe(true);
  expect(await auditText(orgId)).not.toContain(url.split("/invite/")[1] as string);

  const limits = await act(bearer, "workspace_admin", "limits", { limits: { defaultUsd: 12, onLimit: "notify" } });
  expect(limits.ok).toBe(true);
  expect((await read(bearer, "limits")).limits).toMatchObject({ onLimit: "notify" });

  // A Vault value goes in and never comes back, in the answer or the audit.
  const secret = "fake-vault-value-0000";
  const item = await act(
    bearer,
    "workspace_admin",
    "vault_create",
    { item: { kind: "key", title: "Help desk key", keyName: "HELP_DESK_KEY" }, scope: "team", value: secret },
    { idempotency_key: "v-1" },
  );
  expect(item.ok).toBe(true);
  expect(item.text).not.toContain(secret);
  expect(await auditText(orgId)).not.toContain(secret);
}, 30_000);

test("inbox: a notification done, then everything read", async () => {
  const { app, owner, orgId } = await start();
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  const ownerId = ((await (await owner("/api/app/me")).json()) as { user: { id: string } }).user.id;
  const dm = (await (await member(`/api/app/organizations/${orgId}/dms`, { json: { userId: ownerId } })).json()) as {
    id: string;
  };
  await member(`/api/app/organizations/${orgId}/channels/${dm.id}/messages`, { json: { body: "Can you check this?" } });
  await t.drain();
  const listed = (await read(app.access, "notifications")).notifications as { items: { id: string }[] };
  const first = listed.items[0];
  expect(first).toBeTruthy();
  expect((await act(app.access, "inbox", "done", { notification_id: first?.id })).ok).toBe(true);
  expect((await act(app.access, "inbox", "read_all")).ok).toBe(true);
  expect((await read(app.access, "notification_counts")).notification_counts).toMatchObject({ unread: 0 });
}, 30_000);

test("computers: a connected computer renamed and paused through the hub", async () => {
  const { app, api, owner } = await start();
  const runner = {
    hostname: "box",
    os: "linux",
    arch: "x64",
    version: "0.1.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    workspace: "/srv/agentes",
  };
  const paired = await pairComputer(t, api(owner), { ...runner, exec: true }, { name: "Help desk box" });
  const hub = t.engine.machineHub;
  const sent: Extract<MachineRequest, { op: "pause.set" }>[] = [];
  let state: RunnerPause = { paused: false };
  const conn = hub.open({
    send(text: string) {
      const frame = JSON.parse(text) as ServerFrame;
      if (frame.type !== "request" || frame.op !== "pause.set") return;
      sent.push(frame);
      state = frame.paused ? { paused: true, until: frame.until ?? null, by: frame.by } : { paused: false };
      setTimeout(
        () =>
          void hub.message(conn, JSON.stringify({ type: "result", id: frame.id, ok: true, data: { paused: state } })),
        1,
      );
    },
    close() {},
  });
  await hub.message(conn, JSON.stringify({ type: "hello", token: paired.token, ...runner, exec: true }));

  const renamed = await act(app.access, "computers", "rename", {
    machine_id: paired.machineId,
    name: "Help desk box 2",
  });
  expect(renamed.data).toMatchObject({ name: "Help desk box 2" });
  const paused = await act(app.access, "computers", "pause", { machine_id: paired.machineId });
  expect(paused.ok).toBe(true);
  expect(sent[0]).toMatchObject({ op: "pause.set", paused: true });
  expect((await act(app.access, "computers", "remove", { machine_id: paired.machineId })).text).toContain(
    "confirm: true",
  );
}, 30_000);

test("databases: a connection string goes in and never comes back, in answers, errors or the audit", async () => {
  pg = new PGlite();
  await pg.exec("create table tickets (id serial primary key, subject text);");
  const state: { fail: DatabaseError | null } = { fail: null };
  const { app, orgId } = await start({
    resolveHost: async (host: string) => (host.endsWith(".example.com") ? ["93.184.216.34"] : ["10.0.0.5"]),
    databases: createFakeDatabaseDriver({ db: pg, refuse: () => state.fail }),
  });
  const password = "fake-db-pass-0000";
  const url = `postgres://reader:${password}@db.example.com:6543/app`;
  state.fail = new DatabaseError("password authentication failed", "auth");
  const failed = await act(app.access, "computers", "db_connect", { database: { url } }, { idempotency_key: "d-0" });
  expect(failed.ok).toBe(false);
  expect(failed.text).not.toContain(password);
  state.fail = null;
  const made = await act(
    app.access,
    "computers",
    "db_connect",
    { database: { label: "Help desk", url } },
    { idempotency_key: "d-1" },
  );
  expect(made.ok).toBe(true);
  expect(made.data).toMatchObject({ label: "Help desk", username: "reader" });
  expect(made.text).not.toContain(password);
  expect(JSON.stringify(await read(app.access, "databases"))).not.toContain(password);
  expect(await auditText(orgId)).not.toContain(password);
}, 30_000);

test("search finds only what the person can read", async () => {
  const { app, api, owner, orgId } = await start();
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  const memberApp = await connectApp(t, member, orgId, { access: "read" });
  const secret = (await (
    await api(owner)("/channels", { json: { name: "help-desk", visibility: "private" } })
  ).json()) as {
    id: string;
  };
  await api(owner)(`/channels/${secret.id}/messages`, { json: { body: "The refund code is purple." } });
  await t.drain();
  const hits = async (bearer: string) =>
    JSON.stringify((await callTool(t, bearer, "search", { query: "refund purple" })).structuredContent);
  expect(await hits(app.access)).toContain("purple");
  expect(await hits(memberApp.access)).not.toContain("purple");
}, 30_000);

test("a member without the right gets the app's own refusal from each tool", async () => {
  const { api, owner, orgId } = await start();
  await callTool(
    t,
    (await connectApp(t, owner, orgId, { access: "manage", scope: "read write manage" })).access,
    "create_wiki_page",
    {
      title: "Help desk",
    },
  );
  const member = await joinByInvitation(t, owner, orgId, "member@example.com");
  const bearer = (await connectApp(t, member, orgId, { access: "manage", scope: "read write manage" })).access;
  const pairs: [Promise<Response>, Promise<Result>][] = [
    [
      api(member)("/settings", { method: "PATCH", json: { timezone: "UTC" } }),
      act(bearer, "workspace_admin", "settings", { settings: { timezone: "UTC" } }),
    ],
    [
      api(member)("/wiki/pages/help-desk/lock", { json: { locked: true } }),
      act(bearer, "knowledge", "wiki_lock", { slug: "help-desk", locked: true }),
    ],
    [
      api(member)("/sandbox-settings", { method: "PUT", json: { enabled: false } }),
      act(bearer, "computers", "sandbox_settings", { sandbox: { enabled: false } }),
    ],
    [
      api(member)("/usage/limits", {
        method: "PUT",
        json: { defaultUsd: 5, roles: {}, people: {}, onLimit: "block", warn: true },
      }),
      act(bearer, "workspace_admin", "limits", { limits: { defaultUsd: 5 } }),
    ],
  ];
  for (const [route, tool] of pairs) {
    const res = await route;
    expect(res.status).toBe(403);
    const { error } = (await res.json()) as { error: { message: string } };
    const out = await tool;
    expect(out.ok).toBe(false);
    expect(out.text).toBe(error.message);
  }
}, 30_000);

test("the agents' own email domain: added with its records, checked, used, removed only when confirmed", async () => {
  const { app } = await start();
  const domain = (op: string, extra: Record<string, unknown> = {}) =>
    act(app.access, "workspace_admin", "email_domain", { op, ...extra }, { idempotency_key: `domain-${op}` });
  expect((await domain("add", { domain: "example.org" })).ok).toBe(false);
  const ms = createFakeMillionSend();
  setAgentMailServer(ms.mail, null, { orgs: null, appHost: "chat.example.net", dns: ms.resolver });
  try {
    const added = await domain("add", { domain: "example.org" });
    expect(added.ok).toBe(true);
    expect(added.text).toContain("ms1._domainkey");
    ms.publish(added.data.records ?? added.data.item?.records);
    // The look that made the records counts for ten seconds.
    await t.db.update(schema.agentMailDomains).set({ checkedAt: null });
    expect((await domain("check")).text).toContain('"ready"');
    expect((await domain("use")).ok).toBe(true);
    expect(JSON.stringify(await read(app.access, "email_domain"))).toContain('"inUse":true');
    expect((await domain("remove")).text).toContain("confirm");
    const gone = await act(app.access, "workspace_admin", "email_domain", { op: "remove" }, { confirm: true });
    expect(gone.ok).toBe(true);
    expect(await t.db.$count(schema.agentMailDomains)).toBe(0);
  } finally {
    setAgentMailServer(null);
  }
});

test("calendar events: made as a call, read, moved, answered and deleted as the person, who sees no one else's", async () => {
  forgetVoiceConfig();
  const { app, agentId, orgId } = await start({ voice: createFakeVoiceService() });
  const bearer = app.access;
  const channel = await callTool(t, bearer, "create_channel", { name: "weekly" });
  const channelId = (channel.structuredContent as { channel_id?: string; id?: string }).id;
  const fields = {
    title: "Weekly",
    start: "2030-01-07T13:00:00Z",
    end: "2030-01-07T14:00:00Z",
    channel_id: channelId,
    call: true,
    participants: [{ type: "agent", id: agentId }],
    repeat: { freq: "weekly" },
  };
  expect((await act(bearer, "work", "event_create", fields)).text).toContain("idempotency_key");
  const made = await act(bearer, "work", "event_create", fields, { idempotency_key: "weekly-1" });
  expect(made.data).toMatchObject({ call: true, channelId });
  const week = { from: "2030-01-13T00:00:00Z", to: "2030-01-20T00:00:00Z" };
  const { events } = (await read(bearer, "calendar", week)).calendar;
  expect(events).toHaveLength(1);
  const one = { event_id: made.data.id, scope: "this", occurrence_start: events[0].occurrenceStart };
  const moved = await act(bearer, "work", "event_update", {
    ...one,
    start: "2030-01-14T15:00:00Z",
    end: "2030-01-14T16:00:00Z",
  });
  expect(moved.data).toMatchObject({ start: "2030-01-14T15:00:00.000Z", call: true });
  const no = await act(bearer, "work", "event_respond", { event_id: made.data.id, answer: "declined" });
  expect(no.data.rsvp).toContainEqual(expect.objectContaining({ type: "person", status: "declined" }));
  expect((await act(bearer, "work", "event_delete", { event_id: made.data.id })).text).toContain("confirm: true");
  expect((await act(bearer, "work", "event_delete", { event_id: made.data.id }, { confirm: true })).data.deleted).toBe(
    true,
  );
  expect((await read(bearer, "calendar", week)).calendar.events).toEqual([]);
  expect(await auditText(orgId)).toContain("calendar");

  const stranger = await addPrivateEvent(orgId);
  expect(JSON.stringify(await read(bearer, "calendar", week))).not.toContain("Board only");
  expect((await act(bearer, "work", "event_respond", { event_id: stranger, answer: "accepted" })).ok).toBe(false);
});

/** An event of someone else's, in no channel. */
async function addPrivateEvent(orgId: string) {
  const [row] = await t.db
    .insert(schema.calendarEvents)
    .values({
      orgId,
      title: "Board only",
      startAt: new Date("2030-01-14T13:00:00Z"),
      endAt: new Date("2030-01-14T14:00:00Z"),
      createdByType: "person",
      createdById: "someone-else",
    })
    .returning();
  return row?.id ?? "";
}

test("the audit read and its route leave a computer's details out for who holds only view_audit", async () => {
  const { owner, app, api, orgId } = await start();
  const lia = await joinByInvitation(t, owner, orgId, "lia@example.com");
  const { members } = (await (await api(owner)("/members")).json()) as { members: { userId: string; email: string }[] };
  const liaId = members.find((m) => m.email === "lia@example.com")?.userId;
  const { id: role } = (await (
    await api(owner)("/roles", { json: { name: "Auditors", permissions: ["view_audit"] } })
  ).json()) as { id: string };
  expect((await api(owner)(`/members/${liaId}/roles`, { method: "PUT", json: { roleIds: [role] } })).status).toBe(200);
  await pairComputer(
    t,
    api(owner),
    { hostname: "ana-box", os: "linux", arch: "x64", version: "0.1.0" },
    { name: "Build server", ip: "203.0.113.44" },
  );
  const liaApp = await connectApp(t, lia, orgId, { access: "read", scope: "read" });

  const connected = (json: Json) =>
    (json.audit ?? json).rows.find((r: Json) => r.action === "machine.connected").details;
  const theirs = { name: "Build server" };
  const full = { ...theirs, hostname: "ana-box", os: "linux", arch: "x64", ip: "203.0.113.44" };
  expect(connected(await (await api(owner)("/audit")).json())).toEqual(full);
  expect(connected(await (await api(lia)("/audit")).json())).toEqual(theirs);
  expect(connected(await read(app.access, "audit"))).toEqual(full);
  expect(connected(await read(liaApp.access, "audit"))).toEqual(theirs);
});
