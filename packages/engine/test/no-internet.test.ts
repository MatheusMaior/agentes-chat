import { afterEach, expect, test } from "bun:test";
import { channelTopic, EGRESS_ONLY_PROTOCOL } from "@agenteschat/adapters";
import { eq, schema, sql } from "@agenteschat/db";
import {
  agentsReach,
  type Brain,
  type BrainEvent,
  createJobHandlers,
  deleteMachine,
  drainOutbox,
  localNetworkFailure,
  type MachineStatus,
  postPersonMessage,
  RIGHT_HAND,
  renderPush,
  setMachineEgressWaiting,
  updateComputerDevice,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { pairMachine, RUNNER } from "./machine-fixtures";
import { until } from "./stream-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const DNS = "API Error: Can't reach the API server (EAI_AGAIN)";

/** A brain whose CLI fails each turn with `failing.message` while it is set, else answers "done". */
function cli(failing: { message: string | null }): Brain {
  return {
    kind: "claude_code",
    async *run(): AsyncIterable<BrainEvent> {
      if (failing.message)
        yield { type: "error", code: "claude_failed", message: failing.message, retryable: true, cause: "network" };
      else yield { type: "done", text: "done" };
    },
  };
}

const status =
  (kinds: Record<string, MachineStatus["kind"]>) =>
  async (id: string): Promise<MachineStatus> => ({
    id,
    orgId: f.org.id,
    name: "Box",
    kind: kinds[id] ?? "connected",
    online: true,
    execAllowed: true,
    os: "linux",
    protocol: EGRESS_ONLY_PROTOCOL,
    executors: { claude: { version: "2.1.300", loggedIn: true }, detectedAt: new Date().toISOString() },
  });

const pair = async (name: string) =>
  (
    await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, {
      name,
      ...RUNNER,
      protocol: EGRESS_ONLY_PROTOCOL,
    })
  ).machineId;

/** The workspace's own computer, standing in with its owner's sign-in (its agents think with the owner's plan). */
const workspaceComputer = async () => {
  const id = await pair("Workspace");
  await f.db.update(schema.machines).set({ kind: "managed", egressShare: false }).where(eq(schema.machines.id, id));
  return id;
};

const agentLines = () =>
  f.db
    .select()
    .from(schema.messages)
    .where(eq(schema.messages.authorAgentId, f.agent.id))
    .orderBy(schema.messages.createdAt);
const errorReasons = async () =>
  (await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.kind, "error"))).map(
    (s) => (s.data as { reason?: string; code?: string }).code ?? (s.data as { reason?: string }).reason,
  );
/** Every job queued for later runs now, as their time had come. */
const timePasses = () => f.db.update(schema.outbox).set({ nextAttemptAt: sql`now() - interval '1 second'` });

test("the push says why, in the device's language, and never names a provider", () => {
  const push = (reason: string, locale: "en" | "pt-BR" = "en") =>
    renderPush(locale, { kind: "agents_no_internet", waiting: false, title: "Ana's laptop", reason });
  expect(push("lent_offline")).toEqual({
    title: "Agents have no internet",
    body: "They use only Ana's laptop's internet, and it's offline.",
  });
  expect(push("own", "pt-BR").body).toBe("Ana's laptop está sem internet. Confira a conexão dele.");
  for (const reason of ["lent_offline", "lent_stalled", "own"])
    expect(push(reason).body).not.toMatch(/Claude|Anthropic|;/);
});

test("a local network failure is the computer's own, anything else a network failure may be the provider's", () => {
  expect(localNetworkFailure({ message: DNS, provider: { cause: "network" } })).toBe(true);
  expect(
    localNetworkFailure({ message: "getaddrinfo ENOTFOUND api.example.com", provider: { cause: "network" } }),
  ).toBe(true);
  for (const message of ["read ECONNRESET", "connect ETIMEDOUT 10.0.0.1:443", "socket hang up", "fetch failed"])
    expect(localNetworkFailure({ message, provider: { cause: "network" } })).toBe(false);
  expect(localNetworkFailure({ message: DNS, provider: {} })).toBe(false);
});

