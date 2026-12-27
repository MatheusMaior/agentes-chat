import { afterEach, expect, test } from "bun:test";
import { eq, schema, sql } from "@agenteschat/db";
import {
  addRunStep,
  type BrainEvent,
  type BrainTurn,
  cancelRun,
  continueRun,
  createJobHandlers,
  drainLocalRuns,
  drainOutbox,
  handleMissionMcpCall,
  issueRunToolToken,
  revokeRunToolTokens,
  suspendRunForTool,
  type ToolSource,
  verifyRunToolToken,
} from "../src";
import { runColumns } from "../src/run-state";
import {
  computerAgent,
  justBefore,
  opening,
  post,
  scriptedComputerBrain,
  statusOf,
  timeline,
} from "./engine-brains-fixtures";
import { type Fixture, setup } from "./fixtures";

/**
 * A conversation's computer turn that stops halfway goes on by itself in its session, once; a second stop, or one with
 * a call nobody knows the end of, shows what it did with Continuar.
 */

let f: Fixture;
afterEach(() => f?.close());

const ran = (id: string, command: string): BrainEvent[] => [
  { type: "tool_started", id, name: "Bash", input: { command } },
  { type: "tool_call", id, name: "Bash", input: { command }, executed: { content: "ok" } },
];
const crash: BrainEvent = {
  type: "error",
  code: "claude_failed",
  message: "Claude Code exited",
  cause: "unknown",
  retryable: false,
};

async function scene(
  script: Parameters<typeof scriptedComputerBrain>[0],
  over: {
    kind?: "claude_code" | "cursor";
    protocol?: number | (() => number);
    before?: (machineId: string) => Promise<void>;
    toolSources?: ToolSource[];
  } = {},
) {
  const { kind = "claude_code", protocol = 999, before, toolSources } = over;
  f = await setup({ reply: () => ({ chunks: ["From the API."] }), ...(toolSources ? { toolSources } : {}) });
  const machineId = await computerAgent(f, { brain: kind });
  const { brain, seen } = scriptedComputerBrain(script);
  const statuses: string[] = [];
  f.pubsub.subscribe(`channel:${f.general.id}`, (e) => {
    if (e.type === "agent.run") statuses.push(String(e.status));
  });
  const status = (id: string) =>
    statusOf(id, {
      protocol: typeof protocol === "number" ? protocol : protocol(),
      executors: {
        claude: { version: "2.1.300", loggedIn: true },
        cursor: { version: "2026.11.01" },
        detectedAt: new Date().toISOString(),
      },
    });
  const handlers = createJobHandlers({
    ...f.jobDeps,
    brains: { [kind]: () => ({ ...brain, kind }) },
    machines: { status: async (id) => status(id) },
  });
  await post(f, "@dev list the overdue invoices");
  await before?.(machineId);
  await drainOutbox(f.db, handlers);
  const [run] = await f.db.select().from(schema.agentRuns);
  const steps = await f.db
    .select()
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run?.id ?? ""));
  return { handlers, run, seen, statuses, steps, lines: await timeline(f) };
}

test("a turn that stops halfway goes on once in its session, told what it did, and nobody sees it stop", async () => {
  const { run, seen, statuses, steps, lines } = await scene((n) =>
    n === 0 ? [...ran("b-1", "send-reminder 12"), crash] : [{ type: "done", text: "Three are overdue." }],
  );

  expect(seen).toHaveLength(2);
  expect(seen[1]?.session).toMatchObject({ id: seen[0]?.session?.id, resume: true });
  expect(seen[1]?.trigger).toContain("cut off because your program stopped before finishing");
  expect(seen[1]?.trigger).toContain("do not repeat: Bash (send-reminder 12)");
  expect(seen[1]?.trigger).toContain("list the overdue invoices");
  expect(run?.status).toBe("done");
  expect(lines.map((m) => m.body)).toEqual(["@dev list the overdue invoices", "Three are overdue."]);
  expect(statuses).toContain("done");
  expect(statuses).not.toContain("waiting_input");
  expect(steps.find((s) => s.data.reason === "brain_interrupted")?.data).toMatchObject({ resumed: true });
});

