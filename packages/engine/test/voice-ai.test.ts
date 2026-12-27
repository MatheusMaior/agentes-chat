import { afterEach, expect, setSystemTime, test } from "bun:test";
import {
  brainTopic,
  createFakeVoiceService,
  type FakeVoiceService,
  MACHINE_PROTOCOL_VERSION,
  type MachineRequest,
  VOICE_BRAIN_PROTOCOL,
  VOICE_YIELDS_PROTOCOL,
  type VoiceServiceConfig,
  type WireBrainEvent,
} from "@agenteschat/adapters";
import { and, eq, isNull, schema, sql } from "@agenteschat/db";
import { usdToNanoUsd } from "@agenteschat/providers";
import {
  applyVoiceEvents,
  assertMayStart,
  brainSessionId,
  CALL_AI_JOB,
  type CallAgentAi,
  type CallsEngine,
  callRecapOf,
  clearPlanLimits,
  createChannel,
  createJobHandlers,
  drainOutbox,
  endCall,
  endpointPricesFromUsd,
  failCallRecap,
  forgetVoiceConfig,
  insertMessage,
  inviteAgent,
  isLockedTurn,
  leaveCall,
  lookAtCallAis,
  type MachineCallOptions,
  MachineDroppedError,
  type MachineHub,
  MachineOfflineError,
  MachineRequestError,
  type MachineStatus,
  openDm,
  pauseAgents,
  processOutbox,
  RIGHT_HAND,
  setPersonLimits,
  setPlanKeyFallback,
  setSurface,
  shareCallAgents,
  startOrJoinCall,
  type VoiceAiDeps,
  voiceHandoff,
  voiceReply,
  voiceWarm,
  voiceWho,
  WHO_LIST_SYSTEM,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/** ADR 0298: an agent in a call speaks on its own AI, on a hub that answers as a computer does. */

let f: Fixture | undefined;
afterEach(async () => {
  setSystemTime();
  clearPlanLimits();
  forgetVoiceConfig();
  await f?.close();
  f = undefined;
});

const OWNS = "0193eeee-0000-4000-8000-00000000a001";
const SECOND = "0193eeee-0000-4000-8000-00000000a002";
const BIAS = "0193eeee-0000-4000-8000-00000000b001";
const RESETS = new Date(Date.now() + 3600_000).toISOString();

type Turn = Extract<MachineRequest, { op: "brain.turn" }>;
type Warm = Extract<MachineRequest, { op: "brain.warm" }>;
interface Io {
  say: (text: string) => Promise<void>;
  event: (event: WireBrainEvent) => Promise<void>;
  signal: AbortSignal;
}
type Script = (turn: Turn, io: Io, n: number) => Promise<WireBrainEvent>;

const done = (text = "On it."): WireBrainEvent => ({ type: "done", text });
const failed = (code: string, message = code): WireBrainEvent => ({ type: "error", code, message, retryable: false });
const canceled = (signal: AbortSignal) =>
  new Promise<never>((_, reject) => {
    const stop = () => reject(new MachineRequestError("canceled", "canceled"));
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
  });
const answers: Script = async (_, io) => {
  await io.say("On ");
  await io.say("it.");
  await io.event({ type: "usage", input: 100, output: 7, source: "plan", model: "claude-sonnet-5-5" });
  return done();
};

/** The agent on Claude Code with its owner's account, on a computer this test's hub plays, in a live call with him. */
async function world(
  options: Parameters<typeof setup>[0] & { config?: Partial<VoiceServiceConfig>; lodi?: boolean } = {},
) {
  const { config, lodi, ...rest } = options;
  const fx = await setup({ ...(lodi ? { rightHand: true } : {}), ...rest });
  f = fx;
  const { machineId } = await pairMachine({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, {
    name: "MacBook",
    protocol: MACHINE_PROTOCOL_VERSION,
  });
  const bia = await addMember(fx.db, fx.org.id, "member", "Bia");
  const account = (id: string, createdBy: string, more: Partial<typeof schema.machineAccounts.$inferInsert> = {}) =>
    fx.db.insert(schema.machineAccounts).values({
      id,
      orgId: fx.org.id,
      machineId,
      kind: "claude_code",
      label: `Plan ${id.slice(-4)}`,
      status: "active",
      createdBy,
      shared: true,
      ...more,
    });
  await account(OWNS, fx.owner.id);
  const agentSet = (values: Partial<typeof schema.agents.$inferInsert>, id = fx.agent.id) =>
    fx.db.update(schema.agents).set(values).where(eq(schema.agents.id, id));
  await agentSet({ machineId, brain: "claude_code", brainModel: "sonnet", brainAccountId: OWNS });
  const agentId = lodi
    ? ((
        await fx.db
          .select({ id: schema.agents.id })
          .from(schema.agents)
          .where(and(eq(schema.agents.orgId, fx.org.id), eq(schema.agents.builtin, RIGHT_HAND)))
      )[0]?.id as string)
    : fx.agent.id;

  const status: MachineStatus = {
    id: machineId,
    orgId: fx.org.id,
    name: "MacBook",
    online: true,
    execAllowed: true,
    os: "darwin",
    protocol: MACHINE_PROTOCOL_VERSION,
    executors: { claude: { version: "2.1.318", loggedIn: true }, detectedAt: new Date().toISOString() },
  };
  const turns: Turn[] = [];
  const warms: Warm[] = [];
  const woken: string[] = [];
  const ended: string[] = [];
  let script: Script = answers;
  const hub = {
    status: async () => ({ ...status }),
    wake: async (_: string, why: string) => void woken.push(why),
    call: async (
      id: string,
      request: MachineRequest,
      opts: Pick<MachineCallOptions, "signal" | "whilePaused"> = {},
    ) => {
      await assertMayStart(fx.db, fx.org.id, request, opts);
      if (request.op === "brain.warm") {
        warms.push(request);
        return { open: request.voice?.end !== true, started: true };
      }
      if (request.op !== "brain.turn") throw new Error(`no ${request.op} here`);
      const n = turns.push(request) - 1;
      const signal = opts.signal ?? new AbortController().signal;
      const event = (e: WireBrainEvent) =>
        fx.pubsub.publish(brainTopic(request.runId), { type: "brain.event", machineId: id, event: e });
      try {
        const final = await Promise.race([
          script(request, { say: (text) => event({ type: "text_delta", text }), event, signal }, n),
          canceled(signal),
        ]);
        await fx.pubsub.publish(brainTopic(request.runId), { type: "brain.done", machineId: id });
        return { final };
      } finally {
        ended.push(request.runId);
      }
    },
  } as unknown as MachineHub;

  forgetVoiceConfig();
  const voice: FakeVoiceService = createFakeVoiceService({ ownAiOrgs: "all", ...config });
  const calls: CallsEngine & Pick<VoiceAiDeps, "voiceDeadlines"> = {
    db: fx.db,
    pubsub: fx.pubsub,
    voice,
    hub,
    gateway: fx.gateway,
    replyModel: async () => fx.agent.model,
    recapModel: async () => fx.agent.model,
    voiceDeadlines: { open: 150, first: 300, each: 600, gap: 100, back: 60, write: 1_000 },
  };
  const room = await createChannel(
    fx.db,
    fx.owner.id,
    fx.org.id,
    { name: "standup", visibility: "public" },
    { pubsub: fx.pubsub },
  );
  await fx.db.insert(schema.channelMembers).values([
    { orgId: fx.org.id, channelId: room.id, userId: bia.id },
    { orgId: fx.org.id, channelId: room.id, agentId },
  ]);
  const { call } = await startOrJoinCall(calls, fx.owner.id, fx.org.id, room.id);
  const arrive = (userId: string) =>
    applyVoiceEvents(calls, [
      {
        id: crypto.randomUUID(),
        type: "participant",
        callId: call.id,
        identity: `u:${userId}`,
        joined: true,
        at: new Date().toISOString(),
      },
    ]);
  await arrive(fx.owner.id);
  const inCall = {
    and: and(eq(schema.callParticipants.callId, call.id), eq(schema.callParticipants.agentId, agentId)),
  };
  if (!(await fx.db.select().from(schema.callParticipants).where(inCall.and)).length)
    await inviteAgent(calls, fx.owner.id, fx.org.id, call.id, agentId);

  /** Its spoken answer, or the refusal the voice service gets. */
  const ask = async (speaker: string | null = fx.owner.id, more: Partial<Parameters<typeof voiceReply>[1]> = {}) => {
    const words: string[] = [];
    try {
      const cost = await voiceReply(
        calls,
        {
          callId: call.id,
          agentId,
          system: "You talk in a call.",
          messages: [
            { role: "user", content: "Who you are: Dev." },
            { role: "user", content: "Is the deploy out?" },
          ],
          notes: "Answer the last line.",
          maxTokens: 300,
          lang: "en",
          ...(speaker ? { speaker: `u:${speaker}` } : {}),
          ...more,
        },
        (text) => words.push(text),
      );
      return { said: words.join(""), cost: cost.costNanoUsd };
    } catch (error) {
      const { code, params } = error as { code?: string; params?: Record<string, unknown> };
      return { said: words.join(""), code, ...params } as Refused;
    }
  };
  const seat = async () =>
    ((await fx.db.select().from(schema.callParticipants).where(inCall.and))[0]?.ai ?? null) as CallAgentAi | null;
  const usage = () => fx.db.select().from(schema.usageRecords).where(eq(schema.usageRecords.kind, "voice"));
  const until = async (ok: () => boolean | Promise<boolean>) => {
    for (let i = 0; i < 100 && !(await ok()); i++) await Bun.sleep(20);
  };
  const look = () => lookAtCallAis(calls, call.id);
  const join = async (userId: string) => {
    await startOrJoinCall(calls, userId, fx.org.id, room.id);
    await arrive(userId);
  };
  return {
    fx,
    calls,
    call,
    agentId,
    /** What the service asks: who answers this line. */
    who: async (turn: string, more: Partial<Parameters<typeof voiceWho>[1]> = {}) =>
      voiceWho(calls, {
        callId: call.id,
        agentId,
        speaker: fx.owner.name,
        turn,
        recent: [],
        agents: [{ agentId, name: "Dev", role: "Engineer" }],
        people: [fx.owner.name, bia.name],
        ...more,
      }),
    machineId,
    bia,
    account,
    agentSet,
    status,
    turns,
    warms,
    woken,
    ended,
    voice,
    room,
    ask,
    seat,
    usage,
    until,
    look,
    join,
    run: (next: Script) => {
      script = next;
    },
    onKey: () => agentSet({ brain: "model", brainAccountId: null, machineId: null }),
  };
}
type Refused = { said: string; cost?: number; code?: string; ai?: string; say?: string; forYou?: boolean };

/** Sends the agent to a meeting held elsewhere in this call, on `by`'s behalf. */
const sentOut = (w: Awaited<ReturnType<typeof world>>, by: string) =>
  w.fx.db.insert(schema.callMeetings).values({
    orgId: w.fx.org.id,
    callId: w.call.id,
    agentId: w.agentId,
    byUserId: by,
    platform: "meet",
    state: "in",
  } as typeof schema.callMeetings.$inferInsert);

// ── Whose plan answers whom ──────────────────────────────────────────────────

test("on its owner's plan it answers its owner: one locked turn on its computer, its usage the plan's, nothing paid", async () => {
  const w = await world();
  expect(await w.ask()).toEqual({ said: "On it.", cost: 0 });
  expect(w.turns).toHaveLength(1);
  const [turn] = w.turns;
  expect(turn).toMatchObject({
    op: "brain.turn",
    kind: "claude_code",
    session: { id: brainSessionId(w.agentId, `voice:${w.call.id}:${OWNS}`, "claude_code"), resume: false },
    account: OWNS,
    model: "sonnet",
    effort: "low",
    cwd: "",
    system: "",
    prompt: ".",
    mcp: { token: "" },
    permissions: { mode: "chat" },
    inCall: true,
    agent: { id: w.agentId },
  });
  expect(Object.keys(turn ?? {})).not.toContain("timeZone");
  expect(Object.keys(turn ?? {})).not.toContain("contextTokens");
  expect(turn?.voice).toEqual({
    callId: w.call.id,
    // Its own prompt goes with the system, which a CLI's process reads once.
    system: "You talk in a call.\n\nWho you are: Dev.",
    messages: [{ role: "user", content: "Is the deploy out?" }],
    notes: expect.stringContaining("Answer the last line."),
  });
  await w.until(async () => (await w.usage()).length > 0);
  expect(await w.usage()).toMatchObject([
    {
      kind: "voice",
      agentId: w.agentId,
      personId: w.fx.owner.id,
      machineId: w.machineId,
      brainAccountId: OWNS,
      inputTokens: 100,
      outputTokens: 7,
      costNanoUsd: 0,
    },
  ]);
  // No model was called on any key.
  expect(w.fx.provider.calls).toHaveLength(0);

  // The next line is on the same process, under an id of its own.
  await w.ask();
  expect(w.turns[1]?.session?.id).toBe(turn?.session?.id);
  expect(w.turns[1]?.runId).not.toBe(turn?.runId);
});

test("someone its plan doesn't serve is told so, and only they are: it goes on answering its owner", async () => {
  const w = await world();
  await w.join(w.bia.id);
  const refused = await w.ask(w.bia.id);
  expect(refused).toMatchObject({ said: "", code: "call.ai", ai: "not_yours", forYou: true });
  expect(refused).toMatchObject({ say: expect.stringContaining(w.fx.owner.name) });
  expect(w.turns).toHaveLength(0);
  expect(await w.seat()).toEqual({ code: "not_yours", reason: "plan_not_shared", people: [w.bia.id] });
  expect(await w.ask()).toMatchObject({ said: "On it." });
  // Its owner opens the plan: she is answered, and nothing shows on it any more.
  await w.fx.db
    .update(schema.machineAccounts)
    .set({ replyMode: "everyone" })
    .where(eq(schema.machineAccounts.id, OWNS));
  await w.look();
  expect(await w.seat()).toBeNull();
  expect(await w.ask(w.bia.id)).toMatchObject({ said: "On it." });
});

test("someone its plan doesn't serve is answered on the next account that does, for them only", async () => {
  const w = await world();
  await w.account(BIAS, w.bia.id);
  await w.join(w.bia.id);
  await w.ask(w.bia.id);
  await w.ask(w.fx.owner.id);
  expect(w.turns.map((t) => t.account)).toEqual([BIAS, OWNS]);
  // A process per sign-in: what one plan's heard is never the other's.
  expect(w.turns[0]?.session?.id).not.toBe(w.turns[1]?.session?.id);
  expect(await w.seat()).toBeNull();
});

test("on its computer's own sign-in it answers whoever speaks", async () => {
  const w = await world();
  await w.agentSet({ brainAccountId: null });
  await w.join(w.bia.id);
  expect(await w.ask(w.bia.id)).toMatchObject({ said: "On it." });
  expect(w.turns[0]?.account).toBeUndefined();
  expect(w.turns[0]?.session?.id).toBe(brainSessionId(w.agentId, `voice:${w.call.id}:own`, "claude_code"));
});

test("on the workspace's key it answers whoever speaks, on their month, and the server paid nothing", async () => {
  const w = await world({ reply: () => ({ chunks: ["It is ", "out."] }) });
  await w.onKey();
  await w.join(w.bia.id);
  expect(await w.ask(w.bia.id)).toEqual({ said: "It is out.", cost: 0 });
  const asked = w.fx.provider.calls[0]?.request;
  expect(asked).toMatchObject({ model: "claude-sonnet-5-5", system: "You talk in a call." });
  expect(asked?.tools?.map((t) => t.name)).toEqual(["look_at_shared_screen"]);
  const rows = await w.usage();
  expect(rows).toMatchObject([{ kind: "voice", personId: w.bia.id, agentId: w.agentId }]);
  expect(rows[0]?.credentialId).not.toBeNull();
  expect(rows[0]?.costNanoUsd).toBeGreaterThan(0);
  expect(w.turns).toHaveLength(0);
});

test("someone it isn't set to answer gets none of its AI, in a call with it or not", async () => {
  const w = await world({ reply: () => ({ chunks: ["Yes."] }) });
  await w.onKey();
  await w.agentSet({ audienceMode: "owner" });
  await w.join(w.bia.id);
  expect(await w.ask(w.bia.id)).toMatchObject({
    ai: "not_yours",
    forYou: true,
    say: "I can't answer you: I only answer some people here.",
  });
  expect(w.fx.provider.calls).toHaveLength(0);
  expect(await w.seat()).toEqual({ code: "not_yours", people: [w.bia.id] });
  expect(await w.ask()).toMatchObject({ said: "Yes." });
});

test("a key's model that always thinks has room to; one that doesn't keeps the answer's cap", async () => {
  const w = await world({ reply: () => ({ chunks: ["Yes."] }) });
  await w.onKey();
  await w.ask();
  await w.agentSet({ model: "claude-opus-5-5" });
  await w.ask();
  const { modelInfo } = await import("@agenteschat/providers");
  expect(w.fx.provider.calls.map((c) => c.request.maxTokens)).toEqual(
    ["claude-sonnet-5-5", "claude-opus-5-5"].map((m) => (modelInfo(m)?.leastThinking === "off" ? 300 : 2048)),
  );
});

test("Lodi thinks on the AI of who speaks: a process per plan", async () => {
  const w = await world({ lodi: true });
  await w.agentSet({ brain: "claude_code", brainAccountId: OWNS }, w.agentId);
  await w.account(BIAS, w.bia.id);
  await w.fx.db
    .insert(schema.rightHandBrains)
    .values({ orgId: w.fx.org.id, userId: w.bia.id, brain: "claude_code", brainAccountId: BIAS });
  await w.join(w.bia.id);
  expect(await w.ask(w.fx.owner.id)).toMatchObject({ said: "On it." });
  expect(await w.ask(w.bia.id)).toMatchObject({ said: "On it." });
  expect(w.turns.map((t) => t.account)).toEqual([OWNS, BIAS]);
  // Its help counts on nobody's month.
  await w.until(async () => (await w.usage()).length === 2);
  expect((await w.usage()).map((u) => u.personId)).toEqual([null, null]);
});

test("a line with no speaker is from who brought the agent; asked through another agent, from who began it", async () => {
  const w = await world();
  await w.join(w.bia.id);
  expect(await w.ask(null)).toMatchObject({ said: "On it." });
  await w.fx.db
    .update(schema.callParticipants)
    .set({ invitedByUserId: w.bia.id })
    .where(eq(schema.callParticipants.agentId, w.agentId));
  expect(await w.ask(null)).toMatchObject({ code: "call.ai", ai: "not_yours" });
  // The service names whose line it all began with, whichever agent asked: the invite no longer counts.
  expect(await w.ask(w.fx.owner.id)).toMatchObject({ said: "On it." });
});

test("in an outside meeting it thinks on who sent it, and the meeting never hears why it can't", async () => {
  const w = await world();
  await sentOut(w, w.fx.owner.id);
  expect(await w.ask(w.bia.id)).toMatchObject({ said: "On it." });
  // Nothing of its own prompt is there to move: the first message is the meeting's.
  expect(w.turns[0]?.voice).toMatchObject({
    system: "You talk in a call.",
    messages: [{ content: "Who you are: Dev." }, { content: "Is the deploy out?" }],
  });
  w.run(async () => failed("plan_limit"));
  expect(await w.ask(w.bia.id)).toEqual({
    said: "",
    code: "call.ai",
    ai: "limit",
    say: "I can't answer right now.",
    forYou: false,
  });
});

test("in an outside meeting a member's turn and a stranger's never share a process, nor what only the member may hear", async () => {
  const w = await world({ lodi: true });
  await w.agentSet({ brain: "claude_code", brainAccountId: OWNS }, w.agentId);
  await sentOut(w, w.fx.owner.id);
  await w.fx.db.update(schema.organizations).set({ context: "ORG-CONTEXT" });
  const [row] = await w.fx.db.select().from(schema.callMeetings);
  await w.fx.db.update(schema.users).set({ name: "Ana Prado" }).where(eq(schema.users.id, w.fx.owner.id));
  const items = [
    { key: "p1", name: "Ana Prado", userId: w.fx.owner.id, sure: "google" as const, here: true },
    { key: "p2", name: "Rui Dias", userId: null, sure: null, here: true },
  ];
  await w.fx.db.update(schema.callMeetings).set({ people: { total: 2, fresh: true, items } });
  const ask = (by?: string) =>
    w.ask(null, { speaker: `u:meet_${row?.id}`, memberNotes: "MEMBER-NOTES", ...(by ? { by } : {}) });
  await ask("p1");
  await ask("p2");
  await ask();
  await ask("p1");
  const [member, stranger, unknown, again] = w.turns.map((t) => [t.session?.id, JSON.stringify(t.voice)] as const);
  const has = (sent = "") => ["ORG-CONTEXT", "MEMBER-NOTES"].filter((x) => sent.includes(x));
  expect(has(member?.[1])).toEqual(["ORG-CONTEXT", "MEMBER-NOTES"]);
  expect([has(stranger?.[1]), has(unknown?.[1])]).toEqual([[], []]);
  // A process remembers what it was told: the strangers' is one of its own, all call long.
  expect(stranger?.[0]).not.toBe(member?.[0]);
  expect([unknown?.[0], again?.[0]]).toEqual([stranger?.[0], member?.[0]]);
  expect(w.turns.every((t) => t.permissions?.mode === "chat" && t.mcp.token === "")).toBe(true);
});

test("who sent it hears the reason, once a cause, where they sent it from", async () => {
  const w = await world({ lodi: true });
  setSurface({ id: "example chat", name: "Example Chat", openUrl: "https://chat.example.com/{text}", only: null });
  try {
    const { owner, org } = w.fx;
    const [link] = await w.fx.db
      .insert(schema.surfaceLinks)
      .values({ userId: owner.id, orgId: org.id, externalId: "sender-1", status: "active", surface: "example chat" })
      .returning();
    const dm = await openDm(w.fx.db, owner.id, org.id, { agentId: w.agentId }, { pubsub: w.fx.pubsub });
    await insertMessage(w.fx.db, {
      orgId: org.id,
      channelId: dm.id,
      author: { type: "person", userId: owner.id },
      body: "join this",
      meta: { via: { kind: "surface", surface: "example chat", linkId: link?.id } },
    });
    await w.fx.db.update(schema.calls).set({ channelId: dm.id }).where(eq(schema.calls.id, w.call.id));
    await sentOut(w, owner.id);
    await w.agentSet({ brain: "claude_code", brainAccountId: OWNS }, w.agentId);
    await w.fx.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    w.status.paused = { until: null, timezone: null };
    expect(await w.ask(null)).toMatchObject({ say: "I can't answer right now.", forYou: false });
    await w.ask(null);
    const told = (await w.fx.db.select().from(schema.messages).where(eq(schema.messages.channelId, dm.id))).filter(
      (m) => m.meta.bodyCode === "surfaceMeeting",
    );
    expect(told).toHaveLength(1);
    expect(told[0]?.body).toContain("o computador do meu plano está fora do ar");
  } finally {
    setSurface(null);
  }
});

// ── When its AI can't answer ─────────────────────────────────────────────────

test("no AI at all: it says so, and the call shows it to everyone", async () => {
  const w = await world();
  await w.onKey();
  await w.fx.db.delete(schema.providerCredentials).catch(() => {});
  await w.agentSet({ credentialId: null });
  const refused = await w.ask();
  expect(refused).toMatchObject({ code: "call.ai", ai: "no_ai", forYou: false });
  expect(refused).toMatchObject({ say: "I can't answer yet: I have no AI connected." });
  expect(await w.seat()).toEqual({ code: "no_ai", reason: "no_key" });
});

test("the platform's own key never answers for an agent's AI", async () => {
  const w = await world({ platform: { resolve: async () => ({ apiKey: "platform-key" }) } });
  await w.onKey();
  await w.agentSet({ credentialId: null });
  await w.fx.db.delete(schema.providerCredentials);
  expect(await w.ask()).toMatchObject({ code: "call.ai", ai: "no_ai" });
  expect(w.fx.provider.calls).toHaveLength(0);
});

test("no computer, and a program that isn't installed: no AI", async () => {
  const w = await world();
  w.status.executors = { detectedAt: new Date().toISOString() };
  expect(await w.ask()).toMatchObject({ ai: "no_ai" });
  expect(await w.seat()).toMatchObject({ code: "no_ai", reason: "cli_missing" });
  await w.agentSet({ machineId: null, brainAccountId: null });
  await w.look();
  expect(await w.seat()).toMatchObject({ code: "no_ai", reason: "no_computer" });
});

test("a computer's program too old for calls, or its commands off: no AI", async () => {
  const w = await world();
  w.status.protocol = VOICE_BRAIN_PROTOCOL - 1;
  expect(await w.ask()).toMatchObject({ ai: "no_ai" });
  expect(await w.seat()).toEqual({ code: "no_ai", reason: "runner_outdated" });
  expect(w.turns).toHaveLength(0);
  w.status.protocol = VOICE_BRAIN_PROTOCOL;
  w.status.execAllowed = false;
  await w.look();
  expect(await w.seat()).toEqual({ code: "no_ai", reason: "commands_off" });
});

test("a computer of ours too old for calls updates itself: getting ready, looked at again soon, and it answers at once", async () => {
  const w = await world();
  for (const kind of ["managed", "host"]) {
    w.status.kind = kind;
    w.status.protocol = VOICE_BRAIN_PROTOCOL - 1;
    await w.look();
    expect(await w.ask()).toMatchObject({ ai: "getting_ready", say: "I'm getting ready. Ask me again in a moment." });
    expect(await w.seat()).toEqual({ code: "getting_ready" });
    await w.fx.db.delete(schema.outbox).where(eq(schema.outbox.kind, CALL_AI_JOB));
    await w.look();
    const [again] = await w.fx.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.kind, CALL_AI_JOB), eq(schema.outbox.status, "pending")));
    expect((again?.nextAttemptAt.getTime() ?? 0) - Date.now()).toBeLessThanOrEqual(5_000);
    // Updated: the next line is answered, whatever was found a moment before.
    w.status.protocol = VOICE_BRAIN_PROTOCOL;
    expect(await w.ask()).toMatchObject({ said: "On it." });
    await w.until(async () => (await w.seat()) === null);
    expect(await w.seat()).toBeNull();
  }
  expect(w.turns).toHaveLength(2);
});

