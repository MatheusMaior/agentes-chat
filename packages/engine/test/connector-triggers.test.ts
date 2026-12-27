import { afterEach, describe, expect, test } from "bun:test";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  CONNECTOR_EVENTS,
  type ConnectorTriggerDeps,
  createdId,
  createRoutine,
  deleteRoutine,
  duplicateRoutine,
  emailPasses,
  getRoutineView,
  inboundOfRun,
  inboundSource,
  letGoOfRoutine,
  type McpSession,
  newRoutineHookAddress,
  newRoutineHookSecret,
  ROUTINE_EVENT_TEXT,
  ROUTINE_EVENTS,
  type RoutineHookDeps,
  receiveRoutineHook,
  setRoutineActive,
  undoAgentAction,
  updateRoutine,
} from "../src";
import { addMember, type Fixture, SECRET, setup } from "./fixtures";
import { routineDeps } from "./routine-fixtures";

/** ADR 0130: a connector's event as a routine trigger (MillionSend's received email). */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const HOOKS = { publicUrl: "https://agentes.test", secret: SECRET };
const INBOX = "0193eeee-0000-4000-8000-000000000001";

/** A MillionSend connection, the agent allowed to read it, and a fake server that keeps the webhooks it is given. */
async function millionSend(read = true) {
  const [connection] = await f.db
    .insert(schema.connectorConnections)
    .values({
      orgId: f.org.id,
      connector: "mcp_millionsend",
      label: "MillionSend",
      serverUrl: "https://api.millionsend.com/mcp",
      authType: "none",
      toolPrefix: "millionsend",
    })
    .returning();
  if (!connection) throw new Error("no connection");
  if (read) {
    await f.db.insert(schema.agentScopes).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      connectionId: connection.id,
      scope: `custom:${connection.id}:read`,
    });
  }
  const calls: { name: string; args: Record<string, unknown> }[] = [];
  let next = 0;
  const session: McpSession = {
    listTools: async () => [],
    callTool: async (name, args) => {
      calls.push({ name, args });
      if (name === "create_webhook") {
        next += 1;
        return { content: JSON.stringify({ id: `0193ffff-0000-4000-8000-00000000000${next}` }), isError: false };
      }
      return { content: "{}", isError: false };
    },
    close: async () => {},
  };
  const connectors: ConnectorTriggerDeps = {
    db: f.db,
    keyWrappers: [f.keyWrapper],
    publicUrl: HOOKS.publicUrl,
    connect: async () => session,
  };
  return { connection, calls, deps: { ...routineDeps(f), hooks: HOOKS, connectors } };
}

const hookDeps = (): RoutineHookDeps => ({
  db: f.db,
  hooks: HOOKS,
  keyWrappers: [f.keyWrapper],
  rateLimiter: createMemoryRateLimiter(),
});

const post = (token: string, body: unknown, id: string) =>
  receiveRoutineHook(hookDeps(), {
    token,
    headers: new Headers({ "content-type": "application/json", "webhook-id": id }),
    read: async () => new TextEncoder().encode(JSON.stringify(body)),
  });

const received = (from: string, subject: string, to = "vendas@loja.example") => ({
  type: "inbox.email.received",
  data: {
    source: "system",
    inbox_id: INBOX,
    thread_id: "0193eeee-0000-4000-8000-0000000000a1",
    email_id: "0193eeee-0000-4000-8000-0000000000b1",
    thread: { object: "inbox_thread", id: "0193eeee-0000-4000-8000-0000000000a1", subject, folder: "inbox" },
    email: { id: "0193eeee-0000-4000-8000-0000000000b1", direction: "inbound", from, to: [to], cc: [], subject },
  },
});

const runsOf = (routineId: string) =>
  f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, routineId));

