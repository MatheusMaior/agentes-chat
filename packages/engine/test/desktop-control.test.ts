import { afterEach, describe, expect, test } from "bun:test";
import {
  createFakeVoiceService,
  DESKTOP_PROTOCOL,
  DESKTOP_SWITCH_PROTOCOL,
  type MachineRequest,
  STREAM_CLOSE,
  STREAM_LIMITS,
  type StreamRequest,
} from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  agentHoldsFor,
  agentLeft,
  authorizeStream,
  BROWSER_SCOPE,
  type BrowserLiveMessage,
  browserHandoffRecipient,
  type CallsEngine,
  CONTROL_GRACE_MS,
  ConflictError,
  callView,
  computerDrivers,
  createBrowserHandoffToolSource,
  createBrowserLive,
  createDesktopControl,
  createDesktopPointers,
  createStreamBroker,
  DESKTOP_SCOPE,
  type DesktopControl,
  desktopPicture,
  desktopStatus,
  drainOutbox,
  endCall,
  expireBrowserHandoffs,
  ForbiddenError,
  finishHandoff,
  grantScopes,
  type MachineCaller,
  type MachineHub,
  type MachineStatus,
  noticeCategoryOf,
  personLeft,
  postPersonMessage,
  type RunnerLink,
  reauthorizeStream,
  recheckStream,
  removePerson,
  renderPush,
  requireBrowserAccess,
  requireComputerDriver,
  type Stream,
  type StreamBroker,
  type StreamInput,
  setAgentHold,
  setOrgStanding,
  setScreenBy,
  startTakeover,
  stopAgentScreen,
  streamClosed,
  ValidationError,
  waitIfPersonInControl,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { pairMachine } from "./machine-fixtures";
import { type FakeSocket, fakeSocket, until } from "./stream-fixtures";

let f: Fixture;
let broker: StreamBroker | undefined;
let control: DesktopControl | undefined;
afterEach(async () => {
  broker?.stop();
  control?.close();
  broker = undefined;
  control = undefined;
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const WATCH: StreamRequest = { kind: "desktop", mode: "watch" };
const CONTROL: StreamRequest = { kind: "desktop", mode: "control" };
const TERMINAL: StreamRequest = { kind: "terminal", cols: 80, rows: 24 };
const deps = () => ({ db: f.db, pubsub: f.pubsub });
const ACCESS = {
  folders: [],
  tools: { claude: false, codex: false, commands: true, browser: true, desktop: true, terminal: true },
};

/** "sign in" makes the agent ask for help on its desktop. */
const reply = (req: ModelRequest) => {
  const last = JSON.stringify(req.messages.at(-1)?.content);
  if (last.includes("tool_result")) return { chunks: ["Ok."] };
  if (last.includes("sign in")) {
    return {
      chunks: [],
      toolUses: [{ name: "desktop_ask_person", input: { instructions: "Sign in to the bank app" } }],
    };
  }
  return { chunks: ["Feito."] };
};

/** The agent's computer as the tools see it: online, serving its browser and desktops. */
const toolHub: MachineCaller = {
  async status(id): Promise<MachineStatus | null> {
    return {
      id,
      orgId: f.org.id,
      name: "Box",
      online: true,
      execAllowed: true,
      os: "linux",
      protocol: DESKTOP_PROTOCOL,
      executors: { browser: { available: true }, desktop: { available: true }, terminal: { available: true } },
      paused: null,
      access: ACCESS,
    } as MachineStatus;
  },
  async call() {
    throw new Error("no runner for the tools in these tests");
  },
};

/**
 * The owner's agent on a Linux computer the owner paired, serving desktops (so its browser runs on its
 * desktop), with this server's stream broker and desktop control. The hub plays the runner: each
 * `stream.open` dials a data socket and says hello; `desktop.session.*` answers as a running desktop.
 */
async function start(options: { recheckMs?: number; callRecheckMs?: number; agent?: boolean } = {}) {
  /** What the hooks saw: each stream part's mode as it started (`ready`) and ended (`closed`). */
  const hooks = { ready: [] as string[], closed: [] as string[] };
  /** The computer's side of each stream: its data socket and what the broker sent there. */
  const runners: { socket: FakeSocket; link: RunnerLink }[] = [];
  f = await setup({
    machines: true,
    reply,
    ...(options.agent ? { toolSources: [createBrowserHandoffToolSource({ machines: { hub: toolHub } })] } : {}),
  });
  const machine = await pairMachine(deps(), f.owner.id, f.org.id, { name: "Box" });
  await f.db
    .update(schema.machines)
    .set({
      protocol: DESKTOP_PROTOCOL,
      online: true,
      lastSeenAt: new Date(),
      access: ACCESS,
      executors: { browser: { available: true }, desktop: { available: true }, terminal: { available: true } },
    })
    .where(eq(schema.machines.id, machine.machineId));
  await f.db.update(schema.agents).set({ machineId: machine.machineId }).where(eq(schema.agents.id, f.agent.id));
  await grantScopes(
    f.db,
    f.org.id,
    f.agent.id,
    [BROWSER_SCOPE, DESKTOP_SCOPE].map((scope) => ({ connectionId: null, scope })),
  );
  const requests: MachineRequest[] = [];
  const hub = {
    isLocal: () => true,
    status: toolHub.status,
    async call(_machineId: string, request: MachineRequest) {
      requests.push(request);
      if (request.op === "desktop.session.status")
        return { running: true, startedAt: "2026-10-24T10:00:00Z", streams: 1 };
      if (request.op !== "stream.open") return {};
      const socket = fakeSocket();
      const link = created.accept(socket.socket);
      runners.push({ socket, link });
      await created.fromRunner(
        link,
        JSON.stringify({ type: "stream.hello", token: machine.token, streamId: request.streamId }),
      );
      return { opened: true };
    },
  } as unknown as MachineHub;
  /** Each pointer sent on: to whom, and the event. */
  const pointed: { to: string; event: unknown }[] = [];
  const pointers = createDesktopPointers({
    viewers: (screenId, machineId) => created.desktopViewers(screenId, machineId),
    send: (viewer, event) => pointed.push({ to: viewer.recording ? "film" : viewer.userId, event }),
  });
  const created = createStreamBroker({
    db: f.db,
    hub,
    authorize: (input) => authorizeStream({ db: f.db, hub }, input),
    onPointer: pointers.person,
    recheck: (stream, soon) => recheckStream(f.db, stream, soon),
    reauthorize: (stream, mode) => reauthorizeStream(f.db, stream, mode),
    onReady: (stream) => hooks.ready.push(modeOf(stream)),
    onClosed: async (stream) => {
      hooks.closed.push(modeOf(stream));
      await streamClosed(f.db, stream);
    },
    limits: {
      ...(options.recheckMs ? { accessRecheckMs: options.recheckMs } : {}),
      ...(options.callRecheckMs ? { callRecheckMs: options.callRecheckMs } : {}),
    },
  });
  broker = created;
  control = createDesktopControl({ db: f.db, pubsub: f.pubsub, hub, streams: created });
  /** A person's viewer, once its stream is ready or refused; `switches`: one that takes its mode changing in place. */
  const opened = async (userId: string, request: StreamRequest, switches = false, more: Partial<StreamInput> = {}) => {
    const viewer = fakeSocket();
    const stream = created.open(viewer.socket, {
      userId,
      orgId: f.org.id,
      agentId: f.agent.id,
      request,
      ...(switches ? { switches } : {}),
      ...more,
    });
    await until(() => stream.runner !== null || viewer.closed !== null, "the stream");
    return { viewer, stream };
  };
  const open = async (userId: string, request: StreamRequest) => (await opened(userId, request)).viewer;
  const setMachine = (values: Partial<typeof schema.machines.$inferInsert>) =>
    f.db.update(schema.machines).set(values).where(eq(schema.machines.id, machine.machineId));
  const systemMode = () =>
    setMachine({
      executors: {
        browser: { available: true },
        desktop: { available: true },
        terminal: { available: true },
        mode: "system",
      },
    });
  return { machine, hub, requests, open, opened, setMachine, systemMode, hooks, runners, pointed, broker: created };
}

const modeOf = (stream: Stream) => (stream.request.kind === "desktop" ? stream.request.mode : "terminal");

/** A member of the workspace in #general who just asked the agent for work (its run is queued, live). */
async function asker(name: string, body = "@dev look at the dashboard") {
  const member = await addMember(f.db, f.org.id, "member", name);
  await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: member.id });
  const message = await postPersonMessage(deps(), member.id, f.org.id, f.general.id, { body });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, message.id));
  return { ...member, runId: run?.id as string };
}

