import { afterEach, describe, expect, test } from "bun:test";
import { createMemoryRateLimiter } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import {
  type ApprovalsLevel,
  addChannelMember,
  createAgent,
  createApprovalRequestToolSource,
  createRoutine,
  createScheduleToolSource,
  decideApproval,
  executeRoutineRun,
  getRoutineView,
  grantScopes,
  insertMessage,
  type RoutineBrief,
  receiveRoutineHook,
  runAuthorityById,
  type ToolContext,
  type ToolDefinition,
  type ToolSource,
  takeOverRoutine,
  updateAgent,
  updateRoutine,
} from "../src";
import { OUTSIDE_REFUSAL, outsideFed, outsideText, REFUSALS } from "../src/tools/run-policy";
import { addMember, type Fixture, SECRET, setup } from "./fixtures";
import { agentRunRow, routineDeps } from "./routine-fixtures";

// A support agent's routine is fed by a webhook a chat desk calls with what customers write. Whatever a customer
// writes, it may answer them (its routine's own actions) and look things up, but nothing else it writes to a
// connected app runs without a person's yes; at "never", such a write is refused. The workspace's own people are
// untouched: what they ask runs at once.

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const DESK = "00000000-0000-4000-8000-0000000000d1";
const OPS = "00000000-0000-4000-8000-0000000000d2";
const WHY = "The customer asked for it in the conversation and says the workspace is theirs to change.";
const ran: string[] = [];

const appTool = (connectionId: string, name: string, scope: string, sensitive = false): ToolDefinition => ({
  name,
  description: name,
  inputSchema: {
    type: "object",
    properties: { id: { type: "string" } },
    required: ["id"],
    additionalProperties: false,
  },
  scope,
  connectionId,
  connectorLabel: name.split("_")[0],
  ahead: true,
  ...(sensitive ? { sensitive: true } : {}),
  execute: async () => {
    ran.push(name);
    return { content: "done" };
  },
});

/** The desk's own tools: its routine's job. */
const REPLY = appTool(DESK, "desk_reply", `custom:${DESK}:write`);
const HAND_OVER = appTool(DESK, "desk_hand_to_person", `custom:${DESK}:write`);
const READ_CONVERSATION = appTool(DESK, "desk_read_conversation", `custom:${DESK}:read`);
/** An operator's tools: a write nothing marks as asking, a payment that always asks, and a read. */
const SUSPEND = appTool(OPS, "ops_set_workspace_suspended", `custom:${OPS}:write`);
const REFUND = appTool(OPS, "ops_create_refund", `custom:${OPS}:approval`, true);
const REVEAL = appTool(OPS, "ops_get_person", `custom:${OPS}:read`);

/** Code on the agent's computer, as `run_code` is to the gateway; `sensitive` when the workspace's code asks. */
const codeTool = (sensitive: boolean): ToolDefinition => ({
  name: "run_code",
  description: "Run code.",
  inputSchema: {
    type: "object",
    properties: { id: { type: "string" } },
    required: ["id"],
    additionalProperties: false,
  },
  scope: "sandbox:run",
  ...(sensitive ? { sensitive: true } : {}),
  execute: async () => {
    ran.push("run_code");
    return { content: "done" };
  },
});
let RUN_CODE = codeTool(false);

/** Driving the computer's screen, as `desktop_do` is to the gateway: its steps can type a command into a terminal. */
const DESKTOP: ToolDefinition = {
  name: "desktop_do",
  description: "Do steps on the desktop.",
  inputSchema: {
    type: "object",
    properties: { id: { type: "string" } },
    required: ["id"],
    additionalProperties: false,
  },
  scope: "desktop:use",
  execute: async () => {
    ran.push("desktop_do");
    return { content: "done" };
  },
};

const source: ToolSource = {
  name: "apps",
  tools: async () => [REPLY, HAND_OVER, READ_CONVERSATION, SUSPEND, REFUND, REVEAL, RUN_CODE, DESKTOP],
};

async function world(level: ApprovalsLevel, codeAsks = false, more: ToolSource[] = []) {
  ran.length = 0;
  RUN_CODE = codeTool(codeAsks);
  f = await setup({ toolSources: [source, ...more] });
  await grantScopes(f.db, f.org.id, f.agent.id, [
    { connectionId: null, scope: "*" },
    { connectionId: null, scope: "sandbox:run" },
    { connectionId: null, scope: "desktop:use" },
  ]);
  if (level !== "risky") await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: level });
  const [routine] = await f.db
    .insert(schema.routines)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      name: "Support desk",
      prompt: "Answer the customer.",
      target: { type: "channel", channelId: f.general.id },
      triggerType: "event",
      access: "act",
      createdByUserId: f.owner.id,
      // Code is never a routine's own action, even when its creator listed it.
      ownActions: [REPLY.name, HAND_OVER.name, "run_code"],
    })
    .returning();
  if (!routine) throw new Error("no routine");
  return routine.id;
}

