import { afterEach, expect, test } from "bun:test";
import { orgTopic } from "@agenteschat/adapters";
import { eq, schema } from "@agenteschat/db";
import { listDevices, type MachineHub } from "../src";
import { type Fixture, setup } from "./fixtures";
import { fakeRunner, pairMachine, RUNNER } from "./machine-fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.machineHub?.stop();
  await f?.close();
});

const since = "2026-12-23T18:00:00.000Z";
const why = "Failed to listen at ::1";

test("the agents that can't run anything on a computer come with its hello and each change, and show on its device", async () => {
  f = await setup({ machines: true });
  const paired = await pairMachine(f, f.owner.id, f.org.id, { name: "Build PC", ...RUNNER });
  const runner = fakeRunner(f.machineHub as MachineHub);
  const failure = { agentId: f.agent.id, since, error: why };
  // An agent deleted since has no work there.
  const gone = { agentId: crypto.randomUUID(), since: "2026-12-22T18:00:00.000Z", error: "older" };
  await runner.hello(paired.token, { workersFailed: [gone, failure] });
  await Bun.sleep(5);
  const shown = async () =>
    (await listDevices(f.db, f.org.id, f.owner.id)).devices.find((d) => d.id === paired.machineId)?.workFailed;
  expect(await shown()).toEqual({ agentIds: [f.agent.id], since, error: why });

  // Offline, nothing runs there whatever the cause.
  const online = (on: boolean) =>
    f.db.update(schema.machines).set({ online: on }).where(eq(schema.machines.id, paired.machineId));
  await online(false);
  expect(await shown()).toBeNull();
  await online(true);
  expect(await shown()).not.toBeNull();

  const events: Record<string, unknown>[] = [];
  f.pubsub.subscribe(orgTopic(f.org.id), (e) => events.push((e as { event?: Record<string, unknown> }).event ?? {}));
  await runner.frame({ type: "workers.changed", failed: [] });
  await Bun.sleep(5);
  expect(await shown()).toBeNull();
  expect(events).toContainEqual({ type: "machine.updated", machineId: paired.machineId, workers: true });
});
