import { afterEach, expect, test } from "bun:test";
import {
  IPHONE_DEV_MODE_PROTOCOL,
  IPHONE_WIFI_PROTOCOL,
  orgTopic,
  PHONE_PAIRING_PROTOCOL,
  PHONE_REPAIR_PROTOCOL,
  PHONE_SCREEN_PROTOCOL,
  PHONES_PROTOCOL,
  type RunnerPhone,
  SIMULATOR_POWER_PROTOCOL,
  STREAM_CLOSE,
  XCODE_FIX_PROTOCOL,
} from "@agenteschat/adapters";
import { eq, schema, sql } from "@agenteschat/db";
import {
  authorizePhoneStream,
  cancelWifiPairing,
  claimStuckPhoneSetups,
  ForbiddenError,
  forgetPhone,
  isNewWork,
  issueManagedMachine,
  listDevices,
  listMachines,
  type MachineHub,
  MachineOfflineError,
  type MachinePhoneRow,
  MachineRequestError,
  openXcode,
  PHONE_SETUP_STUCK_MS,
  phoneStoppedBy,
  pickIphoneOverWifi,
  powerPhone,
  recheckPhoneStream,
  removeMember,
  repairIphone,
  requestTimeoutMs,
  setAgentComputerTarget,
  setDevicesHelp,
  setWorkspaceComputers,
  startWifiPairing,
  stopPhone,
  syncMachinePhones,
  TASK_OFFLINE_GRACE_MS,
  updateComputerDevice,
  updatePhoneDevice,
  ValidationError,
  wifiIphones,
  wifiPairingState,
  xcodeFix,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { fakeRunner, pairMachine, RUNNER } from "./machine-fixtures";

let f: Fixture;
afterEach(async () => {
  setWorkspaceComputers(false);
  await f?.machineHub?.stop();
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub });
const pair = async (userId: string, name: string) =>
  (await pairMachine(deps(), userId, f.org.id, { name, ...RUNNER })).machineId;
const machineRow = async (id: string) =>
  (
    await f.db.select().from(schema.machines).where(eq(schema.machines.id, id))
  )[0] as typeof schema.machines.$inferSelect;
const online = (id: string) =>
  f.db.update(schema.machines).set({ online: true, lastSeenAt: new Date() }).where(eq(schema.machines.id, id));
const sync = async (machineId: string, phones: RunnerPhone[]) =>
  syncMachinePhones(f.db, await machineRow(machineId), phones);
const phoneRows = () => f.db.select().from(schema.machinePhones).orderBy(schema.machinePhones.createdAt);
const phoneRowsOf = async (platform: string) => (await phoneRows()).find((p) => p.platform === platform);

const pixel: RunnerPhone = {
  platform: "android",
  serial: "33141FDH2000AB",
  kind: "device",
  model: "Pixel 8",
  osVersion: "16",
  state: "ready",
  transport: "usb",
};
const iphone: RunnerPhone = {
  platform: "ios",
  serial: "00008130-001A2B3C4D5E",
  kind: "device",
  model: "iPhone 16",
  name: "Sam's iPhone",
  osVersion: "26.1",
  state: "needs_you",
  reason: "developer_mode_off",
};
const emulator: RunnerPhone = {
  ...pixel,
  serial: "emulator-5554",
  kind: "emulator",
  model: "sdk_gphone64",
  transport: "local",
};

test("the list reports command access only for a computer shared beyond a single request", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const machineId = await pair(f.owner.id, "Build computer");
  const device = async (userId: string) =>
    (await listDevices(f.db, f.org.id, userId)).devices.find((d) => d.id === machineId);
  const machine = eq(schema.machines.id, machineId);
  await f.db.update(schema.machines).set({ access: null, execAllowed: true }).where(machine);
  expect(await device(f.owner.id)).toMatchObject({ mayUse: true, commandsAllowed: true });
  expect(await device(rui.id)).toMatchObject({ mayUse: false, commandsAllowed: false });
  await f.db.insert(schema.deviceAccessRequests).values({
    orgId: f.org.id,
    machineId,
    requesterUserId: rui.id,
    status: "once",
    expiresAt: new Date(Date.now() + 60_000),
  });
  expect(await device(rui.id)).toMatchObject({ mayUse: true, commandsAllowed: false });
  await f.db.update(schema.machines).set({ audienceMode: "everyone" }).where(machine);
  expect(await device(rui.id)).toMatchObject({ mayUse: true, commandsAllowed: true });
  const access = { folders: [], tools: { claude: false, codex: false, commands: false } };
  await f.db.update(schema.machines).set({ access }).where(machine);
  expect(await device(rui.id)).toMatchObject({ mayUse: true, commandsAllowed: false });
});