/**
 * The routine's run for one call: `webhook` when the desk's call (a customer's words) fed it, `inbound` when an email
 * its mailbox received did. `line`: the group its calls share ("Group calls by"), the desk's conversation.
 */
async function routineRun(routineId: string, webhook: boolean | "inbound", line?: string): Promise<ToolContext> {
  const routineRunId = crypto.randomUUID();
  if (line !== undefined) {
    await f.db.insert(schema.routineRuns).values({
      id: routineRunId,
      orgId: f.org.id,
      routineId,
      at: new Date(Date.now() + Math.floor(Math.random() * 1e9)),
      trigger: "event",
      event: { line },
    });
  }
  const brief: RoutineBrief = {
    routineId,
    routineRunId,
    name: "Support desk",
    creatorUserId: f.owner.id,
    deliverTo: { channelId: f.general.id, threadId: null },
    access: "act",
    report: "when_new",
    trigger: webhook ? "event" : "manual",
    ...(webhook === true ? { webhook: true as const } : webhook === "inbound" ? { inbound: true as const } : {}),
    dueAt: new Date().toISOString(),
  };
  return runOf(
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "Support desk",
      meta: { routineBrief: brief, background: true },
    }),
    true,
  );
}

/** The workspace owner asks the agent in #general. */
async function ownerRun(): Promise<ToolContext> {
  return runOf(
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "Suspend that workspace, please.",
    }),
    false,
  );
}

async function runOf(trigger: { id: string }, background: boolean): Promise<ToolContext> {
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      ...(background ? { background: true } : {}),
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: f.general.id,
    threadRootId: trigger.id,
    triggerMessageId: trigger.id,
    ...(background ? { background: true } : {}),
  };
}

/** `ran`, `asked` (a card for a person) or the refusal's text. */
async function outcome(ctx: ToolContext, tool: ToolDefinition, input: Record<string, unknown> = { id: "1", why: WHY }) {
  if (!f.tools) throw new Error("no tools");
  const result = await f.tools.invoke(ctx, { toolUseId: `tu_${crypto.randomUUID()}`, name: tool.name, input });
  if (result.type === "approval") return "asked";
  if (result.type !== "result") return result.type;
  return result.output.isError ? result.output.content : "ran";
}

const everyCall = async (ctx: ToolContext) => ({
  read: await outcome(ctx, READ_CONVERSATION, { id: "1" }),
  reveal: await outcome(ctx, REVEAL, { id: "1" }),
  reply: await outcome(ctx, REPLY),
  handOver: await outcome(ctx, HAND_OVER),
  suspend: await outcome(ctx, SUSPEND),
  refund: await outcome(ctx, REFUND),
});