describe("one person in control of the desktop", () => {
  test("taking over makes a desktop handoff: the others' views close (4409) and open again after the hand back", async () => {
    const { open, systemMode } = await start();
    // System mode: admins and the agent's owner drive its computer, so a second person could ask for control.
    await systemMode();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const mine = await open(f.owner.id, WATCH);
    const hers = await open(bia.id, WATCH);
    expect([mine.closed, hers.closed]).toEqual([null, null]);

    const taken = await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop");
    expect(taken).toMatchObject({
      screen: "desktop",
      kind: "takeover",
      status: "active",
      controllerUserId: f.owner.id,
    });
    await until(() => hers.closed !== null, "the hidden view");
    expect(hers.closed?.code).toBe(STREAM_CLOSE.hidden);
    expect(mine.closed).toBeNull();
    // Nobody else sees it, or takes it, while she is in control; she drives it through a control stream.
    expect((await open(bia.id, WATCH)).closed?.code).toBe(STREAM_CLOSE.hidden);
    await expect(startTakeover(deps(), bia.id, f.org.id, f.agent.id, null, "desktop")).rejects.toBeInstanceOf(
      ConflictError,
    );
    const driving = await open(f.owner.id, CONTROL);
    expect(driving.closed).toBeNull();
    expect((await open(bia.id, CONTROL)).closed?.code).toBe(STREAM_CLOSE.hidden);

    // Handed back: control ends (4410, the panel opens a watcher again) and the others watch again.
    await finishHandoff(deps(), f.owner.id, f.org.id, taken.id, { result: "done", note: "signed in" });
    await until(() => driving.closed !== null, "the end of control");
    expect(driving.closed?.code).toBe(STREAM_CLOSE.controlEnded);
    expect((await open(bia.id, WATCH)).closed).toBeNull();
    expect((await open(f.owner.id, CONTROL)).closed?.code).toBe(STREAM_CLOSE.controlEnded);
  });

  test("a member behind the agent's work may watch; control is a shell: 403 on take over, 4403 on control", async () => {
    const { open, systemMode } = await start();
    const caio = await asker("caio");
    expect((await open(caio.id, WATCH)).closed).toBeNull();
    await expect(startTakeover(deps(), caio.id, f.org.id, f.agent.id, null, "desktop")).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect((await open(caio.id, CONTROL)).closed?.code).toBe(STREAM_CLOSE.forbidden);
    expect((await open(caio.id, TERMINAL)).closed?.code).toBe(STREAM_CLOSE.forbidden);

    // Every agent works as the runner's own user: only the person who paired the computer drives it, not an admin.
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    await expect(requireComputerDriver(f.db, bia.id, f.org.id, f.agent.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await open(bia.id, TERMINAL)).closed?.code).toBe(STREAM_CLOSE.forbidden);
    // Each agent its own user: admins and the agent's owner do; a member behind its work still doesn't.
    await systemMode();
    expect(await startTakeover(deps(), bia.id, f.org.id, f.agent.id, null, "desktop")).toMatchObject({
      controllerUserId: bia.id,
    });
    await expect(requireComputerDriver(f.db, caio.id, f.org.id, f.agent.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("system mode, the agent on its owner's plan: the owner and admins who manage agents drive it, nobody else", async () => {
    const { machine, open, systemMode } = await start();
    await systemMode();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    // Caio controls computers (every member here) but doesn't manage agents; Dani is a plain member.
    const caio = await addMember(f.db, f.org.id, "member", "caio");
    const dani = await addMember(f.db, f.org.id, "member", "dani");
    const accountId = crypto.randomUUID();
    await f.db.insert(schema.machineAccounts).values({
      id: accountId,
      orgId: f.org.id,
      machineId: machine.machineId,
      kind: "claude_code",
      label: "Claude Max",
      status: "active",
      createdBy: f.owner.id,
    });
    const onPlan = (plan: boolean) =>
      f.db
        .update(schema.agents)
        .set(plan ? { brain: "claude_code", brainAccountId: accountId } : { brain: "model", brainAccountId: null })
        .where(eq(schema.agents.id, f.agent.id));
    const everyone = (keys: string[]) =>
      f.db
        .update(schema.orgRoles)
        .set({ permissions: keys })
        .where(and(eq(schema.orgRoles.orgId, f.org.id), eq(schema.orgRoles.kind, "everyone")));
    await onPlan(true);
    // The admin drives the whole screen even on the owner's plan (ADR 0059 §8, amended 2026-11-03).
    expect((await requireComputerDriver(f.db, bia.id, f.org.id, f.agent.id)).id).toBe(machine.machineId);
    expect(await desktopStatus({ db: f.db }, bia.id, f.org.id, f.agent.id)).toMatchObject({
      canControl: true,
      controlRefusal: null,
    });
    expect((await open(bia.id, TERMINAL)).closed).toBeNull();
    // A shell reaches the sign-in as the screen does: the owner hears it too.
    expect(
      await f.db
        .select({ userId: schema.notifications.userId })
        .from(schema.notifications)
        .where(and(eq(schema.notifications.orgId, f.org.id), eq(schema.notifications.kind, "desktop_taken"))),
    ).toEqual([{ userId: f.owner.id }]);
    // A member still doesn't.
    await expect(requireComputerDriver(f.db, dani.id, f.org.id, f.agent.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(startTakeover(deps(), dani.id, f.org.id, f.agent.id, null, "desktop")).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    // Controlling computers without managing agents: the owner's plan is still not theirs, only its browser.
    const [base] = await f.db
      .select({ permissions: schema.orgRoles.permissions })
      .from(schema.orgRoles)
      .where(and(eq(schema.orgRoles.orgId, f.org.id), eq(schema.orgRoles.kind, "everyone")));
    await everyone([...(base?.permissions ?? []), "control_computers"]);
    await expect(requireComputerDriver(f.db, caio.id, f.org.id, f.agent.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await desktopStatus({ db: f.db }, caio.id, f.org.id, f.agent.id)).toMatchObject({
      canControl: false,
      controlRefusal: "owner_plan",
    });
    await expect(startTakeover(deps(), caio.id, f.org.id, f.agent.id, null, "desktop")).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    expect((await open(caio.id, TERMINAL)).closed?.code).toBe(STREAM_CLOSE.forbidden);
    expect((await open(f.owner.id, TERMINAL)).closed).toBeNull();
    // Watching shows no shell: they still watch.
    expect((await open(caio.id, WATCH)).closed).toBeNull();
    // Back on the API, no sign-in is lent to its user: they drive it again.
    await onPlan(false);
    expect((await requireComputerDriver(f.db, caio.id, f.org.id, f.agent.id)).id).toBe(machine.machineId);
  });

  test("someone other than the owner takes control of the screen: audited each time, the owner told quietly once a day", async () => {
    const { systemMode } = await start();
    await systemMode();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const takenRows = () =>
      f.db
        .select()
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "desktop.control_taken")));
    const notices = () =>
      f.db
        .select()
        .from(schema.notifications)
        .where(and(eq(schema.notifications.orgId, f.org.id), eq(schema.notifications.kind, "desktop_taken")));
    const takeAndHandBack = async (userId: string) => {
      const taken = await startTakeover(deps(), userId, f.org.id, f.agent.id, null, "desktop");
      await finishHandoff(deps(), userId, f.org.id, taken.id, { result: "done" });
      return taken;
    };

    // The owner's own take over: nothing to tell or record.
    await takeAndHandBack(f.owner.id);
    expect(await takenRows()).toEqual([]);
    expect(await notices()).toEqual([]);

    const first = await takeAndHandBack(bia.id);
    await takeAndHandBack(bia.id);
    const rows = await takenRows();
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      actorType: "person",
      actorId: bia.id,
      targetType: "agent",
      targetId: f.agent.id,
      details: { handoffId: first.id },
    });
    const [notice, ...more] = await notices();
    expect(more).toEqual([]);
    expect(notice).toMatchObject({
      userId: f.owner.id,
      groupKey: `desktop_taken:${f.agent.id}:${new Date().toISOString().slice(0, 10)}`,
      actors: [{ type: "user", id: bia.id }],
      source: { agentId: f.agent.id, screen: "desktop", label: f.agent.name },
    });
    // Inbox only: it never reaches a device.
    expect(noticeCategoryOf("desktop_taken", false)).toBeNull();
  });

  test("a suspended workspace: its views and terminals close at the next check and none opens; on hold they don't", async () => {
    const { open } = await start({ recheckMs: 30 });
    const watching = await open(f.owner.id, WATCH);
    const shell = await open(f.owner.id, TERMINAL);
    expect([watching.closed, shell.closed]).toEqual([null, null]);
    await setOrgStanding(deps(), f.org.id, { state: "suspended", reason: null, notice: "silent" });
    await until(() => watching.closed !== null && shell.closed !== null, "the recheck");
    expect([watching.closed?.code, shell.closed?.code]).toEqual([STREAM_CLOSE.forbidden, STREAM_CLOSE.forbidden]);
    expect((await open(f.owner.id, WATCH)).closed?.code).toBe(STREAM_CLOSE.forbidden);
    // On hold only the agents stop: people still watch what runs.
    await setOrgStanding(deps(), f.org.id, { state: "hold", reason: null, notice: "silent" });
    expect((await open(f.owner.id, WATCH)).closed).toBeNull();
  });

  test("access is checked again while a stream is open; the controller's stream keeps their control alive", async () => {
    const { open } = await start({ recheckMs: 30 });
    const caio = await asker("caio");
    const watching = await open(caio.id, WATCH);
    expect(watching.closed).toBeNull();
    // Their run ended: they are no longer behind the agent's work.
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, caio.runId));
    await until(() => watching.closed !== null, "the recheck");
    expect(watching.closed?.code).toBe(STREAM_CLOSE.forbidden);

    const taken = await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop");
    const driving = await open(f.owner.id, CONTROL);
    const handoff = schema.browserHandoffs;
    await f.db
      .update(handoff)
      .set({ expiresAt: new Date(Date.now() + 5_000) })
      .where(eq(handoff.id, taken.id));
    const deadline = async () =>
      (await f.db.select().from(handoff).where(eq(handoff.id, taken.id)))[0]?.expiresAt.getTime() ?? 0;
    await until(async () => (await deadline()) > Date.now() + 60_000, "the controller's presence");
    expect(driving.closed).toBeNull();
  });
});

/** A live call in #general with these people and the agent in it; a channel has one at a time. */
async function callWith(...people: string[]) {
  await f.db.update(schema.calls).set({ state: "ended" }).where(eq(schema.calls.channelId, f.general.id));
  const [call] = await f.db
    .insert(schema.calls)
    .values({ orgId: f.org.id, channelId: f.general.id, startedByUserId: people[0] })
    .returning();
  if (!call) throw new Error("no call");
  const seat = { orgId: f.org.id, callId: call.id, state: "in" as const };
  await f.db
    .insert(schema.callParticipants)
    .values([
      ...people.map((userId) => ({ ...seat, kind: "person" as const, userId })),
      { ...seat, kind: "agent" as const, agentId: f.agent.id },
    ]);
  return call;
}
const takeFrom = (callId: string, userId = f.owner.id) =>
  startTakeover(deps(), userId, f.org.id, f.agent.id, null, "desktop", false, callId);
const handoffNow = async (id: string) =>
  (await f.db.select().from(schema.browserHandoffs).where(eq(schema.browserHandoffs.id, id)))[0];

