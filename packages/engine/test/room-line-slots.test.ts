import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { schema } from "@agenteschat/db";
import { ROOM_SLOT_GRACE_MS, roomGate, roomHead } from "../src";
import { type Fixture, setup } from "./fixtures";
import { pairMachine, RUNNER } from "./machine-fixtures";

/**
 * A run first in its computer's line asks for room with a job, and that job needs one of the server's slots. While
 * none takes it (routines' runs share half of the long slots), the line goes on for whoever can ask.
 */

setDefaultTimeout(60_000);

let f: Fixture;
afterEach(async () => {
  await f?.close();
  f = undefined as unknown as Fixture;
});

const { agentRuns, outbox } = schema;

async function line() {
  f = await setup();
  const { machineId } = await pairMachine({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, RUNNER);
  const id = Bun.randomUUIDv7();
  const waitId = Bun.randomUUIDv7();
  // A routine's run, a minute in line.
  await f.db.insert(agentRuns).values({
    id,
    orgId: f.org.id,
    agentId: f.agent.id,
    channelId: f.general.id,
    threadRootId: id,
    triggerMessageId: id,
    trigger: "mention",
    hop: 1,
    status: "waiting_input",
    background: true,
    waitingMachineId: machineId,
    transcript: {
      waitingForBrain: { kind: "claude_code", machineId, code: "busy", waitId },
      roomWaitSince: Date.now() - 60_000,
      roomAsked: true,
    },
  });
  /** One of its wakes, due `ago` ms ago. */
  const wake = (ago: number, status: "pending" | "processing" = "pending", why = "room") =>
    f.db.insert(outbox).values({
      orgId: f.org.id,
      kind: "agent_run.execute",
      payload: { runId: id, wait: waitId },
      dedupeKey: `agent_run.execute:${id}:${why}:${waitId}`,
      status,
      nextAttemptAt: new Date(Date.now() - ago),
    });
  /** Another agent's question, come to the same computer just now. */
  const question = () =>
    roomGate(f.db, { id: Bun.randomUUIDv7(), orgId: f.org.id }, machineId, { rank: 2, since: Date.now() });
  return { machineId, id, wake, question };
}

test("a routine's run whose wake no worker takes holds back nobody in its computer's line", async () => {
  const { machineId, wake, question } = await line();
  await wake(ROOM_SLOT_GRACE_MS + 1_000);
  expect(await question()).toBeNull();
  expect(await roomHead(f.db, machineId)).toBeNull();
});

test("it holds the line while its wake is for later, only just due, or in a worker's hands", async () => {
  const { machineId, id, wake, question } = await line();
  await wake(-15_000);
  expect((await question())?.cause).toBe("line");
  await wake(0, "pending", "room-kick");
  expect((await question())?.cause).toBe("line");
  await wake(60_000, "processing", "steer");
  expect((await question())?.cause).toBe("line");
  expect((await roomHead(f.db, machineId))?.id).toBe(id);
});

test("another run's late wake says nothing of this one", async () => {
  const { id, question } = await line();
  const other = Bun.randomUUIDv7();
  await f.db.insert(outbox).values({
    orgId: f.org.id,
    kind: "agent_run.execute",
    payload: { runId: other },
    dedupeKey: `agent_run.execute:${other}`,
    nextAttemptAt: new Date(Date.now() - 60_000),
  });
  expect(other).not.toBe(id);
  expect((await question())?.cause).toBe("line");
});