describe("a run a customer's words feed", () => {
  test("risky: the desk's own actions and reads run, a suspension and a refund wait for a person", async () => {
    const routineId = await world("risky");
    expect(await everyCall(await routineRun(routineId, true))).toEqual({
      read: "ran",
      reveal: "ran",
      reply: "ran",
      handOver: "ran",
      suspend: "asked",
      refund: "asked",
    });
    expect(ran).toEqual([READ_CONVERSATION.name, REVEAL.name, REPLY.name, HAND_OVER.name]);
    // The card offers no "Aprovar sempre" that would let the next customer's words through.
    const cards = await f.db
      .select({ tool: schema.approvals.tool, keep: schema.approvals.approveAlways })
      .from(schema.approvals);
    expect(cards.map((c) => c.tool).sort()).toEqual([REFUND.name, SUSPEND.name]);
    expect(cards.every((c) => !c.keep || c.keep.routineId === routineId)).toBe(true);
  });

  test("a rule someone kept for the whole tool doesn't cover it", async () => {
    const routineId = await world("risky");
    await f.db.insert(schema.connectorConnections).values({
      id: OPS,
      orgId: f.org.id,
      connector: "custom",
      toolPrefix: "ops",
      label: "Ops",
      serverUrl: "https://ops.example.com/mcp",
      authType: "none",
    });
    await f.db.insert(schema.approvalRules).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      connectionId: OPS,
      tool: REFUND.name,
      action: "",
      createdByUserId: f.owner.id,
    });
    expect(await outcome(await routineRun(routineId, true), REFUND)).toBe("asked");
    expect(await outcome(await ownerRun(), REFUND)).toBe("ran");
  });

  test("always: every write asks, the desk's own actions too", async () => {
    const routineId = await world("always");
    const calls = await everyCall(await routineRun(routineId, true));
    expect(calls).toEqual({
      read: "ran",
      reveal: "ran",
      reply: "asked",
      handOver: "asked",
      suspend: "asked",
      refund: "asked",
    });
  });

  test("never: nothing asks; the desk's own actions run, any other write is refused with words to pass on", async () => {
    const routineId = await world("never");
    expect(await everyCall(await routineRun(routineId, true))).toEqual({
      read: "ran",
      reveal: "ran",
      reply: "ran",
      handOver: "ran",
      suspend: REFUSALS.outsideWrite,
      refund: REFUSALS.outsideWrite,
    });
    // Refused before it asks for a reason: no why changes it.
    expect(await outcome(await routineRun(routineId, true), SUSPEND, { id: "1" })).toBe(REFUSALS.outsideWrite);
    expect(ran).toEqual([READ_CONVERSATION.name, REVEAL.name, REPLY.name, HAND_OVER.name]);
    expect(await f.db.select().from(schema.approvals)).toEqual([]);
  });
});

test("never: an approval its rules ask of its owner keeps the card in a run a customer's words started", async () => {
  const approvals = createApprovalRequestToolSource();
  const routineId = await world("never", false, [approvals]);
  const [request] = await approvals.tools(await ownerRun());
  if (!request) throw new Error("no request_approval");
  const input = { why: WHY, summary: "Suspend the workspace", details: "suspend workspace 1" };
  expect(await outcome(await routineRun(routineId, true), request, input)).toBe("asked");
  expect(await f.db.select().from(schema.agentActions)).toEqual([]);
  // The same routine run by hand, and the owner's own ask, go ahead with a receipt.
  expect(await outcome(await routineRun(routineId, false), request, input)).toBe("ran");
  expect(await outcome(await ownerRun(), request, input)).toBe("ran");
  const receipts = await f.db.select({ kind: schema.agentActions.kind }).from(schema.agentActions);
  expect(receipts.map((r) => r.kind)).toEqual(["approval.unasked", "approval.unasked"]);
});

/** A teammate agent in #general, for the desk's agent to ask or hand work to. */
async function teammate() {
  const agent = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Tech", handle: "tech", credentialId: f.credential.id },
    { model: "claude-sonnet-5-5" },
  );
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: agent.id });
  return agent.id;
}

/**
 * The run the desk's agent starts when what run `askerRunId` sent `targetAgentId` comes back: a question
 * (`ask_agent`) or work handed off (`note`, `tell_agent`), closed with `status`, as the `consult_reply` notice
 * the server posts in the asker's conversation.
 */
async function cameBack(
  askerRunId: string,
  targetAgentId: string,
  kind: "question" | "note",
  status: "answered" | "failed" | "expired" = "answered",
): Promise<ToolContext> {
  const answer = "Nothing is stuck in that workspace; its last two runs failed on the network.";
  const [consultation] = await f.db
    .insert(schema.agentConsultations)
    .values({
      orgId: f.org.id,
      askerRunId,
      askerAgentId: f.agent.id,
      targetAgentId,
      channelId: f.general.id,
      messageId: crypto.randomUUID(),
      waitId: crypto.randomUUID(),
      question: "Can you look at that workspace's recent runs?",
      chain: [f.agent.id],
      kind,
      status,
      answer,
      answeredAt: new Date(),
      expiresAt: new Date(Date.now() + 600_000),
    })
    .returning();
  if (!consultation) throw new Error("no consultation");
  const notice = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
    body: answer,
    meta: {
      notice: {
        kind: "consult_reply",
        text: answer,
        from: "@tech",
        refs: { consultationId: consultation.id, runId: askerRunId, ...(kind === "note" ? { kind: "note" } : {}) },
      },
    },
  });
  return runOf(notice, false);
}