test("stopped again, it posts what both turns did with Continuar and tries no more", async () => {
  const { run, seen, lines } = await scene((n) => [
    ...(n === 0
      ? ran("b-1", "send-reminder 12")
      : ([{ type: "tool_call", id: "b-2", name: "Read", input: {}, executed: { content: "ok" } }] as BrainEvent[])),
    { type: "text_delta", text: `Part ${n}.` },
    crash,
  ]);

  expect(seen).toHaveLength(2);
  expect(run?.status).toBe("done");
  expect(lines).toHaveLength(2);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({
    text: "Part 1.",
    tools: ["Bash", "Read"],
    continuable: true,
  });
});

// A CLI's failure with no cause is its program's, whether its runner calls it worth a retry or not.
test.each([false, true])(
  "stopped again before it did anything (retryable: %p), it posts the first turn's work",
  async (retryable) => {
    const { run, seen, lines } = await scene((n) =>
      n === 0
        ? [...ran("b-1", "send-reminder 12"), { type: "text_delta", text: "One reminder is out." }, crash]
        : [{ ...crash, retryable } as BrainEvent],
    );

    expect(seen).toHaveLength(2);
    expect(run?.status).toBe("done");
    expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({
      text: "One reminder is out.",
      tools: ["Bash"],
      continuable: true,
    });
  },
);

test("its provider down when it goes on: it waits for it as any run does, and still finishes", async () => {
  const { run, seen, lines, handlers } = await scene((n) => {
    if (n === 0) return [...ran("b-1", "send-reminder 12"), crash];
    if (n === 1) return [{ ...crash, cause: "provider_transient", retryable: true } as BrainEvent];
    return [{ type: "done", text: "Three are overdue." }];
  });

  expect(lines.some((m) => m.meta.brainInterrupted)).toBe(false);
  expect(seen).toHaveLength(2);
  expect(run?.status).not.toBe("done");

  await f.db
    .update(schema.outbox)
    .set({ nextAttemptAt: new Date(0) })
    .where(eq(schema.outbox.status, "pending"));
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(3);
  expect(seen[2]?.trigger).toContain("do not repeat: Bash (send-reminder 12)");
  expect((await timeline(f)).at(-1)?.body).toBe("Three are overdue.");
});

test.each<[string, BrainEvent]>([
  ["a call in flight", { type: "tool_started", id: "b-2", name: "Bash", input: { command: "send-reminder 13" } }],
  ["a subagent still at work", { type: "tool_progress", id: "b-1" } as BrainEvent],
])("%s when it stopped: a person decides, it doesn't go on by itself", async (_, open) => {
  const { seen, lines } = await scene(() => [...ran("b-1", "send-reminder 12"), open, crash]);

  expect(seen).toHaveLength(1);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ tools: ["Bash"], continuable: true });
});

test.each<[string, Partial<Extract<BrainEvent, { type: "error" }>>]>([
  ["signed out", { code: "not_logged_in", message: "Please log in." }],
  ["a model it can't use", { cause: "model_unavailable", message: "No such model." }],
])("%s halfway isn't a crash: it says so at once", async (_, error) => {
  const { seen, lines } = await scene(() => [...ran("b-1", "send-reminder 12"), { ...crash, ...error } as BrainEvent]);

  expect(seen).toHaveLength(1);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ continuable: true });
});

test("a CLI that doesn't say when its calls start: nobody knows what was in flight, so a person decides", async () => {
  const { seen, lines } = await scene(() => [...ran("b-1", "send-reminder 12").slice(1), crash], {
    kind: "cursor",
  });

  expect(seen).toHaveLength(1);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ brain: "cursor", continuable: true });
});

