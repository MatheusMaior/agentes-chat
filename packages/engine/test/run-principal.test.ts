import { afterEach, describe, expect, test } from "bun:test";
import { createHmac } from "node:crypto";
import { asc, eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  brakeWakes,
  CALLER_META_KEY,
  type ConnectorDeps,
  connectCustomServer,
  createAgent,
  createChannel,
  createConnectorToolSource,
  enqueueRunJob,
  insertMessage,
  markThreadConfidential,
  mayJoin,
  messagePrincipal,
  onConsultedRunFinished,
  postPersonMessage,
  runPrincipal,
  saveCustomTools,
  startOrJoinRun,
  type ToolContext,
} from "../src";
import { fakeGithubMcp } from "./fake-mcp";
import { addMember, type Fixture, setup } from "./fixtures";

/**
 * A run serves one principal (ADR 0053 §9, addendum of 2026-12-10): a person, a routine and its webhook group, an
 * app's conversation, or the agent's own work. Nothing of another one joins it, steers it or takes its answer: the
 * agent works on both at once, each in a run of its own.
 */

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const NOW = new Date("2026-03-04T05:06:07Z");
const SERVER = "https://tools.example.com/mcp";
const SECRET = "test-secret-".padEnd(32, "x");

const addInfra = () =>
  createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Infra", handle: "infra", role: "Infrastructure", credentialId: f.credential.id, audienceMode: "everyone" },
    { model: "claude-sonnet-5-5" },
  );

const contextOf = (run: typeof schema.agentRuns.$inferSelect): ToolContext => ({
  db: f.db,
  orgId: f.org.id,
  agentId: run.agentId,
  runId: run.id,
  channelId: run.channelId,
  threadRootId: run.threadRootId,
  triggerMessageId: run.triggerMessageId,
});

/** A webhook routine of @dev that groups its calls (a chat desk's conversation id), made once. */
async function groupedRoutine() {
  const [routine] = await f.db
    .insert(schema.routines)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      name: "Support desk",
      prompt: "Answer the customer.",
      target: { type: "channel", channelId: f.general.id },
      triggerType: "event",
      createdByUserId: f.owner.id,
    })
    .returning();
  if (!routine) throw new Error("no routine");
  return routine.id;
}

let fired = 0;

/** The routine's background run for the calls of one group (`line`), and its tool context. */
async function webhookRun(routineId: string, line: string, brief: "ok" | "gone" = "ok") {
  const routineRunId = crypto.randomUUID();
  fired += 1000;
  await f.db.insert(schema.routineRuns).values({
    id: routineRunId,
    orgId: f.org.id,
    routineId,
    // One firing per group, each at its own instant.
    at: new Date(NOW.getTime() + fired),
    trigger: "event",
    event: { type: "webhook.received", calls: [], line },
  });
  const routineBrief = {
    routineId,
    routineRunId,
    name: "Support desk",
    creatorUserId: f.owner.id,
    deliverTo: { channelId: f.general.id, threadId: null },
    access: "act",
    report: "when_new",
    trigger: "event",
    webhook: true,
    dueAt: NOW.toISOString(),
  };
  const msg = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "Support desk",
    meta: brief === "ok" ? { routineBrief, background: true } : { background: true },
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
      background: true,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return contextOf(run);
}

/** A run of @dev in #general (or `channelId`) that `userId`'s message started. */
async function personRun(userId: string, body: string, channelId = f.general.id) {
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: { type: "person", userId },
    body,
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return contextOf(run);
}

const askInfra = async (ctx: ToolContext, question: string) => {
  if (!f.tools) throw new Error("no tools");
  const out = await f.tools.invoke(ctx, {
    toolUseId: `tu_${crypto.randomUUID()}`,
    name: "ask_agent",
    input: { agent: "@infra", question },
  });
  expect(out).toMatchObject({ type: "result", output: { content: expect.stringContaining("Asked @infra") } });
};