test("a signed-out account: the next one answers the same line, else it says so", async () => {
  const w = await world();
  await w.account(SECOND, w.fx.owner.id);
  w.run(async (turn, io, n) =>
    turn.account === OWNS ? failed("not_logged_in", "Please run /login") : answers(turn, io, n),
  );
  expect(await w.ask()).toMatchObject({ said: "On it." });
  expect(w.turns.map((t) => t.account)).toEqual([OWNS, SECOND]);
  await w.fx.db.delete(schema.machineAccounts).where(eq(schema.machineAccounts.id, SECOND));
  await w.look();
  expect(await w.ask()).toMatchObject({
    code: "call.ai",
    ai: "no_ai",
    say: "I can't answer yet: my AI is signed out.",
  });
  expect(await w.seat()).toMatchObject({ code: "no_ai", reason: "not_signed_in" });
});

test("an account gone from its computer gives way", async () => {
  const w = await world();
  await w.account(SECOND, w.fx.owner.id);
  w.run(async (turn, io, n) => (turn.account === OWNS ? failed("account_missing") : answers(turn, io, n)));
  expect(await w.ask()).toMatchObject({ said: "On it." });
  expect(w.turns.map((t) => t.account)).toEqual([OWNS, SECOND]);
});

test("an AI that couldn't be kept from its tools never speaks", async () => {
  const w = await world();
  w.run(async () => failed("tools_not_locked"));
  expect(await w.ask()).toMatchObject({ ai: "no_ai" });
  expect(await w.seat()).toEqual({ code: "no_ai", reason: "plan_tools" });
});