test("its session full when it goes on: the fresh one is still told what ran before the crash", async () => {
  const { seen, lines } = await scene((n) => {
    if (n === 0) return [...ran("b-1", "send-reminder 12"), crash];
    if (n === 1) return [{ ...crash, message: "Prompt is too long" } as BrainEvent];
    return [{ type: "done", text: "Three are overdue." }];
  });

  expect(seen).toHaveLength(3);
  expect((seen[2] as BrainTurn & { thisTurn?: string }).thisTurn).toContain("send-reminder 12");
  expect(lines.at(-1)?.body).toBe("Three are overdue.");
});

// Runners of protocol 76 may say no subagent at work, and older ones no call at all.
test("a runner too old to say every call in flight: a person decides", async () => {
  const { seen, lines } = await scene(() => [...ran("b-1", "send-reminder 12"), crash], { protocol: 76 });

  expect(seen).toHaveLength(1);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ tools: ["Bash"], continuable: true });
});

test.each([true, false])(
  "a turn taken over from another server (a call finished: %p): one it was told of may still run, so a person decides",
  async (finished) => {
    const { seen, lines } = await scene(() => [crash], {
      before: async (machineId) => {
        const [run] = await f.db.select().from(schema.agentRuns);
        if (!run) throw new Error("no run");
        const beat = new Date(Date.now() - 600_000);
        await f.db
          .update(schema.agentRuns)
          .set({
            status: "running",
            brain: "claude_code",
            brainSessionId: Bun.randomUUIDv7(),
            startedAt: beat,
            heartbeatAt: beat,
            transcript: {
              system: [],
              messages: [],
              postedUpTo: 0,
              postedCount: 0,
              deltaSeq: 0,
              turnPrompt: "list the overdue invoices",
              reattach: { machineId, beat: beat.toISOString(), handedBack: true },
            },
          })
          .where(eq(schema.agentRuns.id, run.id));
        if (!finished) return;
        await addRunStep(f.db, run, "tool_call", { toolUseId: "c-1", name: "run_code", input: {} });
        await addRunStep(f.db, run, "tool_result", {
          toolUseId: "c-1",
          name: "run_code",
          isError: false,
          content: "ok",
        });
      },
    });

    expect(seen.map((t) => Boolean(t.reattach))).toEqual([true]);
    expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({
      tools: finished ? ["run_code"] : [],
      continuable: true,
    });
  },
);

test("the first call in flight, nothing finished: never asked again from the start; Continuar warns of that call", async () => {
  const { handlers, run, seen, lines } = await scene((n) =>
    n === 0
      ? [{ type: "tool_started", id: "b-1", name: "Bash", input: { command: "send-reminder 12" } }, crash]
      : [{ type: "done", text: "It had gone out." }],
  );

  expect(seen).toHaveLength(1);
  expect(lines.at(-1)?.body).toContain("No result recorded: Bash.");
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ tools: [], open: ["Bash"], continuable: true });

  await continueRun(f.jobDeps, f.owner.id, f.org.id, run?.id ?? "");
  await drainOutbox(f.db, handlers);
  expect(seen).toHaveLength(2);
  expect(seen[1]?.trigger).toContain("no result recorded: Bash. Each may or may not have taken effect");
});

test("a read in flight leaves nothing behind: it goes on by itself", async () => {
  const { seen, lines } = await scene((n) =>
    n === 0
      ? [
          ...ran("b-1", "send-reminder 12"),
          { type: "tool_started", id: "b-2", name: "Read", input: { file_path: "notes.md" } },
          crash,
        ]
      : [{ type: "done", text: "Three are overdue." }],
  );

  expect(seen).toHaveLength(2);
  expect(lines.at(-1)?.body).toBe("Three are overdue.");
});