const consultations = () =>
  f.db.select().from(schema.agentConsultations).orderBy(asc(schema.agentConsultations.createdAt));

/** The consulted run ends with `reply` as its answer. */
async function endsWith(runId: string, reply: string) {
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, runId));
  if (!run) throw new Error("no run");
  const said = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: run.channelId,
    author: { type: "agent", agentId: run.agentId, runId, hop: run.hop },
    body: reply,
  });
  await f.db
    .update(schema.agentRuns)
    .set({ status: "done", finishedAt: new Date(), replyMessageId: said.id })
    .where(eq(schema.agentRuns.id, runId));
  return onConsultedRunFinished({ db: f.db, pubsub: f.pubsub }, { id: runId, orgId: f.org.id }, "done");
}

/** The fake server listed for caller statements, with one tool agents may call. */
async function listedTools() {
  const mcp = fakeGithubMcp();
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
    tools: [{ name: "pull_request_read", access: "read", label: "Read a pull request" }],
  });
  const source = createConnectorToolSource({
    ...deps,
    now: () => NOW,
    callerIdentity: new Map([["tools.example.com", SECRET]]),
  });
  /** The claims of the statement a call from `ctx` carries. */
  return async (ctx: ToolContext) => {
    const tool = (await source.tools(ctx)).find((t) => t.name === "tools_pull_request_read");
    await tool?.execute({ owner: "acme", repo: "app", pullNumber: 1 }, ctx);
    const call = mcp.requests.filter((r) => r.method === "tools/call").at(-1);
    const statement = (call?.params?._meta as Record<string, unknown> | undefined)?.[CALLER_META_KEY];
    const [header = "", payload = "", signature] = typeof statement === "string" ? statement.split(".") : [];
    expect(createHmac("sha256", SECRET).update(`${header}.${payload}`).digest("base64url")).toBe(signature ?? "");
    return JSON.parse(Buffer.from(payload, "base64url").toString()) as Record<string, unknown>;
  };
}