describe("control taken from a live call", () => {
  test("the people in the call who may watch it go on watching; nobody outside it, and nobody drives with them", async () => {
    const { opened, open, hub, systemMode } = await start();
    await systemMode();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const eva = await addMember(f.db, f.org.id, "admin", "eva");
    const dani = await addMember(f.db, f.org.id, "member", "dani");
    const call = await callWith(f.owner.id, bia.id, dani.id);
    const film = { preview: true, recording: call.id };
    const views = {
      bia: await open(bia.id, WATCH),
      eva: await open(eva.id, WATCH),
      film: (await opened(f.owner.id, WATCH, false, film)).viewer,
    };

    const taken = await takeFrom(call.id);
    expect(taken).toMatchObject({ status: "active", controllerUserId: f.owner.id, callId: call.id });
    await until(() => views.eva.closed !== null, "the view outside the call");
    expect(views.eva.closed?.code).toBe(STREAM_CLOSE.hidden);
    expect([views.bia.closed, views.film.closed]).toEqual([null, null]);
    // Opened or asked meanwhile, the same: the call's people see it, and only who may watch that computer at all.
    expect((await open(bia.id, WATCH)).closed).toBeNull();
    // The film goes on when who started it isn't in the call any more.
    expect((await opened(eva.id, WATCH, false, film)).viewer.closed).toBeNull();
    expect((await open(eva.id, WATCH)).closed?.code).toBe(STREAM_CLOSE.hidden);
    expect((await open(dani.id, WATCH)).closed?.code).toBe(STREAM_CLOSE.forbidden);
    const other = { preview: true, recording: crypto.randomUUID() };
    expect((await opened(bia.id, WATCH, false, other)).viewer.closed?.code).toBe(STREAM_CLOSE.hidden);
    const seen = async (userId: string) =>
      (await desktopStatus({ db: f.db, hub }, userId, f.org.id, f.agent.id)).controlShared;
    expect([await seen(bia.id), await seen(eva.id), await seen(f.owner.id)]).toEqual([true, false, false]);
    // Seeing isn't driving: one person at a time, and the agent waits.
    expect((await open(bia.id, CONTROL)).closed?.code).toBe(STREAM_CLOSE.hidden);
    await expect(takeFrom(call.id, bia.id)).rejects.toBeInstanceOf(ConflictError);
    const run = await asker("caio");
    const ctx = { orgId: f.org.id, agentId: f.agent.id, runId: run.runId };
    expect((await waitIfPersonInControl(f.db, ctx, f.pubsub, "desktop"))?.data).toMatchObject({ handoffId: taken.id });

    // Out of the call, out of sight at once.
    await personLeft({ ...deps(), voice: createFakeVoiceService() }, call, bia.id);
    await until(() => views.bia.closed !== null, "the view of who left");
    expect(views.bia.closed?.code).toBe(STREAM_CLOSE.hidden);
    expect((await handoffNow(taken.id))?.status).toBe("active");
  });

  test("someone else there who may drive it takes it over from whoever has it: one person at a time, the agent still waits", async () => {
    const { opened, systemMode, setMachine } = await start();
    await setMachine({ protocol: DESKTOP_SWITCH_PROTOCOL });
    await systemMode();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const eva = await addMember(f.db, f.org.id, "admin", "eva");
    const dani = await addMember(f.db, f.org.id, "member", "dani");
    const call = await callWith(f.owner.id, bia.id, dani.id);
    const take = (callId: string, userId: string, from: string) =>
      startTakeover(deps(), userId, f.org.id, f.agent.id, null, "desktop", false, callId, from);
    const taken = await takeFrom(call.id);
    const his = await opened(f.owner.id, CONTROL, true);
    const hers = await opened(bia.id, WATCH, true);
    const run = await asker("caio");
    const ctx = { orgId: f.org.id, agentId: f.agent.id, runId: run.runId };
    await waitIfPersonInControl(f.db, ctx, f.pubsub, "desktop");

    // The rights stay as they are: who may not drive this computer, or isn't in the call, takes it from nobody.
    await expect(take(call.id, dani.id, f.owner.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(take(call.id, eva.id, f.owner.id)).rejects.toMatchObject({ code: "call.not_in" });
    // From someone who doesn't have it (it changed hands meanwhile): whoever has it keeps it.
    await expect(take(call.id, bia.id, dani.id)).rejects.toBeInstanceOf(ConflictError);
    expect((await handoffNow(taken.id))?.controllerUserId).toBe(f.owner.id);

    expect(await take(call.id, bia.id, f.owner.id)).toMatchObject({ id: taken.id, controllerUserId: bia.id });
    await until(() => modeOf(hers.stream) === "control" && modeOf(his.stream) === "watch", "the change of hands");
    expect([his.viewer.closed, hers.viewer.closed]).toEqual([null, null]);
    const agent = (await callView(f.db, call)).participants.find((p) => p.kind === "agent");
    expect(agent?.controlledBy).toBe(bia.id);
    // He no longer has it to hand back, and the run waits on the same turn until she does.
    await expect(finishHandoff(deps(), f.owner.id, f.org.id, taken.id, { result: "done" })).rejects.toBeInstanceOf(
      ConflictError,
    );
    expect(await handoffNow(taken.id)).toMatchObject({ status: "active", runId: run.runId });
    await finishHandoff(deps(), bia.id, f.org.id, taken.id, { result: "done" });
    expect((await handoffNow(taken.id))?.status).toBe("done");
  });

  test("a control taken outside the call is taken over by nobody from it", async () => {
    const { systemMode } = await start();
    await systemMode();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const call = await callWith(f.owner.id, bia.id);
    await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop");
    await expect(
      startTakeover(deps(), bia.id, f.org.id, f.agent.id, null, "desktop", false, call.id, f.owner.id),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  test("anyone in the call takes the agent's screen off, whoever controls it, with no word to its computer", async () => {
    const { requests, systemMode } = await start();
    await systemMode();
    const dani = await addMember(f.db, f.org.id, "member", "dani");
    const eva = await addMember(f.db, f.org.id, "admin", "eva");
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: dani.id });
    const call = await callWith(f.owner.id, dani.id);
    const voice = createFakeVoiceService();
    voice.agentsIn.set(call.id, new Set([f.agent.id]));
    const calls = { ...deps(), voice } as unknown as CallsEngine;
    const seat = and(eq(schema.callParticipants.callId, call.id), eq(schema.callParticipants.agentId, f.agent.id));
    await f.db.update(schema.callParticipants).set({ screenOn: true, screenBy: "ask" }).where(seat);
    const taken = await takeFrom(call.id);
    requests.length = 0;
    await expect(stopAgentScreen(calls, eva.id, f.org.id, call.id, f.agent.id)).rejects.toMatchObject({
      code: "call.not_in",
    });
    expect(voice.shared).toEqual([]);
    await stopAgentScreen(calls, dani.id, f.org.id, call.id, f.agent.id);
    expect(voice.shared).toEqual([{ callId: call.id, agentId: f.agent.id, on: false }]);
    expect((await f.db.select().from(schema.callParticipants).where(seat))[0]?.screenBy).toBe("stopped");
    expect((await handoffNow(taken.id))?.status).toBe("done");
    expect(requests).toEqual([]);
    // Its work going on doesn't put it back; only someone asking to see it does.
    expect(await setScreenBy(f.db, call.id, f.agent.id, "work")).toBe(false);
    expect(await setScreenBy(f.db, call.id, f.agent.id, "ask", true)).toBe(true);
  });

  test("a control taken outside the call stays private, in the call and in its film", async () => {
    const { opened, open, systemMode } = await start();
    await systemMode();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const call = await callWith(f.owner.id, bia.id);
    const hers = await open(bia.id, WATCH);
    const film = (await opened(f.owner.id, WATCH, false, { preview: true, recording: call.id })).viewer;
    const taken = await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop");
    expect(taken).not.toHaveProperty("callId");
    await until(() => hers.closed !== null && film.closed !== null, "the hidden views");
    expect([hers.closed?.code, film.closed?.code]).toEqual([STREAM_CLOSE.hidden, STREAM_CLOSE.hidden]);
    const agent = (await callView(f.db, call)).participants.find((p) => p.kind === "agent");
    expect(agent?.controlledBy).toBeNull();
  });

  test("only by someone in that call, of an agent in it, who may drive that computer today", async () => {
    await start();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const call = await callWith(bia.id);
    // Bia is in it, but only who paired this computer drives it.
    await expect(takeFrom(call.id, bia.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(takeFrom(call.id)).rejects.toMatchObject({ code: "call.not_in" });
    const mine = await callWith(f.owner.id);
    await agentLeft(deps(), mine.id, f.agent.id, new Date());
    await expect(takeFrom(mine.id)).rejects.toMatchObject({ code: "call.agent_not_in_call" });
    await f.db.update(schema.calls).set({ state: "ended" }).where(eq(schema.calls.id, mine.id));
    await expect(takeFrom(mine.id)).rejects.toMatchObject({ code: "call.ended" });
    await expect(
      startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "browser", false, call.id),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(await f.db.select().from(schema.browserHandoffs)).toEqual([]);
  });

  test("someone whose app just joined counts as in the call, before the voice service says they arrived", async () => {
    const { open } = await start();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const call = await callWith(f.owner.id, bia.id);
    await f.db
      .update(schema.callParticipants)
      .set({ state: "joining" })
      .where(and(eq(schema.callParticipants.callId, call.id), eq(schema.callParticipants.kind, "person")));
    expect(await takeFrom(call.id)).toMatchObject({ callId: call.id });
    expect((await open(bia.id, WATCH)).closed).toBeNull();
  });

  test("help the agent asked for in its browser, on the same window, is given from the call's screen, shared", async () => {
    const { machine, opened, systemMode, setMachine } = await start();
    await setMachine({ protocol: DESKTOP_SWITCH_PROTOCOL });
    await systemMode();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const call = await callWith(f.owner.id, bia.id);
    const [ask] = await f.db
      .insert(schema.browserHandoffs)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        machineId: machine.machineId,
        screen: "browser",
        kind: "ask",
        instructions: "Sign in",
        expiresAt: new Date(Date.now() + 60_000),
      })
      .returning();
    const mine = await opened(f.owner.id, WATCH, true);
    const hers = await opened(bia.id, WATCH);
    expect(await takeFrom(call.id)).toMatchObject({ id: ask?.id, status: "active", callId: call.id });
    await until(() => modeOf(mine.stream) === "control", "control");
    expect(hers.viewer.closed).toBeNull();
  });

  test("handed back by itself when the person leaves, the agent leaves or the call ends; everyone hears who is in control", async () => {
    await start();
    const calls = { ...deps(), voice: createFakeVoiceService() };
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const heard: (string | null | undefined)[] = [];
    const off = f.pubsub.subscribe(`channel:${f.general.id}`, (event) => {
      if (event.type !== "call.updated") return;
      const { participants } = event.call as { participants: { kind: string; controlledBy?: string | null }[] };
      heard.push(participants.find((p) => p.kind === "agent")?.controlledBy);
    });
    const over: [string, (call: Awaited<ReturnType<typeof callWith>>) => Promise<unknown>][] = [
      ["the person", (call) => personLeft(calls, call, f.owner.id)],
      ["the agent", (call) => agentLeft(calls, call.id, f.agent.id, new Date())],
      ["the call", (call) => endCall(calls, call.id, "empty")],
    ];
    for (const [what, end] of over) {
      const call = await callWith(f.owner.id, bia.id);
      heard.length = 0;
      const taken = await takeFrom(call.id);
      await until(() => heard.length > 0, "the call's news");
      expect(heard).toEqual([f.owner.id]);
      await end(call);
      expect([what, (await handoffNow(taken.id))?.status]).toEqual([what, "done"]);
    }
    off?.();
  });

  test("a dropped connection keeps control for the grace; back in the call keeps it, the screen left open doesn't", async () => {
    const { opened } = await start();
    const calls = { ...deps(), voice: createFakeVoiceService() };
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    const call = await callWith(f.owner.id, bia.id);
    const taken = await takeFrom(call.id);
    const { stream } = await opened(f.owner.id, CONTROL);
    await personLeft(calls, call, f.owner.id, "dropped");
    expect((await handoffNow(taken.id))?.status).toBe("active");
    const soon = new Date(Date.now() + 5_000);
    const near = () =>
      f.db.update(schema.browserHandoffs).set({ expiresAt: soon }).where(eq(schema.browserHandoffs.id, taken.id));
    await near();
    expect(await recheckStream(f.db, stream)).toBeNull();
    expect((await handoffNow(taken.id))?.expiresAt).toEqual(soon);
    const seat = (state: "in" | "left") =>
      f.db
        .update(schema.callParticipants)
        .set({ state })
        .where(and(eq(schema.callParticipants.callId, call.id), eq(schema.callParticipants.userId, f.owner.id)));
    await seat("in");
    await recheckStream(f.db, stream);
    expect(Number((await handoffNow(taken.id))?.expiresAt)).toBeGreaterThan(Date.now() + CONTROL_GRACE_MS - 10_000);
    // Never back: over with the grace, whatever is still open.
    await seat("left");
    await near();
    await recheckStream(f.db, stream);
    await expireBrowserHandoffs(deps(), new Date(soon.getTime() + 1));
    expect((await handoffNow(taken.id))?.status).toBe("expired");
  });

  test("the person's pointer goes to the others watching, only while in control from the call, and never to the computer", async () => {
    const { opened, setMachine, pointed, runners, broker: streams } = await start();
    await setMachine({
      protocol: DESKTOP_SWITCH_PROTOCOL,
      executors: { desktop: { available: true }, terminal: { available: true }, mode: "system" },
    });
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const call = await callWith(f.owner.id, bia.id);
    const mine = await opened(f.owner.id, WATCH, true);
    await opened(bia.id, WATCH);
    await opened(f.owner.id, WATCH, false, { preview: true, recording: call.id });
    const point = (x: number, act = "move") =>
      streams.fromViewer(mine.stream, JSON.stringify({ type: "pointer", x, y: 0.5, act }));
    point(0.1);
    const taken = await takeFrom(call.id);
    await until(() => modeOf(mine.stream) === "control", "control");
    const sentBefore = runners[0]?.socket.sent.length;
    point(0.2);
    // Too soon after the last one; a click is its own.
    point(0.3);
    point(0.4, "click");
    const event = { type: "call.desktop.pointer", callId: call.id, agentId: f.agent.id, userId: f.owner.id, y: 0.5 };
    const moved = { ...event, x: 0.2, act: "move" };
    const clicked = { ...event, x: 0.4, act: "click" };
    expect(pointed).toEqual([
      { to: bia.id, event: moved },
      { to: "film", event: moved },
      { to: bia.id, event: clicked },
      { to: "film", event: clicked },
    ]);
    expect(runners[0]?.socket.sent.length).toBe(sentBefore as number);
    await finishHandoff(deps(), f.owner.id, f.org.id, taken.id, { result: "done" });
    await until(() => modeOf(mine.stream) === "watch", "the hand back");
    await Bun.sleep(60);
    point(0.6);
    // A control of their own, outside the call, shows nobody where they point.
    await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop");
    await until(() => modeOf(mine.stream) === "control", "control again");
    point(0.7);
    expect(pointed).toHaveLength(4);
    // Nothing of it was a bad frame; one that isn't a point still is.
    expect(mine.viewer.closed).toBeNull();
    point(7);
    expect(mine.viewer.closed as unknown).toMatchObject({ code: STREAM_CLOSE.badRequest });
  });
});

/** The agent shares its screen in the call, or no longer. */
const shares = (callId: string, screenOn: boolean) =>
  f.db
    .update(schema.callParticipants)
    .set({ screenOn })
    .where(and(eq(schema.callParticipants.callId, callId), eq(schema.callParticipants.agentId, f.agent.id)));

describe("an agent's screen shared in a live call", () => {
  const NOT_SHOWN = { code: STREAM_CLOSE.forbidden, reason: "not_shown" };
  /** Someone in #general with no right to the agent's computer. */
  const dani = () => addMember(f.db, f.org.id, "member", "dani");
  const status = (hub: MachineCaller, userId: string, recording?: string) =>
    desktopStatus({ db: f.db, hub }, userId, f.org.id, f.agent.id, false, false, recording);
  /** Work of the agent's under way, in a confidential thread or not; its end. */
  const works = async (confidential: boolean) => {
    const caio = await asker(confidential ? "caio" : "rui", "@dev look at the numbers");
    const [root] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, caio.runId));
    if (!root) throw new Error("no run");
    await f.db.update(schema.agentRuns).set({ status: "running" }).where(eq(schema.agentRuns.id, root.id));
    if (confidential) {
      await f.db.insert(schema.confidentialThreads).values({
        orgId: f.org.id,
        channelId: root.channelId,
        rootMessageId: root.threadRootId as string,
      });
    }
    return () => f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, root.id));
  };

  test("someone there without the right watches it while it is shared, not before, not after; nobody outside that call does", async () => {
    const { open, hub } = await start({ callRecheckMs: 20 });
    const mia = await dani();
    const eva = await addMember(f.db, f.org.id, "member", "eva");
    const joao = await addMember(f.db, f.org.id, "member", "joao");
    const call = await callWith(f.owner.id, mia.id);
    // In another live call, without the agent.
    const [side] = await f.db
      .insert(schema.channels)
      .values({ orgId: f.org.id, name: "side", kind: "channel" })
      .returning();
    const [other] = await f.db
      .insert(schema.calls)
      .values({ orgId: f.org.id, channelId: side?.id as string, startedByUserId: joao.id })
      .returning();
    await f.db.insert(schema.callParticipants).values({
      orgId: f.org.id,
      callId: other?.id as string,
      kind: "person",
      userId: joao.id,
      state: "in",
    });

    // Before: the apps may ask a moment too early, so that refusal is one they try again on.
    expect((await open(mia.id, WATCH)).closed).toEqual(NOT_SHOWN);
    await expect(status(hub, mia.id)).rejects.toBeInstanceOf(ForbiddenError);

    await shares(call.id, true);
    const hers = await open(mia.id, WATCH);
    expect(hers.closed).toBeNull();
    expect(await status(hub, mia.id)).toMatchObject({
      available: true,
      running: true,
      viaCall: true,
      canControl: false,
      handoff: null,
      browserOnDesktop: false,
    });
    for (const out of [eva, joao]) {
      expect((await open(out.id, WATCH)).closed).toEqual({ code: STREAM_CLOSE.forbidden, reason: "forbidden" });
      await expect(status(hub, out.id)).rejects.toBeInstanceOf(ForbiddenError);
    }
    // Whoever has the right keeps exactly what they had.
    expect(await status(hub, f.owner.id)).not.toHaveProperty("viaCall");

    await shares(call.id, false);
    await until(() => hers.closed !== null, "the end of the share");
    expect(hers.closed).toEqual(NOT_SHOWN);
    await expect(status(hub, mia.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  test("the open view closes when they leave, are taken out, the agent leaves, the call ends or they leave the workspace", async () => {
    const { open } = await start({ callRecheckMs: 20 });
    expect(STREAM_LIMITS.callRecheckMs).toBeLessThanOrEqual(2_000);
    const mia = await dani();
    const calls = { ...deps(), voice: createFakeVoiceService() };
    type Call = Awaited<ReturnType<typeof callWith>>;
    const over: [string, (call: Call) => Promise<unknown>][] = [
      ["they left", (call) => personLeft(calls, call, mia.id)],
      ["taken out", (call) => removePerson(calls as unknown as CallsEngine, f.owner.id, f.org.id, call.id, mia.id)],
      ["the agent left", (call) => agentLeft(calls, call.id, f.agent.id, new Date())],
      ["the call ended", (call) => endCall(calls, call.id, "empty")],
      [
        "their account blocked",
        async () => {
          await f.db.update(schema.users).set({ blockedAt: new Date() }).where(eq(schema.users.id, mia.id));
          return () => f.db.update(schema.users).set({ blockedAt: null }).where(eq(schema.users.id, mia.id));
        },
      ],
      [
        "out of the workspace",
        () => f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, mia.id)),
      ],
    ];
    for (const [what, end] of over) {
      const call = await callWith(f.owner.id, mia.id);
      await shares(call.id, true);
      const [hers, owners] = [await open(mia.id, WATCH), await open(f.owner.id, WATCH)];
      expect([what, hers.closed]).toEqual([what, null]);
      const undo = await end(call);
      await until(() => hers.closed !== null, what);
      expect([what, hers.closed]).toEqual([what, NOT_SHOWN]);
      expect((await open(mia.id, WATCH)).closed?.code).toBe(STREAM_CLOSE.forbidden);
      if (typeof undo === "function") await undo();
      expect([what, owners.closed]).toEqual([what, null]);
      broker?.closeWhere(() => true, STREAM_CLOSE.normal);
    }
  });

  test("a guest of a direct call watches it too; someone still on their way in, or in an outside meeting's call, doesn't", async () => {
    const { open } = await start();
    const mia = await dani();
    const call = await callWith(f.owner.id, mia.id);
    await shares(call.id, true);
    const seat = and(eq(schema.callParticipants.callId, call.id), eq(schema.callParticipants.userId, mia.id));
    await f.db.update(schema.callParticipants).set({ guest: true }).where(seat);
    expect((await open(mia.id, WATCH)).closed).toBeNull();
    await f.db.update(schema.callParticipants).set({ state: "joining" }).where(seat);
    expect((await open(mia.id, WATCH)).closed).toEqual(NOT_SHOWN);
    await f.db.update(schema.callParticipants).set({ state: "in" }).where(seat);
    await f.db.insert(schema.callMeetings).values({
      orgId: f.org.id,
      callId: call.id,
      agentId: f.agent.id,
      platform: "meet",
      byUserId: f.owner.id,
      state: "in",
    });
    expect((await open(mia.id, WATCH)).closed).toEqual({ code: STREAM_CLOSE.forbidden, reason: "forbidden" });
  });

  test("they only watch: control, the terminal, the pictures, the browser and what it keeps running stay refused", async () => {
    const { opened, open, hub, setMachine, broker: streams } = await start();
    await setMachine({ protocol: DESKTOP_SWITCH_PROTOCOL });
    const mia = await dani();
    const call = await callWith(f.owner.id, mia.id);
    await shares(call.id, true);
    // Asked as a full screen whose mode may change: open as a card's, which starts nothing and never drives.
    const { viewer, stream } = await opened(mia.id, WATCH, true);
    expect([viewer.closed, stream.preview, streams.switches(stream)]).toEqual([null, true, false]);
    for (const request of [CONTROL, TERMINAL]) {
      expect((await open(mia.id, request)).closed).toEqual({ code: STREAM_CLOSE.forbidden, reason: "forbidden" });
    }
    await expect(takeFrom(call.id, mia.id)).rejects.toBeInstanceOf(ForbiddenError);
    const at = [mia.id, f.org.id, f.agent.id] as const;
    await expect(desktopPicture({ db: f.db, hub }, ...at)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(requireBrowserAccess(f.db, ...at)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(agentHoldsFor(deps(), ...at)).rejects.toBeInstanceOf(ForbiddenError);
    // Someone there drives it: the call goes on watching, and hears nothing of what was asked of them.
    const taken = await takeFrom(call.id);
    expect(viewer.closed).toBeNull();
    expect(await status(hub, mia.id)).toMatchObject({ controlShared: true, handoff: null });
    await finishHandoff(deps(), f.owner.id, f.org.id, taken.id, { result: "done" });
    // Taken outside the call, it is that person's alone.
    await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop");
    await until(() => viewer.closed !== null, "the hidden view");
    expect(viewer.closed?.code).toBe(STREAM_CLOSE.hidden);
    viewer.closed = null;
    streams.close(stream);
    await until(
      async () => (await f.db.select().from(schema.auditLog)).some((a) => a.action === "desktop.watched"),
      "the audit",
    );
    const [seen] = (await f.db.select().from(schema.auditLog)).filter((a) => a.action === "desktop.watched");
    expect(seen).toMatchObject({ actorId: mia.id, details: { callId: call.id } });
  });

  test("work in a confidential thread hides it from them alone, until it ends; other work hides nothing", async () => {
    const { open, hub } = await start({ callRecheckMs: 20 });
    const mia = await dani();
    const call = await callWith(f.owner.id, mia.id);
    await shares(call.id, true);
    const [hers, owners] = [await open(mia.id, WATCH), await open(f.owner.id, WATCH)];
    const ordinary = await works(false);
    await Bun.sleep(80);
    expect([hers.closed, owners.closed]).toEqual([null, null]);
    await ordinary();
    const done = await works(true);
    await until(() => hers.closed !== null, "the confidential work");
    expect(hers.closed).toEqual(NOT_SHOWN);
    expect((await open(mia.id, WATCH)).closed).toEqual(NOT_SHOWN);
    expect(await status(hub, mia.id)).toMatchObject({ available: false, reason: "busy_elsewhere", viaCall: true });
    expect(owners.closed).toBeNull();
    expect((await open(f.owner.id, WATCH)).closed).toBeNull();
    expect(await status(hub, f.owner.id)).toMatchObject({ available: true });
    await done();
    expect((await open(mia.id, WATCH)).closed).toBeNull();
    expect(await status(hub, mia.id)).toMatchObject({ available: true });
  });

  test("a right of their own that ends while they are in the call leaves them the call's view, which ends with the share", async () => {
    const { opened } = await start({ recheckMs: 60, callRecheckMs: 20 });
    const caio = await asker("caio");
    const call = await callWith(f.owner.id, caio.id);
    await shares(call.id, true);
    const { viewer, stream } = await opened(caio.id, WATCH);
    expect(stream.viaCall).toBeUndefined();
    await f.db.update(schema.agentRuns).set({ status: "done" }).where(eq(schema.agentRuns.id, caio.runId));
    await until(() => stream.viaCall === call.id, "the recheck");
    expect(stream.preview).toBe(true);
    expect(viewer.closed).toBeNull();
    await shares(call.id, false);
    await until(() => viewer.closed !== null, "the end of the share");
    expect(viewer.closed).toEqual(NOT_SHOWN);
  });

  test("the film started by someone without the right shows what the call sees, also once they left it", async () => {
    const { opened, hub } = await start({ callRecheckMs: 20 });
    const mia = await dani();
    const call = await callWith(mia.id, f.owner.id);
    const film = async (recording = call.id) =>
      (await opened(mia.id, WATCH, false, { preview: true, recording })).viewer;
    expect((await film()).closed).toEqual(NOT_SHOWN);
    await shares(call.id, true);
    const on = await film();
    expect(on.closed).toBeNull();
    expect(await status(hub, mia.id, call.id)).toMatchObject({ available: true, running: true });
    // An outside meeting's page is no call's film.
    expect((await film(crypto.randomUUID())).closed?.code).toBe(STREAM_CLOSE.forbidden);
    await personLeft({ ...deps(), voice: createFakeVoiceService() }, call, mia.id);
    await Bun.sleep(80);
    expect(on.closed).toBeNull();
    await shares(call.id, false);
    await until(() => on.closed !== null, "the end of the share");
  });
});

describe("the agents' computers by role (ADR 0085 §12): none, the browser, the whole computer", () => {
  /** Sets `everyone`'s keys; a role holding `keys` for `userId`. */
  const everyone = (keys: string[]) =>
    f.db
      .update(schema.orgRoles)
      .set({ permissions: keys })
      .where(and(eq(schema.orgRoles.orgId, f.org.id), eq(schema.orgRoles.kind, "everyone")));
  const giveRole = async (userId: string, keys: string[]) => {
    const [role] = await f.db
      .insert(schema.orgRoles)
      .values({ orgId: f.org.id, name: `role-${keys.join("-")}`, position: 1, permissions: keys })
      .returning();
    await f.db.insert(schema.organizationMemberRoles).values({ orgId: f.org.id, userId, roleId: role?.id ?? "" });
  };
  const ownedBy = (userId: string | null) =>
    f.db.update(schema.agents).set({ ownerUserId: userId }).where(eq(schema.agents.id, f.agent.id));
  const BASE = ["post", "create_channels", "talk_to_agents", "assign_work", "pair_computers", "edit_wiki"];

  test("a role with every agent's browser only: the browser and its requests, never the screen, control or terminal", async () => {
    const { open, systemMode, setMachine } = await start();
    await systemMode();
    const caio = await addMember(f.db, f.org.id, "member", "caio");
    await giveRole(caio.id, ["control_browsers"]);
    expect((await requireBrowserAccess(f.db, caio.id, f.org.id, f.agent.id)).admin).toBe(true);
    expect(await desktopStatus({ db: f.db }, caio.id, f.org.id, f.agent.id)).toMatchObject({
      available: false,
      reason: "browser_only",
      canControl: false,
      controlRefusal: "role",
      // The browser's frames are what they see: never the screen it runs on.
      browserOnDesktop: false,
    });
    await expect(requireComputerDriver(f.db, caio.id, f.org.id, f.agent.id)).rejects.toThrow(
      "not their whole computer",
    );
    expect((await open(caio.id, WATCH)).closed?.code).toBe(STREAM_CLOSE.forbidden);
    expect((await open(caio.id, CONTROL)).closed?.code).toBe(STREAM_CLOSE.forbidden);
    expect((await open(caio.id, TERMINAL)).closed?.code).toBe(STREAM_CLOSE.forbidden);
    await expect(startTakeover(deps(), caio.id, f.org.id, f.agent.id, null, "desktop")).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    // The browser is theirs to take, on its own page: the screen it runs on stays out of reach.
    const taken = await startTakeover(deps(), caio.id, f.org.id, f.agent.id);
    expect(taken.screen).toBe("browser");
    expect((await open(caio.id, CONTROL)).closed?.code).toBe(STREAM_CLOSE.forbidden);
    await finishHandoff(deps(), caio.id, f.org.id, taken.id, { result: "done" });
    // A computer whose screen is switched off has none to keep from them: no "browser only".
    await setMachine({ access: { ...ACCESS, tools: { ...ACCESS.tools, desktop: false } } });
    expect(await desktopStatus({ db: f.db }, caio.id, f.org.id, f.agent.id)).toMatchObject({
      reason: "not_allowed",
      controlRefusal: null,
    });
  });

  test("who has the agent's browser alone keeps it while the call shows its screen, and sees the screen on the tile", async () => {
    const { open, hub } = await start({ callRecheckMs: 20 });
    const [caio, dani] = [
      await addMember(f.db, f.org.id, "member", "caio"),
      await addMember(f.db, f.org.id, "member", "dani"),
    ];
    await giveRole(caio.id, ["control_browsers"]);
    const status = (userId: string) => desktopStatus({ db: f.db, hub }, userId, f.org.id, f.agent.id);
    const before = await status(caio.id);
    expect(before).toMatchObject({ available: false, reason: "browser_only" });
    const call = await callWith(f.owner.id, caio.id);
    await shares(call.id, true);
    expect((await open(caio.id, WATCH)).closed).toBeNull();
    const shown = await status(caio.id);
    expect(shown).toMatchObject({ available: true, running: true, reason: "browser_only", controlRefusal: "role" });
    expect(shown).toMatchObject({ canControl: false, handoff: null, browserOnDesktop: false });
    // Only who has nothing else of that computer is told so.
    expect(shown).not.toHaveProperty("viaCall");
    expect((await open(caio.id, CONTROL)).closed?.code).toBe(STREAM_CLOSE.forbidden);
    await shares(call.id, false);
    expect(await status(caio.id)).toEqual(before);
    // The agent's owner whose roles give them no computer at all, not even its browser, has the call alone.
    await everyone(BASE);
    await ownedBy(dani.id);
    const theirs = await callWith(f.owner.id, dani.id);
    await shares(theirs.id, true);
    expect(await status(dani.id)).toMatchObject({ available: true, viaCall: true });
  });

  test("a role with the whole computer drives every agent's screen and terminal", async () => {
    const { open, systemMode } = await start();
    await systemMode();
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await everyone(BASE);
    await giveRole(bia.id, ["control_computers"]);
    expect(await desktopStatus({ db: f.db }, bia.id, f.org.id, f.agent.id)).toMatchObject({ canControl: true });
    expect((await open(bia.id, WATCH)).closed).toBeNull();
    expect((await open(bia.id, TERMINAL)).closed).toBeNull();
    // Asked for help on the screen when the agent has no owner who may.
    await ownedBy(null);
    expect(await computerDrivers(f.db, f.org.id, f.agent.id)).toContain(bia.id);
  });

  test("everyone's level bounds what is a person's own: their agent, their requests, the computer they connected", async () => {
    const { open, systemMode, setMachine } = await start();
    await systemMode();
    const dani = await addMember(f.db, f.org.id, "member", "dani");
    await ownedBy(dani.id);
    // The default, what any member could do before: the whole computer of their own agent.
    expect((await requireComputerDriver(f.db, dani.id, f.org.id, f.agent.id)).id).toBeTruthy();
    expect(await computerDrivers(f.db, f.org.id, f.agent.id)).toEqual([dani.id]);
    expect(await browserHandoffRecipient({ db: f.db }, f.org.id, null, f.agent.id)).toBe(dani.id);

    // The browser only: its page and its requests, not the screen.
    await everyone([...BASE, "own_browsers"]);
    expect((await requireBrowserAccess(f.db, dani.id, f.org.id, f.agent.id)).owns).toBe(true);
    expect(await desktopStatus({ db: f.db }, dani.id, f.org.id, f.agent.id)).toMatchObject({
      reason: "browser_only",
      controlRefusal: "role",
    });
    expect((await open(dani.id, TERMINAL)).closed?.code).toBe(STREAM_CLOSE.forbidden);
    expect(await computerDrivers(f.db, f.org.id, f.agent.id)).not.toContain(dani.id);
    expect(await browserHandoffRecipient({ db: f.db }, f.org.id, null, f.agent.id)).toBe(dani.id);

    // None: not even the browser or a request, on their own agent; the workspace's owner still has it all.
    await everyone(BASE);
    await expect(requireBrowserAccess(f.db, dani.id, f.org.id, f.agent.id)).rejects.toThrow(
      "don't give you the agents' computers",
    );
    await expect(desktopStatus({ db: f.db }, dani.id, f.org.id, f.agent.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(startTakeover(deps(), dani.id, f.org.id, f.agent.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await open(dani.id, WATCH)).closed?.code).toBe(STREAM_CLOSE.forbidden);
    expect(await browserHandoffRecipient({ db: f.db }, f.org.id, null, f.agent.id)).toBeNull();
    expect((await requireComputerDriver(f.db, f.owner.id, f.org.id, f.agent.id)).id).toBeTruthy();
    expect((await open(f.owner.id, TERMINAL)).closed).toBeNull();

    // A computer they connected, off system mode, is theirs only with the whole computer too.
    await setMachine({ pairedByUserId: dani.id, executors: { desktop: { available: true } } });
    await expect(requireComputerDriver(f.db, dani.id, f.org.id, f.agent.id)).rejects.toBeInstanceOf(ForbiddenError);
    await everyone([...BASE, "own_computers"]);
    expect((await requireComputerDriver(f.db, dani.id, f.org.id, f.agent.id)).id).toBeTruthy();
  });
});

describe("a desktop stream's mode changes in place (ADR 0058 §17)", () => {
  const sentText = (s: FakeSocket) => s.sent.filter((x): x is string => typeof x === "string");
  const MODE = (mode: string) => JSON.stringify({ type: "mode", mode });

  test("taking control turns the holder's own watching stream into control on the same sockets, handing back turns it back; each part is a stream of its own for the hooks", async () => {
    const { opened, setMachine, runners, hooks, broker: b } = await start();
    await setMachine({ protocol: DESKTOP_SWITCH_PROTOCOL });
    const { viewer, stream } = await opened(f.owner.id, WATCH, true);
    // Before any of the computer's bytes, the viewer hears that this socket stays when the mode changes.
    expect(viewer.sent).toEqual([MODE("watch")]);
    const runner = runners[0] as (typeof runners)[number];
    await until(() => hooks.ready.length === 1, "the watching part");

    const taken = await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop");
    await until(() => sentText(runner.socket).includes(MODE("control")), "the switch to the computer");
    expect(stream.request).toEqual(CONTROL);
    expect([viewer.closed, runner.socket.closed]).toEqual([null, null]);
    // Until the viewer took it, what it sends is its old session's: none of it reaches the computer.
    const before = runner.socket.sent.length;
    b.fromViewer(stream, Uint8Array.of(3, 1, 0, 0, 0, 0, 5, 0, 3, 32));
    expect(runner.socket.sent.length).toBe(before);
    // The computer marks where its old session ends; the viewer gets the mark, takes it, and its bytes flow again.
    await b.fromRunner(runner.link, MODE("control"));
    expect(viewer.sent.at(-1)).toBe(MODE("control"));
    b.fromViewer(stream, MODE("control"));
    b.fromViewer(stream, Uint8Array.of(82, 70, 66));
    expect(runner.socket.sent.at(-1)).toEqual(Uint8Array.of(82, 70, 66));
    // The watching part ended for the hooks (its audit), and control started (screening, where it is on).
    await until(() => hooks.ready.length === 2, "the control part");
    expect(hooks).toEqual({ ready: ["watch", "control"], closed: ["watch"] });

    await finishHandoff(deps(), f.owner.id, f.org.id, taken.id, { result: "done", note: "signed in" });
    await until(() => sentText(runner.socket).includes(MODE("watch")), "the switch back");
    expect(stream.request).toEqual(WATCH);
    expect(viewer.closed).toBeNull();
    await until(() => hooks.ready.length === 3, "the watching part again");
    expect(hooks).toEqual({ ready: ["watch", "control", "watch"], closed: ["watch", "control"] });
    const streamed = async () =>
      (await f.db.select().from(schema.auditLog).where(eq(schema.auditLog.targetId, f.agent.id)))
        .map((a) => a.action)
        .filter((action) => action.startsWith("desktop."))
        .sort();
    await until(async () => (await streamed()).length === 2, "the audit");
    expect(await streamed()).toEqual(["desktop.controlled", "desktop.watched"]);
  });

  test("an older computer (protocol 29) or a viewer that didn't ask: control ends with 4410 and the panel opens again, as before; nothing changes mode", async () => {
    const { opened, setMachine, runners } = await start();
    const old = await opened(f.owner.id, WATCH, true);
    expect(old.viewer.sent).toEqual([]);
    const taken = await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop");
    const driving = await opened(f.owner.id, CONTROL, true);
    await finishHandoff(deps(), f.owner.id, f.org.id, taken.id, { result: "done" });
    await until(() => driving.viewer.closed !== null, "the end of control");
    expect(driving.viewer.closed?.code).toBe(STREAM_CLOSE.controlEnded);
    expect(old.stream.request).toEqual(WATCH);

    await setMachine({ protocol: DESKTOP_SWITCH_PROTOCOL });
    const plain = await opened(f.owner.id, WATCH);
    await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop");
    await Bun.sleep(50);
    expect(plain.viewer.sent).toEqual([]);
    expect(plain.stream.request).toEqual(WATCH);
    expect(runners.flatMap((r) => sentText(r.socket))).toEqual(runners.map(() => '{"type":"stream.ready"}'));
  });

  test("someone else taking control still hides the view (4409); a switch the person may not have now is refused", async () => {
    const { opened, setMachine, systemMode } = await start();
    await setMachine({ protocol: DESKTOP_SWITCH_PROTOCOL });
    await systemMode();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const hers = await opened(bia.id, WATCH, true);
    const mine = await opened(f.owner.id, WATCH, true);
    await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop");
    await until(() => hers.viewer.closed !== null, "the hidden view");
    expect(hers.viewer.closed?.code).toBe(STREAM_CLOSE.hidden);
    await until(() => mine.stream.request.kind === "desktop" && mine.stream.request.mode === "control", "control");

    // Control is new work: never for a held agent, nor without the desktop's own handoff in the person's name.
    const stream = mine.stream;
    await setAgentHold(f.db, f.org.id, f.agent.id, { held: true, reason: "Review" });
    expect(await reauthorizeStream(f.db, stream, "control")).toEqual({ refused: STREAM_CLOSE.refused, reason: "held" });
    await setAgentHold(f.db, f.org.id, f.agent.id, { held: false, reason: null });
    expect(await reauthorizeStream(f.db, { ...stream, userId: bia.id }, "control")).toEqual({
      refused: STREAM_CLOSE.hidden,
      reason: "someone_in_control",
    });
    expect(await reauthorizeStream(f.db, stream, "watch")).toBeNull();
  });

  test("control refused for a switch leaves the stream watching; the panel opens again by itself if it still thinks so", async () => {
    const { opened, setMachine, runners, broker: b } = await start();
    await setMachine({ protocol: DESKTOP_SWITCH_PROTOCOL });
    const { viewer, stream } = await opened(f.owner.id, WATCH, true);
    // No handoff in the person's name: nothing to control.
    b.switchWhere((s) => s.id === stream.id, "control");
    await Bun.sleep(50);
    expect(stream.request).toEqual(WATCH);
    expect(viewer.closed).toBeNull();
    expect(sentText((runners[0] as (typeof runners)[number]).socket)).toEqual(['{"type":"stream.ready"}']);
  });
});

describe("the browser and the desktop show one window", () => {
  test("a take over of either hides both views, blocks the other's take over, and the agent's tools wait", async () => {
    const { open } = await start();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const live = createBrowserLive({
      db: f.db,
      pubsub: f.pubsub,
      hub: { isLocal: () => true, call: async () => ({}) } as unknown as MachineHub,
    });
    const card: BrowserLiveMessage[] = [];
    const { stop: stopCard } = await live.watch({ userId: bia.id, send: (m) => card.push(m) }, f.org.id, f.agent.id);
    const desktopView = await open(bia.id, WATCH);
    const message = await postPersonMessage(deps(), f.owner.id, f.org.id, f.general.id, { body: "@dev check it" });
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, message.id));
    const ctx = { orgId: f.org.id, agentId: f.agent.id, runId: run?.id as string };

    // The browser's take over (over the card) hides the desktop too.
    const browser = await startTakeover(live.handoffDeps, f.owner.id, f.org.id, f.agent.id);
    expect(browser.screen).toBe("browser");
    await until(() => desktopView.closed !== null, "the hidden desktop");
    expect(desktopView.closed?.code).toBe(STREAM_CLOSE.hidden);
    await expect(startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop")).rejects.toMatchObject({
      code: "handoff.same_window",
    });
    expect((await waitIfPersonInControl(f.db, ctx, f.pubsub, "desktop"))?.data).toMatchObject({
      handoffId: browser.id,
    });
    await finishHandoff(live.handoffDeps, f.owner.id, f.org.id, browser.id, { result: "done" });

    // The desktop's take over hides the browser's card (CDP frames) the same way.
    const desktop = await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop");
    await until(
      () => card.some((m) => m.type === "browser.status" && m.hidden && m.handoff?.screen === "desktop"),
      "the hidden card",
    );
    await expect(startTakeover(live.handoffDeps, f.owner.id, f.org.id, f.agent.id)).rejects.toMatchObject({
      code: "handoff.same_window",
    });
    expect((await waitIfPersonInControl(f.db, ctx, f.pubsub))?.data).toMatchObject({ handoffId: desktop.id });
    // The one in control of that desktop sees the card in control too: what they do there reaches the page.
    expect(await live.sendInput(f.owner.id, f.org.id, f.agent.id, [{ kind: "text", text: "a" }])).toMatchObject({
      refused: false,
    });
    expect(await live.sendInput(bia.id, f.org.id, f.agent.id, [{ kind: "text", text: "a" }])).toMatchObject({
      refused: true,
    });
    await finishHandoff(deps(), f.owner.id, f.org.id, desktop.id, { result: "done" });
    await until(() => card.at(-1)?.type === "browser.status" && !(card.at(-1) as { hidden: boolean }).hidden);
    stopCard();
    live.close();
  });

  test("helping in the browser on its window: who may drive the computer drives the whole screen, audited; who may only use the browser watches it", async () => {
    const { opened, setMachine, systemMode } = await start();
    await setMachine({ protocol: DESKTOP_SWITCH_PROTOCOL });
    await systemMode();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    const isMode = (s: Stream, mode: string) => s.request.kind === "desktop" && s.request.mode === mode;
    const taken = () =>
      f.db
        .select()
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "desktop.control_taken")));

    // The owner's own: their watching turns to control on the same sockets, and back with the hand back.
    const mine = await opened(f.owner.id, WATCH, true);
    const own = await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id);
    expect(own.screen).toBe("browser");
    await until(() => isMode(mine.stream, "control"), "the owner's control");
    expect(mine.viewer.closed).toBeNull();
    await finishHandoff(deps(), f.owner.id, f.org.id, own.id, { result: "done" });
    await until(() => isMode(mine.stream, "watch"), "the owner watching again");
    expect(await taken()).toEqual([]);

    // An admin who may drive it: the same, and the owner's log says so.
    const hers = await opened(bia.id, WATCH, true);
    const helped = await startTakeover(deps(), bia.id, f.org.id, f.agent.id);
    await until(() => isMode(hers.stream, "control"), "her control");
    expect(await reauthorizeStream(f.db, hers.stream, "control")).toBeNull();
    expect((await taken()).map((r) => r.details)).toEqual([{ machineId: helped.machineId, handoffId: helped.id }]);
    await finishHandoff(deps(), bia.id, f.org.id, helped.id, { result: "done" });
    await until(() => isMode(hers.stream, "watch"), "her watching again");

    // Off system mode the computer is the owner's alone: she helps in the page, and her view stays watching.
    await setMachine({ executors: { browser: { available: true }, desktop: { available: true } } });
    const page = await startTakeover(deps(), bia.id, f.org.id, f.agent.id);
    await Bun.sleep(50);
    expect(isMode(hers.stream, "watch")).toBe(true);
    expect(await reauthorizeStream(f.db, hers.stream, "control")).toEqual({
      refused: STREAM_CLOSE.forbidden,
      reason: "forbidden",
    });
    expect(await taken()).toHaveLength(1);
    await finishHandoff(deps(), bia.id, f.org.id, page.id, { result: "done" });
  });

  test("a browser that doesn't run on the desktop (its switch off) keeps the two screens apart", async () => {
    const { setMachine } = await start();
    await setMachine({ access: { ...ACCESS, tools: { ...ACCESS.tools, desktop: false } } });
    await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id);
    const ctx = { orgId: f.org.id, agentId: f.agent.id, runId: "none" };
    expect(await waitIfPersonInControl(f.db, ctx, f.pubsub, "desktop")).toBeNull();
  });
});