test("an answer already posted: the turn sent on is told of it, and a second stop repeats no older words", async () => {
  const { seen, lines } = await scene((n) => {
    if (n === 0)
      return [
        ...ran("b-1", "send-reminder 12"),
        { type: "text_delta", text: "Three are overdue." },
        { type: "answer", text: "Three are overdue." },
        ...ran("b-2", "send-reminder 13"),
        { type: "text_delta", text: "Two reminders are out." },
        crash,
      ];
    return [
      { type: "text_delta", text: "Two of them are from May." },
      { type: "answer", text: "Two of them are from May." },
      crash,
    ];
  });

  expect(seen).toHaveLength(2);
  expect(seen[1]?.trigger).toContain("already in the conversation");
  expect(seen[1]?.trigger).toContain("- Three are overdue.");
  expect(lines.slice(1, 3).map((m) => m.body)).toEqual(["Three are overdue.", "Two of them are from May."]);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ text: "", tools: ["Bash"], continuable: true });
});

test("the stopped turn's tool token is dead while the turn sent on runs", async () => {
  let machineId = "";
  let token = "";
  let stillGood: boolean | undefined;
  await scene(
    async function* (n, turn) {
      if (n === 0) {
        token = await issueRunToolToken(f.db, {
          orgId: turn.orgId,
          agentId: turn.agentId,
          machineId,
          runId: turn.runId,
        });
        yield* ran("b-1", "send-reminder 12");
        yield crash;
        return;
      }
      stillGood = (await verifyRunToolToken(f.db, machineId, token)).ok;
      yield { type: "done", text: "Three are overdue." };
    },
    {
      before: async (id) => {
        machineId = id;
      },
    },
  );

  expect(stillGood).toBe(false);
});

/**
 * `pay_invoice`, one of our tools, which the program calls through the bridge. `list`: what a bridged call waits for
 * while its tools are listed, before it is on record. `run`: what the payment waits for.
 */
function invoices(wait: { list?: () => Promise<unknown>; run?: () => Promise<unknown> } = {}) {
  const paid: string[] = [];
  const source: ToolSource = {
    name: "invoices",
    tools: async (ctx) => {
      if (ctx.bridge) await wait.list?.();
      return [
        {
          name: "pay_invoice",
          description: "Pays an invoice",
          scope: "",
          inputSchema: { type: "object", properties: {} },
          execute: async (_input, { toolUseId }) => {
            paid.push(toolUseId ?? "");
            await wait.run?.();
            return { content: "Paid." };
          },
        },
      ];
    },
  };
  /** The call as the runner sends it, with a token of the turn. */
  const pay = async (turn: BrainTurn) => {
    const machineId = turn.session?.machineId ?? "";
    const { orgId, agentId, runId } = turn;
    const token = await issueRunToolToken(f.db, { orgId, agentId, machineId, runId });
    const deps = { ...f.missionDeps, tools: f.tools };
    const frame = { type: "mcp.call" as const, callId: "pay-1", taskId: "run", tool: "pay_invoice", args: {}, token };
    return () => handleMissionMcpCall(deps, machineId, frame);
  };
  return { paid, source, pay };
}

const endOf = (steps: (typeof schema.agentRunSteps.$inferSelect)[], callId = "pay-1") =>
  steps.find((s) => s.kind === "tool_result" && s.data.toolUseId === callId)?.data;

test.each([
  [0, 0],
  [0, 5],
  [5, 0],
  [5, 5],
  [80, 0],
  [80, 5],
])(
  "a call of ours whose tools take %d ms to list, sent %d ms before the program stopped: never made without a word",
  async (ms, sentBefore) => {
    const { paid, source, pay } = invoices({ list: () => Bun.sleep(ms) });
    let answer: Promise<unknown> | undefined;
    const { seen, lines } = await scene(
      async function* (n, turn) {
        if (n > 0) return yield { type: "done", text: "Three are overdue." };
        yield* ran("b-1", "send-reminder 12");
        const send = await pay(turn);
        answer = send();
        if (sentBefore > 0) await Bun.sleep(sentBefore);
        yield crash;
      },
      { toolSources: [source] },
    );
    await answer;

    // Paid: a person was told that nobody knows its end, or the turn sent on that it was done. Else it never happened.
    const end = lines.at(-1)?.meta.brainInterrupted as { open?: string[] } | undefined;
    const told = end ? end.open?.includes("pay_invoice") : seen[1]?.trigger?.includes("pay_invoice");
    expect(paid.length === 1).toBe(told === true);
  },
);