test("the list: the workspace's computer first, each computer's status, its phones, and who may use or change them", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const mac = await pair(f.owner.id, "MacBook");
  await pair(f.owner.id, "Build PC");
  const lab = await pair(f.owner.id, "Lab box");
  const managed = await issueManagedMachine({ db: f.db }, f.org.id, { name: "Acme computer" });
  await online(mac);
  await online(lab);
  await f.db
    .update(schema.machines)
    .set({ paused: true, size: { cpus: 8, memoryGb: 16, diskGb: 512 } })
    .where(eq(schema.machines.id, lab));
  // The workspace's computer names its processor; its system stays its own.
  await f.db
    .update(schema.machines)
    .set({ size: { cpus: 4, memoryGb: 8, diskGb: 92, cpuModel: "AMD EPYC 7763", system: "Ubuntu 24.04" } })
    .where(eq(schema.machines.id, managed?.machineId ?? ""));
  await f.db.insert(schema.machineTasks).values({
    orgId: f.org.id,
    agentId: f.agent.id,
    machineId: mac,
    channelId: f.general.id,
    title: "Gradle build",
    executor: "shell",
    status: "running",
  });
  const since = new Date().toISOString();
  await sync(mac, [
    { ...pixel, holder: { runId: null, agentId: f.agent.id, userId: rui.id, label: "Recording a test video", since } },
    iphone,
  ]);

  const seen = await listDevices(f.db, f.org.id, rui.id);
  expect(seen.devices.map((d) => [d.name, d.machineKind, d.status.kind])).toEqual([
    ["Acme computer", "managed", "offline"],
    ["MacBook", "connected", "busy"],
    ["Build PC", "connected", "offline"],
    ["Lab box", "connected", "paused"],
  ]);
  const [workspace, macbook, , labBox] = seen.devices;
  expect(workspace).toMatchObject({
    id: managed?.machineId,
    hostname: "",
    cpuModel: "AMD EPYC 7763",
    system: null,
    model: null,
    formFactor: null,
    mayUse: true,
    mayManage: false,
  });
  expect(macbook).toMatchObject({
    status: { kind: "busy", running: 1, max: 3 },
    ownerUserId: f.owner.id,
    audience: { mode: "owner", userIds: [], roleIds: [] },
    mayUse: false,
    mayManage: false,
  });
  // An older runner names neither.
  expect(labBox?.status).toEqual({ kind: "paused", until: null });
  expect((await listDevices(f.db, f.org.id, f.owner.id)).devices[3]).toMatchObject({
    cpus: 8,
    cpuModel: null,
    cores: null,
    system: null,
    memoryGb: 16,
  });
  // A runner that says its limit (`TASK_LIMIT_PROTOCOL`): the busy pill counts against it, and the page shows it.
  expect(macbook?.maxTasks).toBeNull();
  await f.db
    .update(schema.machines)
    .set({
      size: {
        cpus: 12,
        memoryGb: 32,
        diskGb: 1000,
        maxTasks: 6,
        cpuModel: "Apple M4 Pro",
        cores: 12,
        system: "macOS 26.1",
      },
    })
    .where(eq(schema.machines.id, mac));
  expect((await listDevices(f.db, f.org.id, f.owner.id)).devices[1]).toMatchObject({
    cpuModel: "Apple M4 Pro",
    cores: 12,
    system: "macOS 26.1",
    maxTasks: 6,
    status: { kind: "busy", running: 1, max: 6 },
  });
  expect(macbook?.phones).toMatchObject([
    {
      name: "Pixel 8",
      platform: "android",
      transport: "usb",
      audience: { mode: "owner" },
      status: { kind: "in_use", agentName: "Dev", userId: rui.id, userName: "rui", label: "Recording a test video" },
    },
    { name: "Sam's iPhone", audience: null, status: { kind: "needs_you", reason: "developer_mode_off" } },
  ]);
  const mine = (await listDevices(f.db, f.org.id, f.owner.id)).devices[1];
  expect(mine).toMatchObject({ mayUse: true, mayManage: true });
  expect(mine?.phones.every((p) => p.mayUse && p.mayManage)).toBe(true);

  // Its computer just gone quiet: it reads reconnecting, back by itself, and its phones offline with it.
  await f.db.update(schema.machines).set({ online: false }).where(eq(schema.machines.id, mac));
  const away = (await listDevices(f.db, f.org.id, rui.id)).devices[1]?.phones[0];
  expect(away?.status).toMatchObject({ kind: "offline", withHost: true });
  expect((await listDevices(f.db, f.org.id, rui.id)).devices[1]?.status).toMatchObject({
    kind: "moving",
    maintenance: { kind: "reconnecting", away: true },
  });
  // Gone past the outage grace: offline.
  await f.db
    .update(schema.machines)
    .set({ lastSeenAt: new Date(Date.now() - TASK_OFFLINE_GRACE_MS - 1000) })
    .where(eq(schema.machines.id, mac));
  expect((await listDevices(f.db, f.org.id, f.owner.id)).devices[1]?.status).toEqual({
    kind: "offline",
    lastSeenAt: expect.any(String),
  });

  // Its runner's last close says why it went: the computer's status carries it.
  const lastSeenAt = new Date(Date.now() - TASK_OFFLINE_GRACE_MS - 60_000);
  const disconnects = [
    { connectedAt: lastSeenAt.toISOString(), at: new Date().toISOString(), code: 4408, reason: "no pong" },
  ];
  await f.db.update(schema.machines).set({ lastSeenAt, disconnects }).where(eq(schema.machines.id, mac));
  expect((await listDevices(f.db, f.org.id, rui.id)).devices[1]?.status).toMatchObject({
    kind: "offline",
    cause: "unresponsive",
  });
});

test("a computer's details: its owner and who may configure the workspace read them, anyone else its name and state", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const lia = await addMember(f.db, f.org.id, "member", "lia");
  const mac = await pair(rui.id, "Rui's Mac");
  const row = eq(schema.machines.id, mac);
  await f.db
    .update(schema.machines)
    .set({
      os: "darwin",
      hostname: "ruis-mac-mini",
      online: true,
      lastSeenAt: new Date(),
      audienceMode: "everyone",
      execAllowed: true,
      size: {
        cpus: 12,
        memoryGb: 32,
        diskGb: 1000,
        cpuModel: "Apple M4 Pro",
        cores: 12,
        system: "macOS 26.1",
        model: "Mac mini",
        formFactor: "desktop",
      },
      executors: {
        toolchains: { git: "2.47", xcode: "27.0", appleTeam: "Rui Example" },
        browser: { available: true, version: "0.30.0", chrome: "Google Chrome 150" },
        permissions: [{ permission: "disk", trigger: "ls", since: new Date().toISOString() }],
      } as never,
    })
    .where(row);
  await sync(mac, [iphone]);
  const device = async (userId: string) =>
    (await listDevices(f.db, f.org.id, userId)).devices.find((d) => d.id === mac);
  const machine = async (userId: string) => (await listMachines(f.db, userId, f.org.id)).find((m) => m.id === mac);

  for (const id of [rui.id, f.owner.id]) {
    expect(await device(id)).toMatchObject({
      hostname: "ruis-mac-mini",
      arch: "x64",
      cpus: 12,
      cpuModel: "Apple M4 Pro",
      cores: 12,
      system: "macOS 26.1",
      model: "Mac mini",
      memoryGb: 32,
      toolchains: { git: "2.47", xcode: "27.0" },
      permissions: [{ permission: "disk" }],
      lastSeenAt: expect.any(String),
      phones: [{ model: "iPhone 16", osVersion: "26.1", lastSeenAt: expect.any(String) }],
    });
    expect(await machine(id)).toMatchObject({
      hostname: "ruis-mac-mini",
      arch: "x64",
      model: "Mac mini",
      runnerVersion: RUNNER.version,
      lastSeenAt: expect.any(String),
      browser: { version: "0.30.0", chrome: "Google Chrome 150" },
    });
  }

  expect(await device(lia.id)).toMatchObject({
    name: "Rui's Mac",
    os: "darwin",
    formFactor: "desktop",
    ownerUserId: rui.id,
    audience: { mode: "everyone" },
    status: { kind: "ready" },
    mayUse: true,
    hostname: "",
    arch: "",
    cpus: null,
    cpuModel: null,
    cores: null,
    system: null,
    model: null,
    memoryGb: null,
    toolchains: {},
    permissions: [],
    lastSeenAt: null,
    phones: [{ name: "Sam's iPhone", model: "", osVersion: "", lastSeenAt: null, status: { kind: "needs_you" } }],
  });
  expect(await machine(lia.id)).toMatchObject({
    name: "Rui's Mac",
    os: "darwin",
    formFactor: "desktop",
    online: true,
    hostname: "",
    arch: "",
    model: null,
    runnerVersion: "",
    lastSeenAt: null,
    browser: { available: true, version: null, chrome: null },
  });

  // The coding app agents open there, only for whoever may run commands on it.
  const orca = sql`jsonb_set(${schema.machines.executors}, '{toolchains,orca}', '"present"')`;
  await f.db.update(schema.machines).set({ executors: orca }).where(row);
  expect((await device(lia.id))?.toolchains).toEqual({ orca: "present" });
  await f.db.update(schema.machines).set({ execAllowed: false, access: null }).where(row);
  expect((await device(lia.id))?.toolchains).toEqual({});

  // Offline: the state, without since when.
  const gone = new Date(Date.now() - TASK_OFFLINE_GRACE_MS - 1000);
  await f.db.update(schema.machines).set({ online: false, lastSeenAt: gone }).where(row);
  expect((await device(lia.id))?.status).toEqual({ kind: "offline", lastSeenAt: null });
  expect((await device(lia.id))?.phones[0]?.status).toEqual({ kind: "offline", lastSeenAt: null, withHost: true });
  expect((await device(rui.id))?.status).toEqual({ kind: "offline", lastSeenAt: gone.toISOString() });
});