describe("the agent asks for help on its desktop", () => {
  test("desktop_ask_person goes only to who may drive the computer, with a push that says where it opens", async () => {
    await start({ agent: true });
    // The agent's owner is an admin who didn't pair the computer; Caio asks for the work.
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
    await asker("caio", "@dev sign in please");
    await drainOutbox(f.db, f.handlers);
    const [h] = await f.db.select().from(schema.browserHandoffs);
    expect(h).toMatchObject({ screen: "desktop", kind: "ask", status: "pending", requestedForUserId: f.owner.id });
    const [card] = await f.db
      .select()
      .from(schema.messages)
      .where(and(eq(schema.messages.orgId, f.org.id), eq(schema.messages.id, h?.id as string)));
    expect(card?.meta).toMatchObject({ bodyCode: "desktop_handoff", browserHandoff: { screen: "desktop" } });
    const notified = await f.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.groupKey, `browser_handoff:${h?.id}`));
    expect(notified.map((n) => n.userId)).toEqual([f.owner.id]);
    expect(notified[0]?.source).toMatchObject({ handoffId: h?.id, screen: "desktop" });
    expect(
      renderPush("pt-BR", { kind: "browser_handoff", waiting: true, actorName: "Dev", screen: "desktop" }),
    ).toEqual({
      title: "Dev precisa de você no computador",
      // "a computer" alone would read as the agent's own: a laptop, where the screen is helped.
      body: "Abra o agentes.chat num notebook para ajudar.",
    });
  });

  test("several may drive it: the card stays in the conversation when one of them is in it, else goes to the asker's DM", async () => {
    const { systemMode } = await start({ agent: true });
    // System mode, no owner: the person who paired the computer (older) and an admin both drive it; only the admin
    // is in #general.
    await systemMode();
    await f.db.update(schema.agents).set({ ownerUserId: null }).where(eq(schema.agents.id, f.agent.id));
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, userId: bia.id });
    await f.db
      .delete(schema.channelMembers)
      .where(and(eq(schema.channelMembers.channelId, f.general.id), eq(schema.channelMembers.userId, f.owner.id)));
    expect(await computerDrivers(f.db, f.org.id, f.agent.id)).toEqual([f.owner.id, bia.id]);
    await postPersonMessage(deps(), bia.id, f.org.id, f.general.id, { body: "@dev sign in please" });
    await drainOutbox(f.db, f.handlers);
    const [h] = await f.db.select().from(schema.browserHandoffs);
    const [card] = await f.db
      .select({ channelId: schema.messages.channelId })
      .from(schema.messages)
      .where(eq(schema.messages.id, h?.id as string));
    expect(card?.channelId).toBe(f.general.id);
    const [notice] = await f.db
      .select()
      .from(schema.notifications)
      .where(
        and(eq(schema.notifications.groupKey, `browser_handoff:${h?.id}`), eq(schema.notifications.userId, bia.id)),
      );
    expect(notice?.source).toMatchObject({ channelId: f.general.id, messageId: h?.id });
  });

  test("several may drive it and none is in the conversation or asked: no DM opens with one of them, all get the card in the channel administrators read", async () => {
    const { systemMode } = await start({ agent: true });
    await systemMode();
    await f.db.update(schema.agents).set({ ownerUserId: null }).where(eq(schema.agents.id, f.agent.id));
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    await f.db
      .delete(schema.channelMembers)
      .where(and(eq(schema.channelMembers.channelId, f.general.id), eq(schema.channelMembers.userId, f.owner.id)));
    // Caio, who asks, leaves the workspace before the run asks: he can't be asked, and no driver is in #general.
    const caio = await asker("caio", "@dev sign in please");
    await f.db.delete(schema.channelMembers).where(eq(schema.channelMembers.userId, caio.id));
    await f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, caio.id));
    expect((await computerDrivers(f.db, f.org.id, f.agent.id)).sort()).toEqual([f.owner.id, bia.id].sort());
    await drainOutbox(f.db, f.handlers);
    const [h] = await f.db.select().from(schema.browserHandoffs);
    const [card] = await f.db
      .select({ channelId: schema.messages.channelId })
      .from(schema.messages)
      .where(eq(schema.messages.id, h?.id as string));
    expect(card?.channelId).toBe(f.general.id);
    expect(await f.db.select().from(schema.channels).where(eq(schema.channels.kind, "dm"))).toEqual([]);
    const notified = await f.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.groupKey, `browser_handoff:${h?.id}`));
    expect(notified.map((n) => n.userId).sort()).toEqual([f.owner.id, bia.id].sort());
    for (const n of notified)
      expect(n.source).toMatchObject({
        channelId: f.general.id,
        messageId: h?.id,
        handoffId: h?.id,
        agentId: f.agent.id,
        screen: "desktop",
      });
  });

  test("who is asked: the owner when they may drive it, else everyone who may; nobody on a computer nobody paired", async () => {
    const { setMachine, systemMode } = await start();
    const bia = await addMember(f.db, f.org.id, "admin", "bia");
    // A plain member never drives it, in system mode either.
    await addMember(f.db, f.org.id, "member", "caio");
    await f.db.update(schema.agents).set({ ownerUserId: bia.id }).where(eq(schema.agents.id, f.agent.id));
    expect(await computerDrivers(f.db, f.org.id, f.agent.id)).toEqual([f.owner.id]);
    await systemMode();
    expect(await computerDrivers(f.db, f.org.id, f.agent.id)).toEqual([bia.id]);
    await f.db.update(schema.agents).set({ ownerUserId: null }).where(eq(schema.agents.id, f.agent.id));
    expect((await computerDrivers(f.db, f.org.id, f.agent.id)).sort()).toEqual([f.owner.id, bia.id].sort());
    await setMachine({ pairedByUserId: null, executors: { desktop: { available: true } } });
    expect(await computerDrivers(f.db, f.org.id, f.agent.id)).toEqual([]);
  });
});

