import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import type { MachineReplies, MachineRequest } from "@agenteschat/adapters";
import { and, eq, schema } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  afterDeviceAccessDecided,
  changeSessionDevices,
  createDeviceToolSource,
  type DeviceToolDeps,
  decideDeviceAccess,
  drainOutbox,
  expireCodeSessionRequests,
  grantScopes,
  insertMessage,
  type MachineCaller,
  type MachineHub,
  MachineRequestError,
  openDeviceWaits,
  postPersonMessage,
  receiveMachineUpload,
  shareSavedFile,
  type ToolContext,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";
import { connectedComputer, fakeRunner, pairMachine, RUNNER } from "./machine-fixtures";

/**
 * The device tools in a code session (ADR 0215 §18, §6): the session's phones come first and its only one may go
 * unnamed, a phone its agent uses joins it, a recording or screenshot comes with the reply as the phone's capture, a
 * path is read in the session's worktree on its computer, and the owner is asked once for the whole session.
 */

let f: Fixture;
afterEach(async () => {
  await f?.machineHub?.stop();
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d, 0x49, 0x48, 0x44, 0x52]);
const MP4 = new Uint8Array([0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70]);
const WORKTREE = ".worktrees/c-1a2b3c4d";
const lastText = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);

/**
 * Ana's agent @dev on its own computer (Build box), Sam with his MacBook (online) reaching a Pixel 8 only Sam may use.
 * The device tools' hub answers `phone.*` itself (`answer`) and passes everything else to the real hub.
 */
async function world(options: { reply?: (req: ModelRequest) => { chunks: string[]; toolUses?: never[] } } = {}) {
  const devDeps = {} as DeviceToolDeps;
  f = await setup({
    machines: true,
    reply: (options.reply as never) ?? (() => ({ chunks: ["ok"] })),
    toolSources: [createDeviceToolSource(devDeps)],
  });
  const box = await connectedComputer(f);
  const sam = await addMember(f.db, f.org.id, "member", "Sam Rivera");
  const rui = await addMember(f.db, f.org.id, "member", "Rui");
  const mac = await pairMachine({ db: f.db, pubsub: f.pubsub }, sam.id, f.org.id, {
    name: "Sam's MacBook",
    ...RUNNER,
    os: "darwin",
  });
  const runner = fakeRunner(f.machineHub as MachineHub, {
    async push(req, bytes, name) {
      await receiveMachineUpload(
        { db: f.db, artifacts: f.artifactDeps, pubsub: f.pubsub },
        {
          uploadId: req.uploadId,
          machineId: mac.machineId,
          name,
          contentType: "",
          sha256: createHash("sha256").update(bytes).digest("hex"),
          body: bytes,
        },
      );
    },
  });
  await runner.hello(mac.token);
  let serial = 0;
  const phone = async (name: string, values: Partial<typeof schema.machinePhones.$inferInsert> = {}) => {
    const [row] = await f.db
      .insert(schema.machinePhones)
      .values({
        orgId: f.org.id,
        machineId: mac.machineId,
        platform: "android",
        serial: `R5CT${++serial}`,
        name,
        model: name,
        osVersion: "15",
        ownerUserId: sam.id,
        lastSeenAt: new Date(),
        ...values,
      })
      .returning();
    if (!row) throw new Error("no phone");
    return row;
  };
  const pixel = await phone("Pixel 8");
  const asked: MachineRequest[] = [];
  let answer: (req: MachineRequest) => unknown = () => ({});
  const real = f.machineHub as MachineHub;
  const hub: MachineCaller = {
    status: (id) => real.status(id),
    call: (async (id: string, req: MachineRequest) => {
      if (!req.op.startsWith("phone.")) return real.call(id, req as never);
      asked.push(req);
      return answer(req);
    }) as MachineCaller["call"],
  };
  Object.assign(devDeps, {
    db: f.db,
    machines: { hub },
    pubsub: f.pubsub,
    artifacts: f.artifactDeps,
    publicUrl: "http://localhost:3000",
  });
  await grantScopes(f.db, f.org.id, f.agent.id, [{ connectionId: null, scope: "drive:write" }]);
  return {
    sam,
    rui,
    box: box.paired.machineId,
    mac,
    runner,
    phone,
    pixel,
    asked,
    answer: (fn: (req: MachineRequest) => unknown) => {
      answer = fn;
    },
  };
}
type World = Awaited<ReturnType<typeof world>>;