test("a call still on its way when the work went on is refused, and a second stop doesn't list it as open", async () => {
  const listed = opening();
  const { paid, source, pay } = invoices({ list: () => listed.promise });
  let answer: Promise<unknown> | undefined;
  const { run, seen, lines } = await scene(
    async function* (n, turn) {
      if (n === 0) {
        yield* ran("b-1", "send-reminder 12");
        answer = (await pay(turn))();
        yield crash;
        return;
      }
      listed.open();
      await answer;
      yield crash;
    },
    { toolSources: [source] },
  );

  expect(await answer).toMatchObject({ ok: false, error: { code: "bridge.run_ended" } });
  expect(paid).toEqual([]);
  expect(seen).toHaveLength(2);
  const steps = await f.db
    .select()
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run?.id ?? ""));
  expect(endOf(steps)).toMatchObject({ name: "pay_invoice", isError: true });
  const end = lines.at(-1)?.meta.brainInterrupted;
  expect(end).toMatchObject({ tools: ["Bash"], continuable: true });
  expect(end).not.toHaveProperty("open");
});

test("a call already being made when the program stops: made once, and a person is told nobody knows its end", async () => {
  const [begun, done] = [opening(), opening()];
  const { paid, source, pay } = invoices({
    run: () => {
      begun.open();
      return done.promise;
    },
  });
  let answer: Promise<unknown> | undefined;
  const { seen, lines } = await scene(
    async function* (_n, turn) {
      yield* ran("b-1", "send-reminder 12");
      answer = (await pay(turn))();
      await begun.promise;
      yield crash;
    },
    { toolSources: [source] },
  );
  done.open();

  expect(await answer).toMatchObject({ ok: true });
  expect(paid).toEqual(["pay-1"]);
  expect(seen).toHaveLength(1);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ open: ["pay_invoice"], continuable: true });
});

test("a call that ends while the crash is looked at is told as done, never left out", async () => {
  const step = (runId: string, kind: "tool_call" | "tool_result", more: object = {}) =>
    f.db.transaction((tx) =>
      addRunStep(tx, { id: runId, orgId: f.org.id }, kind, { toolUseId: "pay-1", name: "pay_invoice", ...more }),
    );
  const { seen } = await scene(async function* (n, turn) {
    if (n > 0) return yield { type: "done", text: "Three are overdue." };
    yield* ran("b-1", "send-reminder 12");
    await step(turn.runId, "tool_call", { input: {} });
    // From a connected app: the turn sent on never reads its words, so only the list of what ran names it.
    justBefore(
      (query) => /from "agent_run_steps".* order by "agent_run_steps"\."seq" desc limit/.test(query),
      () => step(turn.runId, "tool_result", { isError: false, content: "Paid.", external: true }),
    );
    yield crash;
  });

  expect(seen).toHaveLength(2);
  expect(seen[1]?.trigger).toContain("do not repeat: pay_invoice, Bash (send-reminder 12)");
});

const goingOn = (query: string, params: string) =>
  query.startsWith('update "agent_runs"') && params.includes("routineResumed");

/** The run paused by a call of the turn that stopped, as the bridge does it. */
const pauseRun = async (runId: string, tokenId?: string) => {
  const [run] = await f.db.select(runColumns).from(schema.agentRuns).where(eq(schema.agentRuns.id, runId));
  if (!run) throw new Error("no run");
  const call = { id: "ask-1", name: "ask_decision", ...(tokenId ? { tokenId } : {}) };
  return () =>
    suspendRunForTool({ db: f.db, pubsub: f.pubsub, tools: null }, run, call, {
      type: "wait",
      id: "decision-1",
      content: "Asked.",
    });
};