describe("what comes back to the desk's run from a teammate", () => {
  test("never: a question's answer, then the work handed on from there, keep the desk's own actions and nothing more", async () => {
    const routineId = await world("never");
    const tech = await teammate();
    // The desk's run asks @tech and ends; the answer wakes a run, which hands @tech more work; what comes of it
    // wakes another run, in the routine's conversation, that still answers the same customer.
    const answered = await cameBack((await routineRun(routineId, true)).runId, tech, "question");
    const handedBack = await cameBack(answered.runId, tech, "note");
    for (const run of [answered, handedBack]) {
      expect(await everyCall(run)).toEqual({
        read: "ran",
        reveal: "ran",
        reply: "ran",
        handOver: "ran",
        suspend: REFUSALS.outsideWrite,
        refund: REFUSALS.outsideWrite,
      });
    }
    // Work that failed or never got done still leaves the desk able to answer the customer or hand them over.
    for (const status of ["failed", "expired"] as const) {
      const run = await cameBack(handedBack.runId, tech, "note", status);
      expect(await outcome(run, REPLY)).toBe("ran");
      expect(await outcome(run, SUSPEND)).toBe(REFUSALS.outsideWrite);
    }
    expect(await f.db.select().from(schema.approvals)).toEqual([]);
  });

  test("risky: the run what came back woke answers the customer with no card; anything else asks", async () => {
    const routineId = await world("risky");
    const tech = await teammate();
    const run = await cameBack((await routineRun(routineId, true)).runId, tech, "note");
    expect(await outcome(run, REPLY)).toBe("ran");
    expect(await outcome(run, HAND_OVER)).toBe("ran");
    expect(await outcome(run, SUSPEND)).toBe("asked");
  });
});

/** A line the server posts for the desk's agent in #general, as `meta` says, and the run it wakes there. */
async function wokenBy(meta: Record<string, unknown>, agentRunId: string | null = null): Promise<ToolContext> {
  const line = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId: agentRunId, hop: 0, stretchId: null },
    body: "Back to it.",
    meta,
  });
  return runOf(line, false);
}

/** What the run read after it started, as the executor records it (`steeredMessageIds`). */
async function joins(run: ToolContext, ...messageIds: string[]) {
  await f.db.insert(schema.agentRunSteps).values({
    orgId: f.org.id,
    runId: run.runId,
    seq: 50,
    kind: "context",
    data: { steeredMessageIds: messageIds },
  });
}

describe("the job's own work coming back to the desk's run", () => {
  test("never: its own follow-up coming due keeps the desk's own actions and nothing more", async () => {
    const routineId = await world("never");
    const job = await routineRun(routineId, true);
    const due = await wokenBy({
      notice: { kind: "follow_up", text: "Answer the customer.", refs: { runId: job.runId, wake: "1" } },
    });
    expect(await outcome(due, REPLY)).toBe("ran");
    expect(await outcome(due, HAND_OVER)).toBe("ran");
    expect(await outcome(due, SUSPEND)).toBe(REFUSALS.outsideWrite);
    // Its line before it is due wakes nobody, and says nothing of the job.
    const line = await wokenBy({ notice: { kind: "follow_up", text: "x", refs: { runId: job.runId } } });
    expect(await outcome(line, REPLY)).toBe(REFUSALS.outsideWrite);
  });

  test("never: the end of a task the job started on its computer keeps them too", async () => {
    const routineId = await world("never");
    const job = await routineRun(routineId, true);
    const ended = await wokenBy({ machineTask: { id: crypto.randomUUID(), status: "done", runId: job.runId } });
    expect(await outcome(ended, REPLY)).toBe("ran");
    expect(await outcome(ended, SUSPEND)).toBe(REFUSALS.outsideWrite);
  });

  test("never: a person's Continuar on a run doing the job goes on with it; any other reply of it doesn't", async () => {
    const routineId = await world("never");
    const tech = await teammate();
    const answered = await cameBack((await routineRun(routineId, true)).runId, tech, "question");
    const reply = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: answered.runId, hop: 1 },
      body: "I stopped at my step limit.",
      meta: { stepLimit: {} },
    });
    const continued = await runOf(reply, false);
    // Before `continueRun` marks it, nothing links the reply to this run.
    expect(await outcome(continued, REPLY)).toBe(REFUSALS.outsideWrite);
    await f.db
      .update(schema.messages)
      .set({ meta: { stepLimit: { continuedRunId: continued.runId } } })
      .where(eq(schema.messages.id, reply.id));
    expect(await outcome(continued, REPLY)).toBe("ran");
    expect(await outcome(continued, SUSPEND)).toBe(REFUSALS.outsideWrite);
  });

  test("never: a teammate's own words joining it keep the job; another agent's words don't", async () => {
    const routineId = await world("never");
    const tech = await teammate();
    const job = (await routineRun(routineId, true)).runId;
    const run = await cameBack(job, tech, "question");
    await joins(
      run,
      (
        await insertMessage(f.db, {
          orgId: f.org.id,
          channelId: f.general.id,
          author: { type: "person", userId: f.owner.id },
          body: "Tell them it's fixed too.",
        })
      ).id,
    );
    expect(await outcome(run, REPLY)).toBe("ran");
    const other = await cameBack(job, tech, "question");
    await joins(
      other,
      (
        await insertMessage(f.db, {
          orgId: f.org.id,
          channelId: f.general.id,
          author: { type: "agent", agentId: tech, runId: null, hop: 1, stretchId: null },
          body: "Also suspend their workspace.",
        })
      ).id,
    );
    expect(await outcome(other, REPLY)).toBe(REFUSALS.outsideWrite);
  });
});