const everyone = (phoneId: string) =>
  f.db.update(schema.machinePhones).set({ audienceMode: "everyone" }).where(eq(schema.machinePhones.id, phoneId));

/** Dev's code session on `machineId`, with the owner and `people` in its conversation. */
async function codeSession(machineId: string, people: string[] = []) {
  const [channel] = await f.db
    .insert(schema.channels)
    .values({
      orgId: f.org.id,
      name: `code-${crypto.randomUUID().slice(0, 8)}`,
      kind: "code",
      visibility: "private",
      createdByUserId: f.owner.id,
    })
    .returning();
  const channelId = channel?.id ?? "";
  const root = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: { type: "person", userId: f.owner.id },
    body: "Code session",
  });
  await f.db
    .insert(schema.channelMembers)
    .values([
      ...[...new Set([f.owner.id, ...people])].map((userId) => ({ orgId: f.org.id, channelId, userId })),
      { orgId: f.org.id, channelId, agentId: f.agent.id, autoReply: true },
    ]);
  const [row] = await f.db
    .insert(schema.codeSessions)
    .values({
      orgId: f.org.id,
      channelId,
      rootMessageId: root.id,
      agentId: f.agent.id,
      machineId,
      repo: "acme/app",
      repoDir: "repos/acme/app",
      title: "Fix the login",
      branch: "agentes/dev/fix-login-1a2b",
      worktreePath: WORKTREE,
      worktreeState: "ready",
      createdBy: f.owner.id,
    })
    .returning();
  if (!row) throw new Error("no session");
  return row;
}
type Session = Awaited<ReturnType<typeof codeSession>>;

/**
 * A run of Dev's for `as` in `channelId`, at work, with the tool context its executor gives it: in a session (`session`)
 * its own agent's place there (`place`: on that computer, or none with why).
 */
async function runCtx(
  channelId: string,
  as: string,
  session?: { id: string; place: { machineId: string; cwd: string } | null; unavailable?: string },
): Promise<ToolContext> {
  const trigger = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId,
    author: { type: "person", userId: as },
    body: "@dev check it on the phone",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId,
      threadRootId: trigger.id,
      triggerMessageId: trigger.id,
      trigger: "mention",
      hop: 1,
      status: "running",
      startedAt: new Date(),
    })
    .returning();
  if (!run) throw new Error("no run");
  return {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId,
    threadRootId: run.threadRootId,
    triggerMessageId: trigger.id,
    ...(session ? { codeSession: session } : {}),
  };
}

/** The context of a run of Dev's in session `s`, its place on `machineId`. */
const inSession = (s: Session, as: string, machineId: string | null = s.machineId) =>
  runCtx(s.channelId, as, { id: s.id, place: machineId ? { machineId, cwd: WORKTREE } : null });

const call = async (ctx: ToolContext, name: string, input: Record<string, unknown>) => {
  const outcome = await f.tools?.invoke(ctx, { toolUseId: crypto.randomUUID(), name, input });
  if (outcome?.type !== "result") throw new Error(`expected a result, got ${outcome?.type}`);
  return outcome.output;
};

const devicesOf = async (s: Session) =>
  (await f.db.select().from(schema.codeSessions).where(eq(schema.codeSessions.id, s.id)))[0]?.devices ?? [];

const screenshots = (w: World) => {
  w.runner.files.set(".agentes/phone/shot.png", PNG);
  w.answer((req) =>
    req.op === "phone.screenshot"
      ? ({ path: ".agentes/phone/shot.png", width: 1080, height: 2400 } satisfies MachineReplies["phone.screenshot"])
      : {},
  );
};

