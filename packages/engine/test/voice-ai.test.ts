import { afterEach, expect, test } from "bun:test";
import {
  brainTopic,
  createFakeVoiceService,
  type FakeVoiceService,
  type MachineRequest,
  VOICE_BRAIN_PROTOCOL,
  type VoiceServiceConfig,
  type WireBrainEvent,
} from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { usdToNanoUsd } from "@agenteschat/providers";
import {
  applyVoiceEvents,
  brainSessionId,
  CALL_AI_JOB,
  type CallAgentAi,
  type CallsEngine,
  clearPlanLimits,
  createChannel,
  createJobHandlers,
  drainOutbox,
  forgetVoiceConfig,
  insertMessage,
  inviteAgent,
  isLockedTurn,
  leaveCall,
  lookAtCallAis,
  MachineDroppedError,
  type MachineHub,
  MachineOfflineError,
  MachineRequestError,
  type MachineStatus,
  openDm,
  RIGHT_HAND,
  setPersonLimits,
  setPlanKeyFallback,
  setSurface,
  startOrJoinCall,
  type VoiceAiDeps,
  voiceReply,
  voiceWarm,
  voiceWho,
  WHO_SYSTEM,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/** ADR 0298: an agent in a call speaks on its own AI, on a hub that answers as a computer does. */

let f: Fixture | undefined;
afterEach(async () => {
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
    protocol: VOICE_BRAIN_PROTOCOL,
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
    protocol: VOICE_BRAIN_PROTOCOL,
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
    call: async (id: string, request: MachineRequest, opts: { signal?: AbortSignal } = {}) => {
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
    voiceDeadlines: { open: 150, first: 300, each: 600, gap: 100, back: 60 },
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
    say: "I can't answer yet: my AI is disconnected.",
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

test("at its limit with no other account: the workspace's key where it chose that, else when it resets", async () => {
  const w = await world({ reply: () => ({ chunks: ["From the key."] }) });
  w.run(async (_, io) => {
    await io.event({ type: "limit", resetsAt: RESETS });
    return failed("plan_limit");
  });
  const refused = await w.ask();
  expect(refused).toMatchObject({ ai: "limit", forYou: false, say: expect.stringContaining("reached its limit") });
  expect(await w.seat()).toEqual({ code: "limit", reason: "plan_limit", resetsAt: RESETS });
  await setPlanKeyFallback(w.fx.db, w.fx.owner.id, w.fx.org.id, true);
  await w.look();
  expect(await w.seat()).toBeNull();
  expect(await w.ask()).toEqual({ said: "From the key.", cost: 0 });
  expect(w.turns).toHaveLength(1);
});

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
  const w = await world({
    reply: (request) => ({ chunks: [request.system === WHO_SYSTEM ? '{"answer": ["a1"]}' : "Yes."] }),
  });
  await w.join(w.bia.id);
  const [me] = await w.fx.db.select().from(schema.agents).where(eq(schema.agents.id, w.agentId));
  const name = me?.name as string;
  const who = async (speaker: string, turn: string) =>
    (
      await voiceWho(w.calls, {
        callId: w.call.id,
        agentId: w.agentId,
        speaker,
        turn,
        recent: [],
        agents: [{ agentId: w.agentId, name, role: "Engineer" }],
        people: [w.fx.owner.name, w.bia.name],
      })
    ).answer;
  expect(await who(w.bia.name, "is the site up")).toEqual([]);
  expect(await who(w.bia.name, `${name.toLowerCase()} is the site up`)).toEqual([w.agentId]);
  expect(await who(w.fx.owner.name, "is the site up")).toEqual([w.agentId]);
  // Nobody here by that name: nothing says it can't.
  expect(await who("Someone else", "is the site up")).toEqual([w.agentId]);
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

// ── The switch ───────────────────────────────────────────────────────────────

test("agents answer on their own AI only where the switch lists the workspace: with no list or no answer, nobody's do", async () => {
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
  expect(await asked({ ownAiOrgs: "all" }, true)).toBe("Served.");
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