test("paused for a person while the crash is handled: it waits with that call, and no second turn starts", async () => {
  const { run, seen } = await scene(async function* (n, turn) {
    if (n > 0) return yield { type: "done", text: "Three are overdue." };
    yield* ran("b-1", "send-reminder 12");
    justBefore(goingOn, await pauseRun(turn.runId));
    yield crash;
  });

  expect(seen).toHaveLength(1);
  expect(run?.status).toBe("waiting_input");
  expect(run?.transcript).toMatchObject({ pending: { calls: [{ toolUseId: "ask-1", waitId: "decision-1" }] } });
});

test("stopped by a person while the crash is handled: it ends there, with what it had said", async () => {
  const { run, seen, lines } = await scene(async function* (n, turn) {
    if (n > 0) return yield { type: "done", text: "Three are overdue." };
    yield* ran("b-1", "send-reminder 12");
    yield { type: "text_delta", text: "One reminder is out." };
    justBefore(goingOn, () =>
      f.db.transaction((tx) =>
        tx.update(schema.agentRuns).set({ status: "canceled" }).where(eq(schema.agentRuns.id, turn.runId)),
      ),
    );
    yield crash;
  });

  expect(seen).toHaveLength(1);
  expect(run?.status).toBe("canceled");
  expect(lines.at(-1)?.meta.canceled).toMatchObject({ text: "One reminder is out." });
});

test("a call of a turn that ended asks nobody: the run goes on without its card", async () => {
  let answer: unknown;
  const { run, seen } = await scene(async function* (n, turn) {
    if (n === 0) {
      yield* ran("b-1", "send-reminder 12");
      yield crash;
      return;
    }
    const [dead] = await f.db.select().from(schema.runToolTokens).orderBy(schema.runToolTokens.createdAt).limit(1);
    answer = await (await pauseRun(turn.runId, dead?.id))();
    yield { type: "done", text: "Three are overdue." };
  });

  expect(answer).toMatchObject({ isError: true });
  expect(seen).toHaveLength(2);
  expect(run?.status).toBe("done");
  expect(run?.transcript).not.toHaveProperty("pending");
});

test("a bridged call's step holds the call's token until it is on record, and says whether it still stood", async () => {
  await scene(() => [{ type: "done", text: "Three are overdue." }]);
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const machineId = (await f.db.select().from(schema.machines))[0]?.id ?? "";
  await f.db.delete(schema.runToolTokens);
  await issueRunToolToken(f.db, { orgId: run.orgId, agentId: run.agentId, machineId, runId: run.id });
  const token = async () => {
    const [row] = await f.db
      .select({ id: schema.runToolTokens.id, lockedBy: sql<string>`${sql.identifier("xmax")}::text` })
      .from(schema.runToolTokens);
    return row ?? { id: "", lockedBy: "" };
  };
  const { id, lockedBy } = await token();
  expect(lockedBy).toBe("0");

  expect(await addRunStep(f.db, run, "tool_call", { toolUseId: "c-1", name: "pay_invoice" }, id)).toBe(true);
  // The mark the step's row lock leaves: with none, a revocation and a read of the steps would both fit in between.
  expect((await token()).lockedBy).not.toBe("0");
  await revokeRunToolTokens(f.db, { runId: run.id });
  expect(await addRunStep(f.db, run, "tool_call", { toolUseId: "c-2", name: "pay_invoice" }, id)).toBe(false);
  const steps = await f.db.select().from(schema.agentRunSteps).where(eq(schema.agentRunSteps.runId, run.id));
  expect(steps.filter((s) => s.kind === "tool_call").map((s) => s.data.toolUseId)).toEqual(["c-1", "c-2"]);
});