test("an account on hold gives way too", async () => {
  const w = await world();
  await w.fx.db
    .update(schema.machineAccounts)
    .set({ status: "on_hold" as never })
    .where(eq(schema.machineAccounts.id, OWNS));
  await w.account(SECOND, w.fx.owner.id);
  expect(await w.ask()).toMatchObject({ said: "On it." });
  expect(w.turns.map((t) => t.account)).toEqual([SECOND]);
});

test("at its limit the next account answers the same line, and stays for the rest of the call", async () => {
  const w = await world();
  await w.account(SECOND, w.fx.owner.id);
  w.run(async (turn, io, n) => {
    if (turn.account !== OWNS) return answers(turn, io, n);
    await io.event({ type: "limit", resetsAt: RESETS });
    return failed("plan_limit");
  });
  expect(await w.ask()).toMatchObject({ said: "On it." });
  // Whatever its first account says of itself by now.
  clearPlanLimits();
  expect(await w.ask()).toMatchObject({ said: "On it." });
  expect(w.turns.map((t) => t.account)).toEqual([OWNS, SECOND, SECOND]);
  expect(await w.seat()).toBeNull();
});

for (const lodi of [false, true]) {
  test(`${lodi ? "Lodi" : "an agent"} at its limit with no other account: the workspace's key where it chose that, else when it resets`, async () => {
    const w = await world({ lodi, reply: () => ({ chunks: ["From the key."] }) });
    if (lodi) await w.agentSet({ brain: "claude_code", brainAccountId: OWNS }, w.agentId);
    w.run(async (_, io) => {
      await io.event({ type: "limit", resetsAt: RESETS });
      return failed("plan_limit");
    });
    const refused = await w.ask();
    // The right hand's plan is each person's, so only the person who asked hears why.
    expect(refused).toMatchObject({ ai: "limit", forYou: lodi, say: expect.stringContaining("reached its limit") });
    if (!lodi) expect(await w.seat()).toEqual({ code: "limit", reason: "plan_limit", resetsAt: RESETS });
    await setPlanKeyFallback(w.fx.db, w.fx.owner.id, w.fx.org.id, true);
    await w.look();
    expect(await w.seat()).toBeNull();
    expect(await w.ask()).toEqual({ said: "From the key.", cost: 0 });
    expect(w.turns).toHaveLength(1);
  });
}

test("only its model at a limit: a chosen one says so, Automático goes on with another of the plan", async () => {
  const w = await world();
  const at = new Date().toISOString();
  const usage = { windows: [{ kind: "five_hour", usedPercent: 10, resetsAt: RESETS }], source: "turn", at };
  await w.fx.db
    .update(schema.machineAccounts)
    .set({ provider: "opencode", usage: usage as never })
    .where(eq(schema.machineAccounts.id, OWNS));
  await w.agentSet({ brainModel: "deepseek-v4.1-flash" });
  w.run(async (turn, io, n) => (n === 0 ? failed("plan_limit", "This model is at its limit") : answers(turn, io, n)));
  expect(await w.ask()).toMatchObject({ ai: "limit", say: expect.stringContaining("reached its own limit") });
  expect(await w.seat()).toEqual({ code: "limit", reason: "model_limit" });

  await w.agentSet({ brainModel: "auto" });
  await w.fx.db
    .update(schema.machineAccounts)
    .set({ usage: usage as never })
    .where(eq(schema.machineAccounts.id, OWNS));
  const asked = w.turns.length;
  w.run(async (turn, io, n) =>
    n === asked ? failed("plan_limit", "This model is at its limit") : answers(turn, io, n),
  );
  await w.look();
  expect(await w.seat()).toBeNull();
  expect(await w.ask()).toMatchObject({ said: "On it." });
  const [first, second] = w.turns.slice(asked);
  expect(first?.model).toBeTruthy();
  expect(second?.account).toBe(OWNS);
  expect(second?.model).not.toBe(first?.model as string);
});

test("the workspace's budget: said to everyone", async () => {
  const w = await world({ budgetNanoUsd: usdToNanoUsd(1) });
  await w.onKey();
  await w.agentSet({ monthlyBudgetNanoUsd: 0 });
  const refused = await w.ask();
  expect(refused).toMatchObject({
    ai: "budget",
    forYou: false,
    say: "I can't answer now: my budget for the month is used up.",
  });
  expect(await w.seat()).toEqual({ code: "budget" });
  expect(w.fx.provider.calls).toHaveLength(0);
});

test("a person's own limit: said to them, and the others are answered", async () => {
  const w = await world({ reply: () => ({ chunks: ["Yes."] }) });
  await w.onKey();
  await w.join(w.bia.id);
  await setPersonLimits(w.fx.db, w.fx.owner.id, w.fx.org.id, { people: { [w.bia.id]: 1 } } as never);
  await w.fx.db.insert(schema.personUsageMonths).values({
    orgId: w.fx.org.id,
    personId: w.bia.id,
    periodStart: `${new Date().toISOString().slice(0, 7)}-01`,
    spentNanoUsd: usdToNanoUsd(1),
  });
  expect(await w.ask(w.bia.id)).toMatchObject({ ai: "budget", forYou: true });
  expect(await w.seat()).toEqual({ code: "budget", people: [w.bia.id] });
  expect(await w.ask()).toMatchObject({ said: "Yes." });
});

test("a computer on its way back: a short silence, then it is getting ready, and it answers once it is there", async () => {
  const w = await world();
  w.status.online = false;
  w.status.standby = true;
  expect(await w.ask()).toMatchObject({ ai: "getting_ready", say: "I'm getting ready. Ask me again in a moment." });
  expect(await w.seat()).toEqual({ code: "getting_ready" });
  expect(w.woken).toContain("call");
  w.status.online = true;
  w.status.standby = false;
  await w.look();
  expect(await w.seat()).toBeNull();
  expect(await w.ask()).toMatchObject({ said: "On it." });
});

test("a computer back within that silence answers the line itself", async () => {
  const w = await world();
  w.status.online = false;
  w.status.standby = true;
  w.calls.voiceDeadlines = { ...w.calls.voiceDeadlines, back: 3000 };
  setTimeout(() => {
    w.status.online = true;
    w.status.standby = false;
  }, 100);
  expect(await w.ask()).toMatchObject({ said: "On it." });
});

test("a computer that is off, or paused by its owner: offline", async () => {
  const w = await world();
  w.status.online = false;
  w.status.lastSeenAt = new Date(Date.now() - 3600_000) as never;
  expect(await w.ask()).toMatchObject({ ai: "offline" });
  expect(await w.seat()).toEqual({ code: "offline", reason: "computer_away" });
  w.status.online = true;
  w.status.paused = { until: null, timezone: null };
  expect(await w.ask()).toMatchObject({ ai: "offline" });
});

test("a computer with no room: one more try, then the answer didn't come in time", async () => {
  const w = await world();
  w.calls.voiceDeadlines = { ...w.calls.voiceDeadlines, first: 2000 };
  w.run(async (_t, _io, n) => {
    // Said as the turn's end, or refused before it starts.
    if (n === 0) return failed("no_slot", "no room");
    throw new MachineRequestError("no_slot", "no room");
  });
  expect(await w.ask()).toMatchObject({ ai: "failing", say: "I couldn't answer in time. Ask me again." });
  expect(w.turns).toHaveLength(2);
  expect(await w.seat()).toBeNull();
  // Room by then: the same line is answered.
  w.run(async (turn, io, n) => (n === 2 ? failed("no_slot") : answers(turn, io, n)));
  expect(await w.ask()).toMatchObject({ said: "On it." });
});

test("no word in time: stopped, said, and shown only after two in a row, until it answers", async () => {
  const w = await world();
  w.run((_, io) => canceled(io.signal));
  const at = Date.now();
  expect(await w.ask()).toMatchObject({ ai: "failing", forYou: false });
  expect(Date.now() - at).toBeLessThan(1500);
  await w.until(() => w.ended.length === 1);
  // Never a second one at once: a slow AI isn't asked twice for the same line.
  expect(w.turns).toHaveLength(1);
  expect(w.ended).toEqual([w.turns[0]?.runId as string]);
  expect(await w.seat()).toBeNull();
  await w.ask();
  expect(await w.seat()).toEqual({ code: "failing" });
  // A look finds nothing wrong with it, and leaves that to its next answer.
  await w.look();
  expect(await w.seat()).toEqual({ code: "failing" });
  w.run(answers);
  expect(await w.ask()).toMatchObject({ said: "On it." });
  await w.until(async () => (await w.seat()) === null);
  expect(await w.seat()).toBeNull();
});

test("a CLI that starts at each answer has longer to its first word", async () => {
  const w = await world();
  await w.agentSet({ brain: "codex", brainAccountId: null, brainModel: null });
  w.status.executors = { ...w.status.executors, codex: { version: "1.0.0", loggedIn: true } } as never;
  w.run(async (turn, io, n) => {
    await Bun.sleep(400);
    return answers(turn, io, n);
  });
  expect(await w.ask()).toMatchObject({ said: "On it." });
  expect(w.turns[0]).toMatchObject({ kind: "codex" });
});

test("a dropped link, an error or a silence after its first words ends it there: nothing goes on in its place", async () => {
  const w = await world();
  await w.account(SECOND, w.fx.owner.id);
  const cut = async (after: (io: Io) => Promise<WireBrainEvent>) => {
    w.run(async (_, io) => {
      await io.say("It is");
      return after(io);
    });
    const before = w.turns.length;
    const answer = await w.ask();
    expect(w.turns.length - before).toBe(1);
    expect(answer.said).toBe("It is");
    expect(answer).not.toHaveProperty("ai");
    return answer.code;
  };
  expect(
    await cut(async () => {
      throw new MachineDroppedError("MacBook");
    }),
  ).toBe("machine_offline");
  expect(await w.seat()).toBeNull();
  w.run(answers);
  await w.ask();
  expect(await cut((io) => canceled(io.signal))).toBe("timeout");
  w.run(answers);
  await w.ask();
  expect(await cut(async () => failed("claude_failed"))).toBe("claude_failed");
});