test("a routine on MillionSend's received email: its address registered for that inbox, filtered, deduplicated, and taken back", async () => {
  f = await setup();
  const { connection, calls, deps } = await millionSend();
  const routine = await createRoutine(deps, f.owner.id, f.org.id, {
    name: "Pedidos por e-mail",
    agentId: f.agent.id,
    prompt: "Responda o pedido novo.",
    target: { type: "channel", channelId: f.general.id },
    trigger: {
      type: "connector",
      connectionId: connection.id,
      event: "millionsend.email.received",
      inboxId: INBOX,
      filter: { to: "Vendas@loja.example", from: ["@Cliente.example"], subject: "pedido" },
    },
  });
  expect(routine.trigger).toEqual({
    type: "connector",
    connectionId: connection.id,
    event: "millionsend.email.received",
    inboxId: INBOX,
    filter: { to: "vendas@loja.example", from: ["@cliente.example"], subject: "pedido" },
    status: "active",
    lastError: null,
  });
  const created = calls.find((c) => c.name === "create_webhook");
  expect(created?.args.events).toEqual(["inbox.email.received"]);
  expect(created?.args.inbox_ids).toEqual([INBOX]);
  const endpoint = String(created?.args.endpoint);
  expect(endpoint.startsWith(`${HOOKS.publicUrl}/api/hooks/`)).toBe(true);
  const token = endpoint.split("/api/hooks/")[1] ?? "";

  // Another inbox, another sender, another subject, another event: nothing runs.
  expect(await post(token, received("ana@cliente.example", "Pedido 1", "suporte@loja.example"), "msg_0")).toMatchObject(
    {
      runId: null,
    },
  );
  expect(await post(token, received("Ana <ana@outro.example>", "Pedido 12"), "msg_1")).toMatchObject({ runId: null });
  expect(await post(token, received("ana@cliente.example", "Oi"), "msg_2")).toMatchObject({ runId: null });
  expect(await post(token, { type: "inbox.email.sent", data: {} }, "msg_3")).toMatchObject({ runId: null });
  expect(await runsOf(routine.id)).toEqual([]);
  // Its email runs it once, however often MillionSend delivers it.
  const first = await post(token, received("Ana <ana@cliente.example>", "Novo pedido 12"), "msg_4");
  expect(first).toMatchObject({ status: 202, duplicate: false });
  expect(await post(token, received("Ana <ana@cliente.example>", "Novo pedido 12"), "msg_4")).toMatchObject({
    duplicate: true,
  });
  expect((await runsOf(routine.id)).length).toBe(1);

  // Paused: MillionSend's webhook goes; resumed: a new one.
  await setRoutineActive(deps, f.owner.id, f.org.id, routine.id, false);
  expect(calls.filter((c) => c.name === "delete_webhook").map((c) => c.args.id)).toEqual([
    "0193ffff-0000-4000-8000-000000000001",
  ]);
  await setRoutineActive(deps, f.owner.id, f.org.id, routine.id, true);
  expect(calls.filter((c) => c.name === "create_webhook").length).toBe(2);

  // A new filter registers again; deleting the routine takes the webhook back.
  await updateRoutine(deps, f.owner.id, f.org.id, routine.id, {
    trigger: { type: "connector", connectionId: connection.id, event: "millionsend.email.received" },
  });
  const view = await getRoutineView(f.db, f.owner.id, f.org.id, routine.id, HOOKS);
  expect(view.trigger).toMatchObject({ type: "connector", inboxId: null, filter: {} });
  expect(calls.filter((c) => c.name === "create_webhook").at(-1)?.args.inbox_ids).toBeNull();
  await deleteRoutine(deps, f.owner.id, f.org.id, routine.id);
  expect(calls.filter((c) => c.name === "delete_webhook").map((c) => c.args.id)).toEqual([
    "0193ffff-0000-4000-8000-000000000001",
    "0193ffff-0000-4000-8000-000000000002",
    "0193ffff-0000-4000-8000-000000000003",
  ]);
});

test("a GET-only webhook switched to a connector answers the provider's POSTs again", async () => {
  f = await setup();
  const { connection, calls, deps } = await millionSend();
  const routine = await createRoutine(deps, f.owner.id, f.org.id, {
    name: "Pedidos",
    agentId: f.agent.id,
    prompt: "Responda o pedido novo.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "webhook", methods: ["GET"] },
  });
  await updateRoutine(deps, f.owner.id, f.org.id, routine.id, {
    trigger: { type: "connector", connectionId: connection.id, event: "millionsend.email.received" },
  });
  const endpoint = String(calls.find((c) => c.name === "create_webhook")?.args.endpoint);
  const token = endpoint.split("/api/hooks/")[1] ?? "";
  expect(await post(token, received("ana@cliente.example", "Pedido 7"), "msg_get")).toMatchObject({
    status: 202,
    duplicate: false,
  });
  expect((await runsOf(routine.id)).length).toBe(1);
});

test("only an agent the connection's owner let read it may wait on its events", async () => {
  f = await setup();
  const { connection, calls, deps } = await millionSend(false);
  const made = await createRoutine(deps, f.owner.id, f.org.id, {
    name: "E-mail",
    agentId: f.agent.id,
    prompt: "Leia.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "connector", connectionId: connection.id, event: "millionsend.email.received" },
  }).catch((e: unknown) => e);
  expect((made as { code?: string }).code).toBe("routine.connector_agent_cannot_read");
  expect(calls).toEqual([]);
});