describe("a run serves one principal", () => {
  test("two conversations of one grouped webhook routine ask the same agent at once: two runs, each answer and caller statement its own", async () => {
    f = await setup({ askAgent: true });
    const infra = await addInfra();
    const routineId = await groupedRoutine();
    const a = await webhookRun(routineId, "conv-a");
    const b = await webhookRun(routineId, "conv-b");
    await askInfra(a, "What did the customer in conversation A order?");
    await askInfra(b, "What did the customer in conversation B order?");

    const [forA, forB] = await consultations();
    expect(forA?.askerRunId).toBe(a.runId);
    expect(forB?.askerRunId).toBe(b.runId);
    expect(forA?.targetRunId).toBeTruthy();
    expect(forB?.targetRunId).toBeTruthy();
    // B's question never joins the run answering A: the agent works on both at once.
    expect(forB?.targetRunId).not.toBe(forA?.targetRunId);
    const runs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, infra.id));
    expect(runs).toHaveLength(2);
    expect(runs.every((r) => r.pendingMessageIds.length === 0)).toBe(true);
    expect(await runPrincipal(f.db, f.org.id, forA?.targetRunId ?? "")).toBe(`routine:${routineId}:"conv-a"`);
    expect(await runPrincipal(f.db, f.org.id, forB?.targetRunId ?? "")).toBe(`routine:${routineId}:"conv-b"`);

    // What each consulted run calls on a listed server is scoped to its own conversation.
    const claimsOf = await listedTools();
    const target = (id: string | null | undefined) => runs.find((r) => r.id === id);
    const ofA = target(forA?.targetRunId);
    const ofB = target(forB?.targetRunId);
    if (!ofA || !ofB) throw new Error("no target runs");
    expect(await claimsOf(contextOf(ofA))).toMatchObject({ fed: "webhook", group: "conv-a" });
    expect(await claimsOf(contextOf(ofB))).toMatchObject({ fed: "webhook", group: "conv-b" });

    // Each answer goes to its own asker alone.
    await endsWith(ofA.id, "Conversation A ordered a blue mug.");
    const [afterA, stillB] = await consultations();
    expect(afterA).toMatchObject({ status: "answered", answer: expect.stringContaining("blue mug") });
    expect(stillB).toMatchObject({ status: "open", targetRunId: ofB.id });
    await endsWith(ofB.id, "Conversation B ordered a red lamp.");
    const [, afterB] = await consultations();
    expect(afterB).toMatchObject({ status: "answered", answer: expect.stringContaining("red lamp") });
    expect(String(afterB?.answer).includes("blue mug")).toBe(false);
  });

  test("a question that reached a run of another principal anyway is answered by a run of its own, not by that run's reply", async () => {
    f = await setup({ askAgent: true });
    await addInfra();
    const routineId = await groupedRoutine();
    const a = await webhookRun(routineId, "conv-a");
    const b = await webhookRun(routineId, "conv-b");
    await askInfra(a, "What did the customer in conversation A order?");
    await askInfra(b, "What did the customer in conversation B order?");
    const [forA, forB] = await consultations();
    // As if B's question had joined the run answering A (a run from before the rule): no run of its own.
    await f.db
      .update(schema.agentConsultations)
      .set({ targetRunId: forA?.targetRunId ?? null })
      .where(eq(schema.agentConsultations.id, forB?.id ?? ""));
    await f.db.delete(schema.agentRuns).where(eq(schema.agentRuns.id, forB?.targetRunId ?? ""));

    await endsWith(forA?.targetRunId ?? "", "Conversation A ordered a blue mug.");
    const [afterA, afterB] = await consultations();
    expect(afterA).toMatchObject({ status: "answered" });
    expect(afterB?.status).toBe("open");
    expect(afterB?.targetRunId).toBeTruthy();
    expect(afterB?.targetRunId).not.toBe(forA?.targetRunId);
    expect(await runPrincipal(f.db, f.org.id, afterB?.targetRunId ?? "")).toBe(`routine:${routineId}:"conv-b"`);
  });

  test("a person and a webhook conversation asking the same agent get separate runs", async () => {
    f = await setup({ askAgent: true });
    await addInfra();
    const routineId = await groupedRoutine();
    const hook = await webhookRun(routineId, "conv-a");
    const ana = await personRun(f.owner.id, "@dev como está o staging?");
    await askInfra(ana, "How is staging?");
    await askInfra(hook, "What did the customer order?");
    const [forAna, forHook] = await consultations();
    expect(forHook?.targetRunId).not.toBe(forAna?.targetRunId);
    expect(await runPrincipal(f.db, f.org.id, forAna?.targetRunId ?? "")).toBe(`person:${f.owner.id}`);
  });

  test("another person's message never steers a run in progress: it starts one of its own; the same person's joins", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const deps = { db: f.db, pubsub: f.pubsub };
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    const asked = await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, { body: "@dev roda o deploy" });
    const [first] = await f.db.select().from(schema.agentRuns);
    await f.db
      .update(schema.agentRuns)
      .set({ status: "running" })
      .where(eq(schema.agentRuns.id, first?.id ?? ""));
    const hers = await postPersonMessage(deps, bia.id, f.org.id, f.general.id, {
      body: "@dev me manda a planilha",
      threadId: asked.id,
    });
    const mine = await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, {
      body: "@dev usa a branch dev",
      threadId: asked.id,
    });
    const runs = await f.db.select().from(schema.agentRuns).orderBy(asc(schema.agentRuns.createdAt));
    expect(runs).toHaveLength(2);
    expect(runs[0]?.pendingMessageIds).toEqual([mine.id]);
    expect(runs[1]?.triggerMessageId).toBe(hers.id);
    const orgId = f.org.id;
    expect(await mayJoin(f.db, { ...hers, orgId }, first?.id ?? "")).toBe(false);
    expect(await mayJoin(f.db, { ...mine, orgId }, first?.id ?? "")).toBe(true);
  });

  test("a run of a person's request serves them; one a person wrote into while nobody was behind it serves no one", async () => {
    f = await setup();
    const mine = await personRun(f.owner.id, "@dev oi");
    expect(await runPrincipal(f.db, f.org.id, mine.runId ?? "")).toBe(`person:${f.owner.id}`);
    const own = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "vou conferir os erros",
    });
    expect(await messagePrincipal(f.db, f.org.id, own.id)).toBe(`agent:${f.general.id}:${own.id}`);
    const [steered] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: own.id,
        triggerMessageId: own.id,
        trigger: "mention",
        hop: 1,
        status: "running",
        transcript: { steeredBy: f.owner.id },
      })
      .returning();
    expect(await runPrincipal(f.db, f.org.id, steered?.id ?? "")).toBeNull();
  });

  test("a routine whose brief can't be read joins nothing and nothing joins it", async () => {
    f = await setup({ askAgent: true });
    const infra = await addInfra();
    const routineId = await groupedRoutine();
    const broken = await webhookRun(routineId, "conv-a", "gone");
    const question = (body: string) =>
      insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "agent", agentId: f.agent.id, runId: broken.runId ?? "", hop: 1 },
        body,
      });
    const q1 = await question("first");
    const q2 = await question("second");
    expect(await messagePrincipal(f.db, f.org.id, q1.id)).toBeNull();
    const first = await f.db.transaction((tx) => startOrJoinRun(tx, q1, infra.id, "dm"));
    const second = await f.db.transaction((tx) => startOrJoinRun(tx, q2, infra.id, "dm"));
    expect(first && "created" in first).toBe(true);
    expect(second && "created" in second).toBe(true);
  });

  test("two missions' runs ask the same agent at once: two runs, each answer its own", async () => {
    f = await setup({ askAgent: true });
    await addInfra();
    const one = await missionTurn("Mission one");
    const two = await missionTurn("Mission two");
    await askInfra(one.ctx, "What is the private plan's budget?");
    await askInfra(two.ctx, "What is the public plan's date?");
    const [forOne, forTwo] = await consultations();
    expect(forTwo?.targetRunId).not.toBe(forOne?.targetRunId);
    expect(await runPrincipal(f.db, f.org.id, forOne?.targetRunId ?? "")).toBe(`mission:${one.missionId}`);
    expect(await runPrincipal(f.db, f.org.id, forTwo?.targetRunId ?? "")).toBe(`mission:${two.missionId}`);
    await endsWith(forOne?.targetRunId ?? "", "The private plan's budget is 40k.");
    const [answered, open] = await consultations();
    expect(answered).toMatchObject({ status: "answered", answer: expect.stringContaining("40k") });
    expect(open?.status).toBe("open");
  });

  test("two GitHub events from different outside authors ask the same agent at once: two runs", async () => {
    f = await setup({ askAgent: true });
    const infra = await addInfra();
    const first = await outsideEventRun("Issue opened by someone outside: the login page is broken");
    const second = await outsideEventRun("Issue opened by another person outside: the export is slow");
    await askInfra(first, "Is the login page down?");
    await askInfra(second, "Is the export slow?");
    const [forFirst, forSecond] = await consultations();
    expect(forSecond?.targetRunId).not.toBe(forFirst?.targetRunId);
    const runs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, infra.id));
    expect(runs).toHaveLength(2);
    expect(await runPrincipal(f.db, f.org.id, forFirst?.targetRunId ?? "")).toBe(
      `agent:${f.general.id}:${first.triggerMessageId}`,
    );
  });

  test("one person's runs from a private channel and a public one ask the same agent: two runs; one channel keeps one", async () => {
    f = await setup({ askAgent: true });
    const infra = await addInfra();
    const board = await createChannel(f.db, f.owner.id, f.org.id, { name: "board", visibility: "private" });
    await addChannelMember(f.db, f.owner.id, f.org.id, board.id, { agentId: f.agent.id });
    const here = await personRun(f.owner.id, "@dev what is the salary range for the new role?", board.id);
    const there = await personRun(f.owner.id, "@dev post the release notes");
    const again = await personRun(f.owner.id, "@dev and who shipped it?");
    await askInfra(here, "What is the salary range?");
    await askInfra(there, "What changed in the release?");
    await askInfra(again, "Who shipped the release?");
    const [forHere, forThere, forAgain] = await consultations();
    expect(forThere?.targetRunId).not.toBe(forHere?.targetRunId);
    expect(forAgain?.targetRunId).toBe(forThere?.targetRunId);
    const runs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, infra.id));
    expect(runs).toHaveLength(2);
    // Outside the agents' DM a person stays one principal.
    expect(await runPrincipal(f.db, f.org.id, forHere?.targetRunId ?? "")).toBe(`person:${f.owner.id}`);
    expect(await runPrincipal(f.db, f.org.id, forHere?.targetRunId ?? "", { origin: true })).toBe(
      `person:${f.owner.id}@${board.id}`,
    );
    // The salary answer goes to the private channel's run alone.
    await endsWith(forHere?.targetRunId ?? "", "The range is 90k to 110k.");
    const [answered, open] = await consultations();
    expect(answered).toMatchObject({ status: "answered", answer: expect.stringContaining("90k") });
    expect(open?.status).toBe("open");
  });

  test("in the agents' DM a confidential thread's question and its channel's are two origins", async () => {
    f = await setup();
    const sealed = await personRun(f.owner.id, "@dev check the contract terms");
    const open = await personRun(f.owner.id, "@dev check the release");
    await markThreadConfidential(f.db, { orgId: f.org.id, channelId: f.general.id, rootId: sealed.threadRootId });
    const of = (ctx: ToolContext) => runPrincipal(f.db, f.org.id, ctx.runId ?? "", { origin: true });
    expect(await of(sealed)).toBe(`person:${f.owner.id}@${f.general.id}:${sealed.threadRootId}`);
    expect(await of(open)).toBe(`person:${f.owner.id}@${f.general.id}`);
  });

  test("a look-alike item from another webhook conversation never links into the run on the first one", async () => {
    f = await setup();
    const infra = await addInfra();
    const routineId = await groupedRoutine();
    const a = await webhookRun(routineId, "conv-a");
    const b = await webhookRun(routineId, "conv-b");
    const note = (ctx: ToolContext, body: string) =>
      insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "agent", agentId: f.agent.id, runId: ctx.runId ?? "", hop: 1 },
        body,
      });
    const deps = { db: f.db, pubsub: f.pubsub };
    const fromA = await note(a, "Payment failed for order 123");
    expect((await brakeWakes(deps, fromA, [infra.id])).wake).toEqual([infra.id]);
    const [onA] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: infra.id,
        channelId: f.general.id,
        threadRootId: fromA.id,
        triggerMessageId: fromA.id,
        trigger: "mention",
        hop: 2,
        status: "running",
      })
      .returning();
    const fromB = await note(b, "Payment failed for order 456");
    const outB = await brakeWakes(deps, fromB, [infra.id]);
    expect(outB.wake).toEqual([infra.id]);
    expect(outB.held.get(infra.id)).toBeUndefined();
    const againA = await note(a, "Payment failed for order 789");
    expect((await brakeWakes(deps, againA, [infra.id])).held.get(infra.id)).toBe("linked");
    const [after] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, onA?.id ?? ""));
    expect(after?.pendingMessageIds).toHaveLength(1);
  });

  test("the mission's owner writes in its thread while its turn runs: the turn takes it, no second run", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    const turn = await missionTurn("Mission one");
    const deps = { db: f.db, pubsub: f.pubsub };
    const fix = await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, {
      body: "@dev stop, use the dev branch instead",
      threadId: turn.ctx.threadRootId,
    });
    const runs = await f.db.select().from(schema.agentRuns).orderBy(asc(schema.agentRuns.createdAt));
    expect(runs).toHaveLength(1);
    expect(runs[0]?.pendingMessageIds).toEqual([fix.id]);
    // The mission's next notice still joins the turn its owner wrote into.
    const next = await missionNotice(turn.missionId, turn.ctx.threadRootId, "Item 2 finished");
    const queued = await f.db.transaction((tx) => enqueueRunJob(tx, { ...next, orgId: f.org.id }, f.agent.id));
    expect(queued.steered).toBe(turn.ctx.runId ?? "");
    // Someone with no say in the mission never steers it.
    const hers = await postPersonMessage(deps, bia.id, f.org.id, f.general.id, {
      body: "@dev what is this about?",
      threadId: turn.ctx.threadRootId,
    });
    const [still] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, turn.ctx.runId ?? ""));
    expect(still?.pendingMessageIds).not.toContain(hers.id);
  });

  test("Parar e mandar on a run that serves someone else stops it when the person may, and refuses when not", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    const deps = { db: f.db, pubsub: f.pubsub };
    const theirs = await personRun(f.owner.id, "@dev roda o deploy");
    await expect(
      postPersonMessage(deps, bia.id, f.org.id, f.general.id, {
        body: "@dev para e me manda a planilha",
        threadId: theirs.threadRootId,
        steer: "now",
      }),
    ).rejects.toMatchObject({ code: "run.cancel_forbidden" });
    expect(await f.db.select().from(schema.messages).where(eq(schema.messages.authorUserId, bia.id))).toEqual([]);

    // The agent's owner may stop its own work: the send stops it and starts the owner's turn.
    const own = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "checking the error logs",
    });
    const [work] = await f.db
      .insert(schema.agentRuns)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        threadRootId: own.id,
        triggerMessageId: own.id,
        trigger: "mention",
        hop: 1,
        status: "running",
      })
      .returning();
    const sent = await postPersonMessage(deps, f.owner.id, f.org.id, f.general.id, {
      body: "@dev stop, look at the queue instead",
      threadId: own.id,
      steer: "now",
    });
    const [stopped] = await f.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.id, work?.id ?? ""));
    expect(stopped?.status).toBe("canceled");
    const started = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, sent.id));
    expect(started).toHaveLength(1);
  });
});

