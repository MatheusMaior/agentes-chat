import { afterEach, describe, expect, jest, setSystemTime, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  CO_AUTHOR_CASE_PROTOCOL,
  createFakeErrorReporter,
  HELD_EXEC_PROTOCOL,
  HELD_TURN_PROTOCOL,
  listenResumedTopic,
  MACHINE_PROTOCOL_VERSION,
  type MachineRequest,
  machineRpcTopic,
  orgTopic,
  type PubSub,
  RUNNER_STOPPED_CLOSE,
  type ServerFrame,
  sealSecret,
  secretAad,
} from "@agenteschat/adapters";
import { and, eq, isNull, schema, sql } from "@agenteschat/db";
import { systemText } from "@agenteschat/providers";
import {
  authenticateMachine,
  callCommandThroughDrops,
  callTurnThroughDrops,
  cancelRun,
  createAgent,
  createMachineHub,
  createMachineSandboxProvider,
  createOrganization,
  createRole,
  declineSecret,
  deleteMachine,
  deliverSecret,
  drainOutbox,
  enableCaches,
  ensureRightHand,
  executeRun,
  expireSecretRequests,
  ForbiddenError,
  getAgentComputer,
  grantScopes,
  helloRetryAfterSeconds,
  keysMayHaveRun,
  listAgentSecrets,
  listMachines,
  listNotifications,
  MACHINE_CONTROL_TOPIC,
  MACHINE_DISCONNECTS_KEPT,
  MAX_MESSAGE_LENGTH,
  MAX_RESULT_CHARS,
  MachineDroppedError,
  type MachineHub,
  MachineOfflineError,
  MachineRequestError,
  type MachineRow,
  machineAgents,
  NotFoundError,
  offlineCause,
  postPersonMessage,
  RIGHT_HAND,
  receiveMachineUpload,
  reconnectEnds,
  registerPushDevice,
  removeAgentSecret,
  removeMember,
  renameMachine,
  renderPush,
  SERVER_DOWN_LONGEST_MS,
  SERVER_HANDOVER_CLOSE,
  SERVER_STOP_CLOSE,
  SERVER_STOP_TASK_GRACE_MS,
  type SecretRequestView,
  SHARED_SEAT,
  SHUTDOWN_REASON,
  seatOf,
  secretSite,
  setAgentCoAuthor,
  setAgentComputerTarget,
  setMemberRoles,
  setMyLocale,
  setOrgAccent,
  setServerStartedAt,
  shownMaintenance,
  shownMoving,
  shownReconnecting,
  TASK_OFFLINE_GRACE_MS,
  type ToolContext,
  TurnLeftError,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import {
  type DialingComputer,
  dialingComputer,
  type FakeRunnerOptions,
  fakeRunner,
  pairMachine,
  RUNNER,
} from "./machine-fixtures";
import { until } from "./stream-fixtures";

let f: Fixture;
const hubs: MachineHub[] = [];
afterEach(async () => {
  setSystemTime();
  for (const hub of hubs.splice(0)) await hub.stop();
  await f?.machineHub?.stop();
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const deps = () => ({ db: f.db, pubsub: f.pubsub, publicUrl: "https://agentes.chat" });

function pair(actorId = f.owner.id, name = "Build box", exec = true) {
  return pairMachine(deps(), actorId, f.org.id, { name, ...RUNNER, exec });
}

type Request = Extract<ServerFrame, { type: "request" }>;

/** A `brain.turn` request (the fake runner never answers it by itself). */
const brainTurn = (runId = crypto.randomUUID()) => ({
  op: "brain.turn" as const,
  runId,
  kind: "claude_code" as const,
  session: { id: crypto.randomUUID(), resume: true },
  cwd: "",
  system: "",
  prompt: "oi",
  mcp: { token: `agr_${"x".repeat(32)}` },
});

/** Settles to "pending" when the promise is still open after `ms`. */
const within = <T>(p: Promise<T>, ms = 200) =>
  Promise.race([
    p.then(
      () => "resolved" as const,
      (e: unknown) => e,
    ),
    Bun.sleep(ms).then(() => "pending" as const),
  ]);

describe("a runner that dies mid-request (brain turns never stay working)", () => {
  test("a new socket for the same machine fails the old one's requests at once, even if its close never comes", async () => {
    f = await setup({ machines: true });
    const hub = f.machineHub as MachineHub;
    const paired = await pair();
    const old = fakeRunner(hub, { dead: true });
    await old.hello(paired.token);
    const turn = hub.call(paired.machineId, brainTurn());
    await Bun.sleep(5);
    expect(old.sent.some((s) => s.type === "request" && s.op === "brain.turn")).toBe(true);

    // The desktop app was reinstalled: the runner was killed mid-turn and a new one says hello.
    const fresh = fakeRunner(hub);
    await fresh.hello(paired.token);
    expect(await within(turn)).toBeInstanceOf(MachineOfflineError);
    expect(old.closed()).toMatchObject({ code: 4409 });
    expect((await hub.status(paired.machineId))?.online).toBe(true);
  });

  test("the caller on another replica learns it too: same replica replaced, or the runner back on another replica", async () => {
    f = await setup({ machines: true });
    const hubA = f.machineHub as MachineHub;
    const hubB = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-b", rpcPollMs: 10 });
    hubs.push(hubB);
    const paired = await pair();

    // Socket on A, turn asked from B (machine_rpc); the runner comes back on A.
    const first = fakeRunner(hubA, { dead: true });
    await first.hello(paired.token);
    const viaRpc = hubB.call(paired.machineId, brainTurn());
    await Bun.sleep(40);
    expect(first.sent.some((s) => s.type === "request" && s.op === "brain.turn")).toBe(true);
    const second = fakeRunner(hubA, { dead: true });
    await second.hello(paired.token);
    expect(await within(viaRpc, 300)).toBeInstanceOf(MachineOfflineError);

    // Socket on A, turn asked from B; the runner comes back on B: A drops its stale socket.
    const turn2 = hubB.call(paired.machineId, brainTurn());
    await Bun.sleep(40);
    expect(second.sent.some((s) => s.type === "request" && s.op === "brain.turn")).toBe(true);
    const third = fakeRunner(hubB);
    await third.hello(paired.token);
    expect(await within(turn2, 300)).toBeInstanceOf(MachineOfflineError);
    expect(second.closed()).toMatchObject({ code: 4409 });
    expect(hubA.isLocal(paired.machineId)).toBe(false);
    expect(hubB.isLocal(paired.machineId)).toBe(true);
  });

  test("a replica that holds the socket and dies: the caller stops waiting once the row says so", async () => {
    f = await setup({ machines: true });
    const hubB = createMachineHub({
      db: f.db,
      pubsub: f.pubsub,
      replicaId: "replica-b",
      rpcPollMs: 10,
      rpcLivenessMs: 20,
    });
    hubs.push(hubB);
    const paired = await pair();
    // A replica that never serves its machine_rpc rows (it is gone), still on the row.
    await f.db
      .update(schema.machines)
      .set({ online: true, connectedReplica: "gone", lastSeenAt: new Date(), protocol: MACHINE_PROTOCOL_VERSION })
      .where(eq(schema.machines.id, paired.machineId));
    const turn = hubB.call(paired.machineId, brainTurn());
    await Bun.sleep(40);
    expect(await within(turn, 20)).toBe("pending");
    // The runner reconnected to another replica.
    await f.db
      .update(schema.machines)
      .set({ connectedReplica: "replica-c" })
      .where(eq(schema.machines.id, paired.machineId));
    expect(await within(turn, 300)).toBeInstanceOf(MachineOfflineError);
    const [rpc] = await f.db.select().from(schema.machineRpc);
    expect(rpc?.status).toBe("failed");
  });

  test("a row a little stale while its replica still holds the socket: the turn goes on, never canceled", async () => {
    f = await setup({ machines: true });
    const hubA = f.machineHub as MachineHub;
    const hubB = createMachineHub({
      db: f.db,
      pubsub: f.pubsub,
      replicaId: "replica-b",
      rpcPollMs: 10,
      rpcLivenessMs: 20,
    });
    hubs.push(hubB);
    const paired = await pair();
    const runner = fakeRunner(hubA);
    await runner.hello(paired.token);
    const turn = hubB.call(paired.machineId, brainTurn());
    await until(() => runner.sent.some((s) => s.type === "request" && s.op === "brain.turn"));
    const lastSeen = (ms: number) =>
      f.db
        .update(schema.machines)
        .set({ lastSeenAt: new Date(Date.now() - ms) })
        .where(eq(schema.machines.id, paired.machineId));
    // Its disk made its writes wait: no pong for a while, so the row is past `machineOnline`'s 75 s.
    await lastSeen(90_000);
    expect(await within(turn, 120)).toBe("pending");
    // Far past what the holder would keep: that replica is gone, the turn is a drop its runner holds for the reattach.
    await lastSeen(10 * 60_000);
    expect(await within(turn, 300)).toBeInstanceOf(MachineDroppedError);
    expect(runner.sent.some((s) => s.type === "cancel")).toBe(false);
  });

  test("this server stopping leaves a computer's turn running for the next one; a person's stop still ends it", async () => {
    for (const from of ["here", "another replica"]) {
      f = await setup({ machines: true });
      const hubA = f.machineHub as MachineHub;
      const hubB = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-b", rpcPollMs: 10 });
      hubs.push(hubB);
      const asker = from === "here" ? hubA : hubB;
      const paired = await pair();
      const ask = async (protocol: number, reason: unknown) => {
        const runner = fakeRunner(hubA);
        await runner.hello(paired.token, { protocol });
        const stop = new AbortController();
        const turn = asker.call(paired.machineId, brainTurn(), { signal: stop.signal });
        turn.catch(() => undefined);
        await until(() => runner.sent.some((s) => s.type === "request" && s.op === "brain.turn"));
        stop.abort(reason);
        const ended = await within(turn, 1_000);
        // The cancel of a turn asked from elsewhere crosses the pub/sub.
        await Bun.sleep(50);
        return { ended, canceled: runner.sent.some((s) => s.type === "cancel") };
      };
      const left = await ask(HELD_TURN_PROTOCOL, SHUTDOWN_REASON);
      expect(left.ended).toBeInstanceOf(TurnLeftError);
      expect(left.canceled).toBe(false);
      const stopped = await ask(HELD_TURN_PROTOCOL, new Error("run canceled"));
      expect(stopped.ended).not.toBeInstanceOf(TurnLeftError);
      expect(stopped.canceled).toBe(true);
      // A runner that can't hand a turn over: nobody could take it, so it ends as before.
      const older = await ask(HELD_TURN_PROTOCOL - 1, SHUTDOWN_REASON);
      expect(older.ended).not.toBeInstanceOf(TurnLeftError);
      expect(older.canceled).toBe(true);
      for (const hub of hubs.splice(0)) await hub.stop();
      await hubA.stop();
      await f.close();
    }
    f = await setup({ machines: true });
  });

  test("no pong: the socket's requests fail and the machine goes offline even if its close never comes", async () => {
    f = await setup({ machines: true });
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-p", heartbeatMs: 20 });
    hubs.push(hub);
    const paired = await pair();
    const runner = fakeRunner(hub, { dead: true });
    await runner.hello(paired.token);
    const turn = hub.call(paired.machineId, brainTurn());
    expect(await within(turn, 400)).toBeInstanceOf(MachineOfflineError);
    expect(runner.closed()).toMatchObject({ code: 4408 });
    const [row] = await f.db.select().from(schema.machines);
    expect(row).toMatchObject({ online: false, connectedReplica: null });
  });

  test("each close is kept, newest first and capped, and the list says why the computer is offline", async () => {
    f = await setup({ machines: true });
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-c", heartbeatMs: 20 });
    hubs.push(hub);
    const paired = await pair();
    const cause = async () => (await listMachines(f.db, f.owner.id, f.org.id))[0]?.offlineCause;

    const stopping = fakeRunner(hub);
    await stopping.hello(paired.token);
    expect(await cause()).toBeNull();
    await stopping.disconnect({ code: RUNNER_STOPPED_CLOSE, reason: "stopped" });
    expect(await cause()).toBe("stopped");

    const dropping = fakeRunner(hub);
    await dropping.hello(paired.token);
    await dropping.disconnect();
    expect(await cause()).toBe("dropped");

    const silent = fakeRunner(hub, { dead: true });
    await silent.hello(paired.token);
    await until(async () => (await cause()) === "unresponsive", "the no-pong close");
    const [row] = await f.db.select().from(schema.machines);
    expect(row?.disconnects.map((d) => d.code)).toEqual([4408, 1005, RUNNER_STOPPED_CLOSE]);
    expect(row?.disconnects[0]).toMatchObject({ reason: "no pong" });
    const first = row?.disconnects[0];
    expect(Date.parse(first?.connectedAt ?? "")).toBeLessThanOrEqual(Date.parse(first?.at ?? ""));

    for (let i = 0; i < MACHINE_DISCONNECTS_KEPT; i++) {
      const again = fakeRunner(hub);
      await again.hello(paired.token);
      await again.disconnect({ code: 1006, reason: "" });
    }
    const [capped] = await f.db.select().from(schema.machines);
    expect(capped?.disconnects).toHaveLength(MACHINE_DISCONNECTS_KEPT);
    expect(capped?.disconnects.every((d) => d.code === 1006)).toBe(true);
  });

  test("the offline cause: none for the workspace's own computer, or past a close a later sign of life overrides", () => {
    const at = "2026-01-01T10:00:00.000Z";
    const disconnects = [{ connectedAt: at, at, code: 4408, reason: "no pong" }];
    const before = new Date("2026-01-01T09:59:59Z");
    expect(offlineCause({ kind: "connected", disconnects, lastSeenAt: before }, false)).toBe("unresponsive");
    expect(offlineCause({ kind: "connected", disconnects, lastSeenAt: before }, true)).toBeNull();
    expect(offlineCause({ kind: "managed", disconnects, lastSeenAt: before }, false)).toBeNull();
    expect(offlineCause({ kind: "connected", disconnects: [], lastSeenAt: before }, false)).toBeNull();
    // A replica that died left the row online: its later pongs say nothing about this old close.
    expect(
      offlineCause({ kind: "connected", disconnects, lastSeenAt: new Date("2026-01-01T10:05:00Z") }, false),
    ).toBeNull();
  });

  test("just gone, it reads reconnecting for the outage grace; quit, moved away or asleep, never", () => {
    const seen = new Date("2026-01-01T10:00:00Z");
    const at = "2026-01-01T10:00:05.000Z";
    const after = (ms: number) => new Date(seen.getTime() + ms);
    const row = (code: number, more: Partial<MachineRow> = {}) => ({
      kind: "connected" as const,
      online: false,
      deletedAt: null,
      lastSeenAt: seen,
      movingAt: null,
      maintenance: null,
      movedToMachineId: null,
      standbyAt: null,
      wakeWantedAt: null,
      disconnects: [{ connectedAt: at, at, code, reason: "" }],
      ...more,
    });
    const dropped = row(1006);
    expect(shownReconnecting(dropped, after(30_000))).toEqual({
      kind: "reconnecting",
      since: at,
      eta: after(TASK_OFFLINE_GRACE_MS).toISOString(),
      detail: null,
      away: true,
    });
    expect(shownMaintenance(dropped, after(30_000))?.kind).toBe("reconnecting");
    // Apps from before `maintenance` read `moving` as a move: reconnecting is never one.
    expect(shownMoving(dropped, after(30_000))).toBe(false);
    expect(shownReconnecting(dropped, after(TASK_OFFLINE_GRACE_MS))).toBeNull();
    expect(shownReconnecting(row(RUNNER_STOPPED_CLOSE), after(30_000))).toBeNull();
    // A workspace's own computer's runner stops only for our restarts (an update): it reconnects, never quit.
    expect(shownReconnecting(row(RUNNER_STOPPED_CLOSE, { kind: "managed" }), after(30_000))?.kind).toBe("reconnecting");
    expect(shownReconnecting(row(1006, { movedToMachineId: "m2" }), after(30_000))).toBeNull();
    expect(shownReconnecting(row(1006, { deletedAt: seen }), after(30_000))).toBeNull();
    expect(shownReconnecting(row(1006, { kind: "managed", standbyAt: seen }), after(30_000))).toBeNull();
    expect(shownReconnecting(row(1006, { online: true, lastSeenAt: after(25_000) }), after(30_000))).toBeNull();

    // Cut off by our own stop: no runner could dial back while the server was down, so it counts from its start.
    const stopped = row(SERVER_STOP_CLOSE.code);
    expect(shownReconnecting(stopped, after(5 * 60_000))).toBeNull();
    try {
      setServerStartedAt(after(4 * 60_000).getTime());
      const m = shownReconnecting(stopped, after(5 * 60_000));
      expect(m?.eta).toBe(after(4 * 60_000 + TASK_OFFLINE_GRACE_MS).toISOString());
      expect(reconnectEnds({ lastSeenAt: seen.toISOString(), maintenance: m })).toBe(Date.parse(m?.eta ?? ""));
      // A drop of its own is counted from its last sign of life, whenever the server started.
      expect(shownReconnecting(dropped, after(5 * 60_000))).toBeNull();
      expect(shownReconnecting(stopped, after(4 * 60_000 + TASK_OFFLINE_GRACE_MS))).toBeNull();
      // Cut off by a stop long before this start (it never came back): offline at once, not reconnecting again.
      setServerStartedAt(after(SERVER_DOWN_LONGEST_MS + 60_000).getTime());
      expect(shownReconnecting(stopped, after(SERVER_DOWN_LONGEST_MS + 90_000))).toBeNull();
    } finally {
      setServerStartedAt(null);
    }
    expect(reconnectEnds({ lastSeenAt: seen.toISOString() })).toBe(after(TASK_OFFLINE_GRACE_MS).getTime());
    expect(reconnectEnds({ lastSeenAt: null })).toBe(Number.NEGATIVE_INFINITY);
  });

  test("a silent runner is dropped two heartbeats after its last pong, as the runner drops a silent server", async () => {
    f = await setup({ machines: true });
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-s", heartbeatMs: 100 });
    hubs.push(hub);
    const paired = await pair();
    const runner = fakeRunner(hub, { dead: true });
    // The heartbeats on a fake clock: on a busy runner a real tick fires late, and the hub then rightly waits for the
    // fourth heartbeat (a stalled loop of its own), which is not what this test is about.
    jest.useFakeTimers();
    try {
      await runner.hello(paired.token);
      const turn = hub.call(paired.machineId, brainTurn());
      const outcome = within(turn, 10_000);
      // Its checks before the send are database reads, no timers: microtasks alone carry it to the socket.
      for (let i = 0; i < 100_000 && !runner.sent.some((s) => s.type === "request"); i++) await Promise.resolve();
      expect(runner.sent.some((s) => s.type === "request" && s.op === "brain.turn")).toBe(true);
      jest.advanceTimersByTime(150);
      expect(runner.closed()).toBeNull();
      // Gone at the second heartbeat (200 ms), not the fourth.
      jest.advanceTimersByTime(100);
      expect(runner.closed()).toMatchObject({ code: 4408 });
      expect(await outcome).toBeInstanceOf(MachineDroppedError);
    } finally {
      jest.useRealTimers();
    }
  });

  test("a server whose loop stalls keeps the runners whose pongs it couldn't read in time; a dead link still goes", async () => {
    f = await setup({ machines: true });
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-l", heartbeatMs: 100 });
    hubs.push(hub);
    const alive = fakeRunner(hub, { pong: true });
    await alive.hello((await pair()).token);
    const dead = fakeRunner(hub, { dead: true });
    await dead.hello((await pair(f.owner.id, "Gone box")).token);
    // Busy for over two heartbeats (under the four after which silence closes anyway): the next ping tick fires
    // late, long after the last pong it could read.
    void alive.frame({ type: "pong", at: Date.now() });
    Bun.sleepSync(220);
    await Bun.sleep(400);
    expect(alive.closed()).toBeNull();
    expect(alive.sent.filter((frame) => frame.type === "ping").length).toBeGreaterThanOrEqual(3);
    expect(dead.closed()).toMatchObject({ code: 4408, reason: "no pong" });
  });

  test("a computer that keeps dropping gets one offline check per grace window, a full grace after its last drop", async () => {
    f = await setup({ machines: true });
    const grace = 3_600_000;
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-f", taskOfflineGraceMs: grace });
    hubs.push(hub);
    const paired = await pair();
    for (let i = 0; i < 5; i++) {
      const runner = fakeRunner(hub);
      await runner.hello(paired.token);
      await runner.disconnect({ code: 1006, reason: "" });
    }
    const lastDrop = Date.now();
    const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "machine.tasks_offline"));
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.nextAttemptAt.getTime()).toBeGreaterThanOrEqual(lastDrop + grace);
  });

  test("a request cut by its socket closing fails as dropped (it may have run); our own stop says it is ours", async () => {
    f = await setup({ machines: true });
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-d" });
    hubs.push(hub);
    const paired = await pair();
    const exec = { op: "exec" as const, command: "make deploy", timeoutSeconds: 60, stream: false };
    const runner = fakeRunner(hub, { exec: () => "hang" });
    await runner.hello(paired.token);
    const cut = hub.call(paired.machineId, exec);
    await Bun.sleep(5);
    await runner.disconnect();
    const error = await within(cut);
    expect(error).toBeInstanceOf(MachineDroppedError);
    expect(error).toMatchObject({ serverStop: false });
    expect((error as Error).message).toContain("may have had effects");
    // Nothing is sent to a computer that is away: offline, in the plain words.
    const away = await hub.call(paired.machineId, exec).catch((e: unknown) => e);
    expect(away).toBeInstanceOf(MachineOfflineError);
    expect(away).not.toBeInstanceOf(MachineDroppedError);

    // Our own stop: the same, marked as ours; its tasks get a long backstop instead of the usual grace, and
    // the apps hear after the usual grace that it is still away (an outage then).
    const again = fakeRunner(hub, { exec: () => "hang" });
    await again.hello(paired.token);
    const stopped = hub.call(paired.machineId, exec);
    await Bun.sleep(5);
    await hub.stop();
    expect(await within(stopped)).toMatchObject({ serverStop: true });
    const jobs = () => f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "machine.tasks_offline"));
    await until(async () => (await jobs()).length === 3, "the stop's offline jobs");
    const graces = (await jobs())
      .map((j) => ({ ms: j.nextAttemptAt.getTime() - j.createdAt.getTime(), payload: j.payload }))
      .sort((a, b) => a.ms - b.ms);
    // Due at the end of the window after the one it closed in: a full grace at least, two at most.
    for (const g of graces.slice(0, 2)) {
      expect(g.ms).toBeGreaterThan(TASK_OFFLINE_GRACE_MS - 5000);
      expect(g.ms).toBeLessThanOrEqual(2 * TASK_OFFLINE_GRACE_MS);
    }
    expect(graces.slice(0, 2).map((g) => g.payload)).toContainEqual({
      machineId: paired.machineId,
      statusOnly: true,
    });
    expect(graces[2]?.payload).toEqual({ machineId: paired.machineId });
    expect(graces[2]?.ms).toBeGreaterThan(SERVER_STOP_TASK_GRACE_MS - 5000);
  });

  test("the agent's process gone mid-request (`dropped` from the runner) is a drop, in the runner's words", async () => {
    f = await setup({ machines: true });
    const hub = f.machineHub as MachineHub;
    const paired = await pair();
    const runner = fakeRunner(hub);
    await runner.hello(paired.token);
    const turn = hub.call(paired.machineId, brainTurn());
    await Bun.sleep(5);
    const req = runner.sent.find((s) => s.type === "request" && s.op === "brain.turn") as Request;
    const message = "The agent's worker on this computer stopped while this ran.";
    await runner.frame({ type: "result", id: req.id, ok: false, error: { code: "dropped", message } });
    const error = await within(turn);
    expect(error).toBeInstanceOf(MachineDroppedError);
    expect((error as Error).message).toBe(message);
  });

  test("a hello that fails on our side closes the socket without a refusal, so the runner dials again", async () => {
    f = await setup({ machines: true });
    const hub = f.machineHub as MachineHub;
    const paired = await pair();
    const runner = fakeRunner(hub);
    // The database is away for a moment while the runner says hello.
    const db = f.db as unknown as Record<string, unknown>;
    db.select = () => {
      throw new Error("database away");
    };
    try {
      await runner.hello(paired.token);
    } finally {
      delete db.select;
    }
    expect(runner.sent).toEqual([]);
    expect(runner.closed()).toMatchObject({ code: 1011 });
    const back = fakeRunner(hub);
    await back.hello(paired.token);
    expect(back.sent[0]).toMatchObject({ type: "welcome", machineId: paired.machineId });
  });

  test("an mcp.call sent again under its callId runs once: the copy waits for the first answer", async () => {
    f = await setup({ machines: true });
    // The first run is in this process: the copy waits on it, however long it takes.
    const hub = createMachineHub({
      db: f.db,
      pubsub: f.pubsub,
      replicaId: "replica-m",
      rpcPollMs: 10,
      mcpRepeatWaitMs: 5,
    });
    hubs.push(hub);
    let runs = 0;
    let finish = () => {};
    hub.setMissionHooks({
      mcp: async (_machineId, frame) => {
        runs++;
        await new Promise<void>((resolve) => {
          finish = resolve;
        });
        return { ok: true, text: `posted: ${String(frame.args.text)}` };
      },
    });
    const paired = await pair();
    const call = { type: "mcp.call", callId: "call-1", taskId: "t", tool: "post_message", args: { text: "oi" } };
    const first = fakeRunner(hub);
    await first.hello(paired.token);
    await first.frame(call);
    await until(() => runs === 1, "the first run");
    // The link drops while it runs; the runner sends the call again on its new socket.
    const second = fakeRunner(hub);
    await second.hello(paired.token);
    await second.frame(call);
    await Bun.sleep(30);
    finish();
    await until(() => second.sent.some((s) => s.type === "mcp.result"), "the copy's answer");
    expect(runs).toBe(1);
    expect(second.sent.find((s) => s.type === "mcp.result")).toEqual({
      type: "mcp.result",
      callId: "call-1",
      ok: true,
      text: "posted: oi",
    });
    // Later copies get the same answer at once.
    await second.frame(call);
    await until(() => second.sent.filter((s) => s.type === "mcp.result").length === 2, "a later copy's answer");
    expect(runs).toBe(1);
  });

  test("what people wrote after a full tool result reaches the turn whole, on the first answer and a copy", async () => {
    f = await setup({ machines: true });
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-w", rpcPollMs: 10 });
    hubs.push(hub);
    // The longest result the gateway passes on, then a message of the longest kind and a short one.
    const text = `${"r".repeat(MAX_RESULT_CHARS)}\n\n${"m".repeat(MAX_MESSAGE_LENGTH)}\n\nplease stop`;
    hub.setMissionHooks({ mcp: async () => ({ ok: true, text }) });
    const paired = await pair();
    const runner = fakeRunner(hub);
    await runner.hello(paired.token);
    const answers = () => runner.sent.filter((s) => s.type === "mcp.result") as { text?: string }[];
    for (const n of [1, 2]) {
      await runner.frame({ type: "mcp.call", callId: "call-w", taskId: "t", tool: "read_log", args: {} });
      await until(() => answers().length === n, `answer ${n}`);
      expect(answers().at(-1)?.text === text).toBe(true);
    }
  });

  test("a copy whose first run died with its server hears soon that it was cut off, and nothing runs again", async () => {
    f = await setup({ machines: true });
    const hub = createMachineHub({
      db: f.db,
      pubsub: f.pubsub,
      replicaId: "replica-c",
      rpcPollMs: 5,
      mcpRepeatWaitMs: 50,
    });
    hubs.push(hub);
    let runs = 0;
    hub.setMissionHooks({
      mcp: async () => {
        runs++;
        return { ok: true, text: "posted" };
      },
    });
    const paired = await pair();
    // What a server that crashed mid-call leaves: the call taken, no answer.
    await f.db
      .insert(schema.machineMcpCalls)
      .values({ orgId: f.org.id, machineId: paired.machineId, callId: "call-9" });
    const runner = fakeRunner(hub);
    await runner.hello(paired.token);
    const at = Date.now();
    await runner.frame({ type: "mcp.call", callId: "call-9", taskId: "t", tool: "post_message", args: { text: "oi" } });
    await until(() => runner.sent.some((s) => s.type === "mcp.result"), "the copy's answer");
    expect(Date.now() - at).toBeLessThan(2000);
    expect(runner.sent.find((s) => s.type === "mcp.result")).toMatchObject({
      callId: "call-9",
      ok: false,
      error: { code: "bridge.cut_off", message: expect.stringContaining("it may have run in part") },
    });
    expect(runs).toBe(0);
  });

  test("our own stop lets a task's call in flight store its answer: the copy on the next server gets it", async () => {
    f = await setup({ machines: true });
    let runs = 0;
    const mcp = async () => {
      runs++;
      await Bun.sleep(50);
      return { ok: true as const, text: "posted" };
    };
    const old = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-old" });
    old.setMissionHooks({ mcp });
    const paired = await pair();
    const call = { type: "mcp.call", callId: "call-5", taskId: "t", tool: "post_message", args: { text: "oi" } };
    const runner = fakeRunner(old);
    await runner.hello(paired.token);
    await runner.frame(call);
    await until(() => runs === 1, "the first run");
    await old.stop();
    await old.drain(2000);
    const [row] = await f.db.select().from(schema.machineMcpCalls).where(eq(schema.machineMcpCalls.callId, "call-5"));
    expect(row?.result).toEqual({ ok: true, text: "posted" });

    const next = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-new", mcpRepeatWaitMs: 5 });
    hubs.push(next);
    next.setMissionHooks({ mcp });
    const back = fakeRunner(next);
    await back.hello(paired.token);
    await back.frame(call);
    await until(() => back.sent.some((s) => s.type === "mcp.result"), "the copy's answer");
    expect(back.sent.find((s) => s.type === "mcp.result")).toEqual({
      type: "mcp.result",
      callId: "call-5",
      ok: true,
      text: "posted",
    });
    expect(runs).toBe(1);
  });

  test("a pong's browser traffic is stored with when it came, with or without a load (protocol 23)", async () => {
    f = await setup({ machines: true });
    const hub = f.machineHub as MachineHub;
    const paired = await pair();
    const runner = fakeRunner(hub);
    await runner.hello(paired.token);
    const row = async () =>
      (await f.db.select().from(schema.machines).where(eq(schema.machines.id, paired.machineId)))[0];
    const browserTraffic = { up: 4096, down: 1_250_000, hours: 0.2 };
    const before = Date.now();
    await runner.frame({ type: "pong", at: 1, browserTraffic });
    const stored = await row();
    expect(stored?.browserTraffic).toEqual({ ...browserTraffic, at: expect.any(String) });
    expect(Date.parse(stored?.browserTraffic?.at ?? "")).toBeGreaterThanOrEqual(before - 1000);
    expect(stored?.load).toBeNull();

    const load = { loadAvg: 0.1, loadPeak: 0.5, memoryAvg: 0.3, memoryPeak: 0.4, hours: 0.2 };
    const more = { up: 8192, down: 2_000_000, hours: 0.3 };
    await runner.frame({ type: "pong", at: 2, load, browserTraffic: more });
    expect(await row()).toMatchObject({ load: { ...load, at: expect.any(String) }, browserTraffic: more });
    // A pong without either keeps what the last one said; one out of bounds says nothing.
    await runner.frame({ type: "pong", at: 3, browserTraffic: { ...more, up: -5 } });
    expect((await row())?.browserTraffic).toMatchObject(more);
  });

  test("a disk past 85%, then 95%, tells who connected it once a line each time it crosses, by email for the Cloud's own; the page shows the disk", async () => {
    f = await setup();
    const hub = createMachineHub({
      db: f.db,
      pubsub: f.pubsub,
      readyEmail: { publicUrl: "https://chat.example.com", gateway: f.gateway },
    });
    hubs.push(hub);
    const paired = await pair();
    const runner = fakeRunner(hub);
    await runner.hello(paired.token);
    const base = { loadAvg: 0.1, loadPeak: 0.5, memoryAvg: 0.3, memoryPeak: 0.4, hours: 0.2 };
    const warnings = async () =>
      (await listNotifications({ db: f.db }, f.owner.id, f.org.id, { limit: 50 })).items.filter(
        (n) => n.kind === "computer_disk_full",
      );
    await runner.frame({ type: "pong", at: 1, load: { ...base, diskFreeGb: 40, diskUse: 0.6, sharedGb: 2.5 } });
    expect(await warnings()).toEqual([]);
    expect((await listMachines(f.db, f.owner.id, f.org.id))[0]?.disk).toEqual({
      freeGb: 40,
      use: 0.6,
      sharedGb: 2.5,
      sizeGb: null,
      parts: null,
      agents: null,
    });

    await runner.frame({ type: "pong", at: 2, load: { ...base, diskFreeGb: 9, diskUse: 0.91, sharedGb: 30 } });
    const parts = { projects: 20, apps: 15, agents: 40, caches: 12, system: 6 };
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, paired.machineId);
    const diskAgents = { [f.agent.id]: 12.5 };
    await runner.frame({
      type: "pong",
      at: 3,
      load: { ...base, diskFreeGb: 8, diskUse: 0.92, sharedGb: 31, diskGb: 100, diskParts: parts, diskAgents },
    });
    const [warned] = await warnings();
    expect(await warnings()).toHaveLength(1);
    expect(warned?.source).toMatchObject({ machineId: paired.machineId, label: "Build box" });
    expect(warned?.latest).toMatchObject({ diskUse: 0.91, diskFreeGb: 9 });

    // A runner that restarts reports once without the disk: the page keeps it and nobody hears it again.
    await runner.frame({ type: "pong", at: 4, load: base });
    expect((await listMachines(f.db, f.owner.id, f.org.id))[0]?.disk).toEqual({
      freeGb: 8,
      use: 0.92,
      sharedGb: 31,
      sizeGb: 100,
      parts,
      agents: diskAgents,
    });
    await runner.frame({ type: "pong", at: 5, load: { ...base, diskFreeGb: 8, diskUse: 0.92 } });
    // Hovering at the line: under 85% but not under 80% doesn't arm it again.
    await runner.frame({ type: "pong", at: 6, load: { ...base, diskFreeGb: 14, diskUse: 0.83 } });
    await runner.frame({ type: "pong", at: 7, load: { ...base, diskFreeGb: 9, diskUse: 0.86 } });
    expect(await warnings()).toHaveLength(1);

    // A paired computer is its owner's: no email. The workspace's own Cloud computer emails its admins.
    const emails = async () =>
      (await f.db.select().from(schema.outbox))
        .filter((j) => j.kind === "email.send")
        .map((j) => (j.payload as { template: { level: string; url: string } }).template);
    expect(await emails()).toEqual([]);
    await f.db.update(schema.machines).set({ kind: "managed" }).where(eq(schema.machines.id, paired.machineId));

    // The second line is heard once, however long it stays past it.
    await runner.frame({ type: "pong", at: 8, load: { ...base, diskFreeGb: 4, diskUse: 0.96 } });
    await runner.frame({ type: "pong", at: 9, load: { ...base, diskFreeGb: 3, diskUse: 0.97 } });
    await runner.frame({ type: "pong", at: 10, load: { ...base, diskFreeGb: 12, diskUse: 0.88 } });
    expect(await warnings()).toHaveLength(2);
    expect(await emails()).toEqual([
      expect.objectContaining({
        level: "last",
        usedGb: 96,
        sizeGb: 100,
        url: `https://chat.example.com/org/${f.org.id}/settings/storage`,
      }),
    ]);

    // Back under 80%, then past both lines at once: one notice.
    await runner.frame({ type: "pong", at: 11, load: { ...base, diskFreeGb: 30, diskUse: 0.7 } });
    await runner.frame({ type: "pong", at: 12, load: { ...base, diskFreeGb: 5, diskUse: 0.95 } });
    expect(await warnings()).toHaveLength(3);
  });

  test("a computer without Google Chrome tells who connected it once each time it goes missing; the Cloud's is reported", async () => {
    f = await setup();
    const errors = createFakeErrorReporter();
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, errors });
    hubs.push(hub);
    const paired = await pair();
    const notices = async () =>
      (await listNotifications({ db: f.db }, f.owner.id, f.org.id, { limit: 50 })).items.filter(
        (n) => n.kind === "computer_no_chrome",
      );
    const browserOn = { folders: [], tools: { claude: true, codex: false, commands: true, browser: true } };
    const missing = { available: true, version: "0.39.1", chromeMissing: true };
    const hello = async (extra: Record<string, unknown>) => {
      const runner = fakeRunner(hub);
      await runner.hello(paired.token, extra);
      runner.disconnect();
    };

    // The browser switched off here: nobody needs Chrome yet.
    await hello({ browser: missing, access: { ...browserOn, tools: { ...browserOn.tools, browser: false } } });
    expect(await notices()).toEqual([]);
    await hello({ browser: { available: true, chrome: "Google Chrome 156.0.8078.79" }, access: browserOn });
    expect(await notices()).toEqual([]);

    // A runner that updated itself and found no Chrome: once, however often it connects again.
    await hello({ browser: missing, access: browserOn });
    await hello({ browser: missing, access: browserOn });
    const [notice] = await notices();
    expect(await notices()).toHaveLength(1);
    expect(notice?.source).toMatchObject({ machineId: paired.machineId, label: "Build box" });
    expect((await listMachines(f.db, f.owner.id, f.org.id))[0]?.browser).toMatchObject({
      available: true,
      chrome: null,
    });
    // Installed, then gone again: a new notice.
    await hello({ browser: { available: true, chrome: "Google Chrome 156.0.8078.79" }, access: browserOn });
    await hello({ browser: missing, access: browserOn });
    expect(await notices()).toHaveLength(2);
    expect(errors.reports).toEqual([]);

    // The Cloud's computers are the operators' to fix: an error report, nobody in the workspace told.
    await f.db.update(schema.machines).set({ kind: "managed" }).where(eq(schema.machines.id, paired.machineId));
    await hello({ browser: { available: true, chrome: "Google Chrome 156.0.8078.79" }, access: browserOn });
    await hello({ browser: missing, access: browserOn });
    expect(await notices()).toHaveLength(2);
    expect(errors.reports).toHaveLength(1);
    expect(String(errors.reports[0]?.error)).toContain("Google Chrome failed an agent's browser (missing)");
    expect(errors.reports[0]?.tags).toMatchObject({
      org_id: f.org.id,
      machine_id: paired.machineId,
      os: "linux",
      browser_failure: "missing",
    });
  });

  test("browser.changed: what the computer's browser runs on is kept, and a Chrome that went missing is told", async () => {
    f = await setup();
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub });
    hubs.push(hub);
    const paired = await pair();
    const notices = async () =>
      (await listNotifications({ db: f.db }, f.owner.id, f.org.id, { limit: 50 })).items.filter(
        (n) => n.kind === "computer_no_chrome",
      );
    const browserOn = { folders: [], tools: { claude: true, codex: false, commands: true, browser: true } };
    const runner = fakeRunner(hub);
    await runner.hello(paired.token, {
      browser: { available: true, chrome: "Google Chrome 156.0.8078.79" },
      access: browserOn,
    });
    const view = async () => (await listMachines(f.db, f.owner.id, f.org.id))[0]?.browser;
    expect(await view()).toMatchObject({ chromeMissing: false, chromeForTesting: false });

    await runner.frame({ type: "browser.changed", browser: { available: true, chromeMissing: true } });
    expect(await view()).toMatchObject({ chrome: null, chromeMissing: true });
    expect(await notices()).toHaveLength(1);
    // Said again while still missing: nobody hears it twice.
    await runner.frame({ type: "browser.changed", browser: { available: true, chromeMissing: true } });
    expect(await notices()).toHaveLength(1);

    const cft = { available: true, chrome: "Chrome for Testing 158.0.8127.107", chromeForTesting: true };
    await runner.frame({ type: "browser.changed", browser: cft });
    expect(await view()).toMatchObject({ chrome: cft.chrome, chromeMissing: false, chromeForTesting: true });
    runner.disconnect();
  });

  test("a Claude login self-check that fails is reported once per reason, with the computer's tags", async () => {
    f = await setup();
    const errors = createFakeErrorReporter();
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, errors });
    hubs.push(hub);
    const paired = await pair();
    // No reason and no `cli_login`: a runner that just started, its self-check still running.
    const hello = async (claudeLoginBlocked?: string, passed = false) => {
      const runner = fakeRunner(hub);
      await runner.hello(paired.token, {
        claudeLoginMethods: passed ? ["setup_token", "cli_login"] : ["setup_token"],
        ...(claudeLoginBlocked ? { claudeLoginBlocked } : {}),
      });
      runner.disconnect();
    };
    const tools = "The Claude CLI kept a tool of its own (Bash) (Claude CLI 2.1.330)";

    await hello();
    await hello(tools);
    await hello(tools);
    // A restart: the check hasn't finished on its first hello, then fails again for the same reason.
    await hello();
    await hello(tools);
    expect(errors.reports).toHaveLength(1);
    expect(String(errors.reports[0]?.error)).toContain(tools);
    expect(errors.reports[0]?.tags).toMatchObject({
      org_id: f.org.id,
      machine_id: paired.machineId,
      runner_version: RUNNER.version,
    });
    // A new reason is news; passing, then failing again for the old one, is too.
    await hello("It needs systemd");
    await hello(undefined, true);
    await hello(tools);
    expect(errors.reports.map((r) => String(r.error))).toEqual([
      expect.stringContaining(tools),
      expect.stringContaining("It needs systemd"),
      expect.stringContaining(tools),
    ]);
  });

  test("a tool switched on the machine holds now (exec on the row) and wakes what waited for it", async () => {
    f = await setup({ machines: true });
    const hub = f.machineHub as MachineHub;
    const woke: string[] = [];
    hub.setMissionHooks({ online: async (id) => void woke.push(id) });
    const paired = await pair();
    const runner = fakeRunner(hub, { execAllowed: false });
    await runner.hello(paired.token);
    await Bun.sleep(5);
    woke.length = 0;
    expect((await hub.status(paired.machineId))?.execAllowed).toBe(false);
    await runner.frame({
      type: "access.changed",
      access: { folders: [], tools: { claude: true, codex: false, commands: true } },
    });
    await Bun.sleep(5);
    expect(await hub.status(paired.machineId)).toMatchObject({
      execAllowed: true,
      access: { tools: { claude: true, commands: true } },
    });
    expect(woke).toEqual([paired.machineId]);
  });

  test("room.freed asks the computer's line again (protocol 69)", async () => {
    f = await setup({ machines: true });
    const hub = f.machineHub as MachineHub;
    const freed: string[] = [];
    hub.setMissionHooks({ roomFreed: async (id) => void freed.push(id) });
    const paired = await pair();
    const runner = fakeRunner(hub);
    await runner.hello(paired.token);
    await runner.frame({ type: "room.freed" });
    await Bun.sleep(5);
    expect(freed).toEqual([paired.machineId]);
  });

  test("CLIs found mid-session replace the hello's (the browser and the rest stay) and wake what waited", async () => {
    f = await setup({ machines: true });
    const hub = f.machineHub as MachineHub;
    const woke: string[] = [];
    hub.setMissionHooks({ online: async (id) => void woke.push(id) });
    const paired = await pair();
    const runner = fakeRunner(hub);
    const row = async () =>
      (await f.db.select().from(schema.machines).where(eq(schema.machines.id, paired.machineId)))[0]?.executors;
    // The look timed out before this hello: it carried nothing for Claude Code.
    await runner.hello(paired.token, {
      executors: { codex: { version: "codex-cli 0.80.0" } },
      browser: { available: true, chrome: "Google Chrome 156.0.8078.79" },
    });
    await Bun.sleep(5);
    woke.length = 0;
    await runner.frame({
      type: "executors.changed",
      executors: { claude: { version: "2.1.300", loggedIn: true, email: "never@stored" }, bogus: { version: "x" } },
    });
    await Bun.sleep(5);
    const executors = await row();
    expect(executors).toMatchObject({
      claude: { version: "2.1.300", loggedIn: true },
      browser: { available: true },
    });
    expect(executors?.codex).toBeUndefined();
    expect(JSON.stringify(executors)).not.toContain("never@stored");
    expect(JSON.stringify(executors)).not.toContain("bogus");
    expect(woke).toEqual([paired.machineId]);
    // Not an object: dropped, the row stays.
    await runner.frame({ type: "executors.changed", executors: "nope" });
    await Bun.sleep(5);
    expect((await row())?.claude).toMatchObject({ version: "2.1.300" });
    // A hello from a runner that hasn't looked yet leaves the CLIs out: the stored ones stand.
    const detectedAt = (await row())?.detectedAt;
    await fakeRunner(hub).hello(paired.token, { browser: { available: false } });
    await Bun.sleep(5);
    expect(await row()).toMatchObject({ claude: { version: "2.1.300" }, browser: { available: false }, detectedAt });
  });

  test("toolchains found mid-session replace the hello's (the rest stays) and tell the org", async () => {
    f = await setup({ machines: true });
    const hub = f.machineHub as MachineHub;
    const paired = await pair();
    const runner = fakeRunner(hub);
    const row = async () =>
      (await f.db.select().from(schema.machines).where(eq(schema.machines.id, paired.machineId)))[0]?.executors;
    await runner.hello(paired.token, {
      browser: { available: true, chrome: "Google Chrome 156.0.8078.79" },
      toolchains: { xcode: "27.0", appleAccount: "no_team" },
    });
    await Bun.sleep(5);
    const events: Record<string, unknown>[] = [];
    f.pubsub.subscribe(orgTopic(f.org.id), (e) => events.push((e as { event?: Record<string, unknown> }).event ?? {}));
    const toolchains = {
      xcode: "27.0",
      xcodeSdk: "27.0",
      appleTeam: "Sam Rivera (Personal Team)",
      appleAccount: "team",
    };
    await runner.frame({ type: "toolchains.changed", toolchains });
    await Bun.sleep(5);
    expect(await row()).toMatchObject({ browser: { available: true }, toolchains });
    expect(events).toContainEqual({ type: "machine.updated", machineId: paired.machineId, toolchains: true });
  });

  test("a brain turn that goes quiet fails; its own events and bridge calls keep a long one alive", async () => {
    f = await setup({ machines: true });
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-i", brainIdleMs: 200 });
    hubs.push(hub);
    const paired = await pair();
    const runner = fakeRunner(hub);
    await runner.hello(paired.token);

    const quiet = hub.call(paired.machineId, brainTurn());
    const error = await within(quiet, 1000);
    expect(error).toBeInstanceOf(MachineRequestError);
    expect((error as MachineRequestError).code).toBe("timeout");
    expect(runner.sent.some((s) => s.type === "cancel")).toBe(true);

    const runId = crypto.randomUUID();
    const alive = hub.call(paired.machineId, brainTurn(runId));
    await Bun.sleep(5);
    const req = [...runner.sent].reverse().find((s) => s.type === "request" && s.op === "brain.turn") as Request;
    // Frames 60ms apart for 480ms: each well inside the 200ms idle window (a busy CI runner adds tens of ms), the
    // whole turn more than twice past it.
    for (let i = 0; i < 4; i++) {
      await Bun.sleep(60);
      await runner.frame({ type: "brain.event", runId, event: { type: "text_delta", text: "." } });
      await Bun.sleep(60);
      // A permission prompt waiting for a person polls the bridge with the turn's token.
      await runner.frame({
        type: "mcp.call",
        callId: `c${i}`,
        taskId: "t",
        tool: "x",
        args: {},
        token: req.op === "brain.turn" ? req.mcp.token : "",
      });
    }
    await runner.frame({
      type: "result",
      id: req.id,
      ok: true,
      data: { runId, final: { type: "done", text: "ok" } },
    });
    expect(await alive).toMatchObject({ final: { type: "done" } });
  });

  test("a turn waiting on a command of ours is alive until it answers; quiet after that, it fails", async () => {
    f = await setup({ machines: true });
    const answers = new Map<string, () => void>();
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-i", brainIdleMs: 200 });
    hubs.push(hub);
    hub.setMissionHooks({
      mcp: (_machineId, frame) =>
        new Promise((resolve) => {
          answers.set(frame.callId, () => resolve({ ok: true, text: "built" }));
        }),
    });
    const paired = await pair();
    const runner = fakeRunner(hub);
    await runner.hello(paired.token);
    const runId = crypto.randomUUID();
    let ended: unknown;
    const turn = hub.call(paired.machineId, brainTurn(runId)).catch((error) => {
      ended = error;
    });
    await Bun.sleep(5);
    const req = [...runner.sent].reverse().find((s) => s.type === "request" && s.op === "brain.turn") as Request;
    await runner.frame({
      type: "mcp.call",
      callId: "long",
      taskId: runId,
      tool: "run_code",
      args: { timeout_seconds: 700 },
      token: req.op === "brain.turn" ? req.mcp.token : "",
    });
    // Not a word from the computer for three times the idle window.
    await Bun.sleep(600);
    expect(ended).toBeUndefined();
    expect(runner.sent.some((s) => s.type === "cancel")).toBe(false);
    answers.get("long")?.();
    await turn;
    expect(runner.sent).toContainEqual(expect.objectContaining({ type: "mcp.result", callId: "long", ok: true }));
    expect((ended as MachineRequestError).code).toBe("timeout");
  });

  test("a turn taken over goes on with the token it began with: its long tool keeps the new ask alive", async () => {
    f = await setup({ machines: true });
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-i", brainIdleMs: 200 });
    hubs.push(hub);
    const paired = await pair();
    const runner = fakeRunner(hub);
    await runner.hello(paired.token);
    const runId = crypto.randomUUID();
    const taken = hub.call(paired.machineId, { ...brainTurn(runId), reattach: true });
    await Bun.sleep(5);
    const req = [...runner.sent].reverse().find((s) => s.type === "request" && s.op === "brain.turn") as Request;
    // Only the bridge's own polls, for twice the idle window.
    for (let i = 0; i < 7; i++) {
      await Bun.sleep(60);
      await runner.frame({
        type: "mcp.call",
        callId: `c${i}`,
        taskId: runId,
        tool: "x",
        args: {},
        token: `agr_${"o".repeat(43)}`,
      });
    }
    expect(runner.sent.some((s) => s.type === "cancel")).toBe(false);
    await runner.frame({
      type: "result",
      id: req.id,
      ok: true,
      data: { runId, final: { type: "done", text: "ok" } },
    });
    expect(await taken).toMatchObject({ final: { type: "done" } });
  });
});