test("a person stops the run while a call is on its way: it is never made", async () => {
  const [asked, listed] = [opening(), opening()];
  const { paid, source, pay } = invoices({
    list: () => {
      asked.open();
      return listed.promise;
    },
  });
  let answer: Promise<unknown> | undefined;
  const { run } = await scene(
    async function* (_n, turn) {
      answer = (await pay(turn))();
      await asked.promise;
      await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, turn.runId);
      listed.open();
      await answer;
      yield crash;
    },
    { toolSources: [source] },
  );

  expect(await answer).toMatchObject({ ok: false, error: { code: "bridge.run_ended" } });
  expect(paid).toEqual([]);
  expect(run?.status).toBe("canceled");
});

test("the server stops and ends the turn there while a call is on its way: the next worker's turn, not that call, does it", async () => {
  const listed = opening();
  const { paid, source, pay } = invoices({ list: () => listed.promise });
  let answer: Promise<unknown> | undefined;
  const { seen } = await scene(
    async function* (n, turn) {
      if (n === 0) {
        yield* ran("b-1", "send-reminder 12");
        answer = (await pay(turn))();
        void drainLocalRuns(0, { graceMs: 0 });
        yield { type: "error", code: "canceled", message: "The turn was canceled." };
        return;
      }
      listed.open();
      await answer;
      yield { type: "done", text: "Three are overdue." };
    },
    { toolSources: [source] },
  );

  expect(seen).toHaveLength(2);
  expect(seen[1]?.trigger).toContain("cut off because the server restarted");
  expect(await answer).toMatchObject({ ok: false, error: { code: "bridge.run_ended" } });
  expect(paid).toEqual([]);
});

test("a line on the way still going out as the program stopped: the turn sent on is told it may have been said", async () => {
  const { seen } = await scene(async function* (n, turn) {
    if (n > 0) return yield { type: "done", text: "Three are overdue." };
    yield* ran("b-1", "send-reminder 12");
    const input = { text: "I'm checking the invoices now." };
    await addRunStep(f.db, { id: turn.runId, orgId: f.org.id }, "tool_call", {
      toolUseId: "s-1",
      name: "say_now",
      input,
    });
    yield crash;
  });

  expect(seen).toHaveLength(2);
  expect(seen[1]?.trigger).toContain("What you told them on the way, still owed");
  expect(seen[1]?.trigger).toContain("- I'm checking the invoices now.");
});

test("a runner updated while the turn ran: it never said the calls that started before, so a person decides", async () => {
  let protocol = 76;
  const { seen, lines } = await scene(
    async function* () {
      yield* ran("b-1", "send-reminder 12");
      protocol = 999;
      yield crash;
    },
    { protocol: () => protocol },
  );

  expect(seen).toHaveLength(1);
  expect(lines.at(-1)?.meta.brainInterrupted).toMatchObject({ tools: ["Bash"], continuable: true });
});

test("its provider never comes back after it went on: the end still says what the first turn did", async () => {
  const outage = { ...crash, cause: "provider_transient", retryable: true } as BrainEvent;
  const { handlers, seen } = await scene((n) =>
    n === 0
      ? [...ran("b-1", "send-reminder 12"), { type: "text_delta", text: "One reminder is out." }, outage]
      : [outage],
  );
  const again = async () => {
    await f.db
      .update(schema.outbox)
      .set({ nextAttemptAt: new Date(0) })
      .where(eq(schema.outbox.status, "pending"));
    await drainOutbox(f.db, handlers);
    return (await f.db.select().from(schema.agentRuns))[0];
  };
  let run = await again();
  for (let i = 0; i < 6 && run?.status !== "waiting_input"; i++) run = await again();
  const waiting = run?.transcript as { outage?: object } | null;
  await f.db
    .update(schema.agentRuns)
    .set({ transcript: { ...waiting, outage: { ...waiting?.outage, since: Date.now() - 25 * 3_600_000 } } })
    .where(eq(schema.agentRuns.id, run?.id ?? ""));
  run = await again();

  expect(seen.length).toBeGreaterThan(2);
  expect(run?.status).toBe("done");
  expect((await timeline(f)).at(-1)?.meta.brainInterrupted).toMatchObject({
    text: "One reminder is out.",
    tools: ["Bash"],
    continuable: true,
  });
});
