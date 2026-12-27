import { afterEach, expect, test } from "bun:test";
import { LOCKED_BRAIN_PROTOCOL, MACHINE_PROTOCOL_VERSION, type ServerFrame } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import { SCRIPT_ASK_AGAIN, SCRIPT_ASK_RETRY } from "@agenteschat/engine";
import { browser, createTestServer, pairComputer, seedOrg, signUp, type TestServer } from "./harness";

/**
 * ADR 0317 §1 on a computer brain: a routine's run, its firing's work done, is asked whether to write the routine's
 * script (its habit). That answer only reads and writes the script, which the Tool Gateway holds for our tools; the
 * computer's own tools (terminal, files) aren't the gateway's, so the turn gets our tools alone, the locked turn.
 */

let t: TestServer;
afterEach(() => t.close());

const RUNNER = {
  hostname: "mac",
  os: "darwin",
  arch: "arm64",
  version: "0.5.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/Users/w/agentes",
};

type Turn = Extract<ServerFrame, { type: "request"; op: "brain.turn" }>;

/**
 * A connected runner that ends every brain turn at once and keeps what each one asked for; with `limitAtQuestion`, the
 * turn asked about a habit is cut by its plan's limit before the agent says anything.
 */
function fakeRunner(protocol: number, limitAtQuestion = false) {
  const hub = t.engine.machineHub;
  const turns: Turn[] = [];
  const reply = (frame: unknown) => hub.message(conn, JSON.stringify(frame));
  const conn = hub.open({
    send(text: string) {
      const frame = JSON.parse(text) as ServerFrame;
      if (frame.type !== "request") return;
      setTimeout(() => {
        const ok = (data: unknown) => void reply({ type: "result", id: frame.id, ok: true, data });
        if (frame.op === "brain.turn") {
          turns.push(frame);
          const final =
            limitAtQuestion && frame.prompt.includes("# A script for this routine")
              ? { type: "error", code: "plan_limit", message: "You've hit your limit.", worked: false }
              : { type: "done", text: "Nada novo.", session: { id: frame.session.id } };
          return void reply({ type: "brain.done", runId: frame.runId }).then(() => ok({ runId: frame.runId, final }));
        }
        return ok({ size: 0 });
      }, 1);
    },
    close() {},
  });
  const executors = {
    claude: { version: "2.1.300 (Claude Code)", loggedIn: true, authMethod: "claude.ai", plan: "max" },
  };
  return {
    turns,
    hello: (token: string) => reply({ type: "hello", token, ...RUNNER, protocol, exec: true, executors }),
  };
}

/**
 * The owner's Claude Code agent on their computer, whose runner speaks `protocol`, with a routine of every weekday
 * (often enough for a habit) whose people allow one, fired once as on its schedule: the turns its runner was sent, and the run.
 */
async function firedOn(protocol: number, limitAtQuestion = false) {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, agentId, channelId } = await seedOrg(owner);
  const api = (path: string, init?: Parameters<typeof owner>[1]) =>
    owner(`/api/app/organizations/${orgId}${path}`, init);
  const paired = await pairComputer(t, api, { ...RUNNER, exec: true }, { name: "MacBook" });
  await api(`/agents/${agentId}/computer/target`, { method: "PUT", json: { machineId: paired.machineId } });
  const runner = fakeRunner(protocol, limitAtQuestion);
  await runner.hello(paired.token);
  expect((await api(`/agents/${agentId}/brain`, { method: "PUT", json: { brain: "claude_code" } })).status).toBe(200);
  const created = await api("/routines", {
    json: {
      agentId,
      prompt: "Veja se saiu uma versão nova do Bun e avise.",
      target: { type: "channel", channelId },
      trigger: { type: "schedule", phrase: "dias úteis às 9h" },
    },
  });
  expect(created.status).toBe(201);
  const { id } = (await created.json()) as { id: string };
  expect((await api(`/routines/${id}`, { method: "PATCH", json: { scriptsAllowed: true } })).status).toBe(200);

  expect((await api(`/routines/${id}/run`, { json: {} })).status).toBeLessThan(300);
  // Counted as its schedule's slot: a run by hand would also wake the agent to tell its answer.
  await t.db.update(schema.routineRuns).set({ trigger: "schedule" }).where(eq(schema.routineRuns.routineId, id));
  for (let i = 0; i < 8; i++) await t.drain();
  const [run] = await t.db.select().from(schema.routineRuns).where(eq(schema.routineRuns.routineId, id));
  const [routine] = await t.db.select().from(schema.routines).where(eq(schema.routines.id, id));
  const unanswered = await t.db
    .select({ data: schema.agentRunSteps.data })
    .from(schema.agentRunSteps)
    .where(and(eq(schema.agentRunSteps.runId, run?.agentRunId ?? ""), eq(schema.agentRunSteps.kind, "context")));
  const causes = unanswered.flatMap((s) => ("scriptUnanswered" in s.data ? [s.data] : []));
  return { turns: runner.turns, run, askedAt: routine?.scriptAskedAt ?? null, causes };
}