test("phones sync: a phone keeps its name and rule moving between its owner's computers, starts over on someone else's or once forgotten", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const mac = await pair(f.owner.id, "MacBook");
  const mini = await pair(f.owner.id, "Mac mini");
  const ruiPc = await pair(rui.id, "Rui's PC");

  const first = await sync(mac, [pixel, emulator]);
  expect(first.map((p) => [p.name, p.ownerUserId, p.followsHost])).toEqual([
    ["Pixel 8", f.owner.id, false],
    ["sdk_gphone64", f.owner.id, false],
  ]);
  const phoneId = first[0]?.id as string;
  await updatePhoneDevice(deps(), f.owner.id, f.org.id, phoneId, {
    name: "Test Pixel",
    audience: { mode: "everyone", userIds: [], roleIds: [] },
  });

  // Plugged into the owner's other computer: same row, name and rule.
  const moved = await sync(mini, [pixel]);
  expect(moved).toMatchObject([{ id: phoneId, name: "Test Pixel", audienceMode: "everyone", machineId: mini }]);
  // The first computer no longer sees its emulator; the phone that moved isn't its to mark.
  const left = await sync(mac, []);
  expect(left.map((p) => [p.name, p.state])).toEqual([["sdk_gphone64", "offline"]]);

  // Another person's computer reports it: a new phone of theirs, Only them.
  const taken = await sync(ruiPc, [pixel, emulator]);
  expect(taken.find((p) => p.id === phoneId)).toMatchObject({
    name: "Pixel 8",
    ownerUserId: rui.id,
    audienceMode: "owner",
  });
  // An emulator's serial is its own computer's: two emulator-5554 are two phones.
  expect((await phoneRows()).filter((p) => p.kind === "emulator").map((p) => p.machineId)).toEqual([mac, ruiPc]);

  await updatePhoneDevice(deps(), rui.id, f.org.id, phoneId, { name: "Rui's Pixel" });
  await forgetPhone(deps(), rui.id, f.org.id, phoneId);
  expect((await listDevices(f.db, f.org.id, rui.id)).devices.find((d) => d.id === ruiPc)?.phones).toHaveLength(1);
  const back = await sync(ruiPc, [pixel, emulator]);
  expect(back.find((p) => p.id === phoneId)).toMatchObject({ name: "Pixel 8", deletedAt: null });
});

test("who can use it: the owner sets it; an admin renames, marks it the workspace's and only narrows someone's own device", async () => {
  f = await setup();
  const sam = await addMember(f.db, f.org.id, "admin", "sam");
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const laptop = await pair(rui.id, "Rui's laptop");
  const everyone = { mode: "everyone" as const, userIds: [], roleIds: [] };
  const onlySam = { mode: "people" as const, userIds: [sam.id], roleIds: [] };

  await expect(updateComputerDevice(deps(), sam.id, f.org.id, laptop, { audience: everyone })).rejects.toMatchObject({
    code: "device.widen_forbidden",
  });
  const other = await addMember(f.db, f.org.id, "member", "lia");
  await expect(updateComputerDevice(deps(), other.id, f.org.id, laptop, { name: "Mine" })).rejects.toThrow(
    ForbiddenError,
  );
  // How many tasks it runs at once is its owner's: an admin can't, not even down.
  await expect(updateComputerDevice(deps(), sam.id, f.org.id, laptop, { maxTasks: 1 })).rejects.toMatchObject({
    code: "device.tasks_owner_only",
  });

  expect(await updateComputerDevice(deps(), rui.id, f.org.id, laptop, { audience: everyone })).toMatchObject({
    audience: everyone,
  });
  expect(
    await updateComputerDevice(deps(), sam.id, f.org.id, laptop, { name: "Build laptop", audience: onlySam }),
  ).toMatchObject({
    name: "Build laptop",
    audience: onlySam,
  });
  await expect(updateComputerDevice(deps(), sam.id, f.org.id, laptop, { audience: everyone })).rejects.toMatchObject({
    code: "device.widen_forbidden",
  });
  // Marked the workspace's, it is the admins' to open up.
  await updateComputerDevice(deps(), sam.id, f.org.id, laptop, { belongsToWorkspace: true });
  expect(await updateComputerDevice(deps(), sam.id, f.org.id, laptop, { audience: everyone })).toMatchObject({
    belongsToWorkspace: true,
    audience: everyone,
  });
  await expect(
    updateComputerDevice(deps(), rui.id, f.org.id, laptop, {
      audience: { mode: "people", userIds: [], roleIds: [crypto.randomUUID()] },
    }),
  ).rejects.toThrow(ValidationError);
  // People with nobody left is Only the owner.
  expect(
    await updateComputerDevice(deps(), rui.id, f.org.id, laptop, {
      audience: { mode: "people", userIds: ["user_gone"], roleIds: [] },
    }),
  ).toMatchObject({ audience: { mode: "owner" } });

  const [phone] = await sync(laptop, [iphone]);
  await expect(
    updatePhoneDevice(deps(), rui.id, f.org.id, phone?.id as string, { audience: everyone }),
  ).rejects.toMatchObject({ code: "device.follows_host" });
  const managed = await issueManagedMachine({ db: f.db }, f.org.id);
  await expect(
    updateComputerDevice(deps(), f.owner.id, f.org.id, managed?.machineId as string, { name: "x" }),
  ).rejects.toMatchObject({ code: "machine.managed" });
});

test("a device's description: whoever connected it or an admin writes it, on one line and within its limit", async () => {
  f = await setup();
  const sam = await addMember(f.db, f.org.id, "admin", "sam");
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const lia = await addMember(f.db, f.org.id, "member", "lia");
  const laptop = await pair(rui.id, "Rui's laptop");

  expect((await updateComputerDevice(deps(), rui.id, f.org.id, laptop, {})).description).toBe("");
  expect(
    await updateComputerDevice(deps(), rui.id, f.org.id, laptop, {
      description: "  Build box for the\niOS app.\tDon't restart  ",
    }),
  ).toMatchObject({ description: "Build box for the iOS app. Don't restart" });
  expect((await machineRow(laptop)).description).toBe("Build box for the iOS app. Don't restart");
  // An admin edits it too, as they rename it; someone else's member can't.
  expect(
    (await updateComputerDevice(deps(), sam.id, f.org.id, laptop, { description: "Staging server" })).description,
  ).toBe("Staging server");
  await expect(
    updateComputerDevice(deps(), lia.id, f.org.id, laptop, { description: "Mine now" }),
  ).rejects.toMatchObject({ code: "device.forbidden" });
  await expect(
    updateComputerDevice(deps(), rui.id, f.org.id, laptop, { description: "x".repeat(281) }),
  ).rejects.toMatchObject({ code: "device.description_too_long" });
  expect((await machineRow(laptop)).description).toBe("Staging server");
  // Everyone in the workspace reads it in the list.
  const listed = await listDevices(f.db, f.org.id, lia.id);
  expect(listed.devices.find((d) => d.id === laptop)?.description).toBe("Staging server");
  // Empty clears it.
  expect((await updateComputerDevice(deps(), rui.id, f.org.id, laptop, { description: " " })).description).toBe("");

  const [phone] = await sync(laptop, [pixel]);
  const phoneId = phone?.id as string;
  expect(
    (
      await updatePhoneDevice(deps(), rui.id, f.org.id, phoneId, {
        description: "QA phone, logged in as the test user",
      })
    ).description,
  ).toBe("QA phone, logged in as the test user");
  expect((await updatePhoneDevice(deps(), sam.id, f.org.id, phoneId, { description: "QA phone" })).description).toBe(
    "QA phone",
  );
  await expect(updatePhoneDevice(deps(), lia.id, f.org.id, phoneId, { description: "x" })).rejects.toMatchObject({
    code: "device.forbidden",
  });
  await expect(
    updatePhoneDevice(deps(), rui.id, f.org.id, phoneId, { description: "x".repeat(281) }),
  ).rejects.toMatchObject({ code: "device.description_too_long" });
  expect((await phoneRowsOf("android"))?.description).toBe("QA phone");
  // Its host reporting it again keeps it.
  await sync(laptop, [pixel]);
  expect((await phoneRowsOf("android"))?.description).toBe("QA phone");
});