describe("the desktop's REST and keep-alive", () => {
  test("its state for whoever may watch: control for who drives the computer, held, and nothing to turn on or off", async () => {
    const { hub, requests, setMachine } = await start();
    const rest = { db: f.db, hub, streams: broker };
    const caio = await asker("caio");
    const owner = await desktopStatus(rest, f.owner.id, f.org.id, f.agent.id);
    expect(owner).toEqual({
      available: true,
      reason: null,
      detail: null,
      running: true,
      startedAt: "2026-10-24T10:00:00Z",
      controllerUserId: null,
      controlShared: false,
      handoff: null,
      viewers: 0,
      canControl: true,
      controlRefusal: null,
      held: false,
      browserOnDesktop: true,
    });
    expect(await desktopStatus(rest, caio.id, f.org.id, f.agent.id)).toMatchObject({
      canControl: false,
      controlRefusal: "pairer",
      held: false,
      browserOnDesktop: true,
    });
    expect(new Set(requests.map((r) => r.op))).toEqual(new Set(["desktop.session.status"]));

    // Held, the agent or its workspace: people still watch.
    await setAgentHold(f.db, f.org.id, f.agent.id, { held: true, reason: "Review" });
    expect(await desktopStatus(rest, f.owner.id, f.org.id, f.agent.id)).toMatchObject({ available: true, held: true });
    await setAgentHold(f.db, f.org.id, f.agent.id, { held: false, reason: null });
    await setOrgStanding(deps(), f.org.id, { state: "hold", reason: null, notice: "silent" });
    expect(await desktopStatus(rest, f.owner.id, f.org.id, f.agent.id)).toMatchObject({ held: true });
    await setOrgStanding(deps(), f.org.id, { state: "active", reason: null, notice: "silent" });
    expect(await desktopStatus(rest, f.owner.id, f.org.id, f.agent.id)).toMatchObject({ held: false });

    const outsider = await addMember(f.db, f.org.id, "member", "zed");
    await expect(desktopStatus(rest, outsider.id, f.org.id, f.agent.id)).rejects.toBeInstanceOf(ForbiddenError);

    // Switched off on the computer: not available, and why.
    await setMachine({ access: { ...ACCESS, tools: { ...ACCESS.tools, desktop: false } } });
    expect(await desktopStatus(rest, f.owner.id, f.org.id, f.agent.id)).toMatchObject({
      available: false,
      reason: "not_allowed",
      running: false,
      browserOnDesktop: false,
    });
  });

  test("whether the agent's browser runs on this screen, so its browser card shows it (ADR 0058 §7)", async () => {
    const { hub } = await start();
    const rest = { db: f.db, hub, streams: broker };
    expect(await desktopStatus(rest, f.owner.id, f.org.id, f.agent.id)).toMatchObject({ browserOnDesktop: true });
    // A mission has its browser on another computer: that one's frames, not this screen.
    const other = await pairMachine(deps(), f.owner.id, f.org.id, { name: "Other" });
    await f.db.insert(schema.missions).values({
      orgId: f.org.id,
      threadRootId: crypto.randomUUID(),
      channelId: f.general.id,
      agentId: f.agent.id,
      machineId: other.machineId,
      title: "t",
      goal: "g",
      status: "active",
      mainSessionId: "s",
    });
    await f.db.update(schema.agents).set({ browserMachineId: other.machineId }).where(eq(schema.agents.id, f.agent.id));
    expect(await desktopStatus(rest, f.owner.id, f.org.id, f.agent.id)).toMatchObject({
      available: true,
      browserOnDesktop: false,
    });
    await f.db.update(schema.agents).set({ browserMachineId: null }).where(eq(schema.agents.id, f.agent.id));
    // The computer offline: nothing to show, so no screen in the card.
    const offline = { ...hub, status: async () => null } as unknown as MachineHub;
    expect(await desktopStatus({ ...rest, hub: offline }, f.owner.id, f.org.id, f.agent.id)).toMatchObject({
      available: false,
      reason: "offline",
      browserOnDesktop: false,
    });
  });

  test("asked while a view of the computer is open: the computer is wanted, and wakes from standby (ADR 0161)", async () => {
    const { hub, machine } = await start();
    const wanted: string[] = [];
    const wake = async (machineId: string, why: string) => {
      wanted.push(`${machineId}:${why}`);
    };
    const asleep = {
      ...hub,
      status: async (id: string) => ({ ...(await toolHub.status(id)), kind: "managed", online: false, standby: true }),
      wake,
    } as unknown as MachineCaller;
    expect(await desktopStatus({ db: f.db, hub: asleep }, f.owner.id, f.org.id, f.agent.id)).toMatchObject({
      available: false,
      reason: "offline",
    });
    expect(wanted).toEqual([`${machine.machineId}:view`]);
    // Awake and watched, it stays wanted.
    const awake = { ...hub, wake } as unknown as MachineCaller;
    expect(await desktopStatus({ db: f.db, hub: awake }, f.owner.id, f.org.id, f.agent.id)).toMatchObject({
      available: true,
    });
    expect(wanted).toEqual([`${machine.machineId}:view`, `${machine.machineId}:view`]);
  });

  test("a browser card's view of the screen is audited as watching, marked as the card's", async () => {
    const { machine } = await start();
    const viewer = fakeSocket();
    const stream = broker?.open(viewer.socket, {
      userId: f.owner.id,
      orgId: f.org.id,
      agentId: f.agent.id,
      request: WATCH,
      preview: true,
    });
    if (!stream) throw new Error("no broker");
    await until(() => stream.runner !== null, "the card's stream");
    broker?.close(stream);
    const watched = () =>
      f.db
        .select()
        .from(schema.auditLog)
        .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "desktop.watched")));
    await until(async () => (await watched()).length === 1, "the audit");
    expect((await watched())[0]?.details).toMatchObject({ machineId: machine.machineId, preview: true });
  });

  test("an open desktop handoff keeps its desktop running", async () => {
    const { requests } = await start();
    expect(await control?.keepAlive()).toBe(0);
    await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop");
    expect(await control?.keepAlive()).toBe(1);
    expect(requests.at(-1)).toMatchObject({ op: "desktop.session.start", agent: { id: f.agent.id, handle: "dev" } });
    expect(await control?.keepAlive()).toBe(0);
  });
});

