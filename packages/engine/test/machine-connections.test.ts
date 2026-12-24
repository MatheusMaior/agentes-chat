import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { analyticsRange, operatorConnectorAnalytics } from "../src/connector-usage";
import { activeConnections, moveConnectionToTeam } from "../src/connectors/connections";
import { machinePairing } from "../src/connectors/machine";
import { ConflictError, ForbiddenError, NotFoundError } from "../src/errors";
import type { MachineCaller } from "../src/machine-hub";
import { removeMember } from "../src/organizations";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine, RUNNER } from "./machine-fixtures";

let f: Fixture;
afterEach(() => f.close());

const hub: MachineCaller = {
  async status() {
    return null;
  },
  async call() {
    throw new Error("Unexpected runner operation");
  },
};

function app(pair: (id: string) => Promise<void>, forget: (id: string) => Promise<void>) {
  return machinePairing("sample", {
    label: "Sample",
    protocol: RUNNER.protocol,
    refusal: (reason) => new Error(reason),
    pair: (_, __, id) => pair(id),
    forget: (_, __, id) => forget(id),
  });
}

test("a paired app follows the live computer audience and is revoked when its owner leaves", async () => {
  f = await setup();
  const {
    db,
    org: { id: orgId },
    owner,
  } = f;
  const sam = await addMember(db, orgId, "member", "sam");
  const { machineId } = await pairMachine(f, sam.id, orgId, { ...RUNNER, name: "Desk", exec: true });
  const pairing = app(
    async () => {},
    async () => {},
  );
  await pairing.pair({ db, hub }, sam.id, orgId, { machineId });
  const [row] = await pairing.targets(db, orgId, sam.id);
  if (!row) throw new Error("No pairing");
  const shared = () => pairing.targets(db, orgId, owner.id, row.id);
  expect(await shared()).toEqual([]);
  const change = (values: Partial<typeof schema.machines.$inferInsert>) =>
    db.update(schema.machines).set(values).where(eq(schema.machines.id, machineId));
  await change({ audienceMode: "everyone" });
  expect(await shared()).toEqual([row]);
  expect(await activeConnections(db, orgId)).toEqual([]);
  await expect(moveConnectionToTeam(db, sam.id, orgId, row.id)).rejects.toThrow(NotFoundError);
  const today = new Date().toISOString().slice(0, 10);
  const usage = () => operatorConnectorAnalytics(db, "sample", analyticsRange(today, today));
  expect((await usage()).orgs).toMatchObject([{ orgId, via: "native", accounts: 1 }]);
  await change({ execAllowed: false });
  expect(await shared()).toEqual([]);
  expect((await pairing.devices(db, sam.id, orgId)).links).toMatchObject([{ id: row.id }]);
  await change({ execAllowed: true, pairedByUserId: owner.id });
  expect(await shared()).toEqual([]);
  await change({ pairedByUserId: sam.id });
  await removeMember(db, owner.id, orgId, sam.id);
  const [stored] = await db
    .select()
    .from(schema.connectorConnections)
    .where(eq(schema.connectorConnections.id, row.id));
  expect(stored?.revokedAt).toBeInstanceOf(Date);
  expect((await usage()).orgs).toEqual([]);
});

test("access lost during pairing rolls back only the new credential", async () => {
  f = await setup();
  const {
    db,
    owner,
    org: { id: orgId },
  } = f;
  const { machineId } = await pairMachine(f, owner.id, orgId, { ...RUNNER, exec: true });
  const forgotten: string[] = [];
  let pending = "";
  const pairing = app(
    async (id) => {
      pending = id;
      await db.update(schema.machines).set({ execAllowed: false }).where(eq(schema.machines.id, machineId));
    },
    async (id) => {
      forgotten.push(id);
    },
  );
  await expect(pairing.pair({ db, hub }, owner.id, orgId, { machineId })).rejects.toThrow(ForbiddenError);
  expect(forgotten).toEqual([pending]);
  expect((await pairing.devices(db, owner.id, orgId)).links).toEqual([]);
});

test("concurrent pairing preserves the winner and a stale revocation cannot affect a replacement", async () => {
  f = await setup();
  const {
    db,
    owner,
    org: { id: orgId },
  } = f;
  const { machineId } = await pairMachine(f, owner.id, orgId, { ...RUNNER, exec: true });
  const forgotten: string[] = [];
  const keys: string[] = [];
  const pairing = app(
    async (id) => {
      keys.push(id);
      // Complete the second request while the first exchange is still in flight.
      if (keys.length === 1) await pair();
    },
    async (id) => {
      forgotten.push(id);
    },
  );
  const pair = () => pairing.pair({ db, hub }, owner.id, orgId, { machineId });
  await expect(pair()).rejects.toThrow(ConflictError);
  const [staleId, liveId] = keys;
  if (!staleId || !liveId) throw new Error("Missing concurrent pairings");
  expect(forgotten).toEqual([staleId]);
  const [winner] = await pairing.targets(db, orgId, owner.id);
  if (!winner) throw new Error("Missing pairing");
  expect(winner.id).toBe(liveId);
  await pairing.forget({ db, hub }, owner.id, orgId, winner.id);
  await pair();
  await pairing.revoke({ db, hub }, orgId, winner.id, machineId);
  expect(forgotten).toEqual([staleId, liveId]);
  expect(keys).toHaveLength(3);
  expect(await pairing.targets(db, orgId, owner.id)).toMatchObject([{ id: keys[2] }]);
});
