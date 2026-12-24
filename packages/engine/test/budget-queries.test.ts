import { afterEach, expect, test } from "bun:test";
import { countQueries, currentQueryCount, eq, schema } from "@agenteschat/db";
import { ProviderError } from "@agenteschat/providers";
import {
  createChannel,
  createJobHandlers,
  drainOutbox,
  enableCaches,
  issueFromMessage,
  markSetupUsed,
  postPersonMessage,
  type StageTiming,
  setWakeAtRunStart,
  updateIssue,
  wakeForRuns,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { until } from "./stream-fixtures";

let f: Fixture;
afterEach(async () => {
  enableCaches(false);
  setWakeAtRunStart(false);
  await f?.close();
});

/**
 * Round-trip budget of the hot path (the database may be ~185 ms away): a mention run on warm caches, as a running
 * server makes it. Counts SQL statements; transaction BEGIN/COMMIT are not counted. Raise these only on purpose.
 */
async function mentionRun(options: { askAgent?: boolean; sayNow?: boolean } = {}) {
  let beforeModel = -1;
  const statusPicked = new Set<string>();
  f = await setup({
    ...options,
    reply: (req) => {
      // The agent's call only: the router's (structured output) may run after an agent's answer (ADR 0034).
      if (!req.outputSchema) beforeModel = currentQueryCount();
      return { chunks: [req.outputSchema ? '{"needs_agent":0,"scores":[],"reason":"none"}' : "ok"] };
    },
    judge: (kind, _id, _state, _question, request) => {
      if (kind === "agent_status" && request.runId) statusPicked.add(request.runId);
      return undefined;
    },
  });
  // Its open tasks from private channels it isn't in: hidden from #general, in the same one statement.
  const deps = { db: f.db, pubsub: f.pubsub };
  for (const n of [1, 2, 3]) {
    const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: `secreto-${n}`, visibility: "private" });
    const said = await postPersonMessage(deps, f.owner.id, f.org.id, secret.id, { body: `Cofre ${n}` });
    const issue = await issueFromMessage(deps, f.owner.id, f.org.id, said.id);
    await updateIssue(deps, { type: "person", userId: f.owner.id }, f.org.id, issue.id, {
      assignees: [{ type: "agent", id: f.agent.id }],
    });
  }
  // In use, as a running server's agents are: its first finished run marks it once (ADR 0155) and forgets its cached
  // row, which would leave the measured run a cold cache.
  await markSetupUsed(f.db, f.org.id, f.agent.id);
  enableCaches();
  let profile: { runId: string; stages: StageTiming[]; total: { queries: number } } | null = null;
  const handlers = createJobHandlers({
    ...f.jobDeps,
    onRunProfile: (p) => {
      profile = p;
    },
  });
  // Warm the caches like a running server would have them (agent, org, channel, scopes).
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev warm up" });
  await drainOutbox(f.db, handlers);

  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev hi" });
  await drainOutbox(f.db, handlers);
  expect(beforeModel).toBeGreaterThan(0);
  expect(profile).not.toBeNull();
  const p = profile as unknown as { runId: string; stages: StageTiming[]; total: { queries: number } };
  expect(p.stages.map((s) => s.stage)).toEqual(["claim", "context", "model#1", "turn_end#1", "persist", "events"]);
  // Its status line is still picked, in a request of its own beside the run (ADR 0084 §8), counted in neither.
  await until(() => statusPicked.has(p.runId), "the run's status pick");
  return { beforeModel, total: p.total.queries, runId: p.runId };
}