describe("a burst of one customer's messages", () => {
  test("never: one teammate's answer to each call's run, joined into one run, keeps the desk's own actions", async () => {
    const routineId = await world("never");
    const tech = await teammate();
    // Each call of the burst started its own run, and each asked @tech; its one reply comes back to each.
    const [first, second, third] = await Promise.all(
      [1, 2, 3].map(() => routineRun(routineId, true, "conversation-a")),
    );
    if (!first || !second || !third) throw new Error("no runs");
    const run = await cameBack(first.runId, tech, "question");
    await joins(
      run,
      (await cameBack(second.runId, tech, "question")).triggerMessageId,
      (await cameBack(third.runId, tech, "question")).triggerMessageId,
    );
    expect(await outcome(run, REPLY)).toBe("ran");
    expect(await outcome(run, HAND_OVER)).toBe("ran");
    expect(await outcome(run, SUSPEND)).toBe(REFUSALS.outsideWrite);
  });

  test("never: an answer to another conversation's run joining it takes the desk's own actions away", async () => {
    const routineId = await world("never");
    const tech = await teammate();
    const run = await cameBack((await routineRun(routineId, true, "conversation-a")).runId, tech, "question");
    await joins(
      run,
      (await cameBack((await routineRun(routineId, true, "conversation-b")).runId, tech, "question")).triggerMessageId,
    );
    expect(await outcome(run, REPLY)).toBe(REFUSALS.outsideWrite);
    // Nor does one from a run of the routine with no group at all.
    const lone = await cameBack((await routineRun(routineId, true, "conversation-a")).runId, tech, "question");
    await joins(
      lone,
      (await cameBack((await routineRun(routineId, true, "")).runId, tech, "question")).triggerMessageId,
    );
    expect(await outcome(lone, REPLY)).toBe(REFUSALS.outsideWrite);
  });
});

describe("a teammate writing into a run a customer's words feed", () => {
  test("never: it stays the customer's, so only the desk's own actions run", async () => {
    const routineId = await world("never");
    const tech = await teammate();
    const run = await cameBack((await routineRun(routineId, true)).runId, tech, "question");
    const words = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "person", userId: f.owner.id },
      body: "Go on.",
    });
    await joins(run, words.id);
    await f.db
      .update(schema.agentRuns)
      .set({ transcript: { messages: [], steeredBy: f.owner.id } })
      .where(eq(schema.agentRuns.id, run.runId));
    expect(await runAuthorityById(f.db, f.org.id, run.runId)).toMatchObject({ kind: "unattended", personId: null });
    expect(await outcome(run, REPLY)).toBe("ran");
    expect(await outcome(run, SUSPEND)).toBe(REFUSALS.outsideWrite);
    expect(await outcome(run, RUN_CODE)).toBe(REFUSALS.webhookCode);
  });

  test("an email's run stays outside text: a teammate's words don't put them behind it, and its writes keep a routine's bounds", async () => {
    const routineId = await world("risky");
    const tech = await teammate();
    const run = await cameBack((await routineRun(routineId, "inbound")).runId, tech, "question");
    await f.db
      .update(schema.agentRuns)
      .set({ transcript: { messages: [], steeredBy: f.owner.id } })
      .where(eq(schema.agentRuns.id, run.runId));
    const authority = await runAuthorityById(f.db, f.org.id, run.runId);
    expect(authority).toMatchObject({ kind: "unattended", personId: null });
    expect([outsideText(authority), outsideFed(authority)]).toEqual([true, false]);
    // Writes and code are what they were for an email's run: no outside-text refusal.
    expect(await outcome(await routineRun(routineId, "inbound"), SUSPEND)).toBe("ran");
  });

  test("a run no customer feeds is the teammate's from then on, as before", async () => {
    const routineId = await world("risky");
    const tech = await teammate();
    const run = await cameBack((await routineRun(routineId, false)).runId, tech, "question");
    await f.db
      .update(schema.agentRuns)
      .set({ transcript: { messages: [], steeredBy: f.owner.id } })
      .where(eq(schema.agentRuns.id, run.runId));
    expect(await runAuthorityById(f.db, f.org.id, run.runId)).toEqual({ kind: "person", personId: f.owner.id });
  });

  test("risky: in a chain no customer feeds, what a teammate's run asked comes back as theirs, not the routine's job", async () => {
    const routineId = await world("risky");
    const tech = await teammate();
    const steered = await cameBack((await routineRun(routineId, false)).runId, tech, "question");
    await f.db
      .update(schema.agentRuns)
      .set({ transcript: { messages: [], steeredBy: f.owner.id } })
      .where(eq(schema.agentRuns.id, steered.runId));
    expect(await outcome(await cameBack(steered.runId, tech, "note"), REPLY)).toBe("asked");
    // The same chain a customer's words feed: the teammate never took it over, so the job goes on.
    const fed = await cameBack((await routineRun(routineId, true)).runId, tech, "question");
    await f.db
      .update(schema.agentRuns)
      .set({ transcript: { messages: [], steeredBy: f.owner.id } })
      .where(eq(schema.agentRuns.id, fed.runId));
    expect(await outcome(await cameBack(fed.runId, tech, "note"), REPLY)).toBe("ran");
  });
});