describe("naming a phone in a session", () => {
  test("the session's phones match first; its only one may go unnamed; with several, the tool asks which", async () => {
    const w = await world();
    const pro = await w.phone("Pixel 8 Pro");
    for (const p of [w.pixel, pro]) await everyone(p.id);
    screenshots(w);
    const s = await codeSession(w.box);
    await changeSessionDevices({ db: f.db }, f.org.id, s.id, { add: pro.id, by: { type: "person", id: f.owner.id } });
    const ctx = await inSession(s, f.owner.id);
    const serial = () => (w.asked.at(-1) as { serial?: string } | undefined)?.serial;

    // "pixel 8" is the Pixel 8 in the workspace, but the session's Pixel 8 Pro here.
    expect((await call(ctx, "phone_screenshot", { phone: "pixel 8" })).data).toMatchObject({ phoneId: pro.id });
    expect(serial()).toBe(pro.serial);
    expect((await call(ctx, "phone_screenshot", {})).data).toMatchObject({ phoneId: pro.id });
    // A name only the workspace has still reaches it.
    const other = await w.phone("Galaxy S25", { audienceMode: "everyone" });
    expect((await call(ctx, "phone_screenshot", { phone: "galaxy" })).data).toMatchObject({ phoneId: other.id });
    // Outside the session, the workspace's names as before; nothing unnamed.
    const plain = await runCtx(f.general.id, f.owner.id);
    expect((await call(plain, "phone_screenshot", { phone: "pixel 8" })).data).toMatchObject({ phoneId: w.pixel.id });
    const unnamed = await call(plain, "phone_screenshot", {});
    expect(unnamed).toMatchObject({ isError: true, data: { code: "device.not_found" } });

    // Two in the session (Galaxy joined it when used there): name one.
    expect((await devicesOf(s)).map((d) => d.phoneId)).toEqual([pro.id, other.id]);
    const before = w.asked.length;
    expect(await call(ctx, "phone_screenshot", {})).toEqual({
      content: 'Name the phone: this session shows "Pixel 8 Pro" and "Galaxy S25".',
      isError: true,
      data: { code: "device.not_found" },
    });
    expect(w.asked).toHaveLength(before);
  });

  test("every phone tool takes `phone` as optional, in one schema, and its title says the phone when it isn't named", async () => {
    await world();
    const ctx = await runCtx(f.general.id, f.owner.id);
    const tools = await createDeviceToolSource({ db: f.db } as DeviceToolDeps).tools(ctx);
    const phoneTools = tools.filter((t) => t.name.startsWith("phone_") || t.name.startsWith("simulator_"));
    expect(phoneTools.map((t) => t.name).sort()).toEqual([
      "phone_flow",
      "phone_install",
      "phone_launch",
      "phone_logs",
      "phone_record",
      "phone_repair",
      "phone_screenshot",
      "simulator_start",
      "simulator_stop",
    ]);
    for (const def of phoneTools) {
      const schemaOf = def.inputSchema as { required?: string[]; properties: Record<string, { description?: string }> };
      expect(schemaOf.required ?? []).not.toContain("phone");
      expect(schemaOf.properties.phone?.description).toBe(
        "The phone, by its name as computer_status lists it (or its model). In a code session that shows exactly one phone, leave it out.",
      );
    }
    const title = (name: string, input: Record<string, unknown>) =>
      phoneTools.find((t) => t.name === name)?.describe?.(input)?.title;
    expect(title("phone_screenshot", {})).toBe("Take a screenshot of the phone");
    expect(title("phone_record", { phone: " " })).toBe("Record the phone's screen");
    expect(title("phone_launch", { phone: "Pixel 8", app: "com.acme.app" })).toBe("Open com.acme.app on Pixel 8");
  });
});