test("a link that drops before a word: one more try in the same wait, the first one over", async () => {
  const w = await world();
  w.calls.voiceDeadlines = { ...w.calls.voiceDeadlines, first: 2000 };
  w.run(async (turn, io, n) => {
    if (n === 0) throw new MachineOfflineError("MacBook", "paired");
    expect(w.ended).toHaveLength(1);
    return answers(turn, io, n);
  });
  expect(await w.ask()).toMatchObject({ said: "On it." });
  expect(w.turns).toHaveLength(2);
  expect(w.turns[0]?.runId).not.toBe(w.turns[1]?.runId as string);
});

test("words that come after an answer ended are nobody's, and what it used still counts", async () => {
  const w = await world();
  const hangUp = new AbortController();
  let late: Promise<void> | undefined;
  w.run(async (_, io) => {
    await io.say("Well, ");
    late = canceled(io.signal).catch(async () => {
      await io.say("as I was saying");
      await io.event({ type: "usage", input: 40, output: 3, source: "plan" });
    }) as Promise<void>;
    setTimeout(() => hangUp.abort(), 20);
    return canceled(io.signal);
  });
  const answer = await w.ask(w.fx.owner.id, { signal: hangUp.signal });
  expect(answer).toMatchObject({ said: "Well, ", code: "call.hung_up" });
  await late;
  await w.until(async () => (await w.usage()).length > 0);
  expect(await w.usage()).toMatchObject([{ kind: "voice", inputTokens: 40, outputTokens: 3, costNanoUsd: 0 }]);
  expect(answer.said).toBe("Well, ");
  // Talking over it is no fault of its AI.
  expect(await w.seat()).toBeNull();
});

test("a long answer is cut, and what was said stands", async () => {
  const w = await world();
  w.run(async (_, io) => {
    for (let i = 0; i < 40; i++) await io.say("x".repeat(100));
    return canceled(io.signal);
  });
  const answer = await w.ask();
  expect(answer.said).toHaveLength(2400);
  expect(answer).toMatchObject({ cost: 0 });
});

test("it is said in the call's language, else the one they speak", async () => {
  const w = await world();
  w.status.paused = { until: null, timezone: null };
  expect(((await w.ask(w.fx.owner.id, { lang: "pt" })) as Refused).say).toContain("Agora não consigo responder");
  await w.fx.db.insert(schema.callUtterances).values({
    orgId: w.fx.org.id,
    callId: w.call.id,
    speaker: `u:${w.fx.owner.id}`,
    userId: w.fx.owner.id,
    startMs: 0,
    endMs: 900,
    text: "¿Ya salió el despliegue?",
    lang: "es",
  });
  expect(((await w.ask(w.fx.owner.id, { lang: undefined })) as Refused).say).toContain("Ahora no puedo responder");
});

// ── The seat, the join, and who is picked ────────────────────────────────────

test("at the join its computer is wanted and its AI looked at; while something is wrong it is looked at again", async () => {
  const w = await world();
  const jobs = () =>
    w.fx.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.kind, CALL_AI_JOB), eq(schema.outbox.status, "pending")));
  expect((await jobs()).length).toBeGreaterThan(0);
  w.status.executors = { detectedAt: new Date().toISOString() };
  const handlers = createJobHandlers({ ...w.fx.jobDeps, calls: w.calls } as never);
  await drainOutbox(w.fx.db, handlers);
  expect(await w.seat()).toMatchObject({ code: "no_ai" });
  const [again] = await jobs();
  const wait = (again?.nextAttemptAt.getTime() ?? 0) - Date.now();
  expect(wait).toBeGreaterThan(5_000);
  expect(wait).toBeLessThanOrEqual(15_000);
  // Fixed: the chip goes by itself, and nothing looks any more.
  w.status.executors = { claude: { version: "2.1.318", loggedIn: true }, detectedAt: new Date().toISOString() };
  await w.fx.db.delete(schema.outbox).where(eq(schema.outbox.kind, CALL_AI_JOB));
  await w.look();
  expect(await w.seat()).toBeNull();
  expect(w.woken).toContain("call");
  expect(await jobs()).toHaveLength(0);
});

test("brought back into the call, nothing old shows on it", async () => {
  const w = await world();
  w.status.paused = { until: null, timezone: null };
  await w.ask();
  expect(await w.seat()).not.toBeNull();
  const where = eq(schema.callParticipants.agentId, w.agentId);
  await w.fx.db
    .update(schema.callParticipants)
    .set({ state: "left", leftAt: new Date(0) })
    .where(where);
  await inviteAgent(w.calls, w.fx.owner.id, w.fx.org.id, w.call.id, w.agentId);
  expect(await w.seat()).toBeNull();
});

test("who answers leaves out an agent that can't answer the speaker, unless the line names it", async () => {
  const w = await world();
  w.run(async () => done('["a1"]'));
  await w.join(w.bia.id);
  const who = async (speaker: string, turn: string) => (await w.who(turn, { speaker })).answer;
  expect(await who(w.bia.name, "is the site up")).toEqual([]);
  expect(await who(w.bia.name, "dev is the site up")).toEqual([w.agentId]);
  expect(await who(w.fx.owner.name, "is the site up")).toEqual([w.agentId]);
  // Nobody here by that name: nothing says it can't.
  expect(await who("Someone else", "is the site up")).toEqual([w.agentId]);
});

// ── Who answers next ─────────────────────────────────────────────────────────

const decides = (t: Turn | Warm | undefined) => t?.voice?.system === WHO_LIST_SYSTEM;
/** Its answers as ever, and `list` to the question of who answers. */
const listing =
  (list: string): Script =>
  (turn, io, n) =>
    decides(turn) ? Promise.resolve(done(list)) : answers(turn, io, n);
const forAll = (w: Awaited<ReturnType<typeof world>>) =>
  w.fx.db.update(schema.machineAccounts).set({ replyMode: "everyone" });

/** Another agent brought into the call, as the first one but for `values`. */
async function bring(
  w: Awaited<ReturnType<typeof world>>,
  name: string,
  values: Partial<typeof schema.agents.$inferInsert> = {},
) {
  const [first] = await w.fx.db.select().from(schema.agents).where(eq(schema.agents.id, w.agentId));
  const { id: _, ...copy } = first as typeof schema.agents.$inferSelect;
  const [row] = await w.fx.db
    .insert(schema.agents)
    .values({ ...copy, handle: name.toLowerCase(), name, ...values })
    .returning();
  const agentId = row?.id as string;
  await w.fx.db.insert(schema.channelMembers).values({ orgId: w.fx.org.id, channelId: w.room.id, agentId });
  await inviteAgent(w.calls, w.fx.owner.id, w.fx.org.id, w.call.id, agentId);
  // Joined in this order, as the voice service says once each is there.
  for (const [i, id] of [w.agentId, agentId].entries())
    await w.fx.db
      .update(schema.callParticipants)
      .set({ state: "in", joinedAt: new Date(Date.now() - 60_000 + i * 1000) })
      .where(eq(schema.callParticipants.agentId, id));
  return agentId;
}

test("who answers is decided on an agent's plan: a process apart, its everyday model, the same for every speaker", async () => {
  const w = await world();
  await w.agentSet({ brainModel: "opus" });
  await forAll(w);
  await w.join(w.bia.id);
  w.run(async (turn, io, n) => {
    if (!decides(turn)) return answers(turn, io, n);
    await io.event({ type: "usage", input: 400, output: 5, source: "plan" });
    return done('["a1"]');
  });
  await w.ask();
  expect(await w.who("is it out")).toEqual({ answer: [w.agentId], reason: "plan 1" });
  expect((await w.who("and the site", { speaker: w.bia.name })).answer).toEqual([w.agentId]);
  const [spoken, mine, hers] = w.turns;
  expect(spoken).toMatchObject({ model: "opus" });
  expect(mine).toMatchObject({ model: "sonnet", account: OWNS, effort: "low", permissions: { mode: "chat" } });
  expect(mine?.session.id).not.toBe(spoken?.session.id as string);
  expect(hers?.session.id).toBe(mine?.session.id as string);
  // The call goes with the line: whoever comes or goes starts no other process.
  expect(mine?.voice?.messages).toEqual([]);
  expect(mine?.voice?.notes).toContain("- id: a1 | name: Dev | role: Engineer");
  expect(mine?.voice?.notes).toContain(`New line from ${w.fx.owner.name}: "is it out"`);
  w.run(listing('["aside"]'));
  expect(await w.who("let us sort this out")).toEqual({ answer: [], aside: true, reason: "plan aside" });
  // On the month of who brought it, whoever speaks.
  await w.until(async () => (await w.usage()).length > 2);
  const rows = (await w.usage()).filter((u) => u.outputTokens === 5);
  expect(rows.map((u) => u.personId)).toEqual([w.fx.owner.id, w.fx.owner.id]);
  expect(w.fx.provider.calls).toHaveLength(0);
});

test("a decision never waits behind an answer being said", async () => {
  const w = await world();
  let said!: () => void;
  const saying = new Promise<void>((resolve) => {
    said = resolve;
  });
  w.run(async (turn, io, n) => {
    if (decides(turn)) return done("[]");
    await io.say("Well");
    await Promise.race([saying, canceled(io.signal)]);
    return answers(turn, io, n);
  });
  w.calls.voiceDeadlines = { ...w.calls.voiceDeadlines, gap: 3000 };
  const answer = w.ask();
  await w.until(() => w.turns.length === 1);
  expect((await w.who("so anyway")).reason).toBe("plan 0");
  expect(w.ended).toHaveLength(1);
  // A process gives one answer at a time.
  expect(w.turns[1]?.session.id).not.toBe(w.turns[0]?.session.id as string);
  said();
  expect((await answer).said).toBe("WellOn it.");
});

test("the first agent of the call that can decide does: one signed out, or whose plan isn't for who brought it, is passed over", async () => {
  const w = await world();
  await w.account(SECOND, w.fx.owner.id);
  await bring(w, "Max", { brainAccountId: SECOND, brainModel: "haiku" });
  w.run(listing('["a1"]'));
  await w.who("is it out");
  expect(w.turns.at(-1)).toMatchObject({ account: OWNS, agent: { id: w.agentId } });
  await w.fx.db.update(schema.machineAccounts).set({ status: "signed_out" }).where(eq(schema.machineAccounts.id, OWNS));
  await w.look();
  await w.who("is it out");
  expect(w.turns.at(-1)).toMatchObject({ account: SECOND, model: "sonnet" });
  await f?.close();

  const hers = await world();
  await hers.join(hers.bia.id);
  await hers.fx.db
    .update(schema.callParticipants)
    .set({ invitedByUserId: hers.bia.id })
    .where(eq(schema.callParticipants.agentId, hers.agentId));
  expect(await hers.who("is it out")).toEqual({ answer: [hers.agentId], reason: "rule" });
  expect(hers.turns).toHaveLength(0);
});

test("a refused decision: the rule at once, nothing on the seat, and another agent decides the next line", async () => {
  const w = await world();
  await w.account(SECOND, w.fx.owner.id);
  const max = await bring(w, "Max", { brainAccountId: SECOND });
  const both = {
    agents: [
      { agentId: w.agentId, name: "Dev", role: "" },
      { agentId: max, name: "Max", role: "" },
    ],
    recent: [{ from: "Max", text: "It is out." }],
  };
  for (const code of ["not_logged_in", "no_slot", "plan_limit"]) {
    clearPlanLimits();
    w.turns.length = 0;
    w.run(async (turn, io, n) => (turn.account === OWNS ? failed(code) : listing('["a1"]')(turn, io, n)));
    expect(await w.who("and the site", both)).toEqual({ answer: [max], reason: "rule" });
    expect(await w.who("and the site", both)).toEqual({ answer: [w.agentId], reason: "plan 1" });
    expect(w.turns.map((t) => t.account)).toEqual([OWNS, SECOND]);
    expect(await w.seat()).toBeNull();
    // Leaves and comes back: asked again.
    await voiceWarm(w.calls, { callId: w.call.id, agentId: w.agentId, system: "", end: true });
    await voiceWarm(w.calls, { callId: w.call.id, agentId: w.agentId, system: "" });
    await Bun.sleep(50);
  }
  expect(w.fx.provider.calls).toHaveLength(0);
});