// Connecting a computer (the device-code flow) is covered in desktop.test.ts.
describe("pairing", () => {
  test("authenticateMachine: valid token only; deleting the machine revokes it", async () => {
    f = await setup();
    const paired = await pair();
    expect((await authenticateMachine(f.db, paired.token))?.id).toBe(paired.machineId);
    expect(await authenticateMachine(f.db, `${paired.token}x`)).toBeNull();
    expect(await authenticateMachine(f.db, "not-a-token")).toBeNull();
    await deleteMachine(deps(), f.owner.id, f.org.id, paired.machineId);
    expect(await authenticateMachine(f.db, paired.token)).toBeNull();
  });
});

describe("machines and targets", () => {
  test("a computer lists its agents in the order they came, as the agents' own list does", async () => {
    f = await setup();
    const qa = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "QA", handle: "qa" },
      { model: "claude-sonnet-5-5" },
    );
    const box = await pair();
    // The newer agent moves there first: the order its rows were written in isn't the one people see.
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, qa.id, box.machineId);
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, box.machineId);
    const [machine] = await listMachines(f.db, f.owner.id, f.org.id);
    expect(machine?.agents.map((a) => a.handle)).toEqual(["dev", "qa"]);
  });

  test("a private agent on a computer is named only to who lists it and to who paired that computer", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const carl = await addMember(f.db, f.org.id, "member", "carl");
    const box = await pair(bia.id, "Bia's laptop");
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, box.machineId);
    await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, f.agent.id));
    const named = async (userId: string) =>
      (await listMachines(f.db, userId, f.org.id))[0]?.agents.map((a) => a.handle);
    expect(await named(carl.id)).toEqual([]);
    expect(await named(bia.id)).toEqual(["dev"]);
    expect(await named(f.owner.id)).toEqual(["dev"]);
  });

  test("what each agent keeps on the disk names only the agents shown to the reader, and the right hand's seats as the right hand", async () => {
    f = await setup();
    await ensureRightHand(f.db, f.org.id);
    const [lodi] = await f.db
      .select({ id: schema.agents.id })
      .from(schema.agents)
      .where(and(eq(schema.agents.orgId, f.org.id), eq(schema.agents.builtin, RIGHT_HAND)));
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const ops = await createRole(f.db, f.owner.id, f.org.id, { name: "Ops", permissions: ["configure"] });
    await setMemberRoles(f.db, f.owner.id, f.org.id, bia.id, [ops.id]);
    const box = await pair();
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, box.machineId);
    await f.db.update(schema.agents).set({ audienceMode: "owner" }).where(eq(schema.agents.id, f.agent.id));
    const own = await seatOf(f.db, f.org.id, f.owner.id);
    const shared = await seatOf(f.db, f.org.id, SHARED_SEAT);
    const load = {
      loadAvg: 0.1,
      loadPeak: 0.5,
      memoryAvg: 0.3,
      memoryPeak: 0.4,
      hours: 0.2,
      diskFreeGb: 10,
      at: new Date().toISOString(),
    };
    const diskAgents = { [f.agent.id]: 12.5, [own?.id as string]: 3.2, [shared?.id as string]: 1.1 };
    await f.db
      .update(schema.machines)
      .set({ load: { ...load, diskAgents } })
      .where(eq(schema.machines.id, box.machineId));
    const disk = async (userId: string) => (await listMachines(f.db, userId, f.org.id))[0]?.disk?.agents;
    // A role holding only `configure` sees the disk, but not the private agent it isn't listed.
    expect(await disk(bia.id)).toEqual({ [lodi?.id as string]: 4.3 });
    expect(await disk(f.owner.id)).toEqual({ [f.agent.id]: 12.5, [lodi?.id as string]: 4.3 });
  });

  test("list, rename and delete: every member sees them, only the pairer or an admin changes them", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const carl = await addMember(f.db, f.org.id, "member", "carl");
    const mine = await pair(bia.id, "Bia's laptop");
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, mine.machineId);
    const seenByCarl = await listMachines(f.db, carl.id, f.org.id);
    expect(seenByCarl).toHaveLength(1);
    expect(seenByCarl[0]).toMatchObject({
      name: "Bia's laptop",
      online: false,
      os: "linux",
      execAllowed: true,
      pairedBy: { id: bia.id, name: "bia" },
      agents: [{ id: f.agent.id, handle: "dev" }],
      workspace: null,
      canManage: false,
      mode: "single",
    });
    expect((await listMachines(f.db, bia.id, f.org.id))[0]).toMatchObject({
      workspace: RUNNER.workspace,
      canManage: true,
    });
    // A runner in system mode (ADR 0057) says so at hello: each agent its own user, not the pairing folder.
    await f.db
      .update(schema.machines)
      .set({ executors: { mode: "system" } })
      .where(eq(schema.machines.id, mine.machineId));
    expect((await listMachines(f.db, carl.id, f.org.id))[0]?.mode).toBe("system");

    await expect(renameMachine(deps(), carl.id, f.org.id, mine.machineId, { name: "x" })).rejects.toThrow(
      ForbiddenError,
    );
    expect(await renameMachine(deps(), bia.id, f.org.id, mine.machineId, { name: "Laptop" })).toMatchObject({
      name: "Laptop",
    });
    await expect(deleteMachine(deps(), carl.id, f.org.id, mine.machineId)).rejects.toThrow(ForbiddenError);
    await deleteMachine(deps(), f.owner.id, f.org.id, mine.machineId);
    expect(await listMachines(f.db, bia.id, f.org.id)).toEqual([]);
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(agent?.machineId).toBeNull();
    await expect(deleteMachine(deps(), f.owner.id, f.org.id, mine.machineId)).rejects.toThrow(NotFoundError);
  });

  test("whoever leaves or is removed takes the computers they connected, a server too; one marked the workspace's stays, nobody's now, and their AI accounts leave it", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const cy = await addMember(f.db, f.org.id, "member", "cy");
    const laptop = (await pair(bia.id, "Bia's laptop")).machineId;
    const server = (await pair(bia.id, "Team server")).machineId;
    await f.db
      .update(schema.machines)
      .set({ executors: { mode: "system" }, belongsToWorkspace: true })
      .where(eq(schema.machines.id, server));
    const cyLaptop = (await pair(cy.id, "Cy's laptop")).machineId;
    const cyServer = (await pair(cy.id, "Cy's server")).machineId;
    await f.db
      .update(schema.machines)
      .set({ executors: { mode: "system" } })
      .where(eq(schema.machines.id, cyServer));
    await f.db.insert(schema.machineAccounts).values({
      id: crypto.randomUUID(),
      orgId: f.org.id,
      machineId: server,
      kind: "claude_code",
      label: "Claude Max",
      status: "active",
      createdBy: bia.id,
    });
    await f.db.update(schema.agents).set({ machineId: laptop }).where(eq(schema.agents.id, f.agent.id));
    const signals: unknown[] = [];
    f.pubsub.subscribe(MACHINE_CONTROL_TOPIC, (e) => signals.push(e));

    await removeMember(f.db, bia.id, f.org.id, bia.id, { pubsub: f.pubsub });
    await removeMember(f.db, f.owner.id, f.org.id, cy.id, { pubsub: f.pubsub });
    const rows = await f.db.select().from(schema.machines).orderBy(schema.machines.createdAt);
    expect(rows.map((m) => [m.name, m.deletedAt !== null, m.pairedByUserId])).toEqual([
      ["Bia's laptop", true, bia.id],
      ["Team server", false, null],
      ["Cy's laptop", true, cy.id],
      ["Cy's server", true, cy.id],
    ]);
    expect(signals).toEqual(
      expect.arrayContaining([
        { type: "machine.accounts", machineId: server },
        { type: "machine.revoke", machineId: laptop },
        { type: "machine.revoke", machineId: cyLaptop },
      ]),
    );
    expect(signals).not.toContainEqual({ type: "machine.revoke", machineId: server });
    const [agent] = await f.db.select().from(schema.agents).where(eq(schema.agents.id, f.agent.id));
    expect(agent?.machineId).toBeNull();
    const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "machine.deleted"));
    expect(audit.map((a) => [a.targetId, a.actorId])).toEqual([
      [laptop, bia.id],
      [cyLaptop, f.owner.id],
      [cyServer, f.owner.id],
    ]);
    const accounts = await f.db.select().from(schema.machineAccounts);
    expect(accounts).toMatchObject([{ machineId: server, status: "removing" }]);
  });

  test("target: admins, or the agent's owner with a machine they paired; announced as agent.computer", async () => {
    f = await setup();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const carl = await addMember(f.db, f.org.id, "member", "carl");
    await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
    const biaBox = await pair(bia.id, "Bia's box");
    const anaBox = await pair(f.owner.id, "Ana's box");
    const events: Record<string, unknown>[] = [];
    f.pubsub.subscribe(orgTopic(f.org.id), (e) => events.push((e as { event?: Record<string, unknown> }).event ?? {}));

    await expect(setAgentComputerTarget(deps(), carl.id, f.org.id, f.agent.id, biaBox.machineId)).rejects.toThrow(
      ForbiddenError,
    );
    await expect(setAgentComputerTarget(deps(), bia.id, f.org.id, f.agent.id, anaBox.machineId)).rejects.toThrow(
      ForbiddenError,
    );
    expect(await setAgentComputerTarget(deps(), bia.id, f.org.id, f.agent.id, biaBox.machineId)).toEqual({
      kind: "machine",
      machineId: biaBox.machineId,
      name: "Bia's box",
      online: false,
    });
    expect(events.at(-1)).toMatchObject({ type: "agent.computer", agentId: f.agent.id, target: { kind: "machine" } });
    expect(await setAgentComputerTarget(deps(), bia.id, f.org.id, f.agent.id, null)).toEqual({ kind: "none" });
    expect(await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, anaBox.machineId)).toMatchObject({
      kind: "machine",
    });
    await expect(setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, crypto.randomUUID())).rejects.toThrow(
      NotFoundError,
    );
    const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "agent.computer_target"));
    expect(audit).toHaveLength(3);

    // The computer API says which.
    expect(await getAgentComputer(f.db, f.owner.id, f.org.id, f.agent.id)).toMatchObject({
      target: { kind: "machine", name: "Ana's box" },
    });
  });
});