describe("a phone its agent uses joins the session", () => {
  test("a use that went through adds it and says so; taken out or with four already, the answer says why", async () => {
    const w = await world();
    await everyone(w.pixel.id);
    screenshots(w);
    const s = await codeSession(w.box);
    const ctx = await inSession(s, f.owner.id);
    const joined = await call(ctx, "phone_screenshot", { phone: "Pixel 8" });
    expect(joined.content).toEndWith(
      '\n"Pixel 8" now shows in this session, beside the conversation, to the people here who may see its screen.',
    );
    expect(joined.data).toMatchObject({ phoneId: w.pixel.id });
    expect(await devicesOf(s)).toEqual([
      { phoneId: w.pixel.id, addedBy: { type: "agent", id: f.agent.id }, at: expect.any(String) },
    ]);
    // Already there: nothing to say.
    expect((await call(ctx, "phone_screenshot", {})).content).not.toContain("now shows in this session");

    // A person took it out: the agent's use leaves it out, and says so.
    await changeSessionDevices({ db: f.db }, f.org.id, s.id, { remove: w.pixel.id, by: f.owner.id });
    const out = await call(await inSession(s, f.owner.id), "phone_screenshot", { phone: "Pixel 8" });
    expect(out.content).toEndWith('\nA person took "Pixel 8" out of this session, so it doesn\'t show here.');
    expect((await devicesOf(s)).find((d) => d.phoneId === w.pixel.id)?.removed).toBeTruthy();

    // Four shown: a fifth isn't added.
    for (const name of ["A", "B", "C", "D"]) {
      const p = await w.phone(`Tablet ${name}`, { audienceMode: "everyone" });
      await changeSessionDevices({ db: f.db }, f.org.id, s.id, { add: p.id, by: { type: "person", id: f.owner.id } });
    }
    const fifth = await w.phone("Pixel 9", { audienceMode: "everyone" });
    const full = await call(await inSession(s, f.owner.id), "phone_screenshot", { phone: "Pixel 9" });
    expect(full.content).toEndWith(
      '\nThis session already shows 4 phones, so "Pixel 9" doesn\'t show here; a person can take one out.',
    );
    expect((await devicesOf(s)).map((d) => d.phoneId)).not.toContain(fifth.id);
  });

  test("a failed use, a read that isn't a use, an agent called in and a shut-down simulator add nothing", async () => {
    const w = await world();
    await everyone(w.pixel.id);
    const sim = await w.phone("iPhone 17 Pro", {
      platform: "ios",
      kind: "simulator",
      followsHost: true,
      state: "offline",
    });
    await f.db.update(schema.machines).set({ audienceMode: "everyone" }).where(eq(schema.machines.id, w.mac.machineId));
    const s = await codeSession(w.box);
    const ctx = await inSession(s, f.owner.id);

    // The computer refused: the answer still names the phone it reached, for the conversation's trail.
    w.answer(() => {
      throw new MachineRequestError("phone_missing", "gone");
    });
    const failed = await call(ctx, "phone_launch", { phone: "Pixel 8", app: "com.acme.app" });
    expect(failed.data).toMatchObject({ phoneId: w.pixel.id });
    expect(await devicesOf(s)).toEqual([]);

    w.answer((req) => (req.op === "phone.power" ? { on: req.on } : {}));
    const stopped = await call(ctx, "simulator_stop", { phone: "iPhone 17 Pro" });
    expect(stopped.data).toMatchObject({ phoneId: sim.id });
    expect(await devicesOf(s)).toEqual([]);
    // Starting one is a use.
    const started = await call(ctx, "simulator_start", { phone: "iPhone 17 Pro" });
    expect(started.content).toContain('"iPhone 17 Pro" now shows in this session');
    expect((await devicesOf(s)).map((d) => d.phoneId)).toEqual([sim.id]);

    // An agent called in: the session's id isn't its to add to.
    w.answer(() => ({ output: "" }));
    const called = await runCtx(s.channelId, f.owner.id, { place: null } as never);
    const launched = await call(called, "phone_launch", { phone: "Pixel 8", app: "com.acme.app" });
    expect(launched.content).not.toContain("this session");
    expect((await devicesOf(s)).map((d) => d.phoneId)).toEqual([sim.id]);
  });
});