test("claim → model request stays within 21 statements; a whole mention run within 43", async () => {
  const run = await mentionRun();
  // 11 since every agent has a budget (ADR 0026): the call always reserves (one statement on the fast path).
  // 12 since the run stores the brain it runs with (ADR 0053 §10).
  // 13 since a run's context lists the agent's open tasks (one statement however many, read while the thread is).
  // 14 since it lists the work the agent handed off from this conversation (ADR 0095; one statement, read beside them).
  // 15 since it says what the agent's other runs here hold (`heldHere`, one statement).
  // 16 since it names the secrets on its computer (one statement, ADR 0017). Who is behind a person's message is
  // that person, so its how-tos and their preferences (ADR 0120) cost no read of their own.
  // 17 since it lists the agent's background work in this conversation (ADR 0121; one statement, read beside them).
  // 18 since it says the person's app language (ADR 0122; one statement, read with the rest, no round trip of its own).
  // 19 since it reads the agent's notebook (ADR 0167, 2026-12-02; one statement for both pages, read with the rest).
  // 20 since it lists the agent's code sessions everyone here also reads (ADR 0215 §19; one statement, read beside the
  // open tasks).
  // 21 since a thin message ("@dev hi") searches memory with the messages before it (`runQueryText`; one statement,
  // read beside the context).
  expect(run.beforeModel).toBeLessThanOrEqual(21);
  // 22 since the reply carries how many tool calls the run made, so the apps leave "Ver o que ele fez" out at 0.
  // 23 with the open tasks, 24 with the work handed off, 25 with what other runs here hold.
  // 30 since every turn's end is decided and recorded (ADR 0097): the judgment through the gateway, its step, and
  // clearing the agent's `run_failed` notification there.
  // 31 since a run's browser profile turns end with it (ADR 0110 §4): one update on its terminal transition, which
  // can't wait for the turn's own expiry or the profile stays held from the people and agents who share it.
  // 34 since a reply says whether its run read outside text (ADR 0117, `runReadOutside`): its results (1), then the
  // message that woke it and its conversation (2), until the run is known to have read some.
  // 38 since a finished turn counts the how-tos it reused and decides whether it taught something (ADR 0120): its
  // calls and its how-tos (2), in the background after the reply; and the read before the model call above.
  // 38 with the background work read before the model call above.
  // 39 with the app language read before the model call above.
  // 40 since a turn's end puts back what a tool boundary handed it that its executor never confirmed (ADR 0112): one
  // statement, so a message read mid-turn is never lost.
  // 41 with the notebook read before the model call above.
  // 42 with the code sessions read before the model call above.
  // 43 with the thin message's earlier messages read before the model call above; a turn's end also reads the run's
  // own returns (`runReturns`, beside `wakes_later`).
  expect(run.total).toBeLessThanOrEqual(43);
});

test("with tools, as every production run has them (find_agent among them): within 28 before the model call, 50 in all", async () => {
  const run = await mentionRun({ askAgent: true, sayNow: true });
  // 4 more, all for the tool list and the prompt: who is behind the run (2, the Tool Gateway's policy), the connectors
  // it lacks (1) and whether the person may talk to agents ("# Your team", 1, beside the context's other reads).
  // 20 with the open requests it can withdraw (`withdraw_request`, one statement for its help, secrets and questions).
  // 20 with the secrets on its computer (ADR 0017), since who is behind the message is read once however many of the
  // run's parallel reads ask (`messageRoot`).
  // 21 with the background work in this conversation (ADR 0121).
  // 22 with the person's app language (ADR 0122).
  // 23 with the devices people connected (one statement the prompt's list and the tool lists share, `deviceRoster`).
  // 24 with what other agents already asked the person behind the message (ADR 0172; one statement, read beside them).
  // 25 with the agent's notebook (ADR 0167, 2026-12-02).
  // 26 with the agent's code sessions everyone here also reads (ADR 0215 §19).
  // 27 with the agent's plugins and its computer (ADR 0280; one statement, read beside the rest).
  // 28 with the messages before a thin message, which its memory search adds (`runQueryText`).
  // 29 with the agent's own pending approval cards across the workspace (`openApprovalsOf`, one statement).
  // 28 since who is behind the run comes from the run it claimed and the trigger it read, not from reading them again.
  expect(run.beforeModel).toBeLessThanOrEqual(28);
  // 36: the browser profile release above, and the turn-end judge naming the teammates the person may reach (ADR 0109):
  // whether they may talk to agents, read again because a resumed run has no context of its own to carry it from.
  // Who is behind the run comes from the run in memory, and the calls it tried are read only when it made some.
  // 40 with the open requests (1) and the reply's read-outside check above (3).
  // 42 with the secrets above and the finished turn's learning reads (ADR 0120).
  // 43 with the background work read before the model call above.
  // 44 with the app language read before the model call above.
  // 45 with what already waits on the person, read before the model call above.
  // 46 with the agent's approvals level, read fresh where its tools are listed (ADR 0173).
  // 47 with the notebook read before the model call above.
  // 48 with the code sessions read before the model call above.
  // 49 with the plugins read before the model call above.
  // 50 with the thin message's earlier messages read before the model call above.
  // 51 with the pending approval cards read before the model call above.
  // 50 with who is behind the run from memory, before the model call above.
  expect(run.total).toBeLessThanOrEqual(50);
});