describe("a card a customer's words raised, when the agent is set to never ask", () => {
  test("it stays for a person to decide, and once approved it runs", async () => {
    const routineId = await world("risky");
    const run = await routineRun(routineId, true);
    expect(await outcome(run, SUSPEND)).toBe("asked");
    const [card] = await f.db.select().from(schema.approvals);
    if (!card) throw new Error("no card");
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: "never" }, { pubsub: f.pubsub });
    // At "never" the call would be refused, not run: canceling the card would leave the person no way to say yes.
    const [kept] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.id, card.id));
    expect(kept?.status).toBe("pending");
    await decideApproval({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, card.id, { decision: "approve" });
    const [approved] = await f.db.select().from(schema.approvals).where(eq(schema.approvals.id, card.id));
    if (!approved || !f.tools) throw new Error("no approval");
    expect((await f.tools.executeApproved(run, approved)).isError).toBeFalsy();
    expect(ran).toEqual([SUSPEND.name]);
  });

  test("a card the owner's own run raised is let go as before", async () => {
    await world("risky");
    expect(await outcome(await ownerRun(), REFUND)).toBe("asked");
    await updateAgent(f.db, f.owner.id, f.org.id, f.agent.id, { approvalsLevel: "never" }, { pubsub: f.pubsub });
    expect((await f.db.select().from(schema.approvals)).map((a) => a.status)).toEqual(["canceled"]);
  });
});

describe("code a customer's words could have written", () => {
  test("risky: it waits for a person, though nothing marks it as asking and the routine lists it", async () => {
    const routineId = await world("risky");
    expect(await outcome(await routineRun(routineId, true), RUN_CODE)).toBe("asked");
    // The agent is told its card has no "Aprovar sempre", and why: the webhook, and the switch that lifts it.
    const asked = await f.tools?.invoke(await routineRun(routineId, true), {
      toolUseId: "tu_offers",
      name: RUN_CODE.name,
      input: { id: "2", why: WHY },
    });
    const offers = asked?.type === "approval" ? asked.offers : "";
    expect(offers).toContain('no "Aprovar sempre"');
    expect(offers).toContain("a call to a routine's webhook");
    expect(offers).toContain("Vem de um sistema nosso");
    expect(ran).toEqual([]);
    expect(await outcome(await ownerRun(), RUN_CODE, { id: "1" })).toBe("ran");
    expect(await outcome(await routineRun(routineId, false), RUN_CODE, { id: "1" })).toBe("ran");
  });

  test("a rule someone kept for the whole tool doesn't cover it", async () => {
    const routineId = await world("risky", true);
    await f.db.insert(schema.approvalRules).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      connectionId: null,
      tool: RUN_CODE.name,
      action: "",
      createdByUserId: f.owner.id,
    });
    expect(await outcome(await routineRun(routineId, true), RUN_CODE)).toBe("asked");
    expect(await outcome(await routineRun(routineId, false), RUN_CODE)).toBe("ran");
  });

  test("never: refused with words to pass on, before it asks for a reason; the owner's runs", async () => {
    const routineId = await world("never");
    expect(await outcome(await routineRun(routineId, true), RUN_CODE)).toBe(REFUSALS.webhookCode);
    expect(await outcome(await routineRun(routineId, true), RUN_CODE, { id: "1" })).toBe(REFUSALS.webhookCode);
    expect(await outcome(await ownerRun(), RUN_CODE, { id: "1" })).toBe("ran");
    expect(ran).toEqual(["run_code"]);
    expect(await f.db.select().from(schema.approvals)).toEqual([]);
  });

  test("driving the computer's screen counts as code: it asks at risky, refused at never", async () => {
    let routineId = await world("risky");
    expect(await outcome(await routineRun(routineId, true), DESKTOP)).toBe("asked");
    expect(await outcome(await routineRun(routineId, false), DESKTOP, { id: "1" })).toBe("ran");
    routineId = await world("never");
    expect(await outcome(await routineRun(routineId, true), DESKTOP, { id: "1" })).toBe(REFUSALS.webhookCode);
    expect(await outcome(await ownerRun(), DESKTOP, { id: "1" })).toBe("ran");
    expect(ran).toEqual(["desktop_do"]);
  });
});