describe("hub", () => {
  test("no hello in time: the socket closes without a refusal, so the runner dials again", async () => {
    f = await setup({ machines: true });
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-h", helloTimeoutMs: 20 });
    hubs.push(hub);
    const slow = fakeRunner(hub);
    await Bun.sleep(60);
    expect(slow.sent).toEqual([]);
    expect(slow.closed()).toMatchObject({ code: 4408 });
    // A hello the server is still checking (a busy database) is not a runner that said nothing.
    const checking = fakeRunner(hub);
    checking.conn.authing = true;
    await Bun.sleep(60);
    expect(checking.closed()).toBeNull();
  });

  /**
   * A hub that works on one hello at a time, each held at its end until `let go`: the ones that come meanwhile stand in
   * line. `say`: a computer's hello, once the hub knows whose it is.
   */
  async function hubWithLine(helloWaitMs?: number) {
    f = await setup({ machines: true });
    const gate = Promise.withResolvers<void>();
    const pubsub: PubSub = Object.create(f.pubsub, {
      publish: {
        value: async (topic: string, event: { type: string }) => {
          if (event.type === "machine.connected") await gate.promise;
          return f.pubsub.publish(topic, event);
        },
      },
    });
    const hub = createMachineHub({ db: f.db, pubsub, replicaId: "replica-h", maxHellos: 1, helloWaitMs });
    hubs.push(hub);
    const paired: Awaited<ReturnType<typeof pair>>[] = [];
    for (const name of ["A", "B", "C", "D"]) paired.push(await pair(f.owner.id, name));
    const say = async (i: number) => {
      const runner = fakeRunner(hub);
      const done = runner.hello(paired[i]?.token ?? "");
      // One connection answers in order: past these, the token was read and the hello stands in line.
      for (let n = 0; n < 2; n++) await f.db.execute(sql`select 1`);
      return { ...runner, done };
    };
    return { hub, paired, say, letGo: gate.resolve };
  }

  test("past `maxHellos` at once hellos wait in line, the first to come first; one computer stands there once", async () => {
    const { hub, paired, say, letGo } = await hubWithLine();
    const order: number[] = [];
    const runners = [];
    for (const i of [0, 1, 2, 3]) {
      const runner = await say(i);
      void runner.done.then(() => order.push(i));
      runners.push(runner);
    }
    const twin = await say(3);
    await twin.done;
    expect(twin.closed()).toEqual({ code: 1013, reason: expect.stringMatching(/^busy; retry-after=([2-9]|10)$/) });
    expect(runners.map((r) => r.closed())).toEqual([null, null, null, null]);
    letGo();
    await Promise.all(runners.map((r) => r.done));
    expect(order).toEqual([0, 1, 2, 3]);
    for (const [i, r] of runners.entries())
      expect(r.sent[0]).toMatchObject({ type: "welcome", machineId: paired[i]?.machineId });
    expect(hub.takeBusyHellos()).toBe(1);
    expect(hub.takeBusyHellos()).toBe(0);
  });

  test("of the hellos in line, one that hung up takes no slot, and one whose computer was removed meanwhile is refused", async () => {
    const { hub, paired, say, letGo } = await hubWithLine();
    const [first, gone, removed, last] = [await say(0), await say(1), await say(2), await say(3)];
    await gone.disconnect();
    // One that hangs up while its token is read takes none.
    const early = fakeRunner(hub);
    const said = early.hello(paired[1]?.token ?? "");
    await early.disconnect();
    // The same computer, back before its turn came, takes a place of its own.
    const back = await say(1);
    await said;
    expect(early.sent).toEqual([]);
    const removedId = paired[2]?.machineId ?? "";
    await f.db.update(schema.machines).set({ deletedAt: new Date() }).where(eq(schema.machines.id, removedId));
    letGo();
    await Promise.all([first, gone, removed, last, back].map((r) => r.done));
    expect(gone.sent).toEqual([]);
    expect(back.sent[0]).toMatchObject({ type: "welcome", machineId: paired[1]?.machineId });
    expect(removed.closed()).toMatchObject({ code: 4401 });
    expect(last.sent[0]).toMatchObject({ type: "welcome", machineId: paired[3]?.machineId });
    expect(hub.takeBusyHellos()).toBe(0);
  });

  test("a process that hands its links over sends the hellos in line on at once", async () => {
    const { hub, say, letGo } = await hubWithLine();
    const [first, waits] = [await say(0), await say(1)];
    const left = hub.handOverLinks(0);
    await waits.done;
    expect(waits.closed()).toMatchObject({ code: 1012 });
    expect(hub.takeBusyHellos()).toBe(0);
    letGo();
    await Promise.all([first.done, left]);
  });

  test("a hello that waited too long is turned away with a spread retry-after; it is taken once one finishes", async () => {
    const { hub, paired, say, letGo } = await hubWithLine(20);
    const [first, second] = [await say(0), await say(1)];
    await second.done;
    expect(second.sent).toEqual([]);
    expect(second.closed()).toEqual({ code: 1013, reason: expect.stringMatching(/^busy; retry-after=([2-9]|10)$/) });
    letGo();
    await first.done;
    expect(first.sent[0]).toMatchObject({ type: "welcome", machineId: paired[0]?.machineId });
    const again = await say(1);
    await again.done;
    expect(again.sent[0]).toMatchObject({ type: "welcome", machineId: paired[1]?.machineId });
    expect(hub.takeBusyHellos()).toBe(1);
  });

  test("one computer holds at most one hello slot, and a bad token holds none", async () => {
    f = await setup({ machines: true });
    const hub = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-h", maxHellos: 2 });
    hubs.push(hub);
    const [a, b] = [await pair(f.owner.id, "A"), await pair(f.owner.id, "B")];
    const bad = fakeRunner(hub);
    const twin = fakeRunner(hub);
    const first = fakeRunner(hub);
    const other = fakeRunner(hub);
    const checking = first.hello(a.token);
    await Promise.all([bad.hello("not-a-token"), twin.hello(a.token), other.hello(b.token)]);
    expect(bad.closed()).toMatchObject({ code: 4401 });
    expect(twin.closed()).toEqual({ code: 1013, reason: expect.stringMatching(/^busy; retry-after=/) });
    expect(other.sent[0]).toMatchObject({ type: "welcome", machineId: b.machineId });
    await checking;
    expect(first.sent[0]).toMatchObject({ type: "welcome", machineId: a.machineId });
  });

  test("the hello retry-after spans 2 to 10 seconds", () => {
    expect(helloRetryAfterSeconds(() => 0)).toBe(2);
    expect(helloRetryAfterSeconds(() => 0.999)).toBe(10);
  });

  test("hello → welcome and online; bad token and outdated runners are refused", async () => {
    f = await setup({ machines: true });
    const hub = f.machineHub as MachineHub;
    const paired = await pair();
    const statuses: unknown[] = [];
    f.pubsub.subscribe(orgTopic(f.org.id), (e) => statuses.push((e as { event?: { type: string } }).event));

    const bad = fakeRunner(hub);
    await bad.hello("agm_wrong");
    expect(bad.sent).toEqual([{ type: "refused", reason: "invalid_token", message: expect.any(String) }]);
    expect(bad.closed()).toMatchObject({ code: 4401 });
    const old = fakeRunner(hub);
    await old.hello(paired.token, { protocol: 0 });
    expect(old.sent[0]).toMatchObject({ type: "refused", reason: "outdated" });

    const runner = fakeRunner(hub);
    await runner.hello(paired.token, { hostname: "new-host", exec: false });
    expect(runner.sent[0]).toEqual({
      type: "welcome",
      machineId: paired.machineId,
      name: "Build box",
      heartbeatMs: 25_000,
      mcpOnce: true,
      observeEgress: false,
    });
    const [row] = await f.db.select().from(schema.machines);
    expect(row).toMatchObject({
      online: true,
      connectedReplica: "replica-a",
      hostname: "new-host",
      execAllowed: false,
    });
    expect(statuses).toContainEqual({ type: "machine.status", machineId: paired.machineId, online: true });
    expect(await hub.status(paired.machineId)).toMatchObject({ online: true, execAllowed: false });

    await runner.disconnect();
    const [after] = await f.db.select().from(schema.machines);
    expect(after).toMatchObject({ online: false, connectedReplica: null });
    expect(statuses).toContainEqual({ type: "machine.status", machineId: paired.machineId, online: false });
    await expect(hub.call(paired.machineId, { op: "list", path: "", depth: 1 })).rejects.toThrow(MachineOfflineError);

    // A host computer whose display name is still its uncustomized hostname updates `name` on `hello`.
    await f.db
      .update(schema.machines)
      .set({ kind: "host", name: "vps-old", hostname: "vps-old" })
      .where(eq(schema.machines.id, paired.machineId));
    const hostRunner = fakeRunner(hub);
    await hostRunner.hello(paired.token, { hostname: "vps-new", exec: true });
    expect(hostRunner.sent[0]).toMatchObject({ type: "welcome", name: "vps-new" });
    const [migrated] = await f.db.select().from(schema.machines);
    expect(migrated).toMatchObject({ kind: "host", name: "vps-new", hostname: "vps-new" });
    await hostRunner.disconnect();
  });

  test("requests, live output, cancel, errors; a second runner replaces the first; delete closes it", async () => {
    f = await setup({ machines: true });
    const hub = f.machineHub as MachineHub;
    const paired = await pair();
    const runner = fakeRunner(hub, {
      exec(req, out) {
        if (req.command === "sleep") return "hang";
        out("stdout", "half ");
        out("stdout", "done");
        return { exitCode: 0, stdout: "half done", stderr: "" };
      },
    });
    await runner.hello(paired.token);
    const chunks: string[] = [];
    const r = await hub.call(
      paired.machineId,
      { op: "exec", command: "echo", timeoutSeconds: 5, stream: true },
      { onOutput: (_s, c) => chunks.push(c) },
    );
    expect(r).toMatchObject({ exitCode: 0, stdout: "half done" });
    expect(chunks.join("")).toBe("half done");

    const controller = new AbortController();
    const pending = hub.call(
      paired.machineId,
      { op: "exec", command: "sleep", timeoutSeconds: 60, stream: false },
      { signal: controller.signal },
    );
    setTimeout(() => controller.abort(), 10);
    expect(await pending).toMatchObject({ exitCode: 130, canceled: { killed: true } });
    expect(runner.sent.some((s) => s.type === "cancel")).toBe(true);

    await expect(
      hub.call(paired.machineId, { op: "push", path: "nope", url: "u", uploadId: "x", maxBytes: 1 }),
    ).rejects.toMatchObject({ code: "not_found" });
    await expect(
      hub.call(paired.machineId, { op: "exec", command: "sleep", timeoutSeconds: 1, stream: false }, { timeoutMs: 30 }),
    ).rejects.toThrow(MachineRequestError);

    const second = fakeRunner(hub);
    await second.hello(paired.token);
    expect(runner.sent.at(-1)).toMatchObject({ type: "refused", reason: "replaced" });
    expect(runner.closed()).toMatchObject({ code: 4409 });
    // The old socket closing doesn't mark it offline: the new one holds it.
    expect((await hub.status(paired.machineId))?.online).toBe(true);

    await deleteMachine(deps(), f.owner.id, f.org.id, paired.machineId);
    await Bun.sleep(5);
    expect(second.sent.at(-1)).toMatchObject({ type: "refused", reason: "revoked" });
    expect(second.closed()).toMatchObject({ code: 4403 });
  });

  test("another replica reaches the machine through machine_rpc and pub/sub", async () => {
    f = await setup({ machines: true });
    const hubA = f.machineHub as MachineHub;
    const hubB = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-b", rpcPollMs: 20 });
    hubs.push(hubB);
    const paired = await pair();
    const runner = fakeRunner(hubA);
    await runner.hello(paired.token);
    runner.files.set("notes.txt", new TextEncoder().encode("hi"));

    expect(await hubB.status(paired.machineId)).toMatchObject({ online: true });
    const read = await hubB.call(paired.machineId, { op: "read", path: "notes.txt", maxBytes: 100 });
    expect(Buffer.from(read.base64 ?? "", "base64").toString()).toBe("hi");
    const exec = await hubB.call(paired.machineId, { op: "exec", command: "uname", timeoutSeconds: 5, stream: true });
    expect(exec).toMatchObject({ exitCode: 0, stdout: "ran: uname" });
    await expect(hubB.call(paired.machineId, { op: "read", path: "../x", maxBytes: 1 })).resolves.toMatchObject({
      base64: null,
    });
    const rows = await f.db.select().from(schema.machineRpc);
    expect(rows.every((r) => r.status === "done" && r.orgId === f.org.id)).toBe(true);
    expect(rows).toHaveLength(3);

    await runner.disconnect();
    await expect(hubB.call(paired.machineId, { op: "list", path: "", depth: 1 })).rejects.toThrow(MachineOfflineError);
  });

  test("another replica gets the answer of a turn that worked for hours", async () => {
    f = await setup({ machines: true });
    const hubA = f.machineHub as MachineHub;
    const hubB = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-b", rpcPollMs: 20 });
    hubs.push(hubB);
    const paired = await pair();
    const runner = fakeRunner(hubA);
    await runner.hello(paired.token);

    const runId = crypto.randomUUID();
    const turn = hubB.call(paired.machineId, brainTurn(runId));
    turn.catch(() => {});
    const asked = () => runner.sent.find((s) => s.type === "request" && s.op === "brain.turn") as Request | undefined;
    while (!asked()) await Bun.sleep(5);
    const later = new Date(Date.now() + 5 * 3600_000);
    // Its computer was online all along.
    await f.db.update(schema.machines).set({ lastSeenAt: later });
    setSystemTime(later);
    // Another request has the old rows pruned.
    await hubB.call(paired.machineId, { op: "read", path: "notes.txt", maxBytes: 1 });
    expect(await within(turn, 100)).toBe("pending");
    await runner.frame({
      type: "result",
      id: asked()?.id ?? "",
      ok: true,
      data: { runId, final: { type: "done", text: "ok" } },
    });
    expect(await within(turn, 2000)).toBe("resolved");
    expect(await turn).toMatchObject({ final: { type: "done" } });
  });

  test("a turn another replica never heard of ends long before the longest turn", async () => {
    f = await setup({ machines: true });
    const hubA = f.machineHub as MachineHub;
    // The signal that tells the holder of a new request is lost.
    const lossy: PubSub = {
      publish: (topic, event) => (event.type === "machine.rpc" ? Promise.resolve() : f.pubsub.publish(topic, event)),
      subscribe: (topic, handler) => f.pubsub.subscribe(topic, handler),
    };
    const hubB = createMachineHub({ db: f.db, pubsub: lossy, replicaId: "replica-b", rpcPollMs: 20 });
    hubs.push(hubB);
    const paired = await pair();
    await fakeRunner(hubA).hello(paired.token);

    const turn = hubB.call(paired.machineId, brainTurn());
    expect(await within(turn, 100)).toBe("pending");
    const later = new Date(Date.now() + 3600_000);
    await f.db.update(schema.machines).set({ lastSeenAt: later });
    setSystemTime(later);
    expect(await within(turn, 2000)).toMatchObject({ code: "timeout" });
  });

  test("a caller whose read of its machine_rpc row fails (the database restarting) reads again, never fails the call", async () => {
    f = await setup({ machines: true });
    const hubA = f.machineHub as MachineHub;
    // Its first reads of the row fail as a restarting database's do; everything else reads as usual.
    let failing = 2;
    const db = new Proxy(f.db, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target);
        if (prop !== "select") return typeof value === "function" ? value.bind(target) : value;
        return (...args: unknown[]) => {
          const query = value.apply(target, args);
          return new Proxy(query, {
            get(q, p) {
              const from = Reflect.get(q, p, q);
              if (p !== "from") return typeof from === "function" ? from.bind(q) : from;
              return (table: unknown) =>
                table === schema.machineRpc && failing-- > 0
                  ? { where: () => Promise.reject(new Error("read ECONNRESET")) }
                  : from.call(q, table);
            },
          });
        };
      },
    });
    const hubB = createMachineHub({ db, pubsub: f.pubsub, replicaId: "replica-b", rpcPollMs: 20 });
    hubs.push(hubB);
    const paired = await pair();
    const runner = fakeRunner(hubA);
    await runner.hello(paired.token);
    runner.files.set("notes.txt", new TextEncoder().encode("hi"));

    const read = await hubB.call(paired.machineId, { op: "read", path: "notes.txt", maxBytes: 100 });
    expect(Buffer.from(read.base64 ?? "", "base64").toString()).toBe("hi");
    expect(failing).toBeLessThan(0);
  });

  test("a picture of a screen sent through machine_rpc is read once and not kept there", async () => {
    f = await setup({ machines: true });
    const hubA = f.machineHub as MachineHub;
    const hubB = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-b", rpcPollMs: 20 });
    hubs.push(hubB);
    const paired = await pair();
    const runner = fakeRunner(hubA);
    await runner.hello(paired.token);

    const { picture } = await hubB.call(paired.machineId, {
      op: "browser.picture",
      agent: { id: f.agent.id, handle: f.agent.handle },
    });
    expect(picture?.width).toBe(1);
    const [row] = await f.db.select().from(schema.machineRpc);
    expect(row).toMatchObject({ status: "done", reply: null });
  });

  test("words and pictures of a call sent through machine_rpc are not kept there once answered", async () => {
    f = await setup({ machines: true });
    const hubA = f.machineHub as MachineHub;
    const hubB = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-b", rpcPollMs: 20 });
    hubs.push(hubB);
    const paired = await pair();
    const runner = fakeRunner(hubA);
    await runner.hello(paired.token);
    const voice = {
      callId: "c",
      system: "You are Pico.",
      messages: [{ role: "user" as const, content: "Ana: the zebra is loose" }],
      notes: "",
      pictures: [{ name: "Ana's screen now", mediaType: "image/png" as const, data: "emVicmE=" }],
    };
    const answer = hubB.call(paired.machineId, { ...brainTurn(), voice });
    const asked = () => runner.sent.find((s) => s.type === "request" && s.op === "brain.turn") as Request | undefined;
    await until(() => !!asked(), "the turn");
    expect(asked()).toMatchObject({ voice });
    const data = { final: { type: "done", text: "The zebra?" } };
    await runner.frame({ type: "result", id: asked()?.id, ok: true, data });
    expect(await answer).toMatchObject({ final: { text: "The zebra?" } });
    expect(JSON.stringify(await f.db.select().from(schema.machineRpc))).not.toMatch(/zebra|emVicmE/);
  });

  test("words of a call answered after its caller gave up are not kept in machine_rpc either", async () => {
    f = await setup({ machines: true });
    const hubA = f.machineHub as MachineHub;
    const hubB = createMachineHub({
      db: f.db,
      pubsub: f.pubsub,
      replicaId: "replica-b",
      rpcPollMs: 10,
      rpcLivenessMs: 20,
    });
    hubs.push(hubB);
    const paired = await pair();
    const runner = fakeRunner(hubA);
    await runner.hello(paired.token);
    const messages = [{ role: "user" as const, content: "Ana: the zebra is loose" }];
    const voice = { callId: "c", system: "You are Pico.", messages, notes: "" };
    const turn = within(hubB.call(paired.machineId, { ...brainTurn(), voice }), 2000);
    const asked = () => runner.sent.find((s) => s.type === "request" && s.op === "brain.turn") as Request | undefined;
    await until(() => !!asked(), "the turn");
    const [rpc] = await f.db.select().from(schema.machineRpc);
    // Said once the other replica's write is over.
    let written = false;
    const off = f.pubsub.subscribe(`machine-rpc-reply:${rpc?.id}`, () => {
      written = true;
    });
    // For the caller the computer left that replica, which still runs the turn and answers it.
    await f.db
      .update(schema.machines)
      .set({ connectedReplica: "replica-c" })
      .where(eq(schema.machines.id, paired.machineId));
    expect(await turn).toBeInstanceOf(MachineDroppedError);
    const data = { final: { type: "done", text: "The zebra?" } };
    await runner.frame({ type: "result", id: asked()?.id, ok: true, data });
    await until(() => written, "the late reply");
    off();
    const [row] = await f.db.select().from(schema.machineRpc);
    expect(row).toMatchObject({ status: "failed", reply: null, request: { op: "brain.turn" } });
  });

  test("a call's request its replica never answers in time ends in machine_rpc, so a late reply finds no row to fill", async () => {
    f = await setup({ machines: true });
    const hubA = f.machineHub as MachineHub;
    const hubB = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-b", rpcPollMs: 10 });
    hubs.push(hubB);
    const paired = await pair();
    const runner = fakeRunner(hubA);
    await runner.hello(paired.token);
    const voice = { callId: "c", system: "You are Pico.", messages: [], notes: "" };
    // The caller waits 10 s past its limit: under zero, it gives up in half a second.
    const turn = hubB.call(paired.machineId, { ...brainTurn(), voice }, { timeoutMs: -9_500 });
    expect(await within(turn, 3000)).toMatchObject({ code: "timeout" });
    expect(runner.sent.some((s) => s.type === "request" && s.op === "brain.turn")).toBe(true);
    expect(await f.db.select().from(schema.machineRpc)).toMatchObject([{ status: "failed", reply: null }]);
  });

  test("a request given up on while it crosses to the computer's replica never runs on", async () => {
    f = await setup({ machines: true });
    const hubA = f.machineHub as MachineHub;
    const hubB = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-b", rpcPollMs: 20 });
    hubs.push(hubB);
    const paired = await pair();
    const runner = fakeRunner(hubA);
    await runner.hello(paired.token);
    const left = () => {
      const canceled = runner.sent.flatMap((s) => (s.type === "cancel" ? [s.id] : []));
      return runner.sent.filter((s) => s.type === "request" && s.op === "brain.turn" && !canceled.includes(s.id));
    };
    for (const ms of [0, 1, 2, 3, 5, 8]) {
      const stop = new AbortController();
      const turn = hubB.call(paired.machineId, brainTurn(), { signal: stop.signal });
      if (ms) await Bun.sleep(ms);
      stop.abort();
      expect(await within(turn, 1000)).not.toBe("pending");
      expect(left()).toEqual([]);
    }
  });

  test("a reply whose signal was lost waits for the caller's next read, which a pub/sub that missed events brings now", async () => {
    f = await setup({ machines: true });
    const hubA = f.machineHub as MachineHub;
    // B never hears replies: only its own read of the row can see one.
    const deaf: PubSub = {
      publish: (topic, event) => f.pubsub.publish(topic, event),
      subscribe: (topic, handler) =>
        topic.startsWith("machine-rpc-reply:") ? () => {} : f.pubsub.subscribe(topic, handler),
    };
    const hubB = createMachineHub({ db: f.db, pubsub: deaf, replicaId: "replica-b" });
    hubs.push(hubB);
    const paired = await pair();
    const runner = fakeRunner(hubA);
    await runner.hello(paired.token);
    runner.files.set("notes.txt", new TextEncoder().encode("hi"));

    const read = hubB.call(paired.machineId, { op: "read", path: "notes.txt", maxBytes: 100 });
    await until(async () => (await f.db.select().from(schema.machineRpc))[0]?.status === "done", "the reply");
    // While the pub/sub delivers, B reads its row only every RPC_QUIET_POLL_MS.
    expect(await within(read, 1000)).toBe("pending");
    await f.pubsub.publish(listenResumedTopic, { type: "pubsub.resumed", full: false });
    expect(await within(read, 500)).toBe("resolved");
  });

  test("a computer that left this replica for another reads as online here at once, its kept row dropped", async () => {
    f = await setup({ machines: true });
    const hubA = f.machineHub as MachineHub;
    const hubB = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "replica-b" });
    hubs.push(hubB);
    const paired = await pair();
    enableCaches();
    try {
      const first = fakeRunner(hubA);
      await first.hello(paired.token);
      expect(await hubA.status(paired.machineId)).toMatchObject({ online: true });
      await first.disconnect();
      await fakeRunner(hubB).hello(paired.token);
      expect(await hubA.status(paired.machineId)).toMatchObject({ online: true });
    } finally {
      enableCaches(false);
    }
  });

  test("a row left online by a replica that died is offline once stale", async () => {
    f = await setup({ machines: true });
    const hub = f.machineHub as MachineHub;
    const paired = await pair();
    await f.db
      .update(schema.machines)
      .set({ online: true, connectedReplica: "dead", lastSeenAt: new Date(Date.now() - 10 * 60_000) })
      .where(eq(schema.machines.id, paired.machineId));
    expect((await hub.status(paired.machineId))?.online).toBe(false);
    expect((await listMachines(f.db, f.owner.id, f.org.id))[0]?.online).toBe(false);
    await expect(hub.call(paired.machineId, { op: "list", path: "", depth: 1 })).rejects.toThrow(MachineOfflineError);
  });

  test("the status says who connected the computer, and nobody for the workspace's own (its own sign-in is nobody's)", async () => {
    f = await setup({ machines: true });
    const hub = f.machineHub as MachineHub;
    const paired = await pair();
    expect((await hub.status(paired.machineId))?.pairedByUserId).toBe(f.owner.id);
    await f.db
      .update(schema.machines)
      .set({ kind: "managed", pairedByUserId: null })
      .where(eq(schema.machines.id, paired.machineId));
    expect((await hub.status(paired.machineId))?.pairedByUserId).toBeNull();
  });
});

