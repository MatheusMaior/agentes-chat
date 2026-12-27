import { MACHINE_PROTOCOL_VERSION } from "@agenteschat/adapters";
import { eq, schema, tracingLogger } from "@agenteschat/db";
import {
  type Brain,
  type BrainEvent,
  type BrainIO,
  type BrainTurn,
  enqueue,
  getMessage,
  listMessages,
  loadAgentStatuses,
  type MachineStatus,
  postPersonMessage,
  receiptsFor,
} from "../src";
import type { Fixture } from "./fixtures";
import { pairMachine } from "./machine-fixtures";

/** What the engine-brains tests share: a scripted computer brain, the agent's computer and its runs. */

export const RUNNER = {
  hostname: "mac",
  os: "darwin" as const,
  arch: "arm64",
  version: "0.8.0",
  protocol: MACHINE_PROTOCOL_VERSION,
  workspace: "/Users/w/agentes",
};

export const statusOf = (machineId: string, over: Partial<MachineStatus> = {}): MachineStatus => ({
  id: machineId,
  orgId: "org",
  name: "MacBook",
  online: true,
  execAllowed: true,
  os: "darwin",
  protocol: 8,
  executors: { claude: { version: "2.1.300", loggedIn: true }, detectedAt: new Date().toISOString() },
  ...over,
});

/** Pairs a computer and makes it the agent's, thinking with Claude Code. */
export async function computerAgent(fx: Fixture, over: Partial<typeof schema.agents.$inferInsert> = {}) {
  const deps = { db: fx.db, pubsub: fx.pubsub, publicUrl: "https://agentes.chat" };
  const paired = await pairMachine(deps, fx.owner.id, fx.org.id, { name: "MacBook", ...RUNNER, exec: true });
  await fx.db
    .update(schema.agents)
    .set({ machineId: paired.machineId, brain: "claude_code", ...over })
    .where(eq(schema.agents.id, fx.agent.id));
  return paired.machineId;
}

/** A Claude Code stand-in that replays a script per turn and keeps what each turn received. */
export function scriptedComputerBrain(
  script: (n: number, turn: BrainTurn, io: BrainIO) => AsyncIterable<BrainEvent> | BrainEvent[],
) {
  const seen: BrainTurn[] = [];
  const brain: Brain = {
    kind: "claude_code",
    async *run(turn, io) {
      const n = seen.length;
      seen.push({ ...turn, system: "", messages: [] });
      yield* script(n, turn, io) as AsyncIterable<BrainEvent>;
    },
  };
  return { brain, seen };
}

export const post = (fx: Fixture, body: string) =>
  postPersonMessage({ db: fx.db, pubsub: fx.pubsub }, fx.owner.id, fx.org.id, fx.general.id, { body });

/** The channel's main timeline: a run asked there answers there. */
export const timeline = (fx: Fixture) => listMessages(fx.db, fx.owner.id, fx.org.id, fx.general.id);

/** Another run of the agent in the channel's main timeline (one a new message there would have joined). */
export async function secondRun(fx: Fixture, triggerMessageId: string, hop = 1) {
  const [run] = await fx.db
    .insert(schema.agentRuns)
    .values({
      orgId: fx.org.id,
      agentId: fx.agent.id,
      channelId: fx.general.id,
      threadRootId: triggerMessageId,
      triggerMessageId,
      trigger: "router",
      hop,
    })
    .returning();
  if (!run) throw new Error("no run");
  await enqueue(fx.db, {
    orgId: fx.org.id,
    kind: "agent_run.execute",
    payload: { runId: run.id },
    dedupeKey: `agent_run.execute:${run.id}`,
  });
  return run;
}

/**
 * Has `work` happen right before the first statement that matches. It must open a transaction at once: PGlite is one
 * session that takes statements in order, so that transaction ends before the statement runs. Returns the restore.
 */
export function justBefore(matches: (query: string, params: string) => boolean, work: () => Promise<unknown>) {
  const { logQuery } = tracingLogger;
  const restore = () => {
    tracingLogger.logQuery = logQuery;
  };
  tracingLogger.logQuery = (query = "", params: unknown[] = []) => {
    if (matches(query, JSON.stringify(params))) {
      restore();
      void work();
    }
    logQuery();
  };
  return restore;
}

/** Opens once, from outside the turn. */
export function opening<T = void>() {
  let open!: (v: T) => void;
  const promise = new Promise<T>((r) => {
    open = r;
  });
  return { promise, open };
}

/** What the person's message, the agent's line and a hand-off read of the agent's one run. */
export async function readsOf(fx: Fixture) {
  const [run] = await fx.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const asked = await getMessage(fx.db, fx.org.id, run.triggerMessageId);
  const receipts = await receiptsFor(fx.db, fx.org.id, asked ? [asked] : []);
  const [status] = await loadAgentStatuses(fx.db, fx.org.id, new Date(), [fx.agent.id]);
  return {
    run,
    handled: receipts.get(run.triggerMessageId)?.handled.map(({ status, outage, computer }) => ({
      status,
      ...(outage ? { outage } : {}),
      ...(computer ? { computer } : {}),
    })),
    line: status?.status?.kind,
  };
}