test("a routine on a person's own connection registers there only while that person is its creator", async () => {
  f = await setup();
  const walter = await addMember(f.db, f.org.id, "member", "walter");
  await f.db.update(schema.agents).set({ ownerUserId: walter.id }).where(eq(schema.agents.id, f.agent.id));
  const { connection, calls, deps } = await millionSend();
  await f.db
    .update(schema.connectorConnections)
    .set({ ownerUserId: walter.id, createdByUserId: walter.id })
    .where(eq(schema.connectorConnections.id, connection.id));
  const made = () => calls.filter((c) => c.name === "create_webhook").length;
  const routine = await createRoutine(deps, walter.id, f.org.id, {
    name: "Orders by email",
    agentId: f.agent.id,
    prompt: "Answer the new order.",
    target: { type: "dm" },
    trigger: { type: "connector", connectionId: connection.id, event: "millionsend.email.received" },
  });
  expect(made()).toBe(1);
  // Who manages routines copies it: the copy is theirs, saved off, and turning it on is refused in plain words.
  const copy = await duplicateRoutine(deps, f.owner.id, f.org.id, routine.id);
  expect(copy.active).toBe(false);
  const refused = await setRoutineActive(deps, f.owner.id, f.org.id, copy.id, true).catch((e: unknown) => e);
  expect((refused as { code?: string }).code).toBe("routine.connector_not_yours");
  expect((await getRoutineView(f.db, f.owner.id, f.org.id, copy.id, HOOKS)).active).toBe(false);
  expect(made()).toBe(1);
  // His own routine, paused and turned on again by someone else, still answers for him: it registers.
  await setRoutineActive(deps, f.owner.id, f.org.id, routine.id, false);
  await setRoutineActive(deps, f.owner.id, f.org.id, routine.id, true);
  expect(made()).toBe(2);
});

test("an email that arrives after the owner took the agent's access, or the connection, runs nothing", async () => {
  f = await setup();
  const { connection, calls, deps } = await millionSend();
  const routine = await createRoutine(deps, f.owner.id, f.org.id, {
    name: "E-mail",
    agentId: f.agent.id,
    prompt: "Leia.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "connector", connectionId: connection.id, event: "millionsend.email.received" },
  });
  const endpoint = String(calls.find((c) => c.name === "create_webhook")?.args.endpoint);
  const token = endpoint.split("/api/hooks/")[1] ?? "";
  // Its address and signing are MillionSend's webhook: neither changes by hand.
  const ref = { id: routine.id, orgId: f.org.id, name: routine.name };
  for (const change of [newRoutineHookAddress, newRoutineHookSecret]) {
    const refused = await change(hookDeps(), f.owner.id, ref).catch((e: unknown) => e);
    expect((refused as { code?: string }).code).toBe("routine.connector_hook");
  }
  await f.db.delete(schema.agentScopes).where(eq(schema.agentScopes.connectionId, connection.id));
  expect(await post(token, received("ana@cliente.example", "Oi"), "msg_a")).toMatchObject({ runId: null });
  await f.db.insert(schema.agentScopes).values({
    orgId: f.org.id,
    agentId: f.agent.id,
    connectionId: connection.id,
    scope: `custom:${connection.id}:read`,
  });
  await f.db
    .update(schema.connectorConnections)
    .set({ revokedAt: new Date() })
    .where(eq(schema.connectorConnections.id, connection.id));
  expect(await post(token, received("ana@cliente.example", "Oi"), "msg_b")).toMatchObject({ runId: null });
  expect(await runsOf(routine.id)).toEqual([]);
});

test("the filter reads addresses as payloads write them; a created id from JSON or text", () => {
  expect(emailPasses({ from: "Ana <ANA@x.example>" }, { from: ["ana@x.example"] })).toBe(true);
  expect(emailPasses({ from: { address: "bo@y.example" } }, { from: ["@y.example"] })).toBe(true);
  expect(emailPasses({}, { from: ["@y.example"] })).toBe(false);
  expect(emailPasses({ subject: "Pedido novo" }, { subject: "PEDIDO" })).toBe(true);
  expect(emailPasses({ to: "Loja <Vendas@loja.example>, b@c.example" }, { to: "vendas@loja.example" })).toBe(true);
  expect(emailPasses({ to: [] }, { to: "vendas@loja.example" })).toBe(false);
  expect(emailPasses({}, {})).toBe(true);
  expect(createdId('{"id":"wh_1"}')).toBe("wh_1");
  expect(createdId("Created webhook 0193ffff-0000-4000-8000-000000000009 for 1 inbox")).toBe(
    "0193ffff-0000-4000-8000-000000000009",
  );
  expect(createdId("done")).toBeNull();
});