test("too slow is a conflict in its time and nothing on the seat; twice in a row, another agent decides", async () => {
  const w = await world();
  await w.account(SECOND, w.fx.owner.id);
  await bring(w, "Max", { brainAccountId: SECOND });
  w.calls.voiceDeadlines = { ...w.calls.voiceDeadlines, who: 150 };
  w.run(async (turn, io, n) => (turn.account === OWNS ? canceled(io.signal) : listing('["a1"]')(turn, io, n)));
  for (let i = 0; i < 2; i++) {
    const at = Date.now();
    await expect(w.who("is it out")).rejects.toMatchObject({ code: "call.who_failed" });
    expect(Date.now() - at).toBeLessThan(1000);
    await w.until(() => w.ended.length === i + 1);
  }
  expect((await w.who("is it out")).reason).toBe("plan 1");
  expect(await w.seat()).toBeNull();
});

test("two lines late at once are one slow moment: its agent goes on deciding", async () => {
  const w = await world();
  w.calls.voiceDeadlines = { ...w.calls.voiceDeadlines, who: 150 };
  w.run((_, io) => canceled(io.signal));
  const late = await Promise.allSettled([w.who("is it out"), w.who("and the site")]);
  expect(late.map((l) => l.status)).toEqual(["rejected", "rejected"]);
  await w.until(() => w.ended.length === 2);
  w.calls.voiceDeadlines = { ...w.calls.voiceDeadlines, who: 2000 };
  w.run(listing('["a1"]'));
  expect((await w.who("is it out")).reason).toBe("plan 1");
});

test("the service hanging up stops the decision, and counts nothing against its agent", async () => {
  const w = await world();
  await w.account(SECOND, w.fx.owner.id);
  await bring(w, "Max", { brainAccountId: SECOND });
  w.run((_, io) => canceled(io.signal));
  for (let i = 0; i < 3; i++) {
    const hangUp = new AbortController();
    const gone = w.who("is it", { signal: hangUp.signal });
    await w.until(() => w.turns.length === i + 1);
    hangUp.abort();
    await expect(gone).rejects.toMatchObject({ code: "call.who_failed" });
    await w.until(() => w.ended.length === i + 1);
  }
  expect(w.ended).toEqual(w.turns.map((t) => t.runId));
  expect(w.turns.map((t) => t.account)).toEqual([OWNS, OWNS, OWNS]);
});

test("only agents whose AI starts anew each time, or whose computer is getting ready: the rule, and nothing waits or is asked", async () => {
  const w = await world({ platform: { resolve: async () => ({ apiKey: "server-key-not-real" }) } });
  await w.agentSet({ brain: "codex", brainAccountId: null, brainModel: null });
  w.status.executors = { ...w.status.executors, codex: { version: "1.0.0", loggedIn: true } } as never;
  expect(await w.who("is it out")).toEqual({ answer: [w.agentId], reason: "rule" });
  await w.agentSet({ brain: "claude_code", brainAccountId: OWNS });
  w.status.online = false;
  w.status.standby = true;
  await w.look();
  w.calls.voiceDeadlines = { ...w.calls.voiceDeadlines, back: 60_000 };
  expect(await w.who("is it out")).toEqual({ answer: [w.agentId], reason: "rule" });
  expect(w.turns).toHaveLength(0);
  expect(w.fx.provider.calls).toHaveLength(0);
});

test("on the workspace's key: its small model, for who brought the agent, whatever the agent speaks with", async () => {
  const w = await world({ reply: () => ({ chunks: ['["a1"]'] }) });
  await w.onKey();
  await w.join(w.bia.id);
  expect(await w.who("is it out", { speaker: w.bia.name })).toEqual({ answer: [w.agentId], reason: "key 1" });
  const [asked] = w.fx.provider.calls;
  expect(asked?.request).toMatchObject({ model: "claude-haiku-5-5", system: WHO_LIST_SYSTEM, maxTokens: 150 });
  const [row] = await w.usage();
  expect(row).toMatchObject({ personId: w.fx.owner.id, agentId: w.agentId });
  expect(row?.credentialId).not.toBeNull();
  // It fails: the rule, never another key.
  await w.fx.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
  await w.look();
  expect((await w.who("is it out")).reason).toBe("rule");
  expect(w.fx.provider.calls).toHaveLength(1);
});

test("the process that decides is open before the first doubt, closes as its agent leaves, and the next agent's opens", async () => {
  const w = await world();
  const opened = () => w.warms.filter((r) => decides(r) && !r.voice?.end);
  await w.look();
  await Bun.sleep(50);
  // A person alone with an agent: nothing is ever asked.
  expect(opened()).toHaveLength(0);
  await w.account(SECOND, w.fx.owner.id);
  const max = await bring(w, "Max", { brainAccountId: SECOND });
  await w.look();
  await w.until(() => opened().length === 1);
  w.run(listing('["a1"]'));
  await w.who("is it out");
  expect(opened()[0]).toMatchObject({ session: w.turns[0]?.session, model: "sonnet", account: OWNS });
  await w.join(w.bia.id);
  await voiceWarm(w.calls, { callId: w.call.id, agentId: w.agentId, system: "", end: true });
  await w.until(() => opened().length === 2);
  expect(w.warms.filter((r) => r.voice?.end).map((r) => r.session?.id)).toContain(w.turns[0]?.session.id as string);
  expect(opened()[1]).toMatchObject({ agent: { id: max }, account: SECOND });
});

test("an agent told to leave decides nothing more, though its seat still says it is here", async () => {
  const w = await world();
  await w.account(SECOND, w.fx.owner.id);
  const max = await bring(w, "Max", { brainAccountId: SECOND });
  await w.join(w.bia.id);
  const leaves = (agentId: string) => voiceWarm(w.calls, { callId: w.call.id, agentId, system: "", end: true });
  await w.look();
  await w.until(() => w.warms.some(decides));
  // Together: neither one's process opens again for the other.
  await leaves(w.agentId);
  await w.until(() => w.warms.filter(decides).length === 2);
  await leaves(max);
  await Bun.sleep(100);
  const open = new Set<string | undefined>();
  for (const { session, voice } of w.warms) voice?.end ? open.delete(session?.id) : open.add(session?.id);
  expect(w.warms.filter(decides).map((r) => r.agent?.id)).toEqual([w.agentId, max]);
  expect([...open]).toEqual([]);
  expect((await w.who("is it out")).reason).toBe("rule");
  expect(w.turns).toHaveLength(0);
});

/** The module as another process of the server has it: its own memory, the same database, pub/sub and computers. */
const otherProcess = async () => {
  const path = `../src/calls/voice-ai?${crypto.randomUUID()}`;
  return (await import(path)) as typeof import("../src/calls/voice-ai");
};
const openOn = (warms: Warm[]) => {
  const open = new Set<string | undefined>();
  for (const { session, voice } of warms) voice?.end ? open.delete(session?.id) : open.add(session?.id);
  return [...open];
};

test("the process that decides closes with its agent, whichever process of the server opened it", async () => {
  const w = await world();
  await w.join(w.bia.id);
  const other = await otherProcess();
  const offs = [shareCallAgents(w.fx.pubsub), other.shareCallAgents(w.fx.pubsub)];
  const at = { callId: w.call.id, agentId: w.agentId, system: "You talk in a call." };
  await voiceWarm(w.calls, at);
  await other.lookAtCallAis(w.calls, w.call.id);
  await w.until(() => w.warms.length === 2);
  expect(openOn(w.warms)).toHaveLength(2);
  await voiceWarm(w.calls, { ...at, end: true });
  await w.until(() => openOn(w.warms).length === 0);
  expect(openOn(w.warms)).toEqual([]);

  // Its seat still says it is here: the other process opens nothing for it, nor asks it.
  const asked = w.warms.length;
  await other.lookAtCallAis(w.calls, w.call.id);
  await Bun.sleep(100);
  expect(w.warms.slice(asked).filter((r) => !r.voice?.end)).toEqual([]);
  // Back in the call, it decides again there too.
  await voiceWarm(w.calls, at);
  await other.lookAtCallAis(w.calls, w.call.id);
  await w.until(() => w.warms.slice(asked).some(decides));
  expect(w.warms.slice(asked).some(decides)).toBe(true);
  for (const off of offs) off();
});

test("word that an agent left, heard after it came back: what speaks for it stays open, and it goes on deciding", async () => {
  const w = await world();
  await w.join(w.bia.id);
  const other = await otherProcess();
  const heard: (() => void)[] = [];
  let held = true;
  const slow: typeof w.fx.pubsub.subscribe = (topic, hear) =>
    w.fx.pubsub.subscribe(topic, (e) => void (held && e.left ? heard.push(() => hear(e)) : hear(e)));
  const offs = [shareCallAgents(w.fx.pubsub), other.shareCallAgents({ subscribe: slow })];
  const at = { callId: w.call.id, agentId: w.agentId, system: "You talk in a call." };
  const [call] = await w.fx.db.select().from(schema.calls).where(eq(schema.calls.id, w.call.id));
  if (!call) throw new Error("no call");
  const opened = () => openOn(w.warms).length;
  await voiceWarm(w.calls, at);
  await w.until(() => opened() === 1);
  await voiceWarm(w.calls, { ...at, end: true });
  await w.until(() => opened() === 0 && heard.length === 1);
  await other.ownVoiceWarm(w.calls, { ...at, call, meeting: null, seat: { ai: null, invitedByUserId: w.fx.owner.id } });
  await other.lookAtCallAis(w.calls, w.call.id);
  await w.until(() => opened() === 2);
  held = false;
  for (const hear of heard) hear();
  await Bun.sleep(50);
  expect(opened()).toBe(2);
  // It leaves for good: heard, wherever it is told so.
  await voiceWarm(w.calls, { ...at, end: true });
  await w.until(() => opened() === 0);
  expect(opened()).toBe(0);
  for (const off of offs) off();
});

test("the process that decides closes with its agent, though whoever opened it is gone", async () => {
  const w = await world();
  await w.join(w.bia.id);
  // A server that restarted since: nobody hears for it.
  const before = await otherProcess();
  await before.lookAtCallAis(w.calls, w.call.id);
  await w.until(() => w.warms.length === 1);
  const at = { callId: w.call.id, agentId: w.agentId, system: "You talk in a call." };
  // What speaks is known here, and closes too.
  await voiceWarm(w.calls, at);
  await w.until(() => w.warms.length === 2);
  await voiceWarm(w.calls, { ...at, end: true });
  await w.until(() => openOn(w.warms).length === 0);
  expect(openOn(w.warms)).toEqual([]);
});

test("a decision under way as its agent leaves opens nothing that nobody closes", async () => {
  const w = await world();
  await w.join(w.bia.id);
  w.run(listing('["a1"]'));
  const { hub } = w.calls;
  const status = hub?.status;
  let left: Promise<void> | undefined;
  // It leaves while the decision still looks for whose AI decides.
  if (hub)
    hub.status = async (id) => {
      left ??= voiceWarm(w.calls, { callId: w.call.id, agentId: w.agentId, system: "", end: true });
      await left;
      return (await status?.(id)) ?? null;
    };
  expect((await w.who("is it out")).reason).toBe("rule");
  expect(w.turns).toHaveLength(0);
});

test("the process that decides asks its computer to take no other one's place: only it knows what every process of the server opened", async () => {
  const w = await world();
  await w.join(w.bia.id);
  await w.look();
  await w.until(() => w.warms.length === 1);
  w.run(listing('["a1"]'));
  await w.who("is it out");
  await w.ask();
  expect(w.warms[0]?.voice).toMatchObject({ yields: true });
  expect(w.turns.map((t) => t.voice?.yields)).toEqual([true, undefined]);
  // No room there: the rule, at once.
  w.run(async () => failed("no_slot"));
  expect((await w.who("is it out")).reason).toBe("rule");
});

test("a computer's program too old to spare the processes that speak never decides: the rule, and it still answers", async () => {
  const w = await world();
  await w.join(w.bia.id);
  w.status.protocol = VOICE_YIELDS_PROTOCOL - 1;
  await w.look();
  expect(await w.who("is it out")).toEqual({ answer: [w.agentId], reason: "rule" });
  expect(w.warms).toHaveLength(0);
  expect(w.turns).toHaveLength(0);
  expect((await w.ask()).said).toBe("On it.");
  // Updated: it decides.
  w.status.protocol = VOICE_YIELDS_PROTOCOL;
  await w.look();
  w.run(listing('["a1"]'));
  expect((await w.who("is it out")).reason).toBe("plan 1");
});