test("help when the team's computer is full or away: on by default; only the owner turns it on, an admin only off", async () => {
  f = await setup();
  const sam = await addMember(f.db, f.org.id, "admin", "sam");
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const laptop = await pair(rui.id, "Rui's laptop");
  expect((await updateComputerDevice(deps(), rui.id, f.org.id, laptop, {})).spill).toEqual({ own: true, first: false });
  expect((await updateComputerDevice(deps(), sam.id, f.org.id, laptop, { spill: { own: false } })).spill).toEqual({
    own: false,
    first: false,
  });
  await expect(updateComputerDevice(deps(), sam.id, f.org.id, laptop, { spill: { own: true } })).rejects.toMatchObject({
    code: "device.spill_owner_only",
  });
  expect((await updateComputerDevice(deps(), rui.id, f.org.id, laptop, { spill: { own: true } })).spill).toEqual({
    own: true,
    first: false,
  });
});

test("the workspace's switch: on without a row, only an admin turns it off, and the list says so", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  expect((await listDevices(f.db, f.org.id, rui.id)).devicesHelp).toBe(true);
  await expect(setDevicesHelp(deps(), rui.id, f.org.id, false)).rejects.toMatchObject({ code: "forbidden" });
  expect(await setDevicesHelp(deps(), f.owner.id, f.org.id, false)).toBe(false);
  expect((await listDevices(f.db, f.org.id, rui.id)).devicesHelp).toBe(false);
});

test("where workspaces have their own computer, a brought one is a target, never an agent's home", async () => {
  f = await setup();
  setWorkspaceComputers(true);
  const brought = await pair(f.owner.id, "MacBook");
  await expect(setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, brought)).rejects.toMatchObject({
    code: "device.not_home",
  });
  const managed = await issueManagedMachine({ db: f.db }, f.org.id);
  expect(
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, managed?.machineId ?? null),
  ).toMatchObject({
    kind: "machine",
  });
  setWorkspaceComputers(false);
  expect(await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, brought)).toMatchObject({
    machineId: brought,
  });
});

test("someone leaving: their own devices go with them; one marked the workspace's stays, nobody's, its phones too", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const lia = await addMember(f.db, f.org.id, "member", "lia");
  const mac = await pair(rui.id, "Rui's Mac");
  const lab = await pair(rui.id, "Lab box");
  await f.db.update(schema.machines).set({ belongsToWorkspace: true }).where(eq(schema.machines.id, lab));
  await sync(mac, [pixel]);
  await sync(lab, [{ ...pixel, serial: "R58N12ABCDE", model: "Galaxy S24" }]);

  await removeMember(f.db, rui.id, f.org.id, rui.id, { pubsub: f.pubsub });
  const phones = await phoneRows();
  expect(phones.map((p) => [p.name, p.machineId, p.ownerUserId, p.deletedAt !== null])).toEqual([
    ["Pixel 8", null, rui.id, true],
    ["Galaxy S24", lab, null, false],
  ]);
  const seen = await listDevices(f.db, f.org.id, lia.id);
  expect(seen.devices.map((d) => [d.name, d.ownerUserId, d.mayUse])).toEqual([["Lab box", null, true]]);
  expect(seen.devices[0]?.phones.map((p) => p.mayUse)).toEqual([true]);
});

test("the computer's socket: phones and toolchains in hello, phones.changed, the hook, and no phone op for an older runner", async () => {
  f = await setup({ machines: true });
  const hub = f.machineHub as MachineHub;
  const paired = await pairMachine(deps(), f.owner.id, f.org.id, { name: "MacBook", ...RUNNER });
  const reported: MachinePhoneRow[][] = [];
  hub.setMissionHooks({
    phonesChanged: async (_machine, phones) => {
      reported.push(phones);
    },
  });
  const events: unknown[] = [];
  f.pubsub.subscribe(orgTopic(f.org.id), (e) => events.push(e));
  const runner = fakeRunner(hub);
  await runner.hello(paired.token, { phones: [pixel], toolchains: { adb: "35.0.2", maestro: "1.40.0" } });
  await new Promise((r) => setTimeout(r, 5));
  expect((await machineRow(paired.machineId)).executors.toolchains).toEqual({ adb: "35.0.2", maestro: "1.40.0" });
  expect(reported.at(-1)?.map((p) => [p.name, p.state])).toEqual([["Pixel 8", "ready"]]);

  await runner.frame({ type: "phones.changed", phones: [] });
  await new Promise((r) => setTimeout(r, 5));
  expect(reported.at(-1)?.map((p) => p.state)).toEqual(["offline"]);
  expect(events).toContainEqual(expect.objectContaining({ event: { type: "devices.changed", orgId: f.org.id } }));
  // A hello that leaves the toolchains out keeps the last ones.
  runner.disconnect();
  const again = fakeRunner(hub);
  await again.hello(paired.token);
  expect((await machineRow(paired.machineId)).executors.toolchains).toEqual({ adb: "35.0.2", maestro: "1.40.0" });
  again.disconnect();

  const old = fakeRunner(hub);
  await old.hello(paired.token, { protocol: PHONES_PROTOCOL - 1 });
  const holder = { runId: null, agentId: null, userId: f.owner.id, since: new Date().toISOString() };
  const refused = hub.call(paired.machineId, { op: "phone.screenshot", platform: "android", serial: "x", holder });
  await expect(refused).rejects.toBeInstanceOf(MachineRequestError);
  await expect(refused).rejects.toMatchObject({ code: "unsupported" });
  old.disconnect();
  // Phones, but from before Wi-Fi pairing: no `phone.pair.*` reaches it.
  const first = fakeRunner(hub);
  await first.hello(paired.token, { protocol: PHONE_PAIRING_PROTOCOL - 1 });
  await expect(hub.call(paired.machineId, { op: "phone.pair.start" })).rejects.toMatchObject({ code: "unsupported" });
  first.disconnect();
  // From before iPhones over Wi-Fi: no `phone.wifi` reaches it.
  const second = fakeRunner(hub);
  await second.hello(paired.token, { protocol: IPHONE_WIFI_PROTOCOL - 1 });
  await expect(hub.call(paired.machineId, { op: "phone.wifi", action: "list" })).rejects.toMatchObject({
    code: "unsupported",
  });
  second.disconnect();

  const target = { platform: "android" as const, serial: "x", holder };
  expect(requestTimeoutMs({ op: "phone.flow", ...target, flow: "", timeoutSeconds: 3600 })).toBe(720_000);
  expect(requestTimeoutMs({ op: "phone.install", ...target, path: "app.apk" })).toBe(300_000);
  expect(requestTimeoutMs({ op: "phone.logs", ...target, lines: 100 })).toBe(60_000);
  expect(isNewWork({ op: "phone.release", ...target })).toBe(false);
  expect(isNewWork({ op: "phone.record", ...target, seconds: 30 })).toBe(true);
});