test("a person's computer with no internet: the run waits for it, one line per outage, and it ends as a card", async () => {
  f = await setup();
  const laptop = await pair("Ana's laptop");
  await f.db
    .update(schema.agents)
    .set({ machineId: laptop, brain: "claude_code" })
    .where(eq(schema.agents.id, f.agent.id));
  // The owner has a phone, so a notice that pushes queues `push.send`.
  await f.db
    .insert(schema.pushDevices)
    .values({ userId: f.owner.id, token: "ExponentPushToken[fake-owner]", platform: "ios", locale: "en" });
  const failing = { message: DNS as string | null };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => cli(failing) },
    machines: { status: status({}) },
  });

  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  await drainOutbox(f.db, handlers);
  // Another turn failing on what may be the provider's edge is the provider's, though runs wait on this computer.
  expect(
    await agentsReach({ db: f.db }, f.org.id, laptop, { message: "read ECONNRESET", provider: { cause: "network" } }),
  ).toEqual({ ok: true });
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run).toMatchObject({ status: "waiting_input", waitingMachineId: laptop });
  const wait = (
    run?.transcript as { waitingForBrain?: { code: string; noInternet?: { cause: string; key: string } } } | undefined
  )?.waitingForBrain;
  expect(wait).toMatchObject({ code: "no_internet", noInternet: { cause: "own" } });
  expect(await errorReasons()).not.toContain("provider_outage");

  // Said once, in words of the computer's, never the raw error nor the provider's.
  let lines = await agentLines();
  expect(lines).toHaveLength(1);
  expect(lines[0]?.meta).toMatchObject({
    bodyCode: "no_internet",
    bodyParams: { computer: "Ana's laptop" },
    noInternet: { cause: "own", computerId: laptop, key: wait?.noInternet?.key },
  });
  expect(lines[0]?.body).not.toContain("EAI_AGAIN");

  // The ladder retries and a second message, still cut off: the same outage, no second line.
  await timePasses();
  await drainOutbox(f.db, handlers);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev e aí" });
  await drainOutbox(f.db, handlers);
  lines = await agentLines();
  expect(lines.filter((l) => l.meta.bodyCode === "no_internet")).toHaveLength(1);
  expect(await agentsReach({ db: f.db }, f.org.id, laptop)).toMatchObject({ ok: false, cause: "own" });
  // Five minutes on, its owner hears it in the inbox, once.
  const notices = () =>
    f.db.select().from(schema.notifications).where(eq(schema.notifications.kind, "agents_no_internet"));
  expect(await notices()).toEqual([
    expect.objectContaining({
      userId: f.owner.id,
      doneAt: null,
      source: expect.objectContaining({ machineId: laptop, label: "Ana's laptop" }),
      latest: expect.objectContaining({ reason: "own", title: "Ana's laptop" }),
    }),
  ]);

  // Back: the next try goes through, the line keeps its words and ends, the reply comes below it.
  failing.message = null;
  await timePasses();
  await drainOutbox(f.db, handlers);
  lines = await agentLines();
  const line = lines.find((l) => l.meta.bodyCode === "no_internet");
  expect((line?.meta.noInternet as { backAt?: string } | undefined)?.backAt).toBeString();
  expect(line?.body).toContain("has no internet");
  expect(lines.at(-1)?.body).toBe("done");
  expect(await agentsReach({ db: f.db }, f.org.id, laptop)).toEqual({ ok: true });
  expect((await notices()).map((n) => n.doneAt)).toEqual([expect.any(Date)]);

  // A second outage the same day is a new item (the first one is done), but no second push that day.
  const pushes = () => f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"));
  const pushedBefore = (await pushes()).length;
  expect(pushedBefore).toBeGreaterThan(0);
  // Its sign-in answered that turn (`touchMachineAccount`): the next cut starts after it.
  await f.db.insert(schema.machineAccounts).values({
    id: crypto.randomUUID(),
    orgId: f.org.id,
    machineId: laptop,
    kind: "claude_code",
    label: "Work",
    status: "active",
    createdBy: f.owner.id,
    lastSuccessAt: new Date(),
  });
  failing.message = DNS;
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev de novo" });
  await drainOutbox(f.db, handlers);
  await timePasses();
  await drainOutbox(f.db, handlers);
  const again = await notices();
  expect(again).toHaveLength(2);
  expect(again.filter((n) => n.doneAt === null)).toHaveLength(1);
  expect((await agentLines()).filter((l) => l.meta.bodyCode === "no_internet")).toHaveLength(2);
  expect(await pushes()).toHaveLength(pushedBefore);
});