test("system mode is believed from a computer's first hello, and only from one that has said so since", async () => {
  f = await setup({ machines: true });
  const hub = f.machineHub as MachineHub;
  const say = async (token: string, mode?: string) => {
    const conn = hub.open({ send() {}, close() {} });
    await hub.message(
      conn,
      JSON.stringify({
        type: "hello",
        token,
        version: "0.1.0",
        protocol: DESKTOP_PROTOCOL,
        os: "linux",
        arch: "x64",
        hostname: "box",
        workspace: "/srv/agents",
        exec: true,
        desktop: { available: true, width: 1280, height: 800 },
        terminal: { available: true },
        ...(mode ? { mode } : {}),
      }),
    );
    await hub.close(conn);
  };
  const modeOf = async (machineId: string) =>
    (await f.db.select().from(schema.machines).where(eq(schema.machines.id, machineId)))[0]?.executors?.mode ?? null;

  const system = await pairMachine(deps(), f.owner.id, f.org.id, { name: "Server" });
  await say(system.token, "system");
  await say(system.token, "system");
  expect(await modeOf(system.machineId)).toBe("system");
  // Back to single-user: from then on a hello saying otherwise is the agents' own code talking.
  await say(system.token);
  await say(system.token, "system");
  expect(await modeOf(system.machineId)).toBeNull();

  const laptop = await pairMachine(deps(), f.owner.id, f.org.id, { name: "Laptop" });
  await say(laptop.token);
  await say(laptop.token, "system");
  await say(laptop.token, "nonsense");
  expect(await modeOf(laptop.machineId)).toBeNull();
});