test("Stop: the phone's lock is let go for anyone, and the run that held it learns who stopped it", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const lia = await addMember(f.db, f.org.id, "member", "lia");
  const mac = await pair(f.owner.id, "MacBook");
  await online(mac);
  const runId = crypto.randomUUID();
  const holder = {
    runId,
    agentId: f.agent.id,
    userId: rui.id,
    label: "Testing checkout",
    since: new Date().toISOString(),
  };
  const [phone] = await sync(mac, [{ ...emulator, holder }]);
  const calls: unknown[] = [];
  const hub = {
    call: async (machineId: string, request: unknown) => {
      calls.push({ machineId, request });
      return { released: true };
    },
  } as unknown as Parameters<typeof stopPhone>[0]["hub"];

  await expect(stopPhone({ ...deps(), hub }, lia.id, f.org.id, phone?.id as string)).rejects.toThrow(ForbiddenError);
  // The person the agent works for may stop it, like its owner and admins.
  await stopPhone({ ...deps(), hub }, rui.id, f.org.id, phone?.id as string);
  expect(calls).toEqual([
    {
      machineId: mac,
      request: { op: "phone.release", platform: "android", serial: "emulator-5554", holder, force: true },
    },
  ]);
  expect((await phoneRows())[0]?.holder).toBeNull();
  expect(await phoneStoppedBy(f.db, f.org.id, phone?.id as string, runId)).toEqual({ userId: rui.id, name: "rui" });
  expect(await phoneStoppedBy(f.db, f.org.id, phone?.id as string, crypto.randomUUID())).toBeNull();
});

test("a phone's screen: whoever may use it watches; control is the person's own hold, not while another's agent or person has it", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const ana = await addMember(f.db, f.org.id, "member", "ana");
  const mac = await pair(f.owner.id, "MacBook");
  await online(mac);
  const [phone] = await sync(mac, [pixel]);
  const phoneId = phone?.id as string;
  let here = true;
  let comes = false;
  const hub = { isLocal: (id: string) => here && id === mac, bringHere: async (id: string) => comes && id === mac };
  const input = (userId: string, mode: "watch" | "control") => ({
    userId,
    orgId: f.org.id,
    agentId: "",
    request: { kind: "phone" as const, mode, phoneId },
  });
  const open = (userId: string, mode: "watch" | "control") =>
    authorizePhoneStream({ db: f.db, hub }, input(userId, mode));
  const holdBy = (holder: Record<string, unknown> | null) =>
    f.db
      .update(schema.machinePhones)
      .set({ holder: holder as never })
      .where(eq(schema.machinePhones.id, phoneId));

  // Only its owner, by default: a daily phone's screen shows whatever is on it.
  expect(await open(rui.id, "watch")).toEqual({ refused: STREAM_CLOSE.forbidden, reason: "forbidden" });
  expect(await open(f.owner.id, "control")).toEqual({
    machineId: mac,
    phone: {
      platform: "android",
      serial: pixel.serial,
      holder: expect.objectContaining({ runId: null, agentId: null, userId: f.owner.id }),
    },
  });
  await updatePhoneDevice(deps(), f.owner.id, f.org.id, phoneId, {
    audience: { mode: "everyone", userIds: [], roleIds: [] },
  });
  expect(await open(rui.id, "watch")).toMatchObject({ machineId: mac });
  expect(await open(rui.id, "control")).toMatchObject({ machineId: mac });

  // An agent working for Ana holds it: Rui watches, but only its owner, an admin or Ana take control.
  await holdBy({ runId: crypto.randomUUID(), agentId: f.agent.id, userId: ana.id, since: new Date().toISOString() });
  expect(await open(rui.id, "watch")).toMatchObject({ machineId: mac });
  expect(await open(rui.id, "control")).toEqual({ refused: STREAM_CLOSE.controlEnded, reason: "in_use" });
  expect(await open(ana.id, "control")).toMatchObject({ machineId: mac });
  expect(await open(f.owner.id, "control")).toMatchObject({ machineId: mac });

  // Ana in control: it's hers until she gives it back, and the recheck keeps her stream.
  await holdBy({ runId: null, agentId: null, userId: ana.id, since: new Date().toISOString() });
  expect(await open(f.owner.id, "control")).toEqual({
    refused: STREAM_CLOSE.controlEnded,
    reason: "someone_in_control",
  });
  const hers = { ...input(ana.id, "control"), id: "s", machineId: mac } as never;
  expect(await recheckPhoneStream(f.db, hers)).toBeNull();
  // Narrowed to its owner while she watched: the recheck ends it.
  await updatePhoneDevice(deps(), f.owner.id, f.org.id, phoneId, {
    audience: { mode: "owner", userIds: [], roleIds: [] },
  });
  expect(await recheckPhoneStream(f.db, hers)).toEqual({ refused: STREAM_CLOSE.forbidden, reason: "forbidden" });

  // Its computer elsewhere or away; a phone that isn't there.
  here = false;
  expect(await open(f.owner.id, "watch")).toEqual({ refused: STREAM_CLOSE.unreachable, reason: "other_server" });
  const setMac = (values: Partial<typeof schema.machines.$inferInsert>) =>
    f.db.update(schema.machines).set(values).where(eq(schema.machines.id, mac));
  // Just gone, its runner dialing again: coming back.
  await setMac({ online: false, lastSeenAt: new Date() });
  expect(await open(f.owner.id, "watch")).toEqual({ refused: STREAM_CLOSE.unreachable, reason: "other_server" });
  await setMac({ online: true });
  comes = true;
  expect(await open(f.owner.id, "watch")).toMatchObject({ machineId: mac });
  here = true;
  await f.db
    .update(schema.machines)
    .set({ protocol: PHONE_SCREEN_PROTOCOL - 1 })
    .where(eq(schema.machines.id, mac));
  expect(await open(f.owner.id, "watch")).toEqual({ refused: STREAM_CLOSE.refused, reason: "runner_outdated" });
  expect(
    await authorizePhoneStream(
      { db: f.db, hub },
      { ...input(f.owner.id, "watch"), request: { kind: "phone", mode: "watch", phoneId: crypto.randomUUID() } },
    ),
  ).toEqual({ refused: STREAM_CLOSE.notFound, reason: "no_phone" });
});