test("its line ending as a card tells the apps it changed in place: no answer of the run and no end of it", async () => {
  f = await setup();
  const laptop = await pair("Ana's laptop");
  await f.db
    .update(schema.agents)
    .set({ machineId: laptop, brain: "claude_code" })
    .where(eq(schema.agents.id, f.agent.id));
  const failing = { message: DNS as string | null };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => cli(failing) },
    machines: { status: status({}) },
  });
  const heard: { code: unknown; changed?: true }[] = [];
  f.pubsub.subscribe(channelTopic(f.general.id), (e) => {
    const ev = e as { type: string; message?: { author: { type: string }; meta: { bodyCode?: unknown } } };
    if (ev.type === "message.created" && ev.message?.author.type === "agent")
      heard.push({
        code: ev.message.meta.bodyCode ?? null,
        ...((e as { changed?: true }).changed ? { changed: true } : {}),
      });
  });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  await drainOutbox(f.db, handlers);
  failing.message = null;
  await timePasses();
  await drainOutbox(f.db, handlers);
  // The line as it was posted, the same line once the internet is back (the run works on), then the reply.
  expect(heard).toEqual([{ code: "no_internet" }, { code: "no_internet", changed: true }, { code: null }]);
});

test("a connection the provider may have dropped waits as the provider's, in neutral words", async () => {
  f = await setup();
  const laptop = await pair("Ana's laptop");
  await f.db
    .update(schema.agents)
    .set({ machineId: laptop, brain: "claude_code" })
    .where(eq(schema.agents.id, f.agent.id));
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => cli({ message: "API Error: read ECONNRESET" }) },
    machines: { status: status({}) },
  });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  for (let i = 0; i < 5; i++) {
    await drainOutbox(f.db, handlers);
    await f.db
      .update(schema.outbox)
      .set({ nextAttemptAt: sql`now() - interval '1 second'` })
      .where(eq(schema.outbox.status, "pending"));
  }
  const lines = await agentLines();
  expect(lines.map((l) => l.meta.bodyCode)).not.toContain("no_internet");
  expect(lines.map((l) => l.meta.bodyCode)).not.toContain("provider_wait_said");
  expect(lines.map((l) => l.meta.bodyCode)).toContain("provider_unavailable");
});

test("the workspace's computer reconnecting on our side: the run waits as ours, and its clearing resumes it", async () => {
  f = await setup();
  const id = await workspaceComputer();
  await f.db.update(schema.agents).set({ machineId: id, brain: "claude_code" }).where(eq(schema.agents.id, f.agent.id));
  await setMachineEgressWaiting({ db: f.db }, f.org.id, id, true);
  const failing = { message: null as string | null };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => cli(failing) },
    machines: { status: status({ [id]: "managed" }) },
  });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect((await agentLines())[0]?.meta).toMatchObject({ bodyCode: "no_internet", noInternet: { cause: "ours" } });
  // Ours: nobody in the workspace has anything to do, so no inbox item is even queued.
  expect(await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "agents.no_internet_notice"))).toEqual(
    [],
  );

  await setMachineEgressWaiting({ db: f.db }, f.org.id, id, false);
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
  expect((await agentLines()).at(-1)?.body).toBe("done");
});

test("the right hand waits for the internet too: never the no-AI line, the message is kept", async () => {
  f = await setup();
  const laptop = await pair("Ana's laptop");
  await f.db
    .update(schema.agents)
    .set({ machineId: laptop, brain: "claude_code", builtin: RIGHT_HAND })
    .where(eq(schema.agents.id, f.agent.id));
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => cli({ message: DNS }) },
    machines: { status: status({}) },
  });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  await drainOutbox(f.db, handlers);
  const runs = await f.db.select().from(schema.agentRuns);
  expect(runs.map((r) => r.error)).not.toContain("no_ai");
  // Its workspace key may stand in (through our server, which has internet); else it waits.
  const run = runs[0];
  if (run?.status !== "done") {
    expect(run?.status).toBe("waiting_input");
    expect((await agentLines()).map((l) => l.meta.bodyCode)).toContain("no_internet");
  }
});

