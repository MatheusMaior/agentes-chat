import { afterEach, expect, test } from "bun:test";
import { MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters";
import { asc, eq, schema } from "@agenteschat/db";
import {
  type Brain,
  createJobHandlers,
  drainOutbox,
  type MachineStatus,
  operatorRunTrace,
  postPersonMessage,
  queueRoutineRun,
} from "../src";
import { stepLine } from "../src/talker-snapshot";
import { type Fixture, SECRET, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";
import { channelRoutine, routineRow } from "./routine-fixtures";

/**
 * The computer stopping a brain's CLI for its silence, on the run's trail as a `brain_stalled` error step the
 * operator's trace reads; the calls the CLI ran itself are not written there, one row each.
 */

let f: Fixture;
afterEach(() => f?.close());

const onComputer = async (brain: Brain) => {
  f = await setup({ contextTools: true });
  const deps = { db: f.db, pubsub: f.pubsub, publicUrl: "https://agentes.chat" };
  const paired = await pairMachine(deps, f.owner.id, f.org.id, {
    name: "MacBook",
    hostname: "mac",
    os: "darwin",
    arch: "arm64",
    version: "0.8.0",
    protocol: MACHINE_PROTOCOL_VERSION,
    workspace: "/Users/w/agentes",
    exec: true,
  });
  await f.db
    .update(schema.agents)
    .set({ machineId: paired.machineId, brain: "claude_code" })
    .where(eq(schema.agents.id, f.agent.id));
  return createJobHandlers({
    ...f.jobDeps,
    brains: { claude_code: () => brain },
    machines: {
      status: async (id): Promise<MachineStatus> => ({
        id,
        orgId: f.org.id,
        name: "MacBook",
        online: true,
        execAllowed: true,
        os: "darwin",
        protocol: 8,
        executors: { claude: { version: "2.1.300", loggedIn: true }, detectedAt: new Date().toISOString() },
      }),
    },
  });
};

test("a stall the computer recovered from is kept on the trail; its own calls only as compact steps", async () => {
  const brain: Brain = {
    kind: "claude_code",
    async *run(_turn, io) {
      yield { type: "tool_started", id: "b1", name: "Bash" };
      await new Promise((r) => setTimeout(r, 30));
      yield {
        type: "tool_call",
        id: "b1",
        name: "Bash",
        input: { command: "npm run build -- --mode production" },
        executed: { content: "exit 1", isError: true },
      };
      // The computer stopped its quiet CLI and sent the turn again on the resumed session.
      yield {
        type: "stalled",
        phase: "tool",
        tool: "Bash",
        label: "Bash (npm run build -- --mode production)",
        silentMs: 420_000,
        resumed: true,
      };
      const input = { query: "release notes" };
      const result = await io.executeTool({ id: "s1", name: "search_context", input });
      yield { type: "tool_call", id: "s1", name: "search_context", input, executed: result };
      // A brain that tells its call only once it ended: no time of its own.
      yield {
        type: "tool_call",
        id: "w1",
        name: "Write",
        input: { file_path: "notes.md" },
        executed: { content: "ok" },
      };
      yield { type: "text_delta", text: "Notas da versão prontas." };
      yield { type: "done", text: "Notas da versão prontas." };
    },
  };
  const handlers = await onComputer(brain);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev prepara as notas da versão?",
  });
  await drainOutbox(f.db, handlers);

  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  expect(run.status).toBe("done");
  const steps = await f.db
    .select()
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run.id))
    .orderBy(asc(schema.agentRunSteps.seq));
  // Outside a code session its own calls of work are one compact step each (what it did, never its output), for
  // what later runs read of its past work; ours are the bridge's tool steps.
  const own = steps.flatMap((s) => {
    const cli =
      s.kind === "context" ? (s.data as { cliTool?: { name: string; ok: boolean; output?: string } }).cliTool : null;
    return cli ? [[cli.name, cli.ok, cli.output]] : [];
  });
  expect(own).toEqual([
    ["Bash", false, undefined],
    ["Write", true, undefined],
  ]);
  expect(steps.some((s) => s.kind === "tool_call" && s.data.name === "search_context")).toBe(true);
  const stalled = steps.filter((s) => s.kind === "error" && s.data.reason === "brain_stalled");
  expect(stalled.map((s) => s.data)).toEqual([
    {
      reason: "brain_stalled",
      code: "tool",
      tool: "Bash",
      label: "Bash (npm run build -- --mode production)",
      silentMs: 420_000,
      resumed: true,
    },
  ]);

  // The operator reads which tool and how long; never what it ran on.
  const trail = (await operatorRunTrace(f.db, run.id, { limit: 200, secret: SECRET }))?.steps ?? [];
  const stall = trail.find((s) => s.kind === "error" && s.reason === "brain_stalled");
  expect(stall).toMatchObject({ code: "tool", tool: "Bash", durationMs: 420_000 });
  expect(JSON.stringify(trail)).not.toContain("npm run build");
});