test("a guest coming in during a decision: what opened after them stays, whatever the decision read before", async () => {
  const w = await world();
  await w.account(SECOND, w.fx.owner.id);
  const max = await bring(w, "Max", { brainAccountId: SECOND });
  let refuse!: () => void;
  const refused = new Promise<void>((resolve) => {
    refuse = resolve;
  });
  w.run(async (turn, io, n) => {
    if (!decides(turn)) return answers(turn, io, n);
    await refused;
    return failed("not_logged_in");
  });
  const deciding = w.who("is it out");
  await w.until(() => w.turns.length === 1);
  await w.fx.db.update(schema.calls).set({ freshAt: new Date() }).where(eq(schema.calls.id, w.call.id));
  await w.ask(w.fx.owner.id, { agentId: max });
  const spoke = w.turns.at(-1)?.session.id as string;
  refuse();
  expect((await deciding).reason).toBe("rule");
  await w.until(() => w.warms.some((r) => decides(r) && r.agent?.id === max));
  expect(w.warms.filter((r) => r.voice?.end).map((r) => r.session?.id)).not.toContain(spoke);
});

test("calls that ended with nobody told: what their computer closed by itself takes no room from later ones", async () => {
  const w = await world();
  w.run(listing('["a1"]'));
  let callId = w.call.id;
  const reasons: string[] = [];
  for (const minutes of [0, 1, 11, 11]) {
    setSystemTime(Date.now() + minutes * 60_000);
    if (minutes) {
      // No `end` of the call before ever came.
      await endCall(w.calls, callId, "empty");
      callId = (await startOrJoinCall(w.calls, w.fx.owner.id, w.fx.org.id, w.room.id)).call.id;
      await inviteAgent(w.calls, w.fx.owner.id, w.fx.org.id, callId, w.agentId);
    }
    await w.ask(w.fx.owner.id, { callId });
    reasons.push((await w.who("is it out", { callId })).reason);
  }
  // A minute later they may all still be open there.
  expect(reasons).toEqual(["plan 1", "rule", "plan 1", "plan 1"]);
});

test("in an outside meeting it is decided for who sent the agent, beside everyone's process and one member's", async () => {
  const w = await world({ lodi: true });
  await w.agentSet({ brain: "claude_code", brainAccountId: OWNS }, w.agentId);
  await sentOut(w, w.fx.owner.id);
  await w.look();
  await w.until(() => w.warms.some(decides));
  w.run(listing('["a1"]'));
  expect((await w.who("lodi is it out", { speaker: "Rui Dias" })).reason).toBe("plan 1");
  expect(w.turns[0]).toMatchObject({ account: OWNS, session: w.warms.find(decides)?.session });

  // The room's process, the newest member's and this one: another member's closes the member's before, never this one.
  const [row] = await w.fx.db.select().from(schema.callMeetings);
  const items = [w.fx.owner, w.bia].map(({ id, name }, n) => ({
    key: `p${n}`,
    name,
    userId: id,
    sure: "google" as const,
    here: true,
  }));
  await w.fx.db.update(schema.callMeetings).set({ people: { total: 2, fresh: true, items } });
  for (const by of [undefined, "p0", "p1"]) await w.ask(null, { speaker: `u:meet_${row?.id}`, ...(by ? { by } : {}) });
  const closed = () => w.warms.filter((r) => r.voice?.end).map((r) => r.session?.id);
  await w.until(() => closed().length > 0);
  expect(new Set(w.turns.map((t) => t.session.id)).size).toBe(4);
  expect(closed()).toEqual([w.turns[2]?.session.id as string]);
});

test("a computer keeps three processes for an agent's calls: the one that decides makes room, and waits for some", async () => {
  const w = await world({ lodi: true });
  await w.agentSet({ brain: "claude_code", brainAccountId: OWNS }, w.agentId);
  const cris = await addMember(w.fx.db, w.fx.org.id, "member", "Cris");
  await w.fx.db.insert(schema.channelMembers).values({ orgId: w.fx.org.id, channelId: w.room.id, userId: cris.id });
  for (const [id, person] of [
    [SECOND, cris],
    [BIAS, w.bia],
  ] as const) {
    await w.account(id, person.id);
    await w.fx.db
      .insert(schema.rightHandBrains)
      .values({ orgId: w.fx.org.id, userId: person.id, brain: "claude_code", brainAccountId: id });
    await w.join(person.id);
  }
  w.run(listing('["a1"]'));
  await w.ask(w.fx.owner.id);
  await w.ask(w.bia.id);
  expect((await w.who("is it out")).reason).toBe("plan 1");
  const deciding = w.turns.at(-1)?.session.id;
  const closed = () => w.warms.filter((r) => r.voice?.end).map((r) => r.session?.id as string);
  expect(closed()).toEqual([]);
  await w.ask(cris.id);
  await w.until(() => closed().length > 0);
  expect(closed()).toEqual([deciding as string]);
  expect((await w.who("is it out")).reason).toBe("rule");
  expect(w.turns.filter(decides)).toHaveLength(1);
  // Two of the three speak on, and the computer closed the other's by itself.
  setSystemTime(Date.now() + 6 * 60_000);
  await w.ask(w.fx.owner.id);
  await w.ask(w.bia.id);
  expect((await w.who("is it out")).reason).toBe("rule");
  setSystemTime(Date.now() + 6 * 60_000);
  expect((await w.who("is it out")).reason).toBe("plan 1");
});

// ── Before it speaks, and after ──────────────────────────────────────────────

test("warmed at the join and closed when it leaves: the same process its answers use", async () => {
  const w = await world();
  const warm = (more: object = {}) =>
    voiceWarm(w.calls, {
      callId: w.call.id,
      agentId: w.agentId,
      system: "You talk in a call.",
      own: "Who you are: Dev.",
      ...more,
    });
  await warm();
  await w.until(() => w.warms.length === 1);
  await w.ask();
  const [opened] = w.warms;
  const [turn] = w.turns;
  for (const key of ["kind", "session", "model", "account", "effort", "permissions", "agent"] as const)
    expect(opened?.[key] as unknown).toEqual(turn?.[key] as unknown);
  // The right hand's goes out under its own id, as its turns do.
  expect([opened, turn].map((r) => r && isLockedTurn(r))).toEqual([true, true]);
  expect(opened?.voice).toEqual({ callId: w.call.id, system: turn?.voice?.system as string });
  await leaveCall(w.calls, w.fx.owner.id, w.fx.org.id, w.call.id);
  await warm({ end: true });
  await w.until(() => w.warms.length === 2);
  expect(w.warms[1]).toMatchObject({ session: opened?.session, voice: { callId: w.call.id, end: true } });
});

test("a guest coming in: it answers from a process that never heard what was said before, and the old one closes", async () => {
  const w = await world();
  await w.ask();
  await w.ask();
  const session = (n: number) => w.turns[n]?.session.id;
  expect(session(1)).toBe(session(0) as string);
  await w.fx.db.update(schema.calls).set({ freshAt: new Date() }).where(eq(schema.calls.id, w.call.id));
  await w.ask();
  expect(session(2)).not.toBe(session(0) as string);
  await w.until(() => w.warms.length === 1);
  expect(w.warms).toEqual([
    expect.objectContaining({
      session: expect.objectContaining({ id: session(0) }),
      voice: expect.objectContaining({ callId: w.call.id, end: true }),
    }),
  ]);
  await w.ask();
  expect(session(3)).toBe(session(2) as string);
});

test("an agent that left while its computer was coming back opens nothing there", async () => {
  const w = await world();
  w.status.online = false;
  w.status.standby = true;
  const at = { callId: w.call.id, agentId: w.agentId, system: "You talk in a call." };
  await voiceWarm(w.calls, at);
  await w.until(() => w.woken.length > 0);
  await voiceWarm(w.calls, { ...at, end: true });
  await Bun.sleep(100);
  w.status.online = true;
  w.status.standby = false;
  await Bun.sleep(400);
  expect(w.warms.filter((r) => !r.voice?.end)).toEqual([]);
});

test("a process opened before the switch was turned off is still closed when its agent leaves", async () => {
  const w = await world();
  const at = { callId: w.call.id, agentId: w.agentId, system: "You talk in a call." };
  await voiceWarm(w.calls, at);
  await w.until(() => w.warms.length === 1);
  forgetVoiceConfig();
  const config = await w.voice.config();
  w.voice.config = async () => ({ ...config, ownAiOrgs: [] });
  await voiceWarm(w.calls, { ...at, end: true });
  await w.until(() => w.warms.length === 2);
  expect(w.warms[1]).toMatchObject({ session: w.warms[0]?.session, voice: { end: true } });
});

test("a warm that can't be done says nothing on the call", async () => {
  const w = await world();
  w.status.paused = { until: null, timezone: null };
  await voiceWarm(w.calls, { callId: w.call.id, agentId: w.agentId, system: "You talk in a call." });
  await Bun.sleep(100);
  expect(w.warms).toHaveLength(0);
  expect(await w.seat()).toBeNull();
});

// ── After the call ───────────────────────────────────────────────────────────

const WORDS = "we looked at the deploy that failed last night and agreed what to do next about it";
const RECAP = {
  actionItems: [{ at: "0:05", text: "Write the rollback steps", owner: "u1", due: null }],
  decisions: [{ at: "0:00", text: "Ship on Friday" }],
  sections: [{ at: "0:00", title: "The deploy", text: "It failed at night." }],
};
const SERVER_KEY = "server-key-not-real";
/** What this server pays for, there in every test after a call: nothing may reach it. */
const paid = (model: string) => ({
  endpoint: { style: "openai" as const, baseURL: "https://api.example.com" },
  apiKey: SERVER_KEY,
  model,
  prices: endpointPricesFromUsd({ input: 1, output: 1 }),
});

/** The call over with enough said, and its recap's job run as the worker does (`claim`: as many attempts as it has). */
async function after(
  w: Awaited<ReturnType<typeof world>>,
  speakers: string[] = Array.from({ length: 3 }, () => `u:${w.fx.owner.id}`),
) {
  const { db } = w.fx;
  const calls = { ...w.calls, serverModel: paid("small"), talkModel: paid("strong") };
  await applyVoiceEvents(calls, [
    {
      id: crypto.randomUUID(),
      type: "utterances",
      callId: w.call.id,
      items: speakers.map((speaker, n) => ({
        speaker,
        startMs: n * 5000,
        endMs: n * 5000 + 4000,
        text: WORDS,
        lang: "en",
      })),
    },
  ]);
  await db
    .update(schema.callParticipants)
    .set({ joinedAt: new Date() })
    .where(isNull(schema.callParticipants.joinedAt));
  await endCall(calls, w.call.id, "empty");
  const handlers = createJobHandlers({ ...w.fx.jobDeps, calls } as never);
  const key = eq(schema.outbox.dedupeKey, `call.recap:${w.call.id}`);
  const job = async () => (await db.select().from(schema.outbox).where(key))[0];
  /** Its next run, now: how long after it the one after comes, or null when it is over. */
  const run = async () => {
    await db
      .update(schema.outbox)
      .set({ nextAttemptAt: new Date(0) })
      .where(key);
    const at = Date.now();
    await processOutbox(db, { "call.recap": handlers["call.recap"] as never }, { workerId: "recap" });
    const next = await job();
    return next?.status === "pending" ? next.nextAttemptAt.getTime() - at : null;
  };
  const card = async () => {
    const [row] = await db
      .select({ meta: schema.messages.meta })
      .from(schema.messages)
      .innerJoin(schema.calls, eq(schema.calls.recapMessageId, schema.messages.id))
      .where(eq(schema.calls.id, w.call.id));
    return callRecapOf(row?.meta as Record<string, unknown>);
  };
  const ended = (ago: number) =>
    db
      .update(schema.calls)
      .set({ endedAt: new Date(Date.now() - ago) })
      .where(eq(schema.calls.id, w.call.id));
  return { run, card, job, ended };
}
const HOUR = 3600_000;