/** A notice of a mission to its main session (`tellMainSession`): the agent's, with no run. */
const missionNotice = (missionId: string, threadId: string, text: string) =>
  insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    threadId,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
    body: text,
    meta: { missionInbox: { missionId, from: "the mission", text, requestedBy: null, kind: "system" } },
  });

/** An open mission of @dev in its own thread of #general, owned by the fixture's owner, and its main session's turn. */
async function missionTurn(title: string) {
  const root = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: `@dev ${title}`,
  });
  const [mission] = await f.db
    .insert(schema.missions)
    .values({
      orgId: f.org.id,
      threadRootId: root.id,
      channelId: f.general.id,
      agentId: f.agent.id,
      ownerId: f.owner.id,
      title,
      goal: title,
      status: "active",
      mainSessionId: crypto.randomUUID(),
    })
    .returning();
  if (!mission) throw new Error("no mission");
  const notice = await missionNotice(mission.id, root.id, "Item 1 finished");
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: root.id,
      triggerMessageId: notice.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return { missionId: mission.id, ctx: contextOf(run) };
}

/** A run of @dev on a GitHub event whose author is no member (a `github_event` notice naming nobody). */
async function outsideEventRun(body: string) {
  const event = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
    body,
    meta: { notice: { kind: "github_event", refs: {} } },
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: event.id,
      triggerMessageId: event.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return contextOf(run);
}