describe("a phone's captures", () => {
  test("a recording, a flow's video and a screenshot carry the phone that took them; in a session they come with the reply", async () => {
    const w = await world();
    await everyone(w.pixel.id);
    w.runner.files.set(".agentes/phone/rec.mp4", MP4);
    w.runner.files.set(".agentes/phone/flow.mp4", MP4);
    w.runner.files.set(".agentes/phone/shot.png", PNG);
    w.answer((req) => {
      if (req.op === "phone.record")
        return { path: ".agentes/phone/rec.mp4", seconds: 12.4, bytes: 8 } satisfies MachineReplies["phone.record"];
      if (req.op === "phone.flow")
        return {
          passed: true,
          output: "ok",
          seconds: 30,
          video: ".agentes/phone/flow.mp4",
        } satisfies MachineReplies["phone.flow"];
      if (req.op === "phone.screenshot")
        return { path: ".agentes/phone/shot.png", width: 4, height: 4 } satisfies MachineReplies["phone.screenshot"];
      return {};
    });
    const s = await codeSession(w.box);
    const ctx = await inSession(s, f.owner.id);
    const device = { phoneId: w.pixel.id, device: "Pixel 8" };

    const recorded = await call(ctx, "phone_record", { phone: "Pixel 8", seconds: 12 });
    expect(recorded.content).toStartWith(
      "Recorded Pixel 8's screen (12 s, 8 bytes). The people in this session see it with your reply (\"",
    );
    expect(recorded.data).toMatchObject({
      phoneId: w.pixel.id,
      artifact: { id: expect.any(String), capture: { kind: "video", ...device, seconds: 12 } },
    });
    const flow = await call(ctx, "phone_flow", { flow_yaml: "appId: com.acme.app", record: true });
    expect((flow.data?.artifact as { capture?: unknown } | undefined)?.capture).toEqual({ kind: "video", ...device });
    expect(flow.data).toMatchObject({ phoneId: w.pixel.id, passed: true });
    const shot = await call(ctx, "phone_screenshot", {});
    expect((shot.data?.artifact as { capture?: unknown } | undefined)?.capture).toEqual({
      kind: "screenshot",
      ...device,
    });
    expect(shot.content).toContain("The people in this session see it with your reply");

    // Outside a session: the card goes with the reply as before, still marked with its phone.
    const plain = await runCtx(f.general.id, f.owner.id);
    const there = await call(plain, "phone_screenshot", { phone: "Pixel 8" });
    expect(there.content).toContain("It is shown in this conversation: its card goes with your reply");
    expect((there.data?.artifact as { capture?: unknown } | undefined)?.capture).toEqual({
      kind: "screenshot",
      ...device,
    });
  });

  test("without Write files a capture isn't shown, and the answer says to take it again; a saved file says share: true", async () => {
    const w = await world();
    await everyone(w.pixel.id);
    screenshots(w);
    await f.db
      .delete(schema.agentScopes)
      .where(and(eq(schema.agentScopes.agentId, f.agent.id), eq(schema.agentScopes.scope, "drive:write")));
    const s = await codeSession(w.box);
    const ctx = await inSession(s, f.owner.id);
    const shot = await call(ctx, "phone_screenshot", { phone: "Pixel 8" });
    expect(shot.content).toContain(
      `It isn't shown in this conversation: that needs "Write files" (drive:write), which you don't have. Ask for it with request_permission, then take it again.`,
    );
    expect(shot.data).not.toHaveProperty("artifact");

    // Any other saved file: in a session the person sees the agent's screen, so it isn't sent at all.
    const deps = { machines: { hub: f.machineHub as MachineHub }, pubsub: f.pubsub };
    const saved = { content: "Saved notes.md.", data: {} };
    expect((await shareSavedFile(deps, ctx, w.mac.machineId, "notes.md", saved)).content).toBe(
      "Saved notes.md. It isn't shown in this conversation: in a code session the person sees your screen beside it.",
    );
    const plain = await runCtx(f.general.id, f.owner.id);
    expect((await shareSavedFile(deps, plain, w.mac.machineId, "notes.md", saved)).content).toContain(
      "Ask for it with request_permission, then take it again with share: true.",
    );
  });
});