test("the recap is written on the plan of an agent of the call, in one locked turn of its own that is closed after", async () => {
  const w = await world();
  await w.ask();
  const spoken = w.turns[0]?.session.id;
  w.run(async (_, io) => {
    await io.event({ type: "usage", input: 900, output: 70, source: "plan" });
    return done(JSON.stringify(RECAP));
  });
  const recap = await after(w);
  expect(await recap.run()).toBeNull();
  expect(await recap.card()).toMatchObject({
    state: "posted",
    decisions: ["Ship on Friday"],
    actionItems: [{ text: "Write the rollback steps", owner: { kind: "person", id: w.fx.owner.id } }],
  });
  const turn = w.turns[1];
  expect(turn).toMatchObject({ account: OWNS, permissions: { mode: "chat" }, mcp: { token: "" }, inCall: true });
  expect(turn?.session.id).not.toBe(spoken as string);
  expect(turn?.voice?.system).toContain("You write the recap of a call");
  expect(turn?.voice?.messages[0]?.content).toContain(`[0:10] u1 ${w.fx.owner.name}: ${WORDS}`);
  expect(turn?.voice?.notes).toContain('"actionItems"');
  await w.until(() => w.warms.some((r) => r.session?.id === turn?.session.id && r.voice?.end === true));
  expect(w.warms.at(-1)).toMatchObject({ session: { id: turn?.session.id }, voice: { end: true } });
  await w.until(async () => (await w.usage()).length > 1);
  expect((await w.usage()).filter((u) => u.outputTokens === 70)).toMatchObject([
    { agentId: w.agentId, billedTo: "plan", brainAccountId: OWNS, costNanoUsd: 0 },
  ]);
  expect(w.fx.provider.calls).toHaveLength(0);
});

test("a recap due while an admin has every agent paused is written all the same: no agent acts in it", async () => {
  const w = await world();
  w.run(async () => done(JSON.stringify(RECAP)));
  const recap = await after(w);
  await pauseAgents({ db: w.fx.db, pubsub: w.fx.pubsub }, w.fx.owner.id, w.fx.org.id);
  expect(await recap.run()).toBeNull();
  expect(await recap.card()).toMatchObject({ state: "posted", decisions: ["Ship on Friday"] });
  expect(w.turns).toHaveLength(1);

  const key = await world({ reply: () => ({ chunks: [JSON.stringify(RECAP)] }) });
  await key.onKey();
  const onKey = await after(key);
  await pauseAgents({ db: key.fx.db, pubsub: key.fx.pubsub }, key.fx.owner.id, key.fx.org.id);
  expect(await onKey.run()).toBeNull();
  expect(await onKey.card()).toMatchObject({ state: "posted", decisions: ["Ship on Friday"] });
  expect(key.fx.provider.calls).toHaveLength(1);
});

test("an answer that isn't the card's JSON is asked for once more; still not, the job tries again and then gives up", async () => {
  const w = await world();
  w.run(async (_, __, n) => done(n === 0 ? '{"actionItems": []}' : `\`\`\`json\n${JSON.stringify(RECAP)}\n\`\`\``));
  const recap = await after(w);
  expect(await recap.run()).toBeNull();
  expect((await recap.card())?.state).toBe("posted");
  expect(w.turns).toHaveLength(2);
  expect(w.turns[1]?.voice?.notes).toContain("Your last answer was not that JSON object");
  await f?.close();

  // A field nobody asked for costs no other turn.
  const more = await world();
  more.run(async () => done(JSON.stringify({ ...RECAP, title: "The standup" })));
  const fuller = await after(more);
  expect(await fuller.run()).toBeNull();
  expect((await fuller.card())?.state).toBe("posted");
  expect(more.turns).toHaveLength(1);
  await f?.close();

  const bad = await world();
  bad.run(async () => done("Here is your recap!"));
  const never = await after(bad);
  for (let i = 0; i < 3; i++) expect(await never.run()).toBeGreaterThan(0);
  expect((await never.card())?.state).toBe("writing");
  expect(await never.run()).toBeNull();
  expect(await never.card()).toMatchObject({ state: "failed" });
  expect(await never.card()).not.toHaveProperty("ai");
  expect(bad.turns).toHaveLength(8);
  expect(bad.fx.provider.calls).toHaveLength(0);
});

test("the recap on the workspace's key: with the card's schema, more room the second time, on the agent's model", async () => {
  let n = 0;
  const w = await world({ reply: () => ({ chunks: [n++ === 0 ? '{"actionItems"' : JSON.stringify(RECAP)] }) });
  await w.onKey();
  const recap = await after(w);
  expect(await recap.run()).toBeNull();
  expect((await recap.card())?.state).toBe("posted");
  expect(w.fx.provider.calls.map((c) => c.request.maxTokens)).toEqual([8000, 16_000]);
  expect(w.fx.provider.calls[0]?.request.outputSchema).toMatchObject({ required: expect.any(Array) });
  expect(w.fx.provider.calls.some((c) => c.apiKey === SERVER_KEY)).toBe(false);
  await w.until(async () => (await w.usage()).length === 2);
  expect((await w.usage()).every((u) => u.credentialId !== null && u.costNanoUsd > 0)).toBe(true);
});

/** Another agent of the call, on the workspace's key. */
const onKeyToo = (w: Awaited<ReturnType<typeof world>>) =>
  bring(w, "Writer", { brain: "model", brainAccountId: null, machineId: null });

test("the next agent of the call writes it when the first one's AI can't", async () => {
  const w = await world({ reply: () => ({ chunks: [JSON.stringify(RECAP)] }) });
  const second = await onKeyToo(w);
  w.status.executors = { detectedAt: new Date().toISOString() };
  const recap = await after(w);
  expect(await recap.run()).toBeNull();
  expect((await recap.card())?.state).toBe("posted");
  expect((await w.usage())[0]?.agentId).toBe(second);
});

test("an agent whose AI fails doesn't end the wait for another's, nor is it asked for ever meanwhile", async () => {
  const w = await world({ reply: () => ({ chunks: ["Here is your recap!"] }) });
  await onKeyToo(w);
  w.run(async (_, io) => {
    await io.event({ type: "limit", resetsAt: RESETS });
    return failed("plan_limit");
  });
  const recap = await after(w);
  for (let i = 0; i < 7; i++) expect(await recap.run()).toBeGreaterThan(0);
  expect((await recap.job())?.attempts).toBe(0);
  expect(await recap.card()).toMatchObject({ state: "writing", ai: { agentId: w.agentId, code: "limit" } });
  // Twice a try, and as many tries as the job has of its own.
  expect(w.fx.provider.calls).toHaveLength(8);
  clearPlanLimits();
  w.run(async () => done(JSON.stringify(RECAP)));
  expect(await recap.run()).toBeNull();
  expect((await recap.card())?.state).toBe("posted");
});

test("the switch never read since the server started: the recap waits for it, and is the server's to write where it says so", async () => {
  const w = await world({ config: { ownAiOrgs: [] }, reply: () => ({ chunks: [JSON.stringify(RECAP)] }) });
  await w.onKey();
  await w.agentSet({ credentialId: null });
  await w.fx.db.delete(schema.providerCredentials);
  const recap = await after(w);
  forgetVoiceConfig();
  const { config } = w.voice;
  w.voice.config = async () => {
    throw new Error("no answer");
  };
  expect(await recap.run()).toBeGreaterThan(0);
  expect(await recap.card()).toMatchObject({ state: "writing" });
  expect(w.fx.provider.calls).toHaveLength(0);
  w.voice.config = config;
  expect(await recap.run()).toBeNull();
  expect((await recap.card())?.state).toBe("posted");
});

test("no agent of the call has an AI: the card is finished at once and says why, with all the rest there", async () => {
  const w = await world({ platform: { resolve: async () => ({ apiKey: SERVER_KEY }) } });
  await w.onKey();
  await w.agentSet({ credentialId: null });
  await w.fx.db.delete(schema.providerCredentials);
  const recap = await after(w);
  const before = await recap.card();
  expect(await recap.run()).toBeNull();
  expect(await recap.card()).toEqual({
    ...(before as NonNullable<typeof before>),
    state: "failed",
    ai: { agentId: w.agentId, code: "no_ai", reason: "no_key" },
  });
  expect((await recap.job())?.status).toBe("done");
  expect(w.fx.provider.calls).toHaveLength(0);
});

test("at a limit that resets the recap waits for it and says so; one that resets days later is given up at once", async () => {
  const w = await world();
  w.run(async (_, io) => {
    await io.event({ type: "limit", resetsAt: RESETS });
    return failed("plan_limit");
  });
  const recap = await after(w);
  const ai = { agentId: w.agentId, code: "limit", reason: "plan_limit", resetsAt: RESETS };
  for (let i = 0; i < 6; i++) expect(await recap.run()).toBeGreaterThan(0);
  expect(await recap.card()).toMatchObject({ state: "writing", ai });
  // Asked once: its plan isn't tried again before it resets, and no attempt is spent.
  expect(w.turns).toHaveLength(1);
  expect((await recap.job())?.attempts).toBe(0);
  // Given up on for another reason: the limit it waited for isn't why.
  const { db } = w.fx;
  const [kept] = await db.select().from(schema.messages).where(sql`${schema.messages.meta} ? 'callRecap'`);
  await failCallRecap(w.calls, w.call.id);
  expect(await recap.card()).toMatchObject({ state: "failed" });
  expect(await recap.card()).not.toHaveProperty("ai");
  await db
    .update(schema.messages)
    .set({ meta: kept?.meta })
    .where(eq(schema.messages.id, kept?.id as string));
  clearPlanLimits();
  w.run(async () => done(JSON.stringify(RECAP)));
  expect(await recap.run()).toBeNull();
  expect((await recap.card())?.state).toBe("posted");
  expect(await recap.card()).not.toHaveProperty("ai");
  await f?.close();
  clearPlanLimits();

  const far = await world();
  const later = new Date(Date.now() + 72 * HOUR).toISOString();
  far.run(async (_, io) => {
    await io.event({ type: "limit", resetsAt: later });
    return failed("plan_limit");
  });
  const never = await after(far);
  expect(await never.run()).toBeNull();
  expect(await never.card()).toMatchObject({ state: "failed", ai: { code: "limit", resetsAt: later } });
});

test("a computer asleep or updating is woken and waited for, within its hours", async () => {
  const w = await world();
  w.status.online = false;
  w.status.standby = true;
  w.run(async () => done(JSON.stringify(RECAP)));
  const recap = await after(w);
  w.woken.length = 0;
  const next = await recap.run();
  expect(next).toBeGreaterThan(10_000);
  expect(next).toBeLessThan(60_000);
  expect(w.woken).toContain("call");
  expect(await recap.card()).toMatchObject({ state: "writing" });
  expect(await recap.card()).not.toHaveProperty("ai");
  w.status.online = true;
  w.status.kind = "managed";
  w.status.protocol = VOICE_BRAIN_PROTOCOL - 1;
  expect(await recap.run()).toBeGreaterThan(0);
  await recap.ended(HOUR);
  expect(await recap.run()).toBeGreaterThan(5 * 60_000);
  await recap.ended(7 * HOUR);
  expect(await recap.run()).toBeNull();
  expect((await recap.card())?.state).toBe("failed");
  expect(w.turns).toHaveLength(0);
});

test("an agent whose plan answers its owner alone writes it when the owner was there, whoever brought the agent", async () => {
  const w = await world();
  await w.join(w.bia.id);
  await w.fx.db
    .update(schema.callParticipants)
    .set({ invitedByUserId: w.bia.id })
    .where(eq(schema.callParticipants.agentId, w.agentId));
  w.run(async () => done(JSON.stringify(RECAP)));
  const recap = await after(w);
  expect(await recap.run()).toBeNull();
  expect((await recap.card())?.state).toBe("posted");
  expect(w.turns.map((t) => t.account)).toEqual([OWNS]);
  await f?.close();

  // The owner's plan comes back in a while: waited for, though the first person asked for gets nothing of it.
  const later = await world();
  await later.join(later.bia.id);
  await later.fx.db
    .update(schema.callParticipants)
    .set({ invitedByUserId: later.bia.id })
    .where(eq(schema.callParticipants.agentId, later.agentId));
  later.run(async (_, io) => {
    await io.event({ type: "limit", resetsAt: RESETS });
    return failed("plan_limit");
  });
  const waited = await after(later);
  expect(await waited.run()).toBeGreaterThan(0);
  expect(await waited.card()).toMatchObject({ state: "writing", ai: { code: "limit", resetsAt: RESETS } });
  clearPlanLimits();
  later.run(async () => done(JSON.stringify(RECAP)));
  expect(await waited.run()).toBeNull();
  expect((await waited.card())?.state).toBe("posted");
  await f?.close();
  clearPlanLimits();

  // Gone before the agent came: the call it was in is none of theirs.
  const gone = await world();
  await gone.join(gone.bia.id);
  const { callParticipants } = schema;
  await gone.fx.db
    .update(callParticipants)
    .set({ invitedByUserId: gone.bia.id })
    .where(eq(callParticipants.agentId, gone.agentId));
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);
  await gone.fx.db
    .update(callParticipants)
    .set({ state: "left", joinedAt: ago(20), leftAt: ago(10) })
    .where(eq(callParticipants.userId, gone.fx.owner.id));
  const never = await after(
    gone,
    [0, 1, 2].map(() => `u:${gone.bia.id}`),
  );
  expect(await never.run()).toBeNull();
  expect(await never.card()).toMatchObject({ state: "failed", ai: { code: "not_yours" } });
  expect(gone.turns).toHaveLength(0);
});