describe("tools on a connected machine", () => {
  const SANDBOX = [{ connectionId: null, scope: "sandbox:run" }];

  async function runCtx(): Promise<ToolContext> {
    const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev oi",
    });
    await drainOutbox(f.db, f.handlers);
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, msg.id));
    if (!run) throw new Error("no run");
    return {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run.id,
      channelId: f.general.id,
      threadRootId: run.threadRootId,
      triggerMessageId: msg.id,
    };
  }
  const call = async (ctx: ToolContext, name: string, input: Record<string, unknown>) => {
    const outcome = await f.tools?.invoke(ctx, { toolUseId: crypto.randomUUID(), name, input });
    if (outcome?.type !== "result") throw new Error(`expected a result, got ${outcome?.type}`);
    return outcome.output;
  };

  test("run_code, files and upload_file go to the machine; offline is explained", async () => {
    f = await setup({ machines: true, reply: () => ({ chunks: ["ok"] }) });
    const hub = f.machineHub as MachineHub;
    await grantScopes(f.db, f.org.id, f.agent.id, SANDBOX);
    const paired = await pair();
    const commands: string[] = [];
    const runner = fakeRunner(hub, {
      exec(req) {
        commands.push(req.command);
        return { exitCode: 0, stdout: "42\n", stderr: "" };
      },
      async push(req, bytes, name) {
        await receiveMachineUpload(
          { db: f.db, artifacts: f.artifactDeps, pubsub: f.pubsub },
          {
            uploadId: req.uploadId,
            machineId: paired.machineId,
            name,
            contentType: "application/pdf",
            sha256: createHash("sha256").update(bytes).digest("hex"),
            body: bytes,
          },
        );
      },
    });
    await runner.hello(paired.token);
    const ctx = await runCtx();

    // Without a machine: a clear refusal.
    const none = await call(ctx, "run_code", { language: "python", code: "print(42)" });
    expect(none).toMatchObject({ isError: true });
    expect(none.content).toContain("You have no computer");

    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, paired.machineId);
    const listed = await f.tools?.list(ctx);
    const runCode = listed?.find((t) => t.name === "run_code");
    expect(runCode?.description).toContain('connected computer "Build box"');
    // Claude Code keeps one session per conversation, and connected computers allow an hour.
    expect(runCode?.description).toContain(`claude -p --session-id ${ctx.threadRootId}`);
    expect(runCode?.description).toContain(`claude -p --resume ${ctx.threadRootId}`);
    expect(runCode?.description).toContain("at most 3600 s");
    expect(runCode?.inputSchema).toMatchObject({ properties: { timeout_seconds: { maximum: 3600 } } });

    const out = await call(ctx, "run_code", { language: "python", code: "print(42)" });
    expect(out.isError).toBeFalsy();
    expect(out.content).toContain("exit code 0");
    expect(commands.at(-1)).toMatch(/^python3 \.agentes\/run-\d+\.py$/);
    const audit = await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "machine.exec"));
    expect(audit[0]?.details).toMatchObject({ command: "python: print(42)", exitCode: 0 });

    expect((await call(ctx, "write_file", { path: "out/r.pdf", content: "%PDF-1.4 fake" })).isError).toBeFalsy();
    expect((await call(ctx, "read_file", { path: "out/r.pdf" })).content).toContain("%PDF-1.4 fake");
    const up = await call(ctx, "upload_file", { path: "out/r.pdf", title: "Relatório" });
    expect(up.isError).toBeFalsy();
    expect(up.content).toContain('as "Relatório" (file');
    const [row] = await f.db.select().from(schema.artifactUploads);
    expect(row).toMatchObject({ status: "done", machineId: paired.machineId, computer: `machine:${paired.machineId}` });
    expect(runner.sent.find((s) => s.type === "request" && s.op === "push")).toMatchObject({
      url: `http://localhost:3000/api/machines/uploads/${row?.id}`,
    });
    // Every request says which agent it's for (the runner keeps each agent in its own folder) and its name (protocol 9);
    // a command, the agent's own line its commits end with (protocol 63, ADR 0156).
    const requests = runner.sent.filter((s) => s.type === "request");
    expect(requests.length).toBeGreaterThan(3);
    expect(requests.some((r) => r.op === "exec")).toBe(true);
    for (const r of requests) {
      expect(r.agent).toEqual({
        id: f.agent.id,
        handle: "dev",
        name: "Dev",
        // Its person's language, which its browser speaks to sites.
        lang: "pt-BR",
        ...(r.op === "exec" ? { coAuthors: ["Co-Authored-By: Dev <noreply@agentes.chat>"] } : {}),
      });
    }
    // A person asked to turn it off: the next command goes without it.
    await setAgentCoAuthor(f.db, f.org.id, false);
    await call(ctx, "run_code", { language: "python", code: "print(1)" });
    const last = runner.sent.filter((s) => s.type === "request" && s.op === "exec").at(-1);
    expect(last?.agent).toEqual({ id: f.agent.id, handle: "dev", name: "Dev", lang: "pt-BR" });
    await setAgentCoAuthor(f.db, f.org.id, true);

    const status = await call(ctx, "computer_status", {});
    expect(status.content).toContain('connected computer "Build box" (Linux), online');
    expect(status.content).not.toContain(RUNNER.workspace);
    // No tool turns a computer on or off (ADR 0077): only computer_status.
    expect(listed?.filter((t) => t.name.startsWith("computer_")).map((t) => t.name)).toEqual(["computer_status"]);

    // The workspace's own computer is always on.
    const kind = (k: "managed" | "connected") =>
      f.db.update(schema.machines).set({ kind: k }).where(eq(schema.machines.id, paired.machineId));
    await kind("managed");
    expect((await call(ctx, "computer_status", {})).content).toContain(
      `You are on "Build box", this workspace's own computer (Linux), always on: answering now.`,
    );
    const ownRunCode = (await f.tools?.list(ctx))?.find((t) => t.name === "run_code");
    expect(ownRunCode?.description).toContain(`Runs on "Build box" (Linux), this workspace's own computer, always on`);
    await kind("connected");

    await runner.disconnect();
    // Just gone, it is reconnecting: the agent hears it comes back, not that someone must start it.
    const blip = await call(ctx, "run_code", { language: "bash", code: "ls" });
    expect(blip).toMatchObject({ isError: true });
    expect(blip.content).toContain("The computer Build box is reconnecting, back in about 2 minutes.");
    // Gone past the grace: offline, with the way out.
    await f.db
      .update(schema.machines)
      .set({ lastSeenAt: new Date(Date.now() - TASK_OFFLINE_GRACE_MS - 1000) })
      .where(eq(schema.machines.id, paired.machineId));
    const offline = await call(ctx, "run_code", { language: "bash", code: "ls" });
    expect(offline).toMatchObject({ isError: true });
    expect(offline.content).toContain("The computer Build box is offline. Ask its owner to start agentes.chat there.");
    // The workspace's own computer has no runner for anyone to start: it comes back by itself.
    await kind("managed");
    const away = await call(ctx, "run_code", { language: "bash", code: "ls" });
    expect(away.content).toContain(
      "The computer Build box isn't answering right now. It usually comes back within minutes.",
    );
    expect(away.content).not.toContain("runner");
    const folder = await call(ctx, "request_folder_access", { path: "/srv/site", reason: "the site" });
    expect(folder.content).toContain("Nobody can allow folders on Build box");
    expect(folder.content).not.toContain("runner");
  });

  test("commands turned off on the machine are explained", async () => {
    f = await setup({ machines: true, reply: () => ({ chunks: ["ok"] }) });
    await grantScopes(f.db, f.org.id, f.agent.id, SANDBOX);
    const paired = await pair(f.owner.id, "Files only", false);
    const runner = fakeRunner(f.machineHub as MachineHub, { execAllowed: false });
    await runner.hello(paired.token);
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, paired.machineId);
    const ctx = await runCtx();
    const out = await call(ctx, "run_code", { language: "bash", code: "ls" });
    expect(out).toMatchObject({ isError: true });
    expect(out.content).toContain("Commands are turned off on the computer Files only");
    // A runner that reports no access has only its start flag.
    expect(out.content).toContain("--no-exec");
    const listed = await f.tools?.list(ctx);
    expect(listed?.find((t) => t.name === "run_code")?.description).not.toContain("claude -p");
    // Files still work.
    expect((await call(ctx, "write_file", { path: "a.txt", content: "x" })).isError).toBeFalsy();
  });

  test("commands switched off in the app on a Mac point to the app, on Linux to the runner's command", async () => {
    f = await setup({ machines: true, reply: () => ({ chunks: ["ok"] }) });
    await grantScopes(f.db, f.org.id, f.agent.id, SANDBOX);
    const paired = await pair(f.owner.id, "Ana's Mac", false);
    const runner = fakeRunner(f.machineHub as MachineHub, { execAllowed: false });
    const access = { folders: [], tools: { claude: false, codex: false, commands: false } };
    await runner.hello(paired.token, { os: "darwin", access });
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, paired.machineId);
    const ctx = await runCtx();
    const out = await call(ctx, "run_code", { language: "bash", code: "ls" });
    expect(out).toMatchObject({ isError: true });
    expect(out.content).toContain(
      "Commands are turned off on the computer Ana's Mac: you can only read, write, list and upload files there. Tell the people: whoever connected Ana's Mac turns commands on with the button under your reply, or in the agentes.chat app there (Preferences › Tools, Commands).",
    );
    expect(out.content).not.toContain("--no-exec");
    // The reply carries the switch: the chat shows its one click under the agent's words.
    expect(out.data).toEqual({ toolOff: { machineId: paired.machineId, tool: "commands" } });
    await f.db.update(schema.machines).set({ os: "linux" }).where(eq(schema.machines.id, paired.machineId));
    const linux = await call(ctx, "run_code", { language: "bash", code: "ls" });
    expect(linux.content).toContain(
      "with the button under your reply, or with `agentes-runner tools enable commands` there.",
    );
    expect(linux.content).not.toContain("--no-exec");
  });

  test("a runner too old for agent folders is refused instead of sharing one folder", async () => {
    f = await setup({ machines: true, reply: () => ({ chunks: ["ok"] }) });
    await grantScopes(f.db, f.org.id, f.agent.id, SANDBOX);
    const paired = await pair();
    const runner = fakeRunner(f.machineHub as MachineHub);
    await runner.hello(paired.token, { protocol: 1 });
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, paired.machineId);
    const ctx = await runCtx();
    const out = await call(ctx, "write_file", { path: "a.txt", content: "x" });
    expect(out).toMatchObject({ isError: true });
    expect(out.content).toContain("agentes-runner update");
    expect(runner.sent.filter((s) => s.type === "request")).toEqual([]);
  });
});