test("the run keeps its stage profile in its own column, for the operator's analytics, and adds no step", async () => {
  const run = await mentionRun();
  const [row] = await f.db
    .select({ profiles: schema.agentRuns.profiles, transcript: schema.agentRuns.transcript })
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.id, run.runId));
  const stages = (kept: unknown) =>
    (kept as { stages: StageTiming[] }[] | undefined)?.map((p) => p.stages.map((s) => s.stage));
  expect(stages(row?.profiles)).toEqual([["claim", "context", "model#1", "turn_end#1", "persist", "events"]]);
  // When the claim ended, beside its stages: an ISO time, not a stage.
  const [kept] = (row?.profiles ?? []) as { endedAt: string; stages: StageTiming[] }[];
  // The context stage keeps its steps, back to back, inside its own time.
  const context = kept?.stages[1];
  expect(context?.parts?.map((s) => s.stage)).toEqual(["tools_granted", "ai_state", "checks", "build"]);
  expect(context?.parts?.reduce((n, s) => n + s.ms, 0)).toBeLessThanOrEqual((context?.ms ?? 0) + 0.5);
  expect(new Date(kept?.endedAt ?? "").toISOString()).toBe(kept?.endedAt ?? "");
  expect(row?.transcript?.profiles).toBeUndefined();
  const steps = await f.db
    .select({ data: schema.agentRunSteps.data })
    .from(schema.agentRunSteps)
    .where(eq(schema.agentRunSteps.runId, run.runId));
  expect(steps.some((s) => "profile" in s.data)).toBe(false);
});

test("a run that fails before its last stage keeps the time after its last mark as an end stage", async () => {
  f = await setup({ reply: () => new ProviderError("refused by the provider", false, 400) });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev hi" });
  await drainOutbox(f.db, f.handlers);
  const [row] = await f.db
    .select({ status: schema.agentRuns.status, profiles: schema.agentRuns.profiles })
    .from(schema.agentRuns);
  const [kept] = (row?.profiles ?? []) as { stages: StageTiming[] }[];
  expect(row?.status).toBe("failed");
  expect(kept?.stages.map((s) => s.stage)).toEqual(["claim", "context", "end"]);
});

test("WAKE_AT_RUN_START: the mention run keeps its budget, and an agent on the API costs no statement more warm", async () => {
  setWakeAtRunStart(true);
  const run = await mentionRun();
  expect(run.beforeModel).toBeLessThanOrEqual(21);
  expect(run.total).toBeLessThanOrEqual(43);
  // The posts above left the agent and the standing in the caches: its run asks no computer, and reads nothing.
  const { queries } = await countQueries(() =>
    wakeForRuns(f.db, f.org.id, crypto.randomUUID(), [{ id: crypto.randomUUID(), agentId: f.agent.id }]),
  );
  expect(queries).toBe(0);
});