test("Wi-Fi pairing: only who may manage the computer pairs with it; connected names the phone once its row is there", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const mac = await pair(f.owner.id, "MacBook");
  await online(mac);
  const id = crypto.randomUUID();
  const expiresAt = new Date(Date.now() + 120_000).toISOString();
  const calls: unknown[] = [];
  let reply: Record<string, unknown> = {
    id,
    way: "qr",
    state: "waiting",
    qr: "WIFI:T:ADB;S:agentes-Qx7Kp2Mz9a;P:p4ssW0rdAbCd;;",
    expiresAt,
  };
  let fail: Error | null = null;
  const hub = {
    call: async (machineId: string, request: unknown) => {
      calls.push({ machineId, request });
      if (fail) throw fail;
      return reply;
    },
  } as unknown as Parameters<typeof startWifiPairing>[0]["hub"];
  const d = { db: f.db, hub };

  await expect(startWifiPairing(d, rui.id, f.org.id, mac, {})).rejects.toThrow(ForbiddenError);
  expect(calls).toEqual([]);
  const started = await startWifiPairing(d, f.owner.id, f.org.id, mac, {});
  expect(started).toEqual({ id, way: "qr", state: "waiting", qr: reply.qr as string, expiresAt });
  expect(calls.at(-1)).toEqual({ machineId: mac, request: { op: "phone.pair.start" } });
  await startWifiPairing(d, f.owner.id, f.org.id, mac, { address: "192.168.1.20:37099", code: "123456" });
  expect(calls.at(-1)).toEqual({
    machineId: mac,
    request: { op: "phone.pair.code", address: "192.168.1.20:37099", code: "123456" },
  });

  // Connected, but its phones report hasn't landed: still connecting; then the phone's id. The QR isn't said again.
  reply = { id, way: "qr", state: "connected", serial: pixel.serial, qr: reply.qr, expiresAt };
  expect(await wifiPairingState(d, f.owner.id, f.org.id, mac, id)).toMatchObject({ state: "connecting" });
  const [row] = await sync(mac, [{ ...pixel, transport: "wifi" }]);
  const done = await wifiPairingState(d, f.owner.id, f.org.id, mac, id);
  expect(done).toEqual({ id, way: "qr", state: "connected", phoneId: row?.id as string, expiresAt });

  // A failure keeps its reason; a code it doesn't know reads as failed; a runner from before Wi-Fi pairing: update.
  reply = { id, way: "code", state: "failed", reason: "refused", expiresAt };
  expect(await wifiPairingState(d, f.owner.id, f.org.id, mac, id)).toMatchObject({ reason: "refused" });
  reply = { id, way: "code", state: "failed", reason: "weird", expiresAt };
  expect(await wifiPairingState(d, f.owner.id, f.org.id, mac, id)).toMatchObject({ reason: "failed" });
  fail = new MachineRequestError("bad_request", "A phone op names its phone (platform and serial)");
  expect(await startWifiPairing(d, f.owner.id, f.org.id, mac, {})).toMatchObject({ state: "failed", reason: "update" });
  fail = new MachineRequestError(
    "unsupported",
    "The computer MacBook needs an update before agents can use its phones.",
  );
  expect(await startWifiPairing(d, f.owner.id, f.org.id, mac, {})).toMatchObject({ state: "failed", reason: "update" });
  await cancelWifiPairing(d, f.owner.id, f.org.id, mac, id);
  expect(calls.at(-1)).toEqual({ machineId: mac, request: { op: "phone.pair.cancel", pairingId: id } });
  expect(isNewWork({ op: "phone.pair.start" })).toBe(false);
});

test("iPhones over Wi-Fi: only who may manage the Mac sees the offer or picks one; forgetting it lets it go there too", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const mac = await pair(f.owner.id, "MacBook");
  await online(mac);
  const near = { serial: "00008120-000A1B2C3D4E5F60", model: "iPhone 14", name: "Ana's iPhone", osVersion: "27.0" };
  const calls: unknown[] = [];
  let reply: Record<string, unknown> = { available: [near, { serial: "" }, { serial: "X".repeat(300) }] };
  let fail: Error | null = null;
  const hub = {
    call: async (machineId: string, request: unknown) => {
      calls.push({ machineId, request });
      if (fail) throw fail;
      return reply;
    },
  } as unknown as Parameters<typeof wifiIphones>[0]["hub"];
  const d = { db: f.db, hub, pubsub: f.pubsub };

  // A member who doesn't manage the Mac is never told which phones are near it.
  await expect(wifiIphones(d, rui.id, f.org.id, mac)).rejects.toThrow(ForbiddenError);
  await expect(pickIphoneOverWifi(d, rui.id, f.org.id, mac, near.serial)).rejects.toThrow(ForbiddenError);
  expect(calls).toEqual([]);
  // The runner's answer, checked: no serial is no phone, a long one is cut.
  const offer = await wifiIphones(d, f.owner.id, f.org.id, mac);
  expect(offer.available).toHaveLength(2);
  expect(offer.available[0]).toEqual(near);
  expect(offer.available[1]?.serial).toHaveLength(200);
  expect(calls.at(-1)).toEqual({ machineId: mac, request: { op: "phone.wifi", action: "list" } });
  reply = { available: [] };
  expect(await pickIphoneOverWifi(d, f.owner.id, f.org.id, mac, near.serial)).toEqual({ available: [] });
  expect(calls.at(-1)).toEqual({ machineId: mac, request: { op: "phone.wifi", action: "allow", serial: near.serial } });
  const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "device.iphone_wifi"));
  expect(audit).toHaveLength(1);

  // Picked, the Mac reports it over Wi-Fi; forgetting it there stops its Wi-Fi use on the Mac, and only once the Mac
  // says so: an offline one would go on using it, so it isn't forgotten and the person is told why.
  await f.db.update(schema.machines).set({ protocol: IPHONE_WIFI_PROTOCOL }).where(eq(schema.machines.id, mac));
  const [row] = await sync(mac, [
    { ...iphone, serial: near.serial, state: "ready", reason: undefined, transport: "wifi" },
  ]);
  fail = new MachineOfflineError("MacBook", "personal");
  await expect(forgetPhone({ ...deps(), hub }, f.owner.id, f.org.id, row?.id as string)).rejects.toThrow(
    MachineOfflineError,
  );
  expect((await phoneRows()).find((p) => p.id === row?.id)?.deletedAt).toBeNull();
  fail = null;
  await forgetPhone({ ...deps(), hub }, f.owner.id, f.org.id, row?.id as string);
  expect(calls.at(-1)).toEqual({
    machineId: mac,
    request: { op: "phone.wifi", action: "forget", serial: near.serial },
  });
  // A plugged-in one may be picked too: its Mac lets go of the pick if it can, and it's forgotten here either way.
  const [cabled] = await sync(mac, [{ ...iphone, transport: "usb" }]);
  fail = new MachineOfflineError("MacBook", "personal");
  await forgetPhone({ ...deps(), hub }, f.owner.id, f.org.id, cabled?.id as string);
  expect(calls.at(-1)).toEqual({
    machineId: mac,
    request: { op: "phone.wifi", action: "forget", serial: iphone.serial },
  });
  expect((await phoneRows()).find((p) => p.id === cabled?.id)?.deletedAt).not.toBeNull();
  // A Mac from before Wi-Fi iPhones holds no pick: nothing is asked.
  await f.db
    .update(schema.machines)
    .set({ protocol: IPHONE_WIFI_PROTOCOL - 1 })
    .where(eq(schema.machines.id, mac));
  const [old] = await sync(mac, [{ ...iphone, transport: "usb" }]);
  const before = calls.length;
  await forgetPhone({ ...deps(), hub }, f.owner.id, f.org.id, old?.id as string);
  expect(calls).toHaveLength(before);

  // A Mac from before Wi-Fi iPhones (the hub refuses it), or one offline: nothing on offer.
  fail = new MachineRequestError(
    "unsupported",
    "The computer MacBook needs an update before agents can use its phones.",
  );
  expect(await wifiIphones(d, f.owner.id, f.org.id, mac)).toEqual({ available: [], update: true });
  expect(await pickIphoneOverWifi(d, f.owner.id, f.org.id, mac, near.serial)).toEqual({ available: [], update: true });
  fail = new Error("offline");
  expect(await wifiIphones(d, f.owner.id, f.org.id, mac)).toEqual({ available: [] });
  expect(isNewWork({ op: "phone.wifi", action: "allow", serial: near.serial })).toBe(false);
  expect(IPHONE_WIFI_PROTOCOL).toBeGreaterThan(PHONE_PAIRING_PROTOCOL);
});