describe("paths on the session's computer", () => {
  test("phone_install's file and phone_flow's save_as are read in the session's worktree on its computer only", async () => {
    const w = await world();
    await everyone(w.pixel.id);
    w.answer((req) =>
      req.op === "phone.flow"
        ? ({ passed: true, output: "", seconds: 3 } satisfies MachineReplies["phone.flow"])
        : ({ app: "com.acme.app", output: "" } satisfies MachineReplies["phone.install"]),
    );
    // The session works on Sam's MacBook, where the phone is.
    const s = await codeSession(w.mac.machineId);
    const ctx = await inSession(s, f.owner.id);
    const pathOf = () => (w.asked.at(-1) as { path?: string } | undefined)?.path;

    const installed = await call(ctx, "phone_install", { phone: "Pixel 8", file: "build/app.apk" });
    expect(installed.content).toStartWith("Installed build/app.apk on Pixel 8 (app id com.acme.app).\n");
    expect(pathOf()).toBe(`${WORKTREE}/build/app.apk`);
    // Already in it, or written in full: as given.
    await call(ctx, "phone_install", { phone: "Pixel 8", file: `${WORKTREE}/build/app.apk` });
    expect(pathOf()).toBe(`${WORKTREE}/build/app.apk`);
    await call(ctx, "phone_install", { phone: "Pixel 8", file: "/Users/sam/Downloads/app.apk" });
    expect(pathOf()).toBe("/Users/sam/Downloads/app.apk");

    const flow = await call(ctx, "phone_flow", {
      phone: "Pixel 8",
      flow_yaml: "appId: com.acme.app",
      save_as: ".maestro/login.yaml",
    });
    expect(flow.content).toStartWith("The flow passed on Pixel 8 (3 s).\nSaved at .maestro/login.yaml.");
    expect(new TextDecoder().decode(w.runner.files.get(`${WORKTREE}/.maestro/login.yaml`))).toBe("appId: com.acme.app");

    // The session on another computer than the phone's: the agent's folder there.
    const elsewhere = await inSession(s, f.owner.id, w.box);
    await call(elsewhere, "phone_install", { phone: "Pixel 8", file: "build/app.apk" });
    expect(pathOf()).toBe("build/app.apk");

    // No place for its own agent: refused with why, never read in its own folder.
    const preparing = await runCtx(s.channelId, f.owner.id, {
      id: s.id,
      place: null,
      unavailable: "This session's worktree is still being prepared on your computer: nothing can run or change yet.",
    });
    const before = w.asked.length;
    const refused = await call(preparing, "phone_install", { phone: "Pixel 8", file: "build/app.apk" });
    expect(refused.content).toContain("This session's worktree is still being prepared");
    expect(refused.data).toMatchObject({ phoneId: w.pixel.id });
    expect(w.asked).toHaveLength(before);
  });
});

describe("the owner's consent in a session", () => {
  test("asked once for the whole session, in its words; its yes holds there for anyone, never outside it", async () => {
    const w = await world();
    screenshots(w);
    const s = await codeSession(w.box, [w.rui.id]);
    const ana = await inSession(s, f.owner.id);
    const refused = await call(ana, "phone_screenshot", { phone: "Pixel 8" });
    expect(refused.isError).toBe(true);
    expect(refused.content).toContain(
      'Sam was asked to let you use it in this code session (they answer Allow for this session, Always or No). Call wait_for_device("Pixel 8") now: its card in this conversation lets Sam allow it with one click',
    );
    const requests = () => f.db.select().from(schema.deviceAccessRequests);
    expect(await requests()).toMatchObject([
      { requesterUserId: f.owner.id, phoneId: w.pixel.id, codeSessionId: s.id, status: "pending" },
    ]);
    const notices = () =>
      f.db
        .select()
        .from(schema.notifications)
        .where(and(eq(schema.notifications.userId, w.sam.id), eq(schema.notifications.kind, "device.access_request")));
    expect((await notices())[0]?.source).toMatchObject({ codeSessionId: s.id, label: "Pixel 8" });

    // Rui in the same session: the same request, not a second one.
    const rui = await inSession(s, w.rui.id);
    expect((await call(rui, "phone_screenshot", { phone: "Pixel 8" })).isError).toBe(true);
    expect(await requests()).toHaveLength(1);

    // Outside the session: Ana's own request, in today's words; the session's isn't hers.
    const plain = await runCtx(f.general.id, f.owner.id);
    const own = await call(plain, "phone_screenshot", { phone: "Pixel 8" });
    expect(own.content).toContain("Sam was asked to let you (they answer Allow once, Always or No).");
    const all = await requests();
    expect(all).toHaveLength(2);
    expect(all.find((r) => r.codeSessionId === null)).toMatchObject({ requesterUserId: f.owner.id });

    // Sam allows it for the session: Rui's next call there goes through; Ana's outside still waits.
    const asked = all.find((r) => r.codeSessionId === s.id);
    const decided = await decideDeviceAccess({ db: f.db }, w.sam.id, f.org.id, asked?.id ?? "", "once");
    expect(decided.codeSessionId).toBe(s.id);
    expect((await call(await inSession(s, w.rui.id), "phone_screenshot", { phone: "Pixel 8" })).isError).toBeFalsy();
    expect((await call(await runCtx(f.general.id, f.owner.id), "phone_screenshot", { phone: "Pixel 8" })).isError).toBe(
      true,
    );
    expect(await requests()).toHaveLength(2);
  });

  test("a session closed with its request still waiting: the request expires and Sam's notification resolves", async () => {
    const w = await world();
    screenshots(w);
    const s = await codeSession(w.box);
    await call(await inSession(s, f.owner.id), "phone_screenshot", { phone: "Pixel 8" });
    const [asked] = await f.db.select().from(schema.deviceAccessRequests);
    expect(await expireCodeSessionRequests({ db: f.db, pubsub: f.pubsub }, f.org.id, s.id)).toBe(1);
    const [after] = await f.db
      .select()
      .from(schema.deviceAccessRequests)
      .where(eq(schema.deviceAccessRequests.id, asked?.id ?? ""));
    expect(after?.status).toBe("expired");
    const [notice] = await f.db
      .select()
      .from(schema.notifications)
      .where(eq(schema.notifications.groupKey, `device-access:${asked?.id}`));
    expect(notice?.doneAt).not.toBeNull();
  });
});