test('turning "use only" off goes on at once with the runs waiting on that computer\'s internet', async () => {
  f = await setup();
  const laptop = await pair("Ana's laptop");
  const id = await workspaceComputer();
  await f.db
    .update(schema.machines)
    .set({ egressShare: true, egressOnly: true, online: false })
    .where(eq(schema.machines.id, laptop));
  await f.db.update(schema.agents).set({ machineId: id, brain: "claude_code" }).where(eq(schema.agents.id, f.agent.id));
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => cli({ message: null }) },
    machines: {
      status: async (mid: string) => ({ ...(await status({ [id]: "managed" })(mid)), online: mid !== laptop }),
    },
  });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentRuns))[0]).toMatchObject({
    status: "waiting_input",
    waitingMachineId: laptop,
  });
  expect((await agentLines())[0]?.meta).toMatchObject({
    bodyCode: "no_internet",
    noInternet: { cause: "lent_offline" },
  });

  await updateComputerDevice({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, laptop, { internetOnly: false });
  await drainOutbox(f.db, handlers);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
  const line = (await agentLines()).find((l) => l.meta.bodyCode === "no_internet");
  expect((line?.meta.noInternet as { backAt?: string } | undefined)?.backAt).toBeString();
});

test("removing the computer lent only goes on at once with the runs waiting on its internet", async () => {
  f = await setup({ machines: true });
  const laptop = await pair("Ana's laptop");
  const id = await workspaceComputer();
  await f.db
    .update(schema.machines)
    .set({ egressShare: true, egressOnly: true, online: false })
    .where(eq(schema.machines.id, laptop));
  await f.db.update(schema.agents).set({ machineId: id, brain: "claude_code" }).where(eq(schema.agents.id, f.agent.id));
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => cli({ message: null }) },
    machines: {
      status: async (mid: string) => ({ ...(await status({ [id]: "managed" })(mid)), online: mid !== laptop }),
    },
  });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  await drainOutbox(f.db, handlers);
  const run = async () => (await f.db.select().from(schema.agentRuns))[0];
  expect(await run()).toMatchObject({ status: "waiting_input", waitingMachineId: laptop });

  await deleteMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, laptop);
  await until(async () => {
    await drainOutbox(f.db, handlers);
    return (await run())?.status === "done";
  }, "the run goes on");
});

test("a lender that goes from offline to online but sharing nothing is one outage: one line", async () => {
  f = await setup();
  const laptop = await pair("Ana's laptop");
  const id = await workspaceComputer();
  await f.db
    .update(schema.machines)
    .set({ egressShare: true, egressOnly: true, online: false, lastSeenAt: new Date(Date.now() - 60_000) })
    .where(eq(schema.machines.id, laptop));
  await f.db.update(schema.agents).set({ machineId: id, brain: "claude_code" }).where(eq(schema.agents.id, f.agent.id));
  const up = { laptop: false };
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => cli({ message: null }) },
    machines: {
      status: async (mid: string) => ({
        ...(await status({ [id]: "managed" })(mid)),
        online: mid !== laptop || up.laptop,
      }),
    },
  });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  await drainOutbox(f.db, handlers);
  expect((await agentLines())[0]?.meta).toMatchObject({ noInternet: { cause: "lent_offline" } });

  // Back online, its lent connections failing: the ladder's next try reads it stalled, the same outage.
  up.laptop = true;
  await f.db
    .update(schema.machines)
    .set({ online: true, lastSeenAt: new Date(), egressStalledAt: new Date() })
    .where(eq(schema.machines.id, laptop));
  await timePasses();
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  expect(run?.status).toBe("waiting_input");
  expect((run?.transcript as { waitingForBrain?: { code?: string } } | undefined)?.waitingForBrain?.code).toBe(
    "lent_stalled",
  );
  expect((await agentLines()).filter((l) => l.meta.bodyCode === "no_internet")).toHaveLength(1);
});