test("fixing a Mac's Xcode: its owner or an admin asks; an old app, an odd answer and an offline Mac", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const mac = await pair(f.owner.id, "MacBook");
  await online(mac);
  const calls: unknown[] = [];
  let reply: unknown = { fix: { kind: "select", state: "asking", step: 0 } };
  let fail: Error | null = null;
  const hub = {
    call: async (machineId: string, request: unknown) => {
      calls.push({ machineId, request });
      if (fail) throw fail;
      return reply;
    },
  } as unknown as Parameters<typeof xcodeFix>[0]["hub"];
  const d = { db: f.db, hub };

  // A member who doesn't manage the Mac never opens a password window on it.
  await expect(xcodeFix(d, rui.id, f.org.id, mac, "start")).rejects.toThrow(ForbiddenError);
  // A Mac whose app predates the fix: the apps show the Terminal command.
  await f.db
    .update(schema.machines)
    .set({ protocol: XCODE_FIX_PROTOCOL - 1 })
    .where(eq(schema.machines.id, mac));
  expect(await xcodeFix(d, f.owner.id, f.org.id, mac, "start")).toEqual({ fix: null, update: true });
  expect(calls).toEqual([]);

  await f.db.update(schema.machines).set({ protocol: XCODE_FIX_PROTOCOL }).where(eq(schema.machines.id, mac));
  expect(await xcodeFix(d, f.owner.id, f.org.id, mac, "start")).toEqual({
    fix: { kind: "select", state: "asking", step: 0 },
  });
  expect(calls.at(-1)).toEqual({ machineId: mac, request: { op: "xcode.fix", action: "start", kind: "select" } });
  const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "device.xcode_fix"));
  expect(audit.map((a) => a.details)).toEqual([{ kind: "select" }]);
  // The answer comes from the person's computer: an unknown state is a failure, the step stays in 0-3, text is cut.
  reply = { fix: { kind: "rm", state: "pwned", step: 99, message: "x".repeat(400) } };
  const odd = await xcodeFix(d, f.owner.id, f.org.id, mac, "status", "update");
  expect(odd.fix).toMatchObject({ kind: "update", state: "failed", step: 3 });
  expect(odd.fix?.message).toHaveLength(300);
  reply = { fix: null };
  expect(await xcodeFix(d, f.owner.id, f.org.id, mac, "cancel")).toEqual({ fix: null });
  // A runner that doesn't know the op; an offline Mac: nothing to ask about, and starting says it's offline.
  fail = new MachineRequestError("bad_request", "Unknown op");
  expect(await xcodeFix(d, f.owner.id, f.org.id, mac, "start")).toEqual({ fix: null, update: true });
  fail = new MachineOfflineError("MacBook", "personal");
  expect(await xcodeFix(d, f.owner.id, f.org.id, mac, "status")).toEqual({ fix: null });
  await expect(xcodeFix(d, f.owner.id, f.org.id, mac, "start")).rejects.toThrow(MachineOfflineError);
  expect(isNewWork({ op: "xcode.fix", action: "start", kind: "select" })).toBe(false);
});

test("repairing an iPhone's test helper: who manages its Mac, a real iPhone only, an old app, logged", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const mac = await pair(f.owner.id, "MacBook");
  await online(mac);
  await sync(mac, [{ ...iphone, state: "needs_you", reason: "ui_not_authorized" }, pixel]);
  const calls: unknown[] = [];
  let fail: Error | null = null;
  const hub = {
    call: async (machineId: string, request: unknown) => {
      calls.push({ machineId, request });
      if (fail) throw fail;
      return { repairing: true };
    },
  } as unknown as Parameters<typeof repairIphone>[0]["hub"];
  const d = { db: f.db, hub };
  const phoneId = (await phoneRowsOf("ios"))?.id ?? "";
  const androidId = (await phoneRowsOf("android"))?.id ?? "";

  await expect(repairIphone(d, rui.id, f.org.id, phoneId)).rejects.toThrow(ForbiddenError);
  await expect(repairIphone(d, f.owner.id, f.org.id, androidId)).rejects.toThrow("Only a real iPhone");
  await f.db
    .update(schema.machines)
    .set({ protocol: PHONE_REPAIR_PROTOCOL - 1 })
    .where(eq(schema.machines.id, mac));
  expect(await repairIphone(d, f.owner.id, f.org.id, phoneId)).toEqual({ repairing: false, update: true });
  expect(calls).toEqual([]);
  await f.db.update(schema.machines).set({ protocol: PHONE_REPAIR_PROTOCOL }).where(eq(schema.machines.id, mac));
  expect(await repairIphone(d, f.owner.id, f.org.id, phoneId)).toEqual({ repairing: true });
  expect(calls).toEqual([{ machineId: mac, request: { op: "phone.repair", serial: iphone.serial } }]);
  const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "device.iphone_repair"));
  expect(audit.map((a) => [a.actorType, a.actorId, a.targetId, a.details])).toEqual([
    ["person", f.owner.id, mac, { phoneId }],
  ]);
  fail = new MachineOfflineError("MacBook", "personal");
  await expect(repairIphone(d, f.owner.id, f.org.id, phoneId)).rejects.toThrow(MachineOfflineError);
  expect(isNewWork({ op: "phone.repair", serial: iphone.serial })).toBe(false);
});