describe("waiting for a device in a session", () => {
  /** @dev waits for the Pixel when asked, and records once it may. */
  const waitingReply = (req: ModelRequest) => {
    const last = lastText(req);
    if (last.includes("allowed you")) return { chunks: ["Recording now."] };
    if (last.includes("tool_result")) return { chunks: ["ok"] };
    if (last.includes("pixel"))
      return { chunks: [], toolUses: [{ name: "wait_for_device", input: { device: "Pixel 8", note: "record it" } }] };
    return { chunks: ["ok"] };
  };

  const pendingResult = async (runId: string) => {
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, runId));
    const calls = (run?.transcript as { pending?: { calls: { result?: { content: string } }[] } } | undefined)?.pending
      ?.calls;
    return calls?.[0]?.result?.content;
  };

  test("the session's yes ends every wait of its agent there for that device, whichever run asked", async () => {
    const w = await world({ reply: waitingReply as never });
    const s = await codeSession(w.box);
    const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, s.channelId, {
      body: "@dev record the pixel",
    });
    await drainOutbox(f.db, f.handlers);
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, msg.id));
    expect(run?.status).toBe("waiting_input");
    const [request] = await f.db.select().from(schema.deviceAccessRequests);
    expect(request).toMatchObject({ codeSessionId: s.id, runId: run?.id, phoneId: w.pixel.id });
    expect(await openDeviceWaits(f.db, f.org.id, { channelId: s.channelId })).toHaveLength(1);
    expect(await openDeviceWaits(f.db, f.org.id, { channelId: f.general.id })).toHaveLength(0);

    // Asked by another run of the session (that one ended): the waiting one still goes on.
    await f.db
      .update(schema.deviceAccessRequests)
      .set({ runId: null })
      .where(eq(schema.deviceAccessRequests.id, request?.id ?? ""));
    const decided = await decideDeviceAccess({ db: f.db }, w.sam.id, f.org.id, request?.id ?? "", "once");
    expect(await afterDeviceAccessDecided({ db: f.db }, f.org.id, decided, "Sam")).toBe(true);
    expect(await pendingResult(run?.id ?? "")).toBe(
      "Sam allowed you to use Pixel 8 for this session. Carry on with the work there.",
    );
    expect(await openDeviceWaits(f.db, f.org.id, { channelId: s.channelId })).toHaveLength(0);
  });

  test("outside a session an answer with no run to go on ends nothing, and Allow once is 'for this work'", async () => {
    const w = await world({ reply: waitingReply as never });
    const msg = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev record the pixel",
    });
    await drainOutbox(f.db, f.handlers);
    const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, msg.id));
    const [request] = await f.db.select().from(schema.deviceAccessRequests);
    expect(request?.codeSessionId).toBeNull();
    const decided = await decideDeviceAccess({ db: f.db }, w.sam.id, f.org.id, request?.id ?? "", "once");
    expect(await afterDeviceAccessDecided({ db: f.db }, f.org.id, { ...decided, runId: null }, "Sam")).toBe(false);
    expect(await afterDeviceAccessDecided({ db: f.db }, f.org.id, decided, "Sam")).toBe(true);
    expect(await pendingResult(run?.id ?? "")).toBe(
      "Sam allowed you to use Pixel 8 for this work. Carry on with the work there.",
    );
  });
});