describe("secrets for a connected machine (ADR 0027)", () => {
  const SANDBOX = [{ connectionId: null, scope: "sandbox:run" }];
  const VALUE = "npm_s3cr3t_value_0123456789";

  /** An agent that asks for NPM_TOKEN when told "publica", then says what it got (`before`: ahead of the ask). */
  async function asking(
    target: ({ target?: "env" } | { target: "file"; path: string }) & { site?: string } = { target: "env" },
    runnerOptions: FakeRunnerOptions = {},
    before?: () => Promise<unknown>,
  ) {
    f = await setup({
      machines: true,
      reply: (req) => {
        const last = JSON.stringify(req.messages.at(-1)?.content);
        if (last.includes("tool_result")) return { chunks: ["Pronto."] };
        if (last.includes("publica")) {
          return {
            chunks: ["Preciso do token do npm."],
            toolUses: [
              { name: "request_secret", input: { name: "NPM_TOKEN", purpose: "publicar o pacote no npm", ...target } },
            ],
          };
        }
        return { chunks: ["ok"] };
      },
    });
    await grantScopes(f.db, f.org.id, f.agent.id, SANDBOX);
    const paired = await pair();
    const runner = fakeRunner(f.machineHub as MachineHub, runnerOptions);
    await runner.hello(paired.token);
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, paired.machineId);
    await before?.();
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev publica o pacote",
    });
    await drainOutbox(f.db, f.handlers);
    const [row] = await f.db.select().from(schema.secretRequests);
    if (!row) throw new Error("no secret request");
    return { paired, runner, row };
  }

  const seal = async (view: {
    id: string;
    publicKey: string | null;
    name: string;
    target: SecretRequestView["target"];
  }) =>
    sealSecret(
      view.publicKey as string,
      VALUE,
      secretAad({ requestId: view.id, orgId: f.org.id, name: view.name, target: view.target }),
    );

  test("a secret's file written in full in the agent's folder is kept as the path it is there", async () => {
    const id8 = () => f.agent.id.replace(/-/g, "").slice(0, 8);
    const { row } = await asking({
      target: "file",
      get path() {
        return `/home/ag-${id8()}/dev-${id8()}/.npmrc`;
      },
    });
    expect(row.targetPath).toBe(".npmrc");
  });

  test("the run waits on a card; only the person asked delivers; the value reaches the machine and nothing else", async () => {
    const { runner, row, paired } = await asking();
    const [run] = await f.db.select().from(schema.agentRuns);
    expect(run?.status).toBe("waiting_input");
    expect(row).toMatchObject({
      status: "pending",
      name: "NPM_TOKEN",
      requestedForUserId: f.owner.id,
      machineId: paired.machineId,
    });
    // The key was made on the machine, for this agent.
    expect(runner.sent.find((x) => x.type === "request" && x.op === "secret")).toMatchObject({
      action: "keypair",
      requestId: row.id,
      agent: { id: f.agent.id, handle: "dev" },
    });
    const [card] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, row.messageId as string));
    expect((card?.meta as { secretRequest?: SecretRequestView } | undefined)?.secretRequest).toMatchObject({
      status: "pending",
      name: "NPM_TOKEN",
      purpose: "publicar o pacote no npm",
      publicKey: row.publicKey,
    });
    // Its text is for previews and notifications, a sentence that names who asked (the card names the key).
    expect(card?.body).toBe(`${f.agent.name} asked for a key: Npm token`);
    expect((card?.meta as { bodyParams?: unknown } | undefined)?.bodyParams).toEqual({
      agent: f.agent.name,
      name: "Npm token",
    });

    const view = { id: row.id, publicKey: row.publicKey, name: row.name, target: { kind: "env" as const } };
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    // Someone else in the channel: the request doesn't exist for them.
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    await expect(deliverSecret(sandbox, bia.id, f.org.id, row.id, await seal(view))).rejects.toBeInstanceOf(
      NotFoundError,
    );
    // A box sealed for another request doesn't open on the machine.
    const wrong = await sealSecret(row.publicKey, VALUE, "agentes-secret|v1|other|org|NPM_TOKEN|env");
    await expect(deliverSecret(sandbox, f.owner.id, f.org.id, row.id, wrong)).rejects.toThrow("couldn't be opened");

    const delivered = await deliverSecret(sandbox, f.owner.id, f.org.id, row.id, await seal(view));
    expect(delivered).toMatchObject({ status: "delivered", publicKey: null });
    expect(runner.secrets.get("NPM_TOKEN")).toBe(VALUE);
    await expect(deliverSecret(sandbox, f.owner.id, f.org.id, row.id, await seal(view))).rejects.toThrow(
      "already answered",
    );

    await drainOutbox(f.db, f.handlers);
    const [done] = await f.db.select().from(schema.agentRuns);
    expect(done?.status).toBe("done");
    const steps = await f.db.select().from(schema.agentRunSteps);
    const result = steps.find((x) => x.kind === "tool_result")?.data as { content: string };
    expect(result.content).toContain("NPM_TOKEN was delivered to your computer");

    // Nowhere in our database: messages, steps, transcript, audit, outbox.
    const everything = JSON.stringify([
      await f.db.select().from(schema.messages),
      steps,
      await f.db.select().from(schema.agentRuns),
      await f.db.select().from(schema.auditLog),
      await f.db.select().from(schema.outbox),
      await f.db.select().from(schema.secretRequests),
    ]);
    expect(everything).not.toContain(VALUE);
    const actions = (await f.db.select().from(schema.auditLog)).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(["secret.requested", "secret.delivered"]));

    // Listed by name for the owner; removed from the machine on request.
    expect(await listAgentSecrets(f.db, f.owner.id, f.org.id, f.agent.id)).toEqual([
      expect.objectContaining({ name: "NPM_TOKEN", target: { kind: "env" }, machineId: paired.machineId }),
    ]);
    await removeAgentSecret(
      f.sandboxDeps as NonNullable<typeof f.sandboxDeps>,
      f.owner.id,
      f.org.id,
      f.agent.id,
      "NPM_TOKEN",
      paired.machineId,
    );
    expect(runner.secrets.has("NPM_TOKEN")).toBe(false);
    expect(await listAgentSecrets(f.db, f.owner.id, f.org.id, f.agent.id)).toEqual([]);
  });

  test("a refused key is asked for again under the same name, by its giver or the owner, once: the card says it replaces the held one, and none of it reaches the model", async () => {
    const OLD = "tsk_old_key_value_000000000";
    const NEW = "tsk_new_key_value_111111111";
    const asks: Record<string, unknown>[] = [];
    let api: "401" | "200" = "401";
    f = await setup({
      machines: true,
      reply: (req) => {
        const last = JSON.stringify(req.messages.at(-1)?.content);
        const ask = (purpose: string) => {
          const input = { name: "TYPESAFE_API_KEY", purpose, target: "env" };
          asks.push(input);
          return { chunks: [""], toolUses: [{ name: "request_secret", input }] };
        };
        const list = () => ({
          chunks: [""],
          toolUses: [
            {
              name: "run_code",
              input: {
                language: "bash",
                code: 'curl -s -H "Authorization: Bearer $TYPESAFE_API_KEY" https://api.typesafe.example/v1/items',
              },
            },
          ],
        });
        if (last.includes("401 Unauthorized"))
          return ask("A chave TYPESAFE_API_KEY foi recusada (401). Manda uma nova?");
        // The replacement arrived: try the call again.
        if (last.includes("replacing the one you had")) return list();
        if (last.includes("tool_result")) return { chunks: ["Pronto."] };
        if (last.includes("conecta")) return ask("acessar a API do Typesafe");
        if (last.includes("lista")) return list();
        return { chunks: ["ok"] };
      },
    });
    await grantScopes(f.db, f.org.id, f.agent.id, SANDBOX);
    const paired = await pair();
    const runner = fakeRunner(f.machineHub as MachineHub, {
      // Like the real runner: the value is in the command's env, its output comes back redacted.
      exec: () =>
        api === "401"
          ? { exitCode: 22, stdout: "", stderr: "401 Unauthorized: invalid api key [secret:TYPESAFE_API_KEY]" }
          : { exitCode: 0, stdout: '{"items":[]}', stderr: "" },
    });
    await runner.hello(paired.token);
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, paired.machineId);
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    const say = async (body: string, by = f.owner.id) => {
      await postPersonMessage({ db: f.db, pubsub: f.pubsub }, by, f.org.id, f.general.id, { body });
      await drainOutbox(f.db, f.handlers);
    };
    const give = async (value: string) => {
      const [row] = await f.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.status, "pending"));
      if (!row) throw new Error("no pending secret request");
      const box = await sealSecret(
        row.publicKey,
        value,
        secretAad({ requestId: row.id, orgId: f.org.id, name: row.name, target: { kind: "env" } }),
      );
      await deliverSecret(sandbox, f.owner.id, f.org.id, row.id, box);
      await drainOutbox(f.db, f.handlers);
      return row;
    };

    await say("@dev conecta no Typesafe");
    const first = await give(OLD);
    expect(first.replaces).toBe(false);
    // The model is told how a refused key gets replaced, in its rules and in the tool.
    const request = f.provider.calls.at(-1)?.request;
    expect(systemText(request?.system ?? "")).toContain("When a key you were given is refused");
    expect(request?.tools?.find((t) => t.name === "request_secret")?.description).toContain(
      "ask once for a new one under the same `name`",
    );
    const toolResults = async () =>
      (await f.db.select().from(schema.agentRunSteps))
        .filter((x) => x.kind === "tool_result")
        .map((x) => (x.data as { content: string }).content);

    // The key works: nothing is asked. The agent knows the key by name from then on (never its value).
    api = "200";
    await say("@dev lista os itens");
    expect(asks).toHaveLength(1);
    expect(systemText(f.provider.calls.at(-1)?.request.system ?? "")).toContain(
      "- TYPESAFE_API_KEY: an environment variable in your commands",
    );

    // Refused while a member who didn't give it asked: the owner's key isn't swapped for the member's.
    api = "401";
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: bia.id });
    await say("@dev lista os itens de novo", bia.id);
    expect(asks).toHaveLength(2);
    expect(await f.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.status, "pending"))).toEqual(
      [],
    );
    expect(await toolResults()).toContainEqual(
      expect.stringContaining(
        `TYPESAFE_API_KEY was given by ${f.owner.name}; only ${f.owner.name}, your owner or an admin can replace it.`,
      ),
    );

    // Refused while its giver asked: the agent asks once, under the same name, saying what failed.
    await say("@dev lista os itens de novo");
    expect(asks).toHaveLength(3);
    const [again] = await f.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.status, "pending"));
    expect(again).toMatchObject({ name: "TYPESAFE_API_KEY", replaces: true });
    const [card] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, again?.messageId as string));
    expect((card?.meta as { secretRequest?: SecretRequestView } | undefined)?.secretRequest).toMatchObject({
      name: "TYPESAFE_API_KEY",
      purpose: "A chave Typesafe api key foi recusada (401). Manda uma nova?",
      replaces: true,
    });

    // The new one replaces the old on the computer; the agent hears it did and calls again.
    await give(NEW);
    expect(runner.secrets.get("TYPESAFE_API_KEY")).toBe(NEW);
    const [old] = await f.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.id, first.id));
    expect(old?.removedAt).not.toBeNull();
    const results = await toolResults();
    expect(
      results.some((r) => r.includes("TYPESAFE_API_KEY was delivered to your computer, replacing the one you had")),
    ).toBe(true);
    // The new one is refused too: a third ask in that run is refused, so the agent stops instead of looping.
    expect(asks).toHaveLength(4);
    expect(await f.db.select().from(schema.secretRequests)).toHaveLength(2);
    expect(results).toContainEqual(
      expect.stringContaining("The TYPESAFE_API_KEY you were just given was refused too. Don't ask for it again"),
    );

    // Neither value ever reached the model or our database.
    const everything = JSON.stringify([
      f.provider.calls.map((c) => c.request),
      await f.db.select().from(schema.messages),
      await f.db.select().from(schema.agentRunSteps),
      await f.db.select().from(schema.auditLog),
      await f.db.select().from(schema.outbox),
      await f.db.select().from(schema.secretRequests),
    ]);
    expect(everything).not.toContain(OLD);
    expect(everything).not.toContain(NEW);
  });

  test("a `path` with no `target` is a file, so what a person types lands where it was asked for", async () => {
    const { row } = await asking({ path: ".npmrc" } as never);
    expect(row).toMatchObject({ name: "NPM_TOKEN", targetKind: "file", targetPath: ".npmrc" });
  });

  test("`target` is env unless it says file; anything else is refused with the values", async () => {
    const { row } = await asking({});
    expect(row).toMatchObject({ name: "NPM_TOKEN", targetPath: null });
    const [run] = await f.db.select().from(schema.agentRuns);
    const ctx: ToolContext = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run?.id as string,
      channelId: f.general.id,
      threadRootId: run?.threadRootId as string,
      triggerMessageId: run?.triggerMessageId as string,
    };
    const input = { name: "OTHER_TOKEN", purpose: "outro pacote", target: "my home folder" };
    const refused = await f.tools?.invoke(ctx, { toolUseId: "t1", name: "request_secret", input });
    expect(refused).toMatchObject({ type: "result", output: { isError: true } });
    expect(refused?.type === "result" ? refused.output.content : "").toContain('must be one of "env", "file"');
    expect(await f.db.select().from(schema.secretRequests)).toHaveLength(1);
  });

  test("one run asks once per key: a second ask waits on the open card, and once given it isn't asked again until tried", async () => {
    const ask = { name: "NPM_TOKEN", purpose: "publicar o pacote no npm", target: "env" };
    f = await setup({
      machines: true,
      reply: (req) => {
        const last = JSON.stringify(req.messages.at(-1)?.content);
        if (last.includes("tool_result")) return { chunks: ["Pronto."] };
        // Asked twice in one turn, as an agent did when the person wrote while it waited.
        if (last.includes("publica"))
          return {
            chunks: [""],
            toolUses: [
              { name: "request_secret", input: ask },
              { name: "request_secret", input: ask },
            ],
          };
        return { chunks: ["ok"] };
      },
    });
    await grantScopes(f.db, f.org.id, f.agent.id, SANDBOX);
    const paired = await pair();
    const runner = fakeRunner(f.machineHub as MachineHub);
    await runner.hello(paired.token);
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, paired.machineId);
    const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev publica o pacote",
    });
    await drainOutbox(f.db, f.handlers);
    const requests = () => f.db.select().from(schema.secretRequests);
    const cards = async () =>
      (await f.db.select().from(schema.messages)).filter(
        (m) => (m.meta as { secretRequestId?: string }).secretRequestId,
      );
    const [row] = await requests();
    if (!row) throw new Error("no secret request");
    expect(await requests()).toHaveLength(1);
    expect(await cards()).toHaveLength(1);

    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, msg.id));
    const ctx: ToolContext = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run?.id as string,
      channelId: f.general.id,
      threadRootId: run?.threadRootId as string,
      triggerMessageId: msg.id,
    };
    // Asked again while the card is open: the same request is waited on, no new one.
    const again = await f.tools?.invoke(ctx, { toolUseId: "t9", name: "request_secret", input: ask });
    expect(again).toEqual({ type: "secret", requestId: row.id });
    expect(await requests()).toHaveLength(1);

    const box = await sealSecret(
      row.publicKey,
      VALUE,
      secretAad({ requestId: row.id, orgId: f.org.id, name: row.name, target: { kind: "env" } }),
    );
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    await deliverSecret(sandbox, f.owner.id, f.org.id, row.id, box);
    await drainOutbox(f.db, f.handlers);
    const results = (await f.db.select().from(schema.agentRunSteps))
      .filter((x) => x.kind === "tool_result")
      .map((x) => (x.data as { content: string }).content);
    expect(results.filter((r) => r.includes("NPM_TOKEN was delivered to your computer"))).toHaveLength(2);

    // Given in this run and not tried yet: the agent is told it has it, and nobody is asked.
    const given = await f.tools?.invoke(ctx, { toolUseId: "t10", name: "request_secret", input: ask });
    expect(given?.type === "result" && given.output.content).toContain("NPM_TOKEN was already delivered");
    expect(await requests()).toHaveLength(1);
    expect(await cards()).toHaveLength(1);

    // Tried since (a command ran): asking again is a refused key's replacement, as before.
    await f.tools?.invoke(ctx, {
      toolUseId: "t11",
      name: "run_code",
      input: { language: "bash", code: "npm publish" },
    });
    const replaced = await f.tools?.invoke(ctx, { toolUseId: "t12", name: "request_secret", input: ask });
    expect(replaced?.type).toBe("secret");
    const pending = (await requests()).filter((r) => r.status === "pending");
    expect(pending).toMatchObject([{ name: "NPM_TOKEN", replaces: true }]);

    // An open one past its deadline (not swept yet) isn't waited on: a new request is.
    await f.db
      .update(schema.secretRequests)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(schema.secretRequests.id, pending[0]?.id as string));
    const late = await f.tools?.invoke(ctx, { toolUseId: "t13", name: "request_secret", input: ask });
    expect(late?.type).toBe("secret");
    expect(late?.type === "secret" && late.requestId).not.toBe(pending[0]?.id);
  });

  test("a decline during staging prevents activation and leaves no live secret", async () => {
    let stagedWhilePending = false;
    const { runner, row } = await asking(
      { target: "env" },
      {
        onSecretStaged: async (requestId) => {
          const [current] = await f.db
            .select()
            .from(schema.secretRequests)
            .where(eq(schema.secretRequests.id, requestId));
          stagedWhilePending = current?.status === "pending";
          await declineSecret({ db: f.db, pubsub: f.pubsub, sandbox: f.sandboxDeps }, f.owner.id, f.org.id, requestId);
        },
      },
    );
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    const view = { id: row.id, publicKey: row.publicKey, name: row.name, target: { kind: "env" as const } };
    await expect(deliverSecret(sandbox, f.owner.id, f.org.id, row.id, await seal(view))).rejects.toMatchObject({
      code: "secret.closed",
      params: { status: "declined", endReason: null },
    });
    expect(stagedWhilePending).toBe(true);
    expect(runner.secrets.has("NPM_TOKEN")).toBe(false);
    expect(runner.staged.has(row.id)).toBe(false);
    const [closed] = await f.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.id, row.id));
    expect(closed?.status).toBe("declined");
  });

  test("a request expiring during staging cannot commit delivery", async () => {
    const { runner, row } = await asking(
      { target: "env" },
      {
        onSecretStaged: async (requestId) => {
          await f.db
            .update(schema.secretRequests)
            .set({ expiresAt: new Date(Date.now() - 1000) })
            .where(eq(schema.secretRequests.id, requestId));
        },
      },
    );
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    const view = { id: row.id, publicKey: row.publicKey, name: row.name, target: { kind: "env" as const } };
    await expect(deliverSecret(sandbox, f.owner.id, f.org.id, row.id, await seal(view))).rejects.toMatchObject({
      code: "secret.closed",
      params: { status: "expired" },
    });
    const [closed] = await f.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.id, row.id));
    expect(closed?.status).toBe("pending");
    expect(closed?.deliveredAt).toBeNull();
    expect(runner.secrets.has(row.name)).toBe(false);
    // A pending row may reflect an uncertain concurrent commit; wait for a terminal decision.
    expect(runner.staged.has(row.id)).toBe(true);
    expect(await expireSecretRequests({ db: f.db, pubsub: f.pubsub })).toBe(1);
    await drainOutbox(f.db, f.handlers);
    expect(runner.staged.has(row.id)).toBe(false);
    expect(runner.keys.has(row.id)).toBe(false);
  }, 60_000);

  test("canceling a waiting run queues removal of its unused runner key", async () => {
    const { runner, row } = await asking();
    expect(runner.keys.has(row.id)).toBe(true);
    await cancelRun({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, row.runId);
    const [job] = await f.db
      .select()
      .from(schema.outbox)
      .where(eq(schema.outbox.dedupeKey, `secret.discard:${row.id}`));
    expect(job?.status).toBe("pending");
    await drainOutbox(f.db, f.handlers);
    expect(runner.keys.has(row.id)).toBe(false);
  }, 60_000);

  test("identical concurrent deliveries keep the winning staged box until activation", async () => {
    const gate = () => {
      let release!: () => void;
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      return { promise, release };
    };
    const firstStaged = gate();
    const secondStaged = gate();
    const firstCommit = gate();
    const secondCommit = gate();
    const firstActivation = gate();
    const firstActivationReply = gate();
    let stages = 0;
    let activations = 0;
    const { runner, row } = await asking(
      { target: "env" },
      {
        onSecretStaged: async () => {
          (stages++ === 0 ? firstStaged : secondStaged).release();
        },
        onSecretActivate: async () => {
          if (activations++ === 0) {
            firstActivation.release();
            await firstActivationReply.promise;
          }
        },
      },
    );
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    const waitBeforeCommit = (until: Promise<void>) =>
      new Proxy(f.db, {
        get(target, property, receiver) {
          if (property === "transaction") {
            return async (callback: Parameters<typeof f.db.transaction>[0]) => {
              await until;
              return target.transaction(callback);
            };
          }
          return Reflect.get(target, property, receiver);
        },
      });
    const view = { id: row.id, publicKey: row.publicKey, name: row.name, target: { kind: "env" as const } };
    const box = await seal(view);
    const first = deliverSecret(
      { ...sandbox, db: waitBeforeCommit(firstCommit.promise) },
      f.owner.id,
      f.org.id,
      row.id,
      box,
    );
    await firstStaged.promise;
    const second = deliverSecret(
      { ...sandbox, db: waitBeforeCommit(secondCommit.promise) },
      f.owner.id,
      f.org.id,
      row.id,
      box,
    );
    try {
      await secondStaged.promise;
      firstCommit.release();
      await firstActivation.promise; // The first delivery committed, but the runner has not activated it.
      secondCommit.release();
      expect((await second).status).toBe("delivered");
      expect(runner.secrets.get(row.name)).toBe(VALUE);
      firstActivationReply.release();
      expect((await first).status).toBe("delivered");
      expect(runner.staged.has(row.id)).toBe(false);
      const [committed] = await f.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.id, row.id));
      expect(committed?.status).toBe("delivered");
    } finally {
      firstCommit.release();
      secondCommit.release();
      firstActivationReply.release();
      await Promise.allSettled([first, second]);
    }
  });

  test("a lost commit reply recovers the committed delivery instead of discarding its box", async () => {
    const { runner, row } = await asking();
    let loseReply = true;
    const uncertainDb = new Proxy(f.db, {
      get(target, property, receiver) {
        if (property === "transaction") {
          return async (callback: Parameters<typeof f.db.transaction>[0]) => {
            const result = await target.transaction(callback);
            if (loseReply) {
              loseReply = false;
              throw new Error("commit reply lost");
            }
            return result;
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), db: uncertainDb, pubsub: f.pubsub };
    const view = { id: row.id, publicKey: row.publicKey, name: row.name, target: { kind: "env" as const } };
    const delivered = await deliverSecret(sandbox, f.owner.id, f.org.id, row.id, await seal(view));
    expect(delivered.status).toBe("delivered");
    expect(loseReply).toBe(false);
    expect(runner.secrets.get(row.name)).toBe(VALUE);
    expect(runner.staged.has(row.id)).toBe(false);
  });

  test("an unreadable or still-pending commit result preserves staged ciphertext for a safe retry", async () => {
    const { runner, row } = await asking();
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    const view = { id: row.id, publicKey: row.publicKey, name: row.name, target: { kind: "env" as const } };
    const box = await seal(view);
    let failed = false;
    const unreadableDb = new Proxy(f.db, {
      get(target, property, receiver) {
        if (property === "transaction")
          return async () => {
            failed = true;
            throw new Error("commit outcome unknown");
          };
        if (property === "select" && failed)
          return () => {
            throw new Error("database read unavailable");
          };
        return Reflect.get(target, property, receiver);
      },
    });
    await expect(deliverSecret({ ...sandbox, db: unreadableDb }, f.owner.id, f.org.id, row.id, box)).rejects.toThrow(
      "commit outcome unknown",
    );
    expect(runner.staged.has(row.id)).toBe(true);
    expect(runner.keys.has(row.id)).toBe(true);

    const pendingDb = new Proxy(f.db, {
      get(target, property, receiver) {
        if (property === "transaction")
          return async () => {
            throw new Error("commit did not start");
          };
        return Reflect.get(target, property, receiver);
      },
    });
    await expect(deliverSecret({ ...sandbox, db: pendingDb }, f.owner.id, f.org.id, row.id, box)).rejects.toThrow(
      "commit did not start",
    );
    expect(runner.staged.has(row.id)).toBe(true);
    expect(runner.keys.has(row.id)).toBe(true);

    expect((await deliverSecret(sandbox, f.owner.id, f.org.id, row.id, box)).status).toBe("delivered");
    expect(runner.secrets.get(row.name)).toBe(VALUE);
  }, 60_000);

  test("a delivered request cannot wake its run before activation", async () => {
    const { row } = await asking();
    await f.db
      .update(schema.secretRequests)
      .set({ status: "delivered", deliveredAt: new Date() })
      .where(eq(schema.secretRequests.id, row.id));
    await executeRun(f.jobDeps, row.runId, { finalAttempt: true });
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, row.runId));
    expect(run?.status).toBe("waiting_input");
  });

  test("a pause after staging still allows committed activation but blocks new keys", async () => {
    let pauseRunner!: ReturnType<typeof fakeRunner>;
    const { runner, row, paired } = await asking(
      { target: "env" },
      {
        onSecretStaged: async () => {
          await pauseRunner.frame({ type: "runner.state", paused: { paused: true, until: null } });
        },
      },
    );
    pauseRunner = runner;
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    const view = { id: row.id, publicKey: row.publicKey, name: row.name, target: { kind: "env" as const } };
    const delivered = await deliverSecret(sandbox, f.owner.id, f.org.id, row.id, await seal(view));
    expect(delivered.status).toBe("delivered");
    expect(runner.secrets.has(row.name)).toBe(true);
    const hub = f.machineHub as MachineHub;
    await expect(
      hub.call(paired.machineId, {
        agent: { id: f.agent.id, handle: "dev" },
        op: "secret",
        action: "keypair",
        requestId: "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      }),
    ).rejects.toThrow(/paused/i);
    await removeAgentSecret(sandbox, f.owner.id, f.org.id, f.agent.id, row.name, row.machineId);
    expect(runner.secrets.has(row.name)).toBe(false);
  });

  test("delivery generation stays monotonic after a previous replica clock ran ahead", async () => {
    const { row } = await asking();
    const ahead = new Date(Date.now() + 60_000);
    await f.db.insert(schema.secretRequests).values({
      ...row,
      id: "eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
      toolUseId: "prior-clock-delivery",
      messageId: null,
      status: "delivered",
      deliveredAt: ahead,
      removedAt: new Date(),
    });
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    const view = { id: row.id, publicKey: row.publicKey, name: row.name, target: { kind: "env" as const } };
    const result = await deliverSecret(sandbox, f.owner.id, f.org.id, row.id, await seal(view));
    expect(result.deliveredAt && new Date(result.deliveredAt).getTime()).toBeGreaterThan(ahead.getTime());
  });

  test("a delayed older activation cannot overwrite a newer secret of the same name", async () => {
    let releaseOlder!: () => void;
    let reachedOlder!: () => void;
    const holdOlder = new Promise<void>((resolve) => {
      releaseOlder = resolve;
    });
    const olderReached = new Promise<void>((resolve) => {
      reachedOlder = resolve;
    });
    let olderId = "";
    const {
      runner,
      row: older,
      paired,
    } = await asking(
      { target: "env" },
      {
        onSecretActivate: async (id) => {
          if (id === olderId) {
            reachedOlder();
            await holdOlder;
          }
        },
      },
    );
    olderId = older.id;
    const newerId = "ffffffff-ffff-ffff-ffff-ffffffffffff";
    const hub = f.machineHub as MachineHub;
    const key = (await hub.call(paired.machineId, {
      agent: { id: f.agent.id, handle: "dev" },
      op: "secret",
      action: "keypair",
      requestId: newerId,
    })) as { publicKey: string };
    await f.db.insert(schema.secretRequests).values({
      ...older,
      id: newerId,
      toolUseId: "second-secret",
      messageId: null,
      publicKey: key.publicKey,
      status: "pending",
      deliveredAt: null,
      deliveredSize: null,
      removedAt: null,
    });
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    const aad = (id: string) =>
      secretAad({ requestId: id, orgId: f.org.id, name: "NPM_TOKEN", target: { kind: "env" } });
    const olderValue = "older-secret-value";
    const newerValue = "newer-secret-value";
    const olderDelivery = deliverSecret(
      sandbox,
      f.owner.id,
      f.org.id,
      older.id,
      await sealSecret(older.publicKey, olderValue, aad(older.id)),
    );
    await olderReached;
    const newerView = await deliverSecret(
      sandbox,
      f.owner.id,
      f.org.id,
      newerId,
      await sealSecret(key.publicKey, newerValue, aad(newerId)),
    );
    expect(newerView.removed).toBe(false);
    expect(runner.secrets.get("NPM_TOKEN")).toBe(newerValue);
    releaseOlder();
    const olderView = await olderDelivery;
    expect(olderView.removed).toBe(true);
    expect(runner.secrets.get("NPM_TOKEN")).toBe(newerValue);
    const [newerRow] = await f.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.id, newerId));
    expect(newerRow?.removedAt).toBeNull();
  });

  test("removing a delivered request before activation cancels its runner value and resumes absent", async () => {
    let release!: () => void;
    let reached!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const atActivation = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let targetId = "";
    const { runner, row } = await asking(
      { target: "env" },
      {
        onSecretActivate: async (id) => {
          if (id === targetId) {
            reached();
            await hold;
          }
        },
      },
    );
    targetId = row.id;
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    const view = { id: row.id, publicKey: row.publicKey, name: row.name, target: { kind: "env" as const } };
    const delivery = deliverSecret(sandbox, f.owner.id, f.org.id, row.id, await seal(view));
    await atActivation;
    await removeAgentSecret(sandbox, f.owner.id, f.org.id, f.agent.id, row.name, row.machineId);
    release();
    const result = await delivery;
    expect(result.removed).toBe(true);
    expect(runner.secrets.has(row.name)).toBe(false);
    const [resume] = await f.db
      .select()
      .from(schema.outbox)
      .where(eq(schema.outbox.dedupeKey, `agent_run.execute:${row.runId}:secret:${row.id}`));
    expect(resume).toBeDefined();
  });

  test("removal after runner activation wins before a delayed DB finalization", async () => {
    let release!: () => void;
    let reached!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const activated = new Promise<void>((resolve) => {
      reached = resolve;
    });
    let targetId = "";
    const { runner, row } = await asking(
      { target: "env" },
      {
        onSecretActivated: async (id) => {
          if (id === targetId) {
            reached();
            await hold;
          }
        },
      },
    );
    targetId = row.id;
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    const view = { id: row.id, publicKey: row.publicKey, name: row.name, target: { kind: "env" as const } };
    const delivery = deliverSecret(sandbox, f.owner.id, f.org.id, row.id, await seal(view));
    await activated;
    expect(runner.secrets.has(row.name)).toBe(true);
    await removeAgentSecret(sandbox, f.owner.id, f.org.id, f.agent.id, row.name, row.machineId);
    release();
    expect((await delivery).removed).toBe(true);
    expect(runner.secrets.has(row.name)).toBe(false);
    const [resume] = await f.db
      .select()
      .from(schema.outbox)
      .where(eq(schema.outbox.dedupeKey, `agent_run.execute:${row.runId}:secret:${row.id}`));
    expect(resume).toBeDefined();
  });

  test("declined or expired: the run goes on without it, and the machine drops the key", async () => {
    const { runner, row } = await asking();
    await declineSecret({ db: f.db, pubsub: f.pubsub, sandbox: f.sandboxDeps }, f.owner.id, f.org.id, row.id);
    expect(runner.keys.has(row.id)).toBe(false);
    await drainOutbox(f.db, f.handlers);
    const steps = await f.db.select().from(schema.agentRunSteps);
    expect((steps.find((x) => x.kind === "tool_result")?.data as { content: string } | undefined)?.content).toContain(
      "declined",
    );

    // A second request nobody answers: closed after 15 minutes.
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev publica de novo",
    });
    await drainOutbox(f.db, f.handlers);
    expect(await expireSecretRequests({ db: f.db, pubsub: f.pubsub }, new Date(Date.now() + 16 * 60_000))).toBe(1);
    await drainOutbox(f.db, f.handlers);
    const runs = await f.db.select().from(schema.agentRuns);
    expect(runs.every((r) => r.status === "done")).toBe(true);
  });

  test("a browser password names its site: kept as the origin, shown to the person in the purpose", async () => {
    const { row } = await asking({ target: "env", site: "dashboard.stripe.com/login" });
    expect(row.site).toBe("https://dashboard.stripe.com");
    // A runner from before keeps every secret in its commands' environment: so does the request (and its card).
    expect(row.targetKind).toBe("env");
    expect(row.purpose).toBe("publicar o pacote no npm (dashboard.stripe.com)");
    expect(secretSite("https://a.example:8443/x")).toBe("https://a.example:8443");
    expect(secretSite("file:///etc/passwd")).toBeNull();
    expect(secretSite("not a site")).toBeNull();
  });

  test("a site's password is the browser's alone where the runner keeps it so: its card, its box and the agent say so", async () => {
    const SITE = "https://dashboard.stripe.com";
    const { runner, row } = await asking({ site: "dashboard.stripe.com/login" }, { sites: true });
    expect(row).toMatchObject({ targetKind: "site", site: SITE });
    const [card] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, row.messageId as string));
    const target = { kind: "site" as const, site: SITE };
    expect((card?.meta as { secretRequest?: SecretRequestView } | undefined)?.secretRequest?.target).toEqual(target);
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    const view = { id: row.id, publicKey: row.publicKey, name: row.name, target };
    // Sealed to its site: a box made for a variable doesn't open.
    await expect(
      deliverSecret(sandbox, f.owner.id, f.org.id, row.id, await seal({ ...view, target: { kind: "env" } })),
    ).rejects.toThrow("couldn't be opened");
    await deliverSecret(sandbox, f.owner.id, f.org.id, row.id, await seal(view));
    expect(runner.sent.find((x) => x.type === "request" && x.op === "secret" && x.action === "deliver")).toMatchObject({
      target,
    });
    expect(runner.secrets.get("NPM_TOKEN")).toBe(VALUE);
    await drainOutbox(f.db, f.handlers);
    const steps = await f.db.select().from(schema.agentRunSteps);
    const result = (steps.find((x) => x.kind === "tool_result")?.data as { content?: string } | undefined)?.content;
    expect(result).toContain("your browser types it there (browser_type_secret");
    expect(result).toContain("It isn't in your commands' environment");
    expect(await listAgentSecrets(f.db, f.owner.id, f.org.id, f.agent.id)).toEqual([
      expect.objectContaining({ name: "NPM_TOKEN", target }),
    ]);
  });

  test("the person asked hears it where they wait, with a push, until it is answered", async () => {
    const { row } = await asking({ target: "env" }, {}, () =>
      registerPushDevice(f.db, f.owner.id, {
        token: "ExponentPushToken[secret-card-0001]",
        platform: "ios",
        locale: "en",
      }),
    );
    const notice = async () =>
      (
        await f.db
          .select()
          .from(schema.notifications)
          .where(eq(schema.notifications.groupKey, `secret_request:${row.id}`))
      )[0];
    const n = await notice();
    expect(n).toMatchObject({ userId: f.owner.id, kind: "secret_request", waiting: true, doneAt: null });
    expect(n?.latest).toMatchObject({
      title: "Npm token",
      text: "publicar o pacote no npm",
      expiresAt: row.expiresAt.toISOString(),
    });
    expect(n?.source).toMatchObject({ channelId: f.general.id, messageId: row.messageId, label: "general" });
    const pushes = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "push.send"));
    expect(pushes.map((p) => p.payload)).toContainEqual(expect.objectContaining({ notificationId: n?.id }));
    const latest = n?.latest as { text?: string } | undefined;
    expect(renderPush("en", { kind: "secret_request", waiting: true, actorName: "Dev", text: latest?.text })).toEqual({
      title: "Dev needs a secret from you",
      body: "publicar o pacote no npm",
    });
    expect(renderPush("pt-BR", { kind: "secret_request", waiting: true, actorName: "Dev" })).toEqual({
      title: "Dev precisa de um segredo seu",
      body: "Toque para enviar com segurança.",
    });

    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    await deliverSecret(sandbox, f.owner.id, f.org.id, row.id, await seal({ ...row, target: { kind: "env" } }));
    expect((await notice())?.doneAt).not.toBeNull();

    // Declined, or nobody answered in time: out of the inbox too.
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev publica de novo",
    });
    await drainOutbox(f.db, f.handlers);
    const open = async () =>
      f.db
        .select()
        .from(schema.notifications)
        .where(and(eq(schema.notifications.kind, "secret_request"), isNull(schema.notifications.doneAt)));
    const [second] = await f.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.status, "pending"));
    expect(await open()).toHaveLength(1);
    await declineSecret({ db: f.db, pubsub: f.pubsub, sandbox: f.sandboxDeps }, f.owner.id, f.org.id, second?.id ?? "");
    expect(await open()).toHaveLength(0);
    await drainOutbox(f.db, f.handlers);
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev publica outra vez",
    });
    await drainOutbox(f.db, f.handlers);
    expect(await open()).toHaveLength(1);
    expect(await expireSecretRequests({ db: f.db, pubsub: f.pubsub }, new Date(Date.now() + 16 * 60_000))).toBe(1);
    expect(await open()).toHaveLength(0);
  });

  test("owner removes a mixed browser and command secret from its original machine after code is disabled", async () => {
    const { runner, row } = await asking({ target: "env", site: "dashboard.stripe.com/login" });
    const sandbox = { ...(f.sandboxDeps as NonNullable<typeof f.sandboxDeps>), pubsub: f.pubsub };
    const view = { id: row.id, publicKey: row.publicKey, name: row.name, target: { kind: "env" as const } };
    await deliverSecret(sandbox, f.owner.id, f.org.id, row.id, await seal(view));
    const [delivered] = await f.db.select().from(schema.secretRequests).where(eq(schema.secretRequests.id, row.id));
    if (!delivered) throw new Error("missing delivered request");
    await f.db.insert(schema.secretRequests).values({
      ...delivered,
      id: "dddddddd-dddd-dddd-dddd-dddddddddddd",
      toolUseId: "mixed-command-secret",
      messageId: null,
      site: null,
      deliveredAt: new Date((delivered.deliveredAt?.getTime() ?? 0) + 1),
    });
    await f.db
      .insert(schema.orgSandboxSettings)
      .values({ orgId: f.org.id, enabled: false })
      .onConflictDoUpdate({ target: schema.orgSandboxSettings.orgId, set: { enabled: false } });
    await removeAgentSecret(sandbox, f.owner.id, f.org.id, f.agent.id, row.name, row.machineId);
    expect(runner.secrets.has(row.name)).toBe(false);
    expect(await listAgentSecrets(f.db, f.owner.id, f.org.id, f.agent.id)).toEqual([]);
  });

  test("a runner older than protocol 3 is told to update", async () => {
    f = await setup({ machines: true, reply: () => ({ chunks: ["ok"] }) });
    await grantScopes(f.db, f.org.id, f.agent.id, SANDBOX);
    const paired = await pair();
    const runner = fakeRunner(f.machineHub as MachineHub);
    await runner.hello(paired.token, { protocol: 2 });
    await setAgentComputerTarget(deps(), f.owner.id, f.org.id, f.agent.id, paired.machineId);
    const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev oi",
    });
    await drainOutbox(f.db, f.handlers);
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, msg.id));
    const ctx: ToolContext = {
      db: f.db,
      orgId: f.org.id,
      agentId: f.agent.id,
      runId: run?.id as string,
      channelId: f.general.id,
      threadRootId: run?.threadRootId as string,
      triggerMessageId: msg.id,
    };
    const ask = { name: "NPM_TOKEN", purpose: "publicar", target: "env" };
    const old = await f.tools?.invoke(ctx, { toolUseId: "t1", name: "request_secret", input: ask });
    expect(old).toMatchObject({ type: "result", output: { isError: true } });
    expect(old?.type === "result" && old.output.content).toContain("agentes-runner update");
  });
});