test("Ligar and Desligar a simulator: who may use it, never a real phone, an old app, the Mac's refusal in words", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const mac = await pair(f.owner.id, "MacBook");
  await online(mac);
  const sim: RunnerPhone = {
    ...iphone,
    serial: "D54B1757-01C6",
    kind: "simulator",
    model: "iPhone 17 Pro",
    state: "ready",
  };
  await sync(mac, [sim, pixel]);
  await sync(mac, [pixel]);
  const calls: unknown[] = [];
  let fail: Error | null = null;
  const hub = {
    call: async (machineId: string, request: unknown) => {
      calls.push({ machineId, request });
      if (fail) throw fail;
      return { on: true };
    },
  } as unknown as Parameters<typeof powerPhone>[0]["hub"];
  const d = { db: f.db, hub };
  const simId = (await phoneRows()).find((p) => p.kind === "simulator")?.id ?? "";
  const pixelId = (await phoneRowsOf("android"))?.id ?? "";
  expect(
    (await listDevices(f.db, f.org.id, f.owner.id)).devices[0]?.phones.find((p) => p.id === simId)?.status.kind,
  ).toBe("offline");

  await expect(powerPhone(d, f.owner.id, f.org.id, pixelId, true)).rejects.toMatchObject({
    code: "device.not_simulator",
  });
  // A Mac only its owner's agents use: Rui can't start its simulators; once it's everyone's, he can.
  await f.db.update(schema.machines).set({ audienceMode: "owner" }).where(eq(schema.machines.id, mac));
  await expect(powerPhone(d, rui.id, f.org.id, simId, true)).rejects.toThrow(ForbiddenError);
  await f.db.update(schema.machines).set({ audienceMode: "everyone" }).where(eq(schema.machines.id, mac));
  await f.db
    .update(schema.machines)
    .set({ protocol: SIMULATOR_POWER_PROTOCOL - 1 })
    .where(eq(schema.machines.id, mac));
  await expect(powerPhone(d, rui.id, f.org.id, simId, true)).rejects.toMatchObject({ code: "machine.outdated" });
  expect(calls).toEqual([]);
  await f.db.update(schema.machines).set({ protocol: SIMULATOR_POWER_PROTOCOL }).where(eq(schema.machines.id, mac));
  await powerPhone(d, rui.id, f.org.id, simId, true);
  expect(calls).toEqual([
    {
      machineId: mac,
      request: { op: "phone.power", platform: "ios", serial: sim.serial, model: "iPhone 17 Pro", on: true },
    },
  ]);
  const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "device.phone_started"));
  expect(audit.map((a) => [a.actorType, a.actorId, a.targetId])).toEqual([["person", rui.id, simId]]);
  // The Mac's own refusals: codes the apps word, with what it said.
  fail = new MachineRequestError("internal", "No space left on device");
  await expect(powerPhone(d, rui.id, f.org.id, simId, false)).rejects.toMatchObject({
    code: "device.power_stop_failed",
    params: { name: "Sam's iPhone", computer: "MacBook", platform: "ios", why: "No space left on device" },
  });
  fail = new MachineRequestError("phone_missing", "This simulator isn't on this Mac anymore.");
  await expect(powerPhone(d, rui.id, f.org.id, simId, true)).rejects.toMatchObject({ code: "device.power_gone" });
  fail = new MachineOfflineError("MacBook", "personal");
  await expect(powerPhone(d, rui.id, f.org.id, simId, true)).rejects.toThrow(MachineOfflineError);
  expect(isNewWork({ op: "phone.power", platform: "ios", serial: sim.serial, model: "", on: true })).toBe(false);
});

test("opening Xcode on a Mac: its owner or an admin, an app new enough, and the list says which Macs can", async () => {
  f = await setup();
  const rui = await addMember(f.db, f.org.id, "member", "rui");
  const mac = await pair(f.owner.id, "MacBook");
  await online(mac);
  const calls: unknown[] = [];
  let fail: Error | null = null;
  const hub = {
    call: async (_machineId: string, request: unknown) => {
      calls.push(request);
      if (fail) throw fail;
      return { opened: true };
    },
  } as unknown as Parameters<typeof openXcode>[0]["hub"];
  const d = { db: f.db, hub };
  const listed = async () =>
    (await listDevices(f.db, f.org.id, f.owner.id)).devices.find((m) => m.id === mac)?.opensXcode;

  await expect(openXcode(d, rui.id, f.org.id, mac)).rejects.toThrow(ForbiddenError);
  // A Mac whose app predates it: nothing is asked, and the list says so.
  await f.db
    .update(schema.machines)
    .set({ protocol: IPHONE_DEV_MODE_PROTOCOL - 1, os: "darwin" })
    .where(eq(schema.machines.id, mac));
  expect(await openXcode(d, f.owner.id, f.org.id, mac)).toEqual({ opened: false });
  expect(calls).toEqual([]);
  expect(await listed()).toBe(false);
  await f.db.update(schema.machines).set({ protocol: IPHONE_DEV_MODE_PROTOCOL }).where(eq(schema.machines.id, mac));
  expect(await listed()).toBe(true);
  expect(await openXcode(d, f.owner.id, f.org.id, mac)).toEqual({ opened: true });
  expect(calls).toEqual([{ op: "xcode.open" }]);
  fail = new MachineRequestError("bad_request", "Unknown op");
  expect(await openXcode(d, f.owner.id, f.org.id, mac)).toEqual({ opened: false });
  fail = new MachineOfflineError("MacBook", "personal");
  await expect(openXcode(d, f.owner.id, f.org.id, mac)).rejects.toThrow(MachineOfflineError);
  expect(isNewWork({ op: "xcode.open" })).toBe(false);
});

test("a phone's setup stuck on one step is claimed once, again only after its step moved", async () => {
  f = await setup();
  const mac = await pair(f.owner.id, "MacBook");
  const t0 = new Date("2026-11-14T10:00:00Z");
  const at = (ms: number) => new Date(t0.getTime() + ms);
  const stuck = async (ms: number) => (await claimStuckPhoneSetups(f.db, at(ms))).map((p) => [p.platform, p.reason]);
  await syncMachinePhones(f.db, await machineRow(mac), [iphone, pixel], t0);
  // Every report bumps `updated_at`: the same step reported again doesn't restart the clock.
  await syncMachinePhones(f.db, await machineRow(mac), [iphone, pixel], at(PHONE_SETUP_STUCK_MS - 60_000));
  expect(await stuck(PHONE_SETUP_STUCK_MS - 1000)).toEqual([]);
  expect(await stuck(PHONE_SETUP_STUCK_MS + 1000)).toEqual([["ios", "developer_mode_off"]]);
  // Claimed: no sweep (on any replica) reports it again while it stays there.
  await syncMachinePhones(f.db, await machineRow(mac), [iphone, pixel], at(PHONE_SETUP_STUCK_MS + 2000));
  expect(await stuck(3 * PHONE_SETUP_STUCK_MS)).toEqual([]);
  // It restarts (gone a moment) and comes back on the same step: a new wait, reported again once it lasts.
  await syncMachinePhones(f.db, await machineRow(mac), [pixel], at(3 * PHONE_SETUP_STUCK_MS));
  await syncMachinePhones(f.db, await machineRow(mac), [iphone, pixel], at(3 * PHONE_SETUP_STUCK_MS + 60_000));
  expect(await stuck(3 * PHONE_SETUP_STUCK_MS + 120_000)).toEqual([]);
  expect(await stuck(4 * PHONE_SETUP_STUCK_MS + 120_000)).toEqual([["ios", "developer_mode_off"]]);
  // Ready phones never are.
  expect((await phoneRows()).find((p) => p.platform === "android")?.stuckReportedAt).toBeNull();
});