/** How long until the routine may ask again, from its `script_asked_at`. */
const askableIn = (askedAt: Date | null) => (askedAt ? askedAt.getTime() + SCRIPT_ASK_AGAIN - Date.now() : 0);

test("a computer brain answers its routine's question about a habit with our tools alone: no terminal, no files", async () => {
  const { turns, run, askedAt, causes } = await firedOn(MACHINE_PROTOCOL_VERSION);
  const [work, answer, ...more] = turns;
  // The firing's work is the agent's own turn, as always: its computer's tools with it.
  expect(work?.prompt).not.toContain("# A script for this routine");
  expect(work?.permissions?.mode).not.toBe("chat");
  // Then, in the same session, the question, answered with our tools alone.
  expect(answer?.prompt).toContain("# A script for this routine");
  expect(answer?.prompt).toContain("It has your agentes.chat tools and nothing else: no terminal, no files.");
  expect(answer?.session.id).toBe(work?.session.id ?? "");
  expect(answer?.permissions).toEqual({ mode: "chat" });
  expect(more).toEqual([]);
  expect(run).toMatchObject({ status: "silent", summary: "Nada novo." });
  // It answered (no script): that holds the question for its whole while.
  expect(causes).toEqual([]);
  expect(askableIn(askedAt)).toBeGreaterThan(SCRIPT_ASK_AGAIN - 60_000);
});

test("a runner too old to keep its CLI to our tools never gets the question: the firing ends with its record", async () => {
  const { turns, run, askedAt, causes } = await firedOn(LOCKED_BRAIN_PROTOCOL - 1);
  expect(turns).toHaveLength(1);
  expect(turns[0]?.prompt).not.toContain("# A script for this routine");
  expect(run).toMatchObject({ status: "silent", summary: "Nada novo." });
  // No answer came, which is no "no": the trace says why, and a firing a day later may ask again.
  expect(causes).toEqual([{ scriptUnanswered: "unavailable", code: "runner_outdated" }]);
  expect(Math.abs(askableIn(askedAt) - SCRIPT_ASK_RETRY)).toBeLessThan(60_000);
});

test("a plan's limit that cuts the question before any answer ends the firing with its record and asks again a day later", async () => {
  const { turns, run, askedAt, causes } = await firedOn(MACHINE_PROTOCOL_VERSION, true);
  expect(turns).toHaveLength(2);
  expect(turns[1]?.prompt).toContain("# A script for this routine");
  // The firing's own work stands: its record, never a wait on the plan nor a failure.
  expect(run).toMatchObject({ status: "silent", summary: "Nada novo." });
  expect(causes).toEqual([{ scriptUnanswered: "unavailable", code: "plan_limit" }]);
  expect(Math.abs(askableIn(askedAt) - SCRIPT_ASK_RETRY)).toBeLessThan(60_000);
});