test("measured egress is stored, updated, cleared and hidden while a computer is offline", async () => {
  f = await setup({ machines: true });
  const hub = f.machineHub as MachineHub;
  const paired = await pair();
  await f.db.update(schema.machines).set({ kind: "managed" }).where(eq(schema.machines.id, paired.machineId));
  const runner = fakeRunner(hub);
  await runner.hello(paired.token);
  await runner.frame({ type: "pong", at: 1, egress: { ip: "8.8.8.8", country: "US" } });
  const listed = () => listMachines(f.db, f.owner.id, f.org.id);
  expect((await listed())[0]?.egress).toEqual({ ip: "8.8.8.8", country: "US", at: expect.any(String) });
  await runner.frame({ type: "pong", at: 2, egress: { ip: "1.1.1.1" } });
  expect((await listed())[0]?.egress?.ip).toBe("1.1.1.1");
  await runner.frame({ type: "pong", at: 3, egress: { ip: null } });
  expect((await listed())[0]?.egress).toBeNull();
  await runner.frame({ type: "pong", at: 4, egress: { ip: "8.8.8.8" } });
  await runner.disconnect();
  expect((await listed())[0]?.egress).toBeNull();
});

test("the start-page language follows the responsible person and changes reach the runner", async () => {
  f = await setup({ machines: true });
  const paired = await pair();
  const agent = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ada", handle: "ada-page" },
    { model: "claude-sonnet-5-5" },
  );
  await setAgentComputerTarget(deps(), f.owner.id, f.org.id, agent.id, paired.machineId);
  const signals: unknown[] = [];
  f.pubsub.subscribe(MACHINE_CONTROL_TOPIC, (e) => signals.push(e));
  await setMyLocale(f.db, f.owner.id, "pt-BR", false, f.pubsub);
  expect((await machineAgents(f.db, f.org.id, paired.machineId)).find((a) => a.id === agent.id)?.locale).toBe("pt-BR");
  expect(signals).toContainEqual({ type: "machine.agents", orgId: f.org.id });
  // Every app language reaches the runner, not only Portuguese and English.
  await setMyLocale(f.db, f.owner.id, "ja", false, f.pubsub);
  expect((await machineAgents(f.db, f.org.id, paired.machineId)).find((a) => a.id === agent.id)?.locale).toBe("ja");
  await setMyLocale(f.db, f.owner.id, "en", false, f.pubsub);
  expect((await machineAgents(f.db, f.org.id, paired.machineId)).find((a) => a.id === agent.id)?.locale).toBe("en");
});