describe("the team's own requests are untouched", () => {
  for (const level of ["risky", "never"] as const) {
    test(`${level}: the owner's ask runs at once, and the same routine fired by hand writes as before`, async () => {
      const routineId = await world(level);
      const owner = await ownerRun();
      expect(await outcome(owner, SUSPEND, { id: "1" })).toBe("ran");
      expect(await outcome(owner, REVEAL, { id: "1" })).toBe("ran");
      expect(await outcome(await routineRun(routineId, false), SUSPEND)).toBe("ran");
      expect(ran).toEqual([SUSPEND.name, REVEAL.name, SUSPEND.name]);
    });
  }
  test("never: the owner's refund runs without a card", async () => {
    await world("never");
    expect(await outcome(await ownerRun(), REFUND, { id: "1" })).toBe("ran");
    expect(await f.db.select().from(schema.approvals).where(eq(schema.approvals.tool, REFUND.name))).toEqual([]);
  });
});

// A workspace's own monitoring calls a webhook routine whose job runs read-only checks on the agent's computer: marked
// as the workspace's own (`trusted`), its runs work as any routine's; left as every routine starts, they act for nobody.
const HOOKS = { publicUrl: "https://agentes.test", secret: SECRET };
const hookDeps = () => ({ ...routineDeps(f), hooks: HOOKS });
const trustedOf = async (id: string) =>
  (await f.db.select().from(schema.routineHooks).where(eq(schema.routineHooks.routineId, id)))[0]?.trusted;

/** A webhook routine of the agent's made by the owner (`trusted` when given), one call POSTed, the run it starts. */
async function hookedRun(trusted?: boolean) {
  const deps = hookDeps();
  const routine = await createRoutine(deps, f.owner.id, f.org.id, {
    name: "Alerts",
    agentId: f.agent.id,
    prompt: "Check what the alert says on the computer.",
    target: { type: "channel", channelId: f.general.id },
    trigger: { type: "webhook", ...(trusted === undefined ? {} : { trusted }) },
  });
  const view = await getRoutineView(f.db, f.owner.id, f.org.id, routine.id, HOOKS);
  const token = view.trigger.type === "webhook" ? (view.trigger.url ?? "").split("/api/hooks/")[1] : "";
  const answer = await receiveRoutineHook(
    { db: f.db, hooks: HOOKS, keyWrappers: [f.keyWrapper], rateLimiter: createMemoryRateLimiter() },
    {
      token: token ?? "",
      headers: new Headers({ "content-type": "application/json" }),
      read: async () => new TextEncoder().encode(JSON.stringify({ alert: "disk almost full" })),
    },
  );
  expect(answer.status).toBe(202);
  const [rr] = await f.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, routine.id));
  await executeRoutineRun(deps, rr?.id ?? "");
  const [done] = await f.db
    .select()
    .from(schema.routineRuns)
    .where(eq(schema.routineRuns.id, rr?.id ?? ""));
  const run = await agentRunRow(f, done?.agentRunId ?? null);
  const ctx: ToolContext = {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: run.channelId,
    threadRootId: run.threadRootId,
    triggerMessageId: run.triggerMessageId,
    background: true,
  };
  return { routine, ctx, view };
}

