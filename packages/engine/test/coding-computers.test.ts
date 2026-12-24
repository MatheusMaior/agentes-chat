import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { codingComputers, installedCodingComputers, requireCodingComputer } from "../src/coding/computers";
import { ForbiddenError } from "../src/errors";
import { setAgentComputerTarget, setWorkspaceComputers } from "../src/machines";
import { addMember, adminRoleId, type Fixture, setup } from "./fixtures";
import { pairMachine, RUNNER } from "./machine-fixtures";

let f: Fixture;
afterEach(async () => {
  setWorkspaceComputers(false);
  await f?.close();
});

const list = (userId: string) => codingComputers(f.db, f.org.id, userId, f.agent.id);
const check = (userId: string, machineId: string) =>
  requireCodingComputer(f.db, f.org.id, userId, f.agent.id, machineId);

test("Orca discovery uses a platform-specific installation signal and only authorized devices", async () => {
  f = await setup();
  const other = await addMember(f.db, f.org.id, "member", "sam");
  const { machineId } = await pairMachine(f, f.owner.id, f.org.id, { ...RUNNER, name: "Box", os: "linux", exec: true });
  const found = (explicit = false, user = f.owner.id) =>
    installedCodingComputers(f.db, f.org.id, user, f.agent.id, "orca", explicit);
  const report = (os: string, name: string) =>
    f.db
      .update(schema.machines)
      .set({ os, executors: { toolchains: { [name]: "present" } } })
      .where(eq(schema.machines.id, machineId));
  const box = [{ id: machineId, label: "Box" }];
  expect(await found()).toEqual([]);
  expect(await found(true)).toEqual(box);
  await report("linux", "orca");
  expect(await found()).toEqual([]);
  await report("linux", "orca-ide");
  expect(await found()).toEqual(box);
  expect(await found(true, other.id)).toEqual([]);
  await report("darwin", "orca");
  expect(await found()).toEqual(box);
});

test("a self-hosted agent uses its own home, but a paired computer on a hosted workspace is a separate target", async () => {
  f = await setup();
  const sam = await addMember(f.db, f.org.id, "member", "sam");
  const { machineId } = await pairMachine(f, f.owner.id, f.org.id, { ...RUNNER, name: "Desk", exec: true });
  const desk = [{ id: machineId, label: "Desk" }];
  expect(await list(sam.id)).toEqual([]);
  await setAgentComputerTarget(f, f.owner.id, f.org.id, f.agent.id, machineId);
  expect(await list(sam.id)).toEqual(desk);
  await check(sam.id, machineId);

  // Even a previously configured home cannot override the paired device's audience here.
  setWorkspaceComputers(true);
  await expect(check(sam.id, machineId)).rejects.toThrow(ForbiddenError);
  await setAgentComputerTarget(f, f.owner.id, f.org.id, f.agent.id, null);
  expect(await list(f.owner.id)).toEqual(desk);
  await check(f.owner.id, machineId);
  expect(await list(sam.id)).toEqual([]);
});

test("Orca rechecks the person's device audience, including revocation, without admin or temporary bypasses", async () => {
  f = await setup();
  setWorkspaceComputers(true);
  const orgId = f.org.id;
  const sam = await addMember(f.db, orgId, "member", "sam");
  const admin = await addMember(f.db, orgId, "admin", "alex");
  const { machineId } = await pairMachine(f, sam.id, orgId, { ...RUNNER, name: "Laptop", os: "darwin", exec: true });
  const laptop = [{ id: machineId, label: "Laptop" }];
  expect(await list(sam.id)).toEqual(laptop);
  expect(await list(f.owner.id)).toEqual([]);
  await expect(check(admin.id, machineId)).rejects.toThrow(ForbiddenError);
  await f.db.insert(schema.deviceAccessRequests).values({
    orgId,
    machineId,
    requesterUserId: admin.id,
    status: "once",
    expiresAt: new Date(Date.now() + 60_000),
  });
  await expect(check(admin.id, machineId)).rejects.toThrow(ForbiddenError);

  const { machines } = schema;
  const change = (values: Partial<typeof machines.$inferInsert>) =>
    f.db.update(machines).set(values).where(eq(machines.id, machineId));
  await change({ audienceMode: "people", audienceRoleIds: [await adminRoleId(f.db, orgId)] });
  expect(await list(admin.id)).toEqual(laptop);
  await check(admin.id, machineId);
  await change({ audienceRoleIds: [], audienceUserIds: [f.owner.id] });
  expect(await list(f.owner.id)).toEqual(laptop);
  await expect(check(admin.id, machineId)).rejects.toThrow(ForbiddenError);
  await change({ audienceMode: "everyone" });
  await check(admin.id, machineId);
  await change({ access: { folders: [], tools: { claude: true, codex: true, commands: false } } });
  await expect(check(sam.id, machineId)).rejects.toThrow(ForbiddenError);
  await change({ access: null, os: "windows" });
  expect(await list(sam.id)).toEqual([]);
  await change({ os: "darwin", deletedAt: new Date() });
  await expect(check(sam.id, machineId)).rejects.toThrow(ForbiddenError);
});