test("the workspace's accent goes with its agents, and a new one reaches the runner", async () => {
  f = await setup({ machines: true });
  const paired = await pair();
  const agent = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ada", handle: "ada-accent" },
    { model: "claude-sonnet-5-5" },
  );
  await setAgentComputerTarget(deps(), f.owner.id, f.org.id, agent.id, paired.machineId);
  const accent = async () =>
    (await machineAgents(f.db, f.org.id, paired.machineId)).find((a) => a.id === agent.id)?.accent;
  expect(await accent()).toBeUndefined();
  const signals: unknown[] = [];
  f.pubsub.subscribe(MACHINE_CONTROL_TOPIC, (e) => signals.push(e));
  await setOrgAccent(f, f.owner.id, f.org.id, "#F97316");
  expect(await accent()).toBe("#f97316");
  expect(signals).toContainEqual({ type: "machine.agents", orgId: f.org.id });
});

test("an agent whose brain's shell runs in its CLI's own sandbox has no containers service (ADR 0169)", async () => {
  f = await setup({ machines: true });
  const paired = await pair();
  const agent = await createAgent(
    f.db,
    f.owner.id,
    f.org.id,
    { name: "Ada", handle: "ada-ctr" },
    { model: "claude-sonnet-5-5" },
  );
  await setAgentComputerTarget(deps(), f.owner.id, f.org.id, agent.id, paired.machineId);
  const containers = async (brain: string) => {
    await f.db.update(schema.agents).set({ brain }).where(eq(schema.agents.id, agent.id));
    return (await machineAgents(f.db, f.org.id, paired.machineId)).find((a) => a.id === agent.id)?.containers;
  };
  for (const brain of ["model", "claude_code", "opencode"]) expect(await containers(brain)).toBe(true);
  for (const brain of ["codex", "cursor", "grok", "antigravity"]) expect(await containers(brain)).toBeUndefined();
});

test("personal computer IPs are neither stored nor broadcast to workspace readers", async () => {
  f = await setup({ machines: true });
  const hub = f.machineHub as MachineHub;
  const guest = await addMember(f.db, f.org.id, "member", "Guest");
  const paired = await pair();
  const runner = fakeRunner(hub);
  await runner.hello(paired.token);
  expect(runner.sent.find((frame) => frame.type === "welcome")).toMatchObject({ observeEgress: false });
  const events: unknown[] = [];
  f.pubsub.subscribe(orgTopic(f.org.id), (event) => events.push(event));
  await runner.frame({ type: "pong", at: 1, egress: { ip: "8.8.8.8", country: "US" } });
  const [stored] = await f.db.select().from(schema.machines).where(eq(schema.machines.id, paired.machineId));
  expect(stored?.egress).toBeNull();
  expect(JSON.stringify(events)).not.toContain("8.8.8.8");
  // Hide legacy data as well: no viewer, including the pairer, receives a personal machine's address.
  await f.db
    .update(schema.machines)
    .set({ egress: { ip: "8.8.8.8", at: new Date().toISOString() } })
    .where(eq(schema.machines.id, paired.machineId));
  for (const actor of [f.owner, guest]) expect((await listMachines(f.db, actor.id, f.org.id))[0]?.egress).toBeNull();
});

test("a warm start carries the agent its turn will: the same co-author line, so the turn takes its process", async () => {
  f = await setup({ machines: true });
  const hub = f.machineHub as MachineHub;
  const paired = await pair();
  const runner = fakeRunner(hub, { dead: true });
  await runner.hello(paired.token);
  const agent = { id: f.agent.id, handle: "dev", name: "Dev" };
  const runId = crypto.randomUUID();
  void hub.call(paired.machineId, { ...brainTurn(runId), agent }).catch(() => {});
  const { session, cwd, kind } = brainTurn(runId);
  void hub.call(paired.machineId, { op: "brain.warm", runId, kind, session, cwd, agent }).catch(() => {});
  await until(() => runner.sent.filter((s) => s.type === "request").length === 2);
  const [turn, warm] = ["brain.turn", "brain.warm"].map(
    (op) => (runner.sent.find((s) => s.type === "request" && s.op === op) as Request | undefined)?.agent,
  );
  expect(turn).toMatchObject({ coAuthors: [expect.stringContaining("Co-Authored-By: Dev")] });
  expect(warm).toEqual(turn);
});

test("a runner older than protocol 85 gets the co-author line in the only capitals it takes", async () => {
  f = await setup({ machines: true });
  const hub = f.machineHub as MachineHub;
  const paired = await pair();
  const runner = fakeRunner(hub, { dead: true });
  await runner.hello(paired.token, { protocol: CO_AUTHOR_CASE_PROTOCOL - 1 });
  const agent = { id: f.agent.id, handle: "dev", name: "Dev" };
  void hub.call(paired.machineId, { ...brainTurn(crypto.randomUUID()), agent }).catch(() => {});
  await until(() => runner.sent.some((s) => s.type === "request"));
  const turn = (runner.sent.find((s) => s.type === "request") as Request | undefined)?.agent;
  expect(turn).toMatchObject({ coAuthors: ["Co-authored-by: Dev <noreply@agentes.chat>"] });
});