test("Lodi writes it on the plan of someone it answered, never of someone who was only there", async () => {
  const lodis = async (answered: boolean, limited = false) => {
    const w = await world({ lodi: true });
    const { callParticipants, machineAccounts, rightHandBrains } = schema;
    await w.agentSet({ brain: "model", brainAccountId: null, credentialId: null }, w.agentId);
    await w.fx.db.delete(schema.providerCredentials);
    await w.fx.db.update(machineAccounts).set({ shared: false });
    await w.fx.db
      .insert(rightHandBrains)
      .values({ orgId: w.fx.org.id, userId: w.fx.owner.id, brain: "claude_code", brainAccountId: OWNS });
    await w.join(w.bia.id);
    await w.fx.db
      .update(callParticipants)
      .set({ invitedByUserId: w.bia.id })
      .where(eq(callParticipants.agentId, w.agentId));
    w.run(async (_, io) => {
      if (!limited) return done(JSON.stringify(RECAP));
      await io.event({ type: "limit", resetsAt: RESETS });
      return failed("plan_limit");
    });
    const [bia, owner, lodi] = [`u:${w.bia.id}`, `u:${w.fx.owner.id}`, `a:${w.agentId}`];
    const recap = await after(w, [owner, bia, lodi, ...(answered ? [owner, lodi] : [bia])]);
    expect((await recap.run()) !== null).toBe(limited);
    const state = (await recap.card())?.state;
    const accounts = w.turns.map((t) => t.account);
    await f?.close();
    f = undefined;
    return { state, accounts };
  };
  expect(await lodis(false)).toEqual({ state: "failed", accounts: [] });
  expect(await lodis(true)).toEqual({ state: "posted", accounts: [OWNS] });
  // Whoever brought it has no AI, and the one it answered is at a limit that resets: waited for.
  expect(await lodis(true, true)).toEqual({ state: "writing", accounts: [OWNS] });
  clearPlanLimits();
});

test("a CLI that takes the prompt as one argument reads a long call in parts it can take, to its last line", async () => {
  const w = await world();
  await w.agentSet({ brain: "cursor", brainAccountId: null, brainModel: null });
  w.status.executors = { ...w.status.executors, cursor: { version: "2026.11.01", loggedIn: true } } as never;
  const entries = <T extends object>(n: number, entry: T) =>
    Array.from({ length: n }, () => ({ at: "0:05", ...entry }));
  w.run(async (_, __, n) =>
    done(
      JSON.stringify({
        actionItems: entries(35, { text: `Item of part ${n + 1}`, owner: null, due: null }),
        decisions: entries(1, { text: `Decision of part ${n + 1}` }),
        sections: entries(8, { title: `Part ${n + 1}`, text: "Said." }),
      }),
    ),
  );
  await applyVoiceEvents(w.calls, [
    {
      id: crypto.randomUUID(),
      type: "utterances",
      callId: w.call.id,
      items: Array.from({ length: 100 }, (_, n) => ({
        speaker: `u:${w.fx.owner.id}`,
        startMs: 20_000 + n * 5000,
        endMs: 24_000 + n * 5000,
        text: `${"ação ".repeat(300)}line ${n}.`,
        lang: "pt",
      })),
    },
  ]);
  const recap = await after(w);
  expect(await recap.run()).toBeNull();
  const read = () =>
    w.turns.map((t) => ({ said: t.voice?.messages[0]?.content ?? "", all: `${t.voice?.system}${t.voice?.notes}` }));
  const lines = () => read().flatMap((r) => [...r.said.matchAll(/line (\d+)\./g)].map((m) => Number(m[1])));
  const every = Array.from({ length: 100 }, (_, n) => n);
  expect(w.turns.map((t) => t.kind)).toEqual(["cursor", "cursor"]);
  expect(lines()).toEqual(every);
  for (const [i, r] of read().entries()) {
    expect(Buffer.byteLength(r.said + r.all)).toBeLessThan(120_000);
    expect(r.said).toStartWith("Names and products: ");
    expect(r.all).toContain(`part ${i + 1} of 2`);
  }
  const card = await recap.card();
  expect(card?.decisions).toEqual(["Decision of part 1", "Decision of part 2"]);
  const from = (texts: string[] | undefined, part: number) => texts?.filter((t) => t.endsWith(`art ${part}`)).length;
  expect(
    [1, 2].map((p) =>
      from(
        card?.sections.map((s) => s.title),
        p,
      ),
    ),
  ).toEqual([4, 4]);
  expect(
    [1, 2].map((p) =>
      from(
        card?.actionItems.map((a) => a.text),
        p,
      ),
    ),
  ).toEqual([20, 20]);

  // On Windows the whole command line is far shorter, counted in characters.
  await w.fx.db
    .update(schema.messages)
    .set({
      meta: sql`jsonb_set(${schema.messages.meta}, '{callRecap,state}', '"writing"')`,
    })
    .where(sql`${schema.messages.meta} ? 'callRecap'`);
  await w.fx.db.update(schema.outbox).set({ status: "pending" }).where(eq(schema.outbox.kind, "call.recap"));
  w.turns.length = 0;
  w.status.os = "windows";
  expect(await recap.run()).toBeNull();
  expect(w.turns.length).toBeGreaterThan(5);
  expect(lines()).toEqual(every);
  for (const r of read()) expect((r.said + r.all).length).toBeLessThan(24_000);
});

/** Work asked for out loud, done as the worker does it: what the call hears of it. */
async function worked(w: Awaited<ReturnType<typeof world>>) {
  await voiceHandoff(w.calls, {
    callId: w.call.id,
    agentId: w.agentId,
    speaker: `u:${w.fx.owner.id}`,
    text: "Check the deploy, please.",
  });
  const machines = w.calls.hub;
  await drainOutbox(w.fx.db, createJobHandlers({ ...w.fx.jobDeps, machines, calls: w.calls } as never));
  return w.voice.said.map((s) => s.text);
}

test("work asked for out loud is answered on the agent's own AI too, on the server's key only where the switch says so", async () => {
  const keyless = async (config: Partial<VoiceServiceConfig> = {}) => {
    const w = await world({
      config,
      platform: { resolve: async () => ({ apiKey: SERVER_KEY }) },
      reply: () => ({ chunks: ["It is out."] }),
    });
    await w.fx.db.update(schema.agents).set({ credentialId: null });
    await w.fx.db.delete(schema.providerCredentials);
    return w;
  };
  const none = await keyless();
  await none.onKey();
  expect(await worked(none)).toEqual([expect.stringContaining("sem uma IA")]);
  expect(none.fx.provider.calls).toHaveLength(0);
  await f?.close();

  // Its plan at its limit, with a workspace that lets the API go on: there is no key of its own to go on with.
  const limited = await keyless();
  await setPlanKeyFallback(limited.fx.db, limited.fx.owner.id, limited.fx.org.id, true);
  limited.run(async (_, io) => {
    await io.event({ type: "limit", resetsAt: RESETS });
    return failed("plan_limit");
  });
  expect(await limited.ask()).toMatchObject({ ai: "limit" });
  expect(await worked(limited)).toEqual([expect.stringContaining("chegou ao limite")]);
  expect(limited.fx.provider.calls).toHaveLength(0);
  clearPlanLimits();
  await f?.close();

  const own = await world({ reply: () => ({ chunks: ["It is out."] }) });
  await own.onKey();
  expect(await worked(own)).toContain("It is out.");
  await f?.close();

  const off = await keyless({ ownAiOrgs: [] });
  await off.onKey();
  expect(await worked(off)).toContain("It is out.");
  expect(off.fx.provider.calls[0]?.apiKey).toBe(SERVER_KEY);
});

test("with the switch on, nothing an agent answers or writes in a call reaches a key this server pays for", async () => {
  const breaks: [string, (w: Awaited<ReturnType<typeof world>>) => unknown][] = [
    ["fine", () => {}],
    ["an error", (w) => w.run(async () => failed("claude_failed"))],
    ["a refusal", (w) => w.run(async () => failed("not_logged_in"))],
    ["a limit", (w) => w.run(async () => failed("plan_limit"))],
    ["silence", (w) => w.run((_, io) => canceled(io.signal))],
    ["cut midway", (w) => w.run(async (_, io) => io.say("It is").then(() => failed("claude_failed")))],
    ["a computer gone", (w) => (w.status.online = false)],
    ["an old program", (w) => (w.status.protocol = 1)],
    ["no AI", (w) => w.onKey()],
    [
      "the switch never read",
      async (w) => {
        await w.onKey();
        forgetVoiceConfig();
        w.voice.config = async () => {
          throw new Error("no answer");
        };
      },
    ],
  ];
  for (const outside of [false, true])
    for (const [name, broken] of breaks) {
      const w = await world({ platform: { resolve: async () => ({ apiKey: SERVER_KEY }) } });
      // The workspace has no key of its own: whatever a model is called with here is the server's.
      await w.fx.db.update(schema.agents).set({ credentialId: null });
      await w.fx.db.delete(schema.providerCredentials);
      Object.assign(w.calls, { serverModel: paid("small"), talkModel: paid("strong") });
      if (outside) await sentOut(w, w.fx.owner.id);
      await broken(w);
      await w.ask();
      await w.ask();
      w.calls.voiceDeadlines = { ...w.calls.voiceDeadlines, who: 200 };
      for (const line of ["is it out", "dev is it out"]) await w.who(line).catch(() => {});
      if (!outside) await worked(w);
      const recap = await after(w);
      await recap.run();
      expect({ name, outside, calls: w.fx.provider.calls.length }).toEqual({ name, outside, calls: 0 });
      clearPlanLimits();
      await f?.close();
      f = undefined;
    }
}, 60_000);

// ── The switch ───────────────────────────────────────────────────────────────

test("agents answer on their own AI where the switch lists the workspace or was never read, on the server's where it says so", async () => {
  const asked = async (config: Partial<VoiceServiceConfig>, broken = false) => {
    const w = await world({ config, reply: () => ({ chunks: ["Served."] }) });
    forgetVoiceConfig();
    if (broken)
      w.voice.config = async () => {
        throw new Error("no answer");
      };
    const { said } = await w.ask();
    await f?.close();
    f = undefined;
    return said;
  };
  expect(await asked({ ownAiOrgs: [] })).toBe("Served.");
  expect(await asked({ ownAiOrgs: "all" })).toBe("On it.");
  expect(await asked({ ownAiOrgs: ["another workspace"] })).toBe("Served.");
  expect(await asked({ ownAiOrgs: undefined })).toBe("Served.");
  // Never read: nothing says the server's key may answer.
  expect(await asked({ ownAiOrgs: "all" }, true)).toBe("On it.");
});

test("back on the server's key, what its own AI left on its seat goes, and warming does nothing", async () => {
  const w = await world({ reply: () => ({ chunks: ["Served."] }) });
  w.status.paused = { until: null, timezone: null };
  await w.ask();
  expect(await w.seat()).toMatchObject({ code: "offline" });
  forgetVoiceConfig();
  const config = await w.voice.config();
  w.voice.config = async () => ({ ...config, ownAiOrgs: [] });
  expect(await w.ask()).toMatchObject({ said: "Served." });
  await w.until(async () => (await w.seat()) === null);
  expect(await w.seat()).toBeNull();
  await voiceWarm(w.calls, { callId: w.call.id, agentId: w.agentId, system: "You talk in a call." });
  await Bun.sleep(50);
  expect(w.warms).toHaveLength(0);
});

test("with the switch's list empty, a whole call asks nothing of the agent's computer", async () => {
  const w = await world({ config: { ownAiOrgs: [] }, reply: () => ({ chunks: ["Served."] }) });
  const asked: string[] = [];
  w.calls.hub = new Proxy({} as NonNullable<typeof w.calls.hub>, {
    get: (_, op) => async () => void asked.push(String(op)),
  });
  const at = { callId: w.call.id, agentId: w.agentId, system: "You talk in a call." };
  await voiceWarm(w.calls, { ...at, own: "Who you are: Dev." });
  expect(await w.ask()).toMatchObject({ said: "Served." });
  await w.join(w.bia.id);
  await w.look();
  await voiceWarm(w.calls, { ...at, end: true });
  await Bun.sleep(100);
  expect(asked).toEqual([]);
  expect(await w.seat()).toBeNull();
});