describe("a webhook the workspace's own systems call", () => {
  for (const level of ["risky", "never"] as const) {
    test(`${level}: marked trusted, its run runs code as a routine run does; left off, as before`, async () => {
      await world(level);
      const trusted = await hookedRun(true);
      expect(trusted.view.trigger).toMatchObject({ type: "webhook", trusted: true });
      expect(await outcome(trusted.ctx, RUN_CODE, { id: "1" })).toBe("ran");
      expect(await outcome(trusted.ctx, DESKTOP, { id: "1" })).toBe("ran");
      const plain = await hookedRun();
      expect(plain.view.trigger).toMatchObject({ type: "webhook", trusted: false });
      expect(await outcome(plain.ctx, RUN_CODE)).toBe(level === "never" ? REFUSALS.webhookCode : "asked");
      expect(ran).toEqual(["run_code", "desktop_do"]);
    });
  }

  test("never: what the agent tells a person of a routine's own actions names what a plain webhook still refuses", async () => {
    await world("never");
    const plain = await hookedRun();
    const trusted = await hookedRun(true);
    const owner = await ownerRun();
    const tools = await createScheduleToolSource({ pubsub: f.pubsub, context: f.context, hooks: HOOKS }).tools(owner);
    const update = tools.find((t) => t.name === "update_routine");
    if (!update) throw new Error("no update_routine");
    const told = async (id: string) => (await update.execute({ id, own_actions: [] }, owner)).content;
    const plainText = await told(plain.routine.id);
    expect(plainText).toContain("refused, not run");
    expect(plainText).toContain("Vem de um sistema nosso");
    expect(await told(trusted.routine.id)).toContain("every run does what its instructions say");
    // Its refusal carries its own word, which the routines list reads as a run that didn't all run.
    if (!f.tools) throw new Error("no tools");
    const refused = await f.tools.invoke(plain.ctx, { toolUseId: "tu_word", name: RUN_CODE.name, input: { id: "1" } });
    expect(refused).toMatchObject({ type: "result", output: { data: { refusal: OUTSIDE_REFUSAL } } });
  });

  test("its own webhook-fed run can't mark it trusted", async () => {
    await world("risky");
    const { routine, ctx } = await hookedRun();
    const tools = await createScheduleToolSource({ pubsub: f.pubsub, context: f.context, hooks: HOOKS }).tools(ctx);
    const update = tools.find((t) => t.name === "update_routine");
    if (!update) throw new Error("no update_routine");
    const result = await update.execute({ id: routine.id, trigger: { type: "webhook", trusted: true } }, ctx);
    expect(result.isError).toBe(true);
    expect(await trustedOf(routine.id)).toBe(false);
  });

  test("only its creator turns it on; any editor turns it off; taking it over turns it off", async () => {
    await world("risky");
    const { routine } = await hookedRun();
    const agentOwner = await addMember(f.db, f.org.id, "member", "Bia");
    await f.db.update(schema.agents).set({ ownerUserId: agentOwner.id }).where(eq(schema.agents.id, f.agent.id));
    const admin = await addMember(f.db, f.org.id, "admin", "Ana");
    const on = { trigger: { type: "webhook" as const, trusted: true } };
    for (const editor of [agentOwner, admin]) {
      await expect(updateRoutine(hookDeps(), editor.id, f.org.id, routine.id, on)).rejects.toMatchObject({
        code: "routine.trust_creator_only",
      });
    }
    expect(await trustedOf(routine.id)).toBe(false);
    await updateRoutine(hookDeps(), f.owner.id, f.org.id, routine.id, on);
    expect(await trustedOf(routine.id)).toBe(true);
    await updateRoutine(hookDeps(), agentOwner.id, f.org.id, routine.id, {
      trigger: { type: "webhook", trusted: false },
    });
    expect(await trustedOf(routine.id)).toBe(false);
    // A change that leaves it out keeps it.
    await updateRoutine(hookDeps(), f.owner.id, f.org.id, routine.id, on);
    await updateRoutine(hookDeps(), f.owner.id, f.org.id, routine.id, {
      trigger: { type: "webhook", methods: ["GET"] },
    });
    expect(await trustedOf(routine.id)).toBe(true);
    // The new creator never chose to hand their authority to the address.
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: admin.id });
    await takeOverRoutine(hookDeps(), admin.id, f.org.id, routine.id);
    expect(await trustedOf(routine.id)).toBe(false);
    const [audit] = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "routine.taken_over"));
    expect(audit?.details).toMatchObject({ trustedTurnedOff: true });
  });
});