describe("a command whose computer dropped mid-way (HELD_EXEC_PROTOCOL)", () => {
  const DROPPED =
    "The connection to the computer Build box dropped while this ran: it may have stopped partway or finished, and may have had effects. Check before running it again.";
  const done = { exitCode: 0, stdout: "released 1.2\n", stderr: "" };
  type Exec = Extract<Request, { op: "exec" }>;

  /** A computer whose command runs on: `links()` connects it again, and its asks are kept over all its links. */
  async function computer(options: { protocol?: number; held?: FakeRunnerOptions["exec"]; hub?: MachineHub } = {}) {
    f = await setup({ machines: true });
    const hub = options.hub ?? (f.machineHub as MachineHub);
    const paired = await pair();
    const asks: Exec[] = [];
    const link = async (on = hub, protocol = options.protocol ?? HELD_EXEC_PROTOCOL, hello = {}) => {
      const runner = fakeRunner(on, {
        exec: (req, out) => {
          asks.push(req);
          return req.reattach ? (options.held?.(req, out) ?? done) : "hang";
        },
      });
      await runner.hello(paired.token, { protocol, ...hello });
      return runner;
    };
    const asked = (n: number) => until(() => asks.length >= n, `ask ${n}`);
    const id = paired.machineId;
    const agent = { id: f.agent.id, handle: "dev" };
    return { hub, id, asks, asked, link, provider: createMachineSandboxProvider(hub, agent) };
  }
  const said = (p: Promise<unknown>) => p.then(String, (error: Error) => error.message);

  test("before: it was told it dropped; now the same command is taken over, with nothing it had to be given sent again", async () => {
    const c = await computer({
      held: (_req, out) => {
        out("stdout", "after\n");
        return { ...done, exitCode: 4 };
      },
    });
    const first = await c.link();
    const vault = { keyId: "k1", keys: [] } as never;
    const heard: string[] = [];
    const run = c.provider.execStream?.(
      c.id,
      { command: "make release", timeoutSeconds: 60, approved: true, vault },
      (_stream, chunk) => heard.push(chunk),
    );
    await c.asked(1);
    await first.frame({ type: "output", id: c.asks[0]?.id, stream: "stdout", chunk: "before\n" });
    await first.disconnect({ code: 1006, reason: "" });
    // Paused meanwhile: what already runs is still heard to its end.
    await c.link(c.hub, HELD_EXEC_PROTOCOL, { paused: { paused: true, until: null } });
    expect(await run).toMatchObject({ exitCode: 4, stdout: "released 1.2\n" });
    expect(heard).toEqual(["before\n", "after\n"]);
    expect(c.asks).toHaveLength(2);
    const [start, again] = c.asks;
    expect(start).toMatchObject({ approved: true, vault: { keyId: "k1" } });
    expect(start?.hold).toMatch(/^[0-9a-f-]{36}$/);
    expect(start).not.toHaveProperty("reattach");
    expect(again).toMatchObject({ hold: start?.hold as string, reattach: true });
    expect(again).not.toHaveProperty("vault");
    // Another one is new work there: refused, not sent.
    await expect(c.provider.exec(c.id, { command: "ls", timeoutSeconds: 5 })).rejects.toThrow("paused");
    expect(c.asks).toHaveLength(2);
  });

  test("the process with the socket restarts: another one that asked waits, and asks through the next", async () => {
    const c = await computer();
    const worker = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "worker", rpcPollMs: 10 });
    const next = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "next", rpcPollMs: 10 });
    hubs.push(worker, next);
    const first = await c.link();
    const run = createMachineSandboxProvider(worker, { id: f.agent.id, handle: "dev" }).exec(c.id, {
      command: "make release",
      timeoutSeconds: 60,
    });
    await c.asked(1);
    await c.hub.stop();
    // Another process waits for it: this one stopping leaves it running.
    expect(first.sent.some((s) => s.type === "cancel")).toBe(false);
    await Bun.sleep(1_500);
    await c.link(next);
    expect(await run).toMatchObject({ exitCode: 0, stdout: "released 1.2\n" });
    expect(c.asks.map((a) => a.reattach)).toEqual([undefined, true]);
  }, 15_000);

  test("the process with the socket dies without a word: the computer, back on another, is asked for the command and never told to stop it", async () => {
    let dead = false;
    const c = await computer();
    const wire: PubSub = {
      publish: async (topic, event) => (dead ? undefined : f.pubsub.publish(topic, event)),
      subscribe: (topic, handler) => f.pubsub.subscribe(topic, (event) => (dead ? undefined : handler(event))),
    };
    const db = new Proxy(f.db, {
      get(target, prop) {
        if (dead) throw new Error("this process is dead");
        const value = Reflect.get(target, prop, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    const socket = createMachineHub({ db, pubsub: wire, replicaId: "socket", rpcPollMs: 10 });
    const options = { db: f.db, pubsub: f.pubsub, rpcPollMs: 10, rpcLivenessMs: 50 };
    const worker = createMachineHub({ ...options, replicaId: "worker" });
    const next = createMachineHub({ ...options, replicaId: "next" });
    hubs.push(worker, next);
    const stops: unknown[] = [];
    f.pubsub.subscribe(machineRpcTopic("socket"), (event) => {
      if (event.type === "machine.rpc.cancel") stops.push(event);
    });
    await c.link(socket);
    const run = createMachineSandboxProvider(worker, { id: f.agent.id, handle: "dev" }).exec(c.id, {
      command: "make release",
      timeoutSeconds: 60,
    });
    await c.asked(1);
    dead = true;
    await c.link(next);
    expect(await run).toMatchObject({ exitCode: 0, stdout: "released 1.2\n" });
    expect(c.asks.map((a) => a.reattach)).toEqual([undefined, true]);
    expect(stops).toEqual([]);
  }, 15_000);

  test("a status read just before the drop still says online: the ask that finds it away is made again, and isn't a drop", async () => {
    const asks: (true | "stop" | undefined)[] = [];
    const errors = [
      new MachineDroppedError("box"),
      ...Array.from({ length: 2 }, () => new MachineOfflineError("box", null)),
    ];
    const hub = {
      status: async () => ({ online: true, protocol: HELD_EXEC_PROTOCOL }) as never,
      call: async (_id: string, request: Extract<MachineRequest, { op: "exec" }>) => {
        asks.push(request.reattach);
        const error = errors.shift();
        if (error) throw error;
        return { ...done, timedOut: false } as never;
      },
    } as unknown as Parameters<typeof callCommandThroughDrops>[0];
    const command = { op: "exec" as const, command: "make", timeoutSeconds: 60, stream: false };
    expect(await callCommandThroughDrops(hub, "m1", command)).toMatchObject(done);
    expect(asks).toEqual([undefined, true, true, true]);
    // One that keeps dropping is left at the fourth.
    errors.push(...Array.from({ length: 4 }, () => new MachineDroppedError("box")));
    asks.length = 0;
    await expect(callCommandThroughDrops(hub, "m1", command)).rejects.toBeInstanceOf(MachineDroppedError);
    // The agent may run it again now: the one there is stopped, not left beside it until its hold ends.
    await until(() => asks.length === 5, "the stop");
    expect(asks).toEqual([undefined, true, true, true, "stop"]);
    // Our own server's stops and hand-overs aren't its drops: however many, it goes on. A turn too.
    const ours = () => Array.from({ length: 5 }, () => new MachineDroppedError("box", { serverStop: true }));
    errors.push(...ours());
    asks.length = 0;
    expect(await callCommandThroughDrops(hub, "m1", command)).toMatchObject(done);
    expect(asks).toEqual([undefined, true, true, true, true, true]);
    errors.push(...ours());
    const { op: _, ...turn } = brainTurn();
    expect(await callTurnThroughDrops(hub, "m1", turn)).toMatchObject(done);

    // Canceled right after the drop: the stop that finds it away, or loses its link, is said again too.
    errors.push(new MachineDroppedError("box"), new MachineOfflineError("box", null), new MachineDroppedError("box"));
    asks.length = 0;
    const stop = new AbortController();
    const call = hub.call;
    hub.call = ((...args: Parameters<typeof call>) => {
      stop.abort();
      return call(...args);
    }) as typeof call;
    const canceled = await createMachineSandboxProvider(hub as MachineHub, { id: "a1", handle: "dev" })
      .exec("m1", { command: "make", timeoutSeconds: 60, signal: stop.signal })
      .catch((error: unknown) => error);
    expect(canceled).toMatchObject({ message: "canceled" });
    // It started there: the use of its Vault keys is recorded, unlike a cancel before it was sent.
    expect(keysMayHaveRun(canceled)).toBe(true);
    expect(keysMayHaveRun(new Error("canceled", { cause: new MachineRequestError("canceled", "canceled") }))).toBe(
      false,
    );
    await until(() => asks.length === 4, "the stop, heard");
    expect(asks).toEqual([undefined, "stop", "stop", "stop"]);
  }, 15_000);

  test("a command left by a process that is gone, its computer away at the first ask: waited for, or stopped once given up", async () => {
    const asks: unknown[] = [];
    let away = 1;
    const hub = {
      status: async () => ({ online: true, protocol: HELD_EXEC_PROTOCOL }) as never,
      call: async (_id: string, request: Extract<MachineRequest, { op: "exec" }>) => {
        asks.push(request.reattach);
        if (away-- > 0) throw new MachineOfflineError("box", null);
        return { ...done, timedOut: false } as never;
      },
    } as unknown as Parameters<typeof callCommandThroughDrops>[0];
    const left = { op: "exec", command: "make", timeoutSeconds: 60, stream: false, hold: "h", reattach: true } as const;
    expect(await callCommandThroughDrops(hub, "m1", left)).toMatchObject(done);
    expect(asks).toEqual([true, true]);
    asks.length = 0;
    away = 1;
    await expect(callCommandThroughDrops(hub, "m1", left, { waitMs: 0 })).rejects.toBeInstanceOf(MachineOfflineError);
    await until(() => asks.length === 2, "the stop");
    expect(asks).toEqual([true, "stop"]);
    // One never sent isn't waited for here: nothing of it runs there.
    asks.length = 0;
    away = 1;
    const { reattach: _, ...fresh } = left;
    await expect(callCommandThroughDrops(hub, "m1", fresh)).rejects.toBeInstanceOf(MachineOfflineError);
    expect(asks).toEqual([undefined]);
  }, 15_000);

  test("this process stops with commands that answer calls: each is left with its row, no Vault box in it; an older runner's is ended", async () => {
    const ask = (c: Awaited<ReturnType<typeof computer>>, command: string) =>
      void c.provider
        .exec(c.id, {
          command: "make",
          timeoutSeconds: 60,
          vault: { keyId: "k1", keys: [] } as never,
          answers: { callId: "call-1", label: "run_code bash", command },
        })
        .catch(() => undefined);
    const rows = async () =>
      (await f.db.select().from(schema.machineRpc)).map((r) => ({ status: r.status, ...r.request }));
    const old = await computer({ protocol: HELD_EXEC_PROTOCOL - 1 });
    const older = await old.link();
    ask(old, "make");
    await old.asked(1);
    await old.hub.stop();
    expect(older.sent).toContainEqual({ type: "cancel", id: old.asks[0]?.id as string });
    expect(await rows()).toEqual([]);
    await f.close();

    const c = await computer();
    const runner = await c.link();
    ask(c, "make");
    ask(c, "printf '\0'");
    await c.asked(2);
    expect(c.asks[0]).toMatchObject({ vault: { keyId: "k1" } });
    await c.hub.stop();
    expect(runner.sent.filter((s) => s.type === "cancel")).toEqual([]);
    const kept = await rows();
    // A NUL, which Postgres refuses, loses neither command its row.
    expect(kept.map((r) => r.status)).toEqual(["failed", "failed"]);
    expect(kept.map((r) => (r as { answers?: { command: string } }).answers?.command).sort()).toEqual([
      "make",
      "printf ''",
    ]);
    for (const row of kept) expect(row).not.toHaveProperty("vault");
  }, 20_000);

  test("its status can't be read as it drops: waited for and taken over all the same", async () => {
    const c = await computer();
    const first = await c.link();
    let failing = false;
    const status: MachineHub["status"] = async (...args) => {
      if (failing) throw new Error("the database is restarting");
      return c.hub.status(...args);
    };
    const call: MachineHub["call"] = (...args) =>
      c.hub.call(...args).finally(() => void setTimeout(() => (failing = false), 50));
    const run = createMachineSandboxProvider({ ...c.hub, status, call }, { id: f.agent.id, handle: "dev" }).exec(c.id, {
      command: "make release",
      timeoutSeconds: 60,
    });
    await c.asked(1);
    failing = true;
    await first.disconnect();
    await Bun.sleep(100);
    await c.link();
    expect(await run).toMatchObject({ exitCode: 0, stdout: "released 1.2\n" });
    expect(c.asks.map((a) => a.reattach)).toEqual([undefined, true]);
  }, 15_000);

  test("an older runner: a drop ends it at once in the same words, and no `reattach` ever reaches it", async () => {
    const c = await computer({ protocol: HELD_EXEC_PROTOCOL - 1 });
    const first = await c.link();
    const run = said(c.provider.exec(c.id, { command: "make release", timeoutSeconds: 60 }));
    await c.asked(1);
    await first.disconnect();
    expect(await Promise.race([run, Bun.sleep(900).then(() => "waiting")])).toBe(DROPPED);

    // Its runner went back to an older version while it was waited for: that one would run the command again.
    const back = await c.link(c.hub, HELD_EXEC_PROTOCOL);
    const second = said(c.provider.exec(c.id, { command: "make release", timeoutSeconds: 60 }));
    await c.asked(2);
    await back.disconnect();
    await c.link();
    expect(await second).toBe(DROPPED);
    await expect(
      c.hub.call(c.id, { op: "exec", command: "x", timeoutSeconds: 5, stream: false, hold: "h", reattach: "stop" }),
    ).rejects.toMatchObject({ code: "not_found" });
    expect(c.asks).toHaveLength(2);
  }, 15_000);

  test("not there any more, not back in time, or this server stopping: the first drop stands; its own error is its answer", async () => {
    const command = { op: "exec" as const, command: "make", timeoutSeconds: 60, stream: false };
    const answers = { fail: { code: "not_found", message: "The command stopped on the computer" } };
    const c = await computer({ held: () => answers });
    const cutOne = async (waitMs?: number) => {
      const runner = await c.link();
      const n = c.asks.length;
      const run = callCommandThroughDrops(c.hub, c.id, command, { waitMs }).catch((error: unknown) => error);
      await c.asked(n + 1);
      await runner.disconnect();
      return run;
    };
    const gone = cutOne();
    await c.asked(1);
    await Bun.sleep(50);
    await c.link();
    expect(await gone).toBeInstanceOf(MachineDroppedError);
    expect(await gone).toMatchObject({ message: DROPPED });
    expect(c.asks).toHaveLength(2);
    // Held by the command policy just as the link dropped: that is what the agent must read, not a drop.
    answers.fail = { code: "approval_needed", message: "A person approves it first." };
    const refused = cutOne();
    await c.asked(3);
    await Bun.sleep(50);
    await c.link();
    expect(await refused).toMatchObject({ code: "approval_needed" });

    expect(await cutOne(300)).toMatchObject({ message: DROPPED });

    // Back too late: what still runs there is stopped, as the agent was told it may have.
    const last = await c.link();
    await until(() => c.asks.at(-1)?.reattach === "stop", "the stop");
    const n = c.asks.length;
    const stopping = callCommandThroughDrops(c.hub, c.id, command).catch((error: unknown) => error);
    await c.asked(n + 1);
    await c.hub.stop();
    const error = await Promise.race([stopping, Bun.sleep(900).then(() => "waiting")]);
    expect(error).toMatchObject({ message: DROPPED, serverStop: true });
    // Nobody is left to take it over: it ends with the link.
    expect(last.sent).toContainEqual({ type: "cancel", id: c.asks.at(-1)?.id as string });
  }, 20_000);

  test("canceled while the link is down: canceled at once, and the computer, back by itself, is told to stop it", async () => {
    const c = await computer();
    const first = await c.link();
    const stop = new AbortController();
    const woken: string[] = [];
    const hub = { ...c.hub, wake: async (id: string) => void woken.push(id) };
    const run = said(
      createMachineSandboxProvider(hub, { id: f.agent.id, handle: "dev" }).exec(c.id, {
        command: "make release",
        timeoutSeconds: 60,
        signal: stop.signal,
      }),
    );
    await c.asked(1);
    await first.disconnect();
    await Bun.sleep(100);
    stop.abort(new Error("run canceled"));
    expect(await Promise.race([run, Bun.sleep(500).then(() => "waiting")])).toBe("canceled");
    // Asleep now: nothing wakes it for this.
    const standby = (at: Date | null) =>
      f.db.update(schema.machines).set({ standbyAt: at }).where(eq(schema.machines.id, c.id));
    await standby(new Date());
    await Bun.sleep(1_200);
    expect([c.asks.length, woken]).toEqual([1, []]);
    await standby(null);
    await c.link();
    await until(() => c.asks.length === 2, "the stop");
    expect(c.asks[1]).toMatchObject({ hold: c.asks[0]?.hold as string, reattach: "stop" });
  }, 15_000);
});

describe("links handed over to another process (SHUTDOWN_HANDOVER_MS)", () => {
  const two = async (options: { handsOver?: boolean } = { handsOver: true }) => {
    f = await setup({ machines: true });
    const [a, b] = ["a", "b"].map((replicaId) =>
      createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId, rpcPollMs: 10, ...options }),
    ) as [MachineHub, MachineHub];
    hubs.push(a, b);
    return { a, b };
  };
  test("every link closes within the window, spread, one workspace's apart; each is on the other process, never told away", async () => {
    const { a, b } = await two();
    const { organization: other } = await createOrganization(f.db, f.owner.id, { name: "Two" });
    const said: unknown[] = [];
    for (const org of [f.org.id, other.id])
      f.pubsub.subscribe(orgTopic(org), (event) => {
        if (JSON.stringify(event).includes("machine.status")) said.push(JSON.stringify(event));
      });
    let on = a;
    const all: DialingComputer[] = [];
    for (const orgId of [f.org.id, f.org.id, f.org.id, other.id, other.id])
      all.push(
        await dialingComputer(await pairMachine(deps(), f.owner.id, orgId, { name: "Box", ...RUNNER }), () => on),
      );
    said.length = 0;
    on = b;
    const from = Date.now();
    await a.handOverLinks(1_000);
    const closes = all.flatMap((c) => c.closes).sort((x, y) => x.at - y.at);
    expect(closes.map((c) => c.code)).toEqual(Array(5).fill(1012));
    expect(closes.map((c) => c.orgId === f.org.id)).toEqual([true, false, true, false, true]);
    expect((closes.at(-1)?.at ?? 0) - from).toBeLessThan(1_100);
    for (const [i, c] of closes.entries()) if (i) expect(c.at - (closes[i - 1]?.at ?? 0)).toBeGreaterThan(120);
    await until(() => all.every((c) => b.isLocal(c.id)), "the computers on the other process");
    await a.stop();
    expect(all.flatMap((c) => c.closes)).toHaveLength(5);
    expect(said.filter((event) => String(event).includes('"online":false'))).toEqual([]);
  });

  test("between the close and its next hello it reads reconnecting, by our own doing", async () => {
    const { a, b } = await two();
    const paired = await pair();
    let on: MachineHub | null = a;
    const c = await dialingComputer(paired, () => on);
    on = null;
    await a.handOverLinks(100);
    expect(await b.status(c.id)).toMatchObject({ online: false, maintenance: { kind: "reconnecting", away: true } });
    const [row] = await f.db.select().from(schema.machines);
    expect(row?.disconnects).toMatchObject([SERVER_HANDOVER_CLOSE]);
    // Its tasks get our own stop's long backstop, not the grace of a computer that went away.
    const jobs = await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, "machine.tasks_offline"));
    expect(jobs.find((j) => !("statusOnly" in j.payload))?.nextAttemptAt.getTime()).toBeGreaterThan(
      Date.now() + SERVER_STOP_TASK_GRACE_MS - 5_000,
    );
    // The other process down too: it counts from the next start, as after our stop.
    const now = new Date(Date.now() + 5 * 60_000);
    expect(shownReconnecting(row as MachineRow, now)).toBeNull();
    setServerStartedAt(now.getTime() - 1_000);
    expect(shownReconnecting(row as MachineRow, now)).toMatchObject({ kind: "reconnecting" });
    setServerStartedAt(null);
  });

  test("a computer amid a request that would be cut goes once it ended, or at the window's end; the idle ones first", async () => {
    const { a, b } = await two();
    let on = a;
    const exec = { exec: () => "hang" as const };
    const [short, long, idle] = [
      await dialingComputer(await pair(f.owner.id, "Short"), () => on, exec),
      await dialingComputer(await pair(f.owner.id, "Long"), () => on, exec),
      await dialingComputer(await pair(f.owner.id, "Idle"), () => on),
    ];
    const command = { op: "exec" as const, command: "make", timeoutSeconds: 60, stream: false };
    const quick = a.call(short.id, command);
    const endless = a.call(long.id, command).catch((error: unknown) => error);
    const asked = (c: typeof short) => c.links[0]?.sent.find((s) => s.type === "request") as Request | undefined;
    await until(() => Boolean(asked(short) && asked(long)), "the commands");
    on = b;
    const from = Date.now();
    const gone = a.handOverLinks(900);
    await Bun.sleep(500);
    expect([idle, short, long].map((c) => c.closes.length)).toEqual([1, 0, 0]);
    const data = { exitCode: 0, stdout: "built", stderr: "", timedOut: false };
    await short.links[0]?.frame({ type: "result", id: asked(short)?.id, ok: true, data });
    expect(await quick).toMatchObject({ stdout: "built" });
    await gone;
    const after = (c: typeof short) => (c.closes[0]?.at ?? 0) - from;
    expect(after(short)).toBeGreaterThanOrEqual(500);
    expect(after(short)).toBeLessThan(800);
    expect(after(long)).toBeGreaterThanOrEqual(890);
    expect(after(long)).toBeLessThan(1_300);
    expect(long.closes[0]?.code).toBe(1012);
    // Cut all the same: by our own stop, never the computer's fault.
    expect(await endless).toMatchObject({ name: "MachineDroppedError", serverStop: true });
  });

  test("a held turn and a held command, asked here or by another process, go on through it and end once, over there", async () => {
    for (const from of ["here", "another process"]) {
      const { a, b } = await two();
      const worker = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "worker", rpcPollMs: 10 });
      hubs.push(worker);
      const asker = from === "here" ? a : worker;
      let on = a;
      const c = await dialingComputer(await pair(), () => on, { exec: () => "hang" });
      const asks = (op: string, link: number) =>
        (c.links[link]?.sent ?? []).filter((s): s is Request => s.type === "request" && s.op === op);
      const command = createMachineSandboxProvider(asker, { id: f.agent.id, handle: "dev" }).exec(c.id, {
        command: "make release",
        timeoutSeconds: 60,
      });
      const { op: _, ...turn } = brainTurn();
      const answered = callTurnThroughDrops(asker, c.id, turn);
      await until(() => asks("exec", 0).length + asks("brain.turn", 0).length === 2, "both on the computer");
      on = b;
      const started = Date.now();
      await a.handOverLinks(5_000);
      // Neither holds the hand-over back, and this process goes on stopping before the computer is back.
      expect(Date.now() - started).toBeLessThan(2_000);
      await a.stop();
      await until(() => asks("exec", 1).length + asks("brain.turn", 1).length === 2, "both taken over");
      expect([...asks("exec", 1), ...asks("brain.turn", 1)]).toMatchObject([{ reattach: true }, { reattach: true }]);
      const result = (id: string | undefined, data: unknown) =>
        c.links[1]?.frame({ type: "result", id, ok: true, data });
      await result(asks("exec", 1)[0]?.id, { exitCode: 0, stdout: "released", stderr: "", timedOut: false });
      await result(asks("brain.turn", 1)[0]?.id, { final: { type: "done" } });
      expect(await command).toMatchObject({ exitCode: 0, stdout: "released" });
      expect(await answered).toMatchObject({ final: { type: "done" } });
      expect(c.links.flatMap((l) => l.sent).filter((s) => s.type === "cancel")).toEqual([]);
      expect(c.links).toHaveLength(2);
      for (const hub of hubs.splice(0)) await hub.stop();
      await f.machineHub?.stop();
      await f.close();
    }
    f = await setup({ machines: true });
  }, 20_000);

  test("one that dials back to the stopping process is closed again, taken by neither its row nor the hub", async () => {
    const { a, b } = await two();
    const paired = await pair();
    let on = a;
    const c = await dialingComputer(paired, () => on);
    await a.handOverLinks(100);
    await until(() => c.closes.length >= 3, "its dials");
    expect(c.closes.map((x) => x.code).slice(0, 3)).toEqual([1012, 1012, 1012]);
    expect(a.isLocal(c.id)).toBe(false);
    expect(c.links[1]?.sent).toEqual([]);
    expect((await f.db.select().from(schema.machines))[0]).toMatchObject({ online: false, connectedReplica: null });
    on = b;
    await until(() => b.isLocal(c.id), "the other process");

    // Without the hand-over, one that says hello as the hub stops isn't left online on a process that is gone.
    const late = await pair(f.owner.id, "Late");
    await b.stop();
    const f2 = fakeRunner(b);
    await f2.hello(late.token);
    expect(f2.closed()).toEqual(SERVER_STOP_CLOSE);
    expect(b.isLocal(late.machineId)).toBe(false);
  });

  test("watched ones go last, together, just before the apps' sockets close: nobody watches a computer that is gone", async () => {
    const { a, b } = await two();
    let on = a;
    const boxes: DialingComputer[] = [];
    for (const name of ["Seen", "One", "Seen too", "Two"])
      boxes.push(await dialingComputer(await pair(f.owner.id, name), () => on));
    const [seen, one, seenToo, other] = boxes as [DialingComputer, DialingComputer, DialingComputer, DialingComputer];
    a.setBrowserHooks({ watched: (id) => id === seen.id || id === seenToo.id });
    on = b;
    await a.handOverLinks(800);
    const over = Date.now();
    const at = (c: DialingComputer) => c.closes[0]?.at ?? 0;
    expect(Math.min(at(seen), at(seenToo))).toBeGreaterThan(Math.max(at(one), at(other)) + 100);
    expect(over - Math.min(at(seen), at(seenToo))).toBeLessThan(100);
  });

  test("a link asked over that dials back to where it was: no other is asked over until a computer dials here", async () => {
    const { a, b } = await two();
    let on = a;
    const c = await dialingComputer(await pair(), () => on);
    const other = await dialingComputer(await pair(f.owner.id, "Other"), () => on);
    for (const box of [c, other]) box.upAMinute();
    expect(await b.bringHere(c.id)).toBe(false);
    expect(c.closes).toHaveLength(1);
    await until(() => a.isLocal(c.id), "its dial");
    c.upAMinute();
    expect(await b.bringHere(c.id)).toBe(false);
    expect(await b.bringHere(other.id)).toBe(false);
    expect([c.closes.length, other.closes.length]).toEqual([1, 0]);
    // One dials here: new links come here now.
    on = b;
    await dialingComputer(await pair(f.owner.id, "New"), () => on);
    expect(await b.bringHere(c.id)).toBe(true);
    // About to stop, it asks for none.
    b.askNoMoreLinks();
    expect(await b.bringHere(other.id)).toBe(false);
    expect(other.closes).toEqual([]);
  }, 20_000);

  test("asked for between its close and its next hello, it is waited for; one gone for good isn't", async () => {
    const { a, b } = await two();
    let on: MachineHub | null = a;
    const paired = await pair();
    const c = await dialingComputer(paired, () => on);
    on = null;
    await a.handOverLinks(50);
    const asked = b.bringHere(c.id);
    await Bun.sleep(300);
    on = b;
    await dialingComputer(paired, () => on);
    expect(await asked).toBe(true);
    const never = await pair(f.owner.id, "Never on");
    const from = Date.now();
    expect(await b.bringHere(never.machineId)).toBe(false);
    expect(Date.now() - from).toBeLessThan(1_000);
  });

  test("a link asked over: only with the setting on both sides, once a minute, never from who watches or amid a request", async () => {
    const off = await two({});
    const first = await dialingComputer(await pair(), () => off.a);
    first.upAMinute();
    expect(await off.b.bringHere(first.id)).toBe(false);
    // Nor honoured, when a process with it on asks.
    const asks = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "asks", handsOver: true });
    hubs.push(asks);
    expect(await asks.bringHere(first.id)).toBe(false);
    expect(first.closes).toEqual([]);
    await off.a.stop();
    expect(first.closes.map((x) => x.code)).toEqual([1001]);
    for (const hub of hubs.splice(0)) await hub.stop();
    await f.machineHub?.stop();
    await f.close();

    const { a, b } = await two();
    let on = a;
    let watched = true;
    a.setBrowserHooks({ watched: () => watched });
    const c = await dialingComputer(await pair(), () => on, { exec: () => "hang" });
    on = b;
    // Just connected there.
    watched = false;
    expect(await b.bringHere(c.id)).toBe(false);
    c.upAMinute();
    watched = true;
    expect(await b.bringHere(c.id)).toBe(false);
    watched = false;
    // One without the setting asks for nothing.
    const plain = createMachineHub({ db: f.db, pubsub: f.pubsub, replicaId: "plain" });
    hubs.push(plain);
    expect(await plain.bringHere(c.id)).toBe(false);
    expect(c.closes).toEqual([]);
    const stop = new AbortController();
    const command = a.call(
      c.id,
      { op: "exec", command: "make", timeoutSeconds: 60, stream: false },
      { signal: stop.signal },
    );
    await until(() => c.links[0]?.sent.some((s) => s.type === "request") === true, "the command");
    expect(await b.bringHere(c.id)).toBe(false);
    expect(c.closes).toEqual([]);
    // It ends while another view asks: the link comes, for everyone who asked.
    const asked = [b.bringHere(c.id), b.bringHere(c.id)];
    await Bun.sleep(100);
    stop.abort();
    await command;
    expect(await Promise.all(asked)).toEqual([true, true]);
    expect(b.isLocal(c.id)).toBe(true);
    expect(c.closes.map((x) => x.code)).toEqual([1012]);
    // And back, not within the minute.
    on = a;
    expect(await a.bringHere(c.id)).toBe(false);
    expect(b.isLocal(c.id)).toBe(true);
    c.upAMinute();
    expect(await a.bringHere(c.id)).toBe(true);
  }, 20_000);
});