test("a stream whose session ended is refused on the recheck, before anything else is read", async () => {
  f = await setup();
  const stream = { sessionToken: "ended-session-token", userId: f.owner.id, orgId: f.org.id, agentId: f.agent.id };
  expect(await recheckStream(f.db, stream as unknown as Parameters<typeof recheckStream>[1])).toEqual({
    refused: STREAM_CLOSE.forbidden,
    reason: "signed_out",
  });
});

describe("a picture of an agent's screen", () => {
  /** The computer as a picture sees it: `running` says whether its screen runs. */
  const pictureHub = (running: boolean, fails = false) => {
    const ops: string[] = [];
    const hub: MachineCaller = {
      status: toolHub.status,
      call: (async (_id: string, request: MachineRequest) => {
        ops.push(request.op);
        if (request.op === "desktop.session.status") return { running, streams: 0 };
        if (fails) throw new Error("no capture");
        return {
          data: "anBlZw==",
          width: 1280,
          height: 800,
          screen: { width: 1280, height: 800 },
          region: null,
          marks: [],
        };
      }) as MachineCaller["call"],
    };
    return { hub, ops };
  };
  const ask = (hub: MachineCaller, userId: string) => desktopPicture({ db: f.db, hub }, userId, f.org.id, f.agent.id);

  test("whoever may watch gets a recent JPEG; others asking soon after share it, and it counts as watching once", async () => {
    await start();
    const { hub, ops } = pictureHub(true);
    expect(await ask(hub, f.owner.id)).toMatchObject({
      picture: { data: "anBlZw==", width: 1280, height: 800 },
      reason: null,
    });
    await ask(hub, f.owner.id);
    expect(ops).toEqual(["desktop.session.status", "desktop.capture"]);
    const audits = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.targetId, f.agent.id), eq(schema.auditLog.action, "desktop.watched")));
    expect(audits).toHaveLength(1);
    expect(audits[0]?.details).toMatchObject({ picture: true, seconds: 0 });
  });

  test("everyone asking at once shares one capture, and each of them counts as watching", async () => {
    await start();
    const admin = await addMember(f.db, f.org.id, "admin", "bia");
    const { hub, ops } = pictureHub(true);
    const [mine, theirs] = await Promise.all([ask(hub, f.owner.id), ask(hub, admin.id)]);
    expect(theirs).toEqual(mine);
    expect(ops).toEqual(["desktop.session.status", "desktop.capture"]);
    const audits = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.targetId, f.agent.id), eq(schema.auditLog.action, "desktop.watched")));
    expect(audits.map((a) => a.actorId).sort()).toEqual([f.owner.id, admin.id].sort());
  });

  test("a screen that isn't running stays off: no capture is asked of the computer", async () => {
    await start();
    const { hub, ops } = pictureHub(false);
    expect(await ask(hub, f.owner.id)).toEqual({ picture: null, reason: "stopped" });
    expect(ops).toEqual(["desktop.session.status"]);
  });

  test("a person who can't watch gets no picture", async () => {
    await start();
    const member = await addMember(f.db, f.org.id, "member", "dani");
    const { hub, ops } = pictureHub(true);
    await expect(ask(hub, member.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect(ops).toEqual([]);
  });

  test("while someone is in control, nobody else sees it, a kept picture included", async () => {
    await start();
    const admin = await addMember(f.db, f.org.id, "admin", "bia");
    const { hub, ops } = pictureHub(true);
    await ask(hub, admin.id);
    await startTakeover(deps(), f.owner.id, f.org.id, f.agent.id, null, "desktop");
    expect(await ask(hub, admin.id)).toEqual({ picture: null, reason: "hidden" });
    expect(ops).toEqual(["desktop.session.status", "desktop.capture"]);
  });

  test("a capture that fails is no picture, not an error", async () => {
    await start();
    expect(await ask(pictureHub(true, true).hub, f.owner.id)).toEqual({ picture: null, reason: "unavailable" });
  });
});