test("every connector event is outside text unless marked internal: a new one is a deliberate choice", () => {
  const inbound = CONNECTOR_EVENTS.filter((event) => inboundSource({ connectionId: "c", event, filter: {} }));
  expect(inbound).toEqual(["millionsend.email.received"]);
  // A source that can't be read is outside text too.
  expect(inboundSource({ event: "nothing" })).toBe(true);
});

test("every routine event says who writes it: a new one takes a side", () => {
  expect(Object.keys(ROUTINE_EVENT_TEXT).sort()).toEqual([...ROUTINE_EVENTS].sort());
  const sides = Object.fromEntries(
    Object.entries(ROUTINE_EVENT_TEXT).map(([event, side]) => [event, typeof side === "function" ? "per event" : side]),
  );
  expect(sides).toEqual({
    "sentry.issue_created": "outside",
    "github.pr_opened": "per event",
    "github.pr_updated": "per event",
    "github.pr_comment": "per event",
    "github.pr_closed": "per event",
    "issue.created": "team",
    "issue.updated": "team",
    "deploy.succeeded": "team",
    "email.received": "outside",
    "webhook.received": "hook",
    "telegram.message": "outside",
  });
});

describe("what outside text fed a routine's run", () => {
  const millionsend = { connectionId: "c", event: "millionsend.email.received" as const, filter: {} };
  const hooked = { type: "webhook.received", summary: "", calls: [] };

  test("emails, Telegram messages, Sentry errors and connector events are outside text", () => {
    for (const type of ["email.received", "telegram.message", "sentry.issue_created"]) {
      expect(inboundOfRun({ type, summary: "" }, null)).toBe(true);
    }
    expect(inboundOfRun(hooked, { source: millionsend, trusted: false })).toBe(true);
    // A hook the team marked as its own, and a plain webhook (`webhook`), are no `inbound`.
    expect(inboundOfRun(hooked, { source: millionsend, trusted: true })).toBe(false);
    expect(inboundOfRun(hooked, { source: null, trusted: false })).toBe(false);
  });

  test("a pull request: outside text unless people with write access wrote it, from no fork", () => {
    const pr = (trust: Record<string, unknown>) => ({ type: "github.pr_opened", summary: "", trust });
    const member = { prAuthorAssociation: "MEMBER", fromFork: false };
    expect(inboundOfRun(pr(member), null)).toBe(false);
    expect(inboundOfRun(pr({ openedByOurAgent: true, prAuthorAssociation: "NONE" }), null)).toBe(false);
    expect(inboundOfRun(pr({ ...member, fromFork: true }), null)).toBe(true);
    expect(inboundOfRun(pr({ prAuthorAssociation: "FIRST_TIME_CONTRIBUTOR" }), null)).toBe(true);
    expect(inboundOfRun(pr({ ...member, commentAuthorAssociation: "NONE" }), null)).toBe(true);
    expect(inboundOfRun({ type: "github.pr_comment", summary: "" }, null)).toBe(true);
    // A deploy and an issue a person filed are the team's.
    expect(inboundOfRun({ type: "deploy.succeeded", summary: "" }, null)).toBe(false);
    expect(inboundOfRun({ type: "issue.created", summary: "" }, null)).toBe(false);
  });
});

test("a routine its agent ended lets go of the webhook, and undoing that registers it again", async () => {
  f = await setup();
  const { connection, calls, deps } = await millionSend();
  const routine = await createRoutine(deps, f.owner.id, f.org.id, {
    name: "Answer from the supplier",
    agentId: f.agent.id,
    prompt: "Tell us when the supplier answers.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "connector", connectionId: connection.id, event: "millionsend.email.received" },
  });
  const named = (name: string) => calls.filter((c) => c.name === name).length;
  await f.db.update(schema.routines).set({ active: false }).where(eq(schema.routines.id, routine.id));
  await letGoOfRoutine(deps, f.org.id, routine.id, crypto.randomUUID());
  expect([named("create_webhook"), named("delete_webhook")]).toEqual([1, 1]);

  const [receipt] = await f.db
    .insert(schema.agentActions)
    .values({
      orgId: f.org.id,
      runId: crypto.randomUUID(),
      agentId: f.agent.id,
      channelId: f.general.id,
      kind: "routine.updated",
      targetType: "routine",
      targetId: routine.id,
      target: { title: routine.name },
      params: {},
      before: { active: true },
      after: { active: false },
      undoableUntil: new Date(Date.now() + 60_000),
    })
    .returning();
  const undo = { db: f.db, pubsub: f.pubsub, services: { routines: deps } };
  await undoAgentAction(undo, f.owner.id, f.org.id, receipt?.id ?? "");
  expect([named("create_webhook"), named("delete_webhook")]).toEqual([2, 1]);
});