test("what the brain's CLI refused on its own is a `brain_refused` error step; the trace names the tool, not why", async () => {
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      yield {
        type: "refused",
        by: "auto_review",
        tool: "shell",
        label: "rm -rf build",
        why: "Deletes files outside the task.",
      };
      yield { type: "refused", by: "codex", tool: "post_file", label: "agenteschat_agentes" };
      yield { type: "text_delta", text: "A revisão automática recusou." };
      yield { type: "done", text: "A revisão automática recusou." };
    },
  };
  const handlers = await onComputer(brain);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev limpa o build?",
  });
  await drainOutbox(f.db, handlers);

  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  expect(run.status).toBe("done");
  const steps = await f.db
    .select()
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run.id))
    .orderBy(asc(schema.agentRunSteps.seq));
  expect(steps.filter((s) => s.kind === "error").map((s) => s.data)).toEqual([
    {
      reason: "brain_refused",
      code: "auto_review",
      tool: "shell",
      label: "rm -rf build",
      why: "Deletes files outside the task.",
    },
    { reason: "brain_refused", code: "codex", tool: "post_file", label: "agenteschat_agentes" },
  ]);

  const trail = (await operatorRunTrace(f.db, run.id, { limit: 200, secret: SECRET }))?.steps ?? [];
  expect(
    trail.filter((s) => s.kind === "error").map((s) => ({ reason: s.reason, code: s.code, tool: s.tool })),
  ).toEqual([
    { reason: "brain_refused", code: "auto_review", tool: "shell" },
    { reason: "brain_refused", code: "codex", tool: "post_file" },
  ]);
  expect(JSON.stringify(trail)).not.toContain("Deletes files");
  // The fast reply tells it in words, without the reason either.
  expect(
    steps.filter((s) => s.kind === "error").map((s) => stepLine(s.kind, s.data as Record<string, unknown>)),
  ).toEqual(["its AI on its computer refused to run shell", "its AI on its computer refused to run post_file"]);
});

test("a routine's run marks its computer's calls that left nothing behind, for its script to be measured by", async () => {
  const brain: Brain = {
    kind: "claude_code",
    async *run() {
      for (const [id, name, input] of [
        ["b1", "Bash", { command: "TZ=America/Sao_Paulo date +%F" }],
        ["b2", "Bash", { command: "echo 1 > visto.txt" }],
      ] as const)
        yield { type: "tool_call", id, name, input, executed: { content: "ok" } };
      yield { type: "text_delta", text: "Nada novo." };
      yield { type: "done", text: "Nada novo." };
    },
  };
  const handlers = await onComputer(brain);
  const routine = await channelRoutine(f, { name: "Preço", prompt: "Veja o preço e avise quando mudar." });
  await queueRoutineRun({ db: f.db }, await routineRow(f, routine.id), new Date(Date.now() - 60_000), "schedule");
  await drainOutbox(f.db, handlers);
  const steps = await f.db
    .select({ data: schema.agentRunSteps.data })
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.kind, "context"))
    .orderBy(asc(schema.agentRunSteps.seq));
  const own = steps.flatMap(({ data }) => (data.cliTool ? [data.scriptCompatible] : []));
  expect(own).toEqual([true, undefined]);
});
