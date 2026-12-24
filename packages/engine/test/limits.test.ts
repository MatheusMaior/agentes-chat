import { afterEach, describe, expect, test } from "bun:test";
import { createMemoryRateLimiter, envPlatformCredentials } from "@agenteschat/adapters";
import { and, eq, schema, sql } from "@agenteschat/db";
import { ProviderError } from "@agenteschat/providers";
import {
  acceptInvitation,
  approveJoinRequest,
  askToJoin,
  assertMemberRoom,
  billedToPlatform,
  createAgent,
  createFakeJudge,
  createFileArtifact,
  createInvitation,
  createLlmJudge,
  deleteArtifact,
  enableOperatorEvents,
  getOrgLimits,
  insertMessage,
  inviteLink,
  inviteMany,
  isPlatformCapError,
  listMessages,
  messageRouter,
  notifyPlatformAiRefused,
  type OrgLimits,
  operatorListOrgs,
  operatorOrg,
  orgLimitsView,
  orgOverview,
  PLATFORM_CAP,
  PlatformCapRefusedError,
  parseSkillMarkdown,
  platformCapFallback,
  platformCapJudge,
  platformCapReached,
  platformCapRouter,
  postPersonMessage,
  type RouterStrategy,
  requestOutsideAccess,
  resendInvitation,
  restoreArtifact,
  routeChain,
  routeMessage,
  SKILL_LIMITS,
  saveSkill,
  saveStorage,
  sendInvitation,
  setOrgLimits,
  startMigration,
  storageUsage,
  testStorage,
  withJudgeFallback,
} from "../src";
import { type Fixture, SECRET, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  enableOperatorEvents(false);
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const NONE: OrgLimits = {
  members: null,
  membersMax: null,
  payerUserId: null,
  storageBytes: null,
  uploadBytesPerDay: null,
  platformUsdPerMonth: null,
  connectorUsdPerMonth: null,
  biggerComputer: null,
  biggerDisk: null,
  mcpCallsPer10Min: null,
};
const limit = (over: Partial<OrgLimits>) => setOrgLimits(f.db, f.org.id, { ...NONE, ...over });
const owner = () => ({ type: "person" as const, userId: f.owner.id });
const upload = (bytes: number, name = "notes.txt") =>
  createFileArtifact(f.artifactDeps, owner(), f.org.id, { title: name, name, bytes: new Uint8Array(bytes) });
const blobCount = async () => (await f.platformBlobs.list("")).length;
/** New files go to the workspace's own bucket (a fake S3 server). */
async function ownBucket() {
  const bucket = {
    endpoint: "https://s3.example.com",
    region: "us-east-1",
    bucket: "acme-files",
    prefix: "agentes",
    pathStyle: true,
    accessKeyId: "AKIATEST",
    secretAccessKey: "secret-test-key-123456",
  };
  expect((await testStorage(f.storage, f.owner.id, f.org.id, bucket)).ok).toBe(true);
  await saveStorage(f.storage, f.owner.id, f.org.id, { kind: "s3", s3: bucket });
}
/** An account with this address. */
async function person(email: string, emailVerified = false) {
  const id = `user_${email.split("@")[0]}`;
  await f.db.insert(schema.users).values({ id, name: email.split("@")[0] ?? "", email, emailVerified });
  return { id, email };
}

describe("limits", () => {
  test("set and read; none by default; setting the same again moves nothing; an unknown workspace is null", async () => {
    f = await setup();
    expect(await getOrgLimits(f.db, f.org.id)).toEqual({ ...NONE, updatedAt: null });
    const set = await limit({
      members: 10,
      membersMax: 15,
      payerUserId: "user_payer",
      storageBytes: 50 * 1024 ** 3,
      uploadBytesPerDay: 1024,
      platformUsdPerMonth: 3.5,
      connectorUsdPerMonth: 1.25,
      biggerComputer: { cpus: 16, memoryGb: 32 },
      biggerDisk: { gb: 1000 },
      mcpCallsPer10Min: 1000,
    });
    expect(set).toEqual({
      members: 10,
      membersMax: 15,
      payerUserId: "user_payer",
      storageBytes: 50 * 1024 ** 3,
      uploadBytesPerDay: 1024,
      platformUsdPerMonth: 3.5,
      connectorUsdPerMonth: 1.25,
      biggerComputer: { cpus: 16, memoryGb: 32 },
      biggerDisk: { gb: 1000 },
      mcpCallsPer10Min: 1000,
      updatedAt: expect.any(Date),
    });
    const [row] = await f.db
      .select({ nano: schema.organizations.limitPlatformNanoUsd })
      .from(schema.organizations)
      .where(eq(schema.organizations.id, f.org.id));
    expect(row?.nano).toBe(3_500_000_000);
    await f.db
      .update(schema.organizations)
      .set({ limitsUpdatedAt: new Date("2026-01-01T00:00:00Z") })
      .where(eq(schema.organizations.id, f.org.id));
    const again = await limit({
      members: 10,
      membersMax: 15,
      payerUserId: "user_payer",
      storageBytes: 50 * 1024 ** 3,
      uploadBytesPerDay: 1024,
      platformUsdPerMonth: 3.5,
      connectorUsdPerMonth: 1.25,
      biggerComputer: { cpus: 16, memoryGb: 32 },
      biggerDisk: { gb: 1000 },
      mcpCallsPer10Min: 1000,
    });
    expect(again?.updatedAt).toEqual(new Date("2026-01-01T00:00:00Z"));
    expect((await orgLimitsView(f.db, f.owner.id, f.org.id)).biggerComputer).toEqual({ cpus: 16, memoryGb: 32 });
    expect((await orgLimitsView(f.db, f.owner.id, f.org.id)).biggerDisk).toEqual({ gb: 1000 });
    const cleared = await limit({});
    expect(cleared).toEqual({ ...NONE, updatedAt: expect.any(Date) });
    expect(cleared?.updatedAt?.getTime()).toBeGreaterThan(Date.parse("2026-01-02"));
    expect(await setOrgLimits(f.db, crypto.randomUUID(), NONE)).toBeNull();
  });
});

describe("members", () => {
  test("a full workspace refuses invitations, accepting one and approving a request; members already in stay in", async () => {
    f = await setup();
    const early = await createInvitation(f.db, f.owner.id, f.org.id, { email: "early@example.com", role: "member" });
    await limit({ members: 2 });
    const { token } = await createInvitation(f.db, f.owner.id, f.org.id, { email: "bia@example.com", role: "member" });
    const bia = await person("bia@example.com");
    expect(await acceptInvitation(f.db, bia, token)).toMatchObject({ orgId: f.org.id });

    // Full: 2 of 2. Nothing goes out that couldn't be accepted.
    const full = { code: "org.members_full", params: { members: 2, limit: 2 } };
    await expect(
      createInvitation(f.db, f.owner.id, f.org.id, { email: "carl@example.com", role: "member" }),
    ).rejects.toMatchObject(full);
    await expect(
      inviteMany(f.db, f.owner.id, f.org.id, { emails: ["bia@example.com", "carl@example.com"] }),
    ).rejects.toMatchObject(full);
    await expect(resendInvitation(f.db, f.owner.id, f.org.id, early.invitation.id)).rejects.toMatchObject(full);
    await expect(acceptInvitation(f.db, await person("early@example.com"), early.token)).rejects.toMatchObject(full);
    // An address already in is told so, not that it is full.
    expect(await inviteMany(f.db, f.owner.id, f.org.id, { emails: ["bia@example.com"] })).toEqual([
      { email: "bia@example.com", status: "already_member" },
    ]);

    // A request to join waits; approving it is refused while full.
    const link = await inviteLink(f.db, SECRET, f.owner.id, f.org.id);
    const dan = await person("dan@example.com", true);
    await askToJoin({ db: f.db, rateLimiter: createMemoryRateLimiter() }, "https://agentes.test", {
      token: link.token,
      user: dan,
    });
    const [request] = await f.db.select().from(schema.organizationJoinRequests);
    await expect(
      approveJoinRequest({ db: f.db }, "https://agentes.test", f.owner.id, f.org.id, request?.id ?? ""),
    ).rejects.toMatchObject(full);

    // Someone already in accepting an invitation again isn't one more person.
    const self = await sendInvitation(f.db, {
      orgId: f.org.id,
      email: f.owner.email,
      role: "member",
      invitedBy: f.owner.id,
      ownersOk: true,
    });
    expect(await acceptInvitation(f.db, f.owner, self.token)).toMatchObject({ orgId: f.org.id });

    // A blocked account still takes its seat; one more seat lets the request in.
    await f.db.update(schema.users).set({ blockedAt: new Date() }).where(eq(schema.users.id, bia.id));
    await expect(assertMemberRoom(f.db, f.org.id)).rejects.toMatchObject(full);
    await limit({ members: 3 });
    expect(
      await approveJoinRequest({ db: f.db }, "https://agentes.test", f.owner.id, f.org.id, request?.id ?? ""),
    ).toEqual({ outcome: "joined" });
    await limit({});
    expect(
      (await createInvitation(f.db, f.owner.id, f.org.id, { email: "x@example.com", role: "member" })).token,
    ).toBeString();
  });

  test("an outside collaborator takes no seat: a full workspace lets them in and stays exactly full (ADR 0191)", async () => {
    f = await setup();
    await limit({ members: 1 });
    const full = { code: "org.members_full", params: { members: 1, limit: 1 } };
    await expect(assertMemberRoom(f.db, f.org.id)).rejects.toMatchObject(full);

    const cai = await person("cai@example.com");
    const request = await requestOutsideAccess(
      { db: f.db, publicUrl: "https://agentes.test" },
      { orgId: f.org.id, userId: cai.id, outsideOf: "Example Consulting" },
    );
    expect(await approveJoinRequest({ db: f.db }, "https://agentes.test", f.owner.id, f.org.id, request.id)).toEqual({
      outcome: "joined",
    });
    const [member] = await f.db
      .select({ outsideOf: schema.organizationMembers.outsideOf })
      .from(schema.organizationMembers)
      .where(eq(schema.organizationMembers.userId, cai.id));
    expect(member).toEqual({ outsideOf: "Example Consulting" });

    // Two people are in. What the limit and the operator's counts read is still one; the sidebar counts both.
    expect((await orgLimitsView(f.db, f.owner.id, f.org.id)).members).toMatchObject({ used: 1, limit: 1 });
    expect((await operatorOrg(f.db, f.org.id))?.counts.members).toBe(1);
    expect((await operatorListOrgs(f.db, { limit: 10 })).orgs.find((o) => o.id === f.org.id)?.members).toBe(1);
    expect((await orgOverview(f.db, f.owner.id, f.org.id)).people).toBe(2);

    // Still exactly full for an ordinary person, and one more seat takes exactly one more.
    await expect(
      createInvitation(f.db, f.owner.id, f.org.id, { email: "dan@example.com", role: "member" }),
    ).rejects.toMatchObject(full);
    await limit({ members: 2 });
    const { token } = await createInvitation(f.db, f.owner.id, f.org.id, { email: "dan@example.com", role: "member" });
    expect(await acceptInvitation(f.db, await person("dan@example.com"), token)).toMatchObject({ orgId: f.org.id });
    await expect(assertMemberRoom(f.db, f.org.id)).rejects.toMatchObject({
      code: "org.members_full",
      params: { members: 2, limit: 2 },
    });
  });
});

describe("storage", () => {
  test("refused before any blob is written; the trash frees its space; skills count; its own bucket is never counted", async () => {
    f = await setup();
    await limit({ storageBytes: 100 });
    const first = await upload(60);
    expect(await storageUsage(f.db, f.org.id)).toEqual({ usedBytes: 60, uploadBytes24h: 60 });
    const blobs = await blobCount();
    const refused = upload(41);
    await expect(refused).rejects.toMatchObject({ code: "storage.full", params: { usedBytes: 60, limitBytes: 100 } });
    await expect(refused).rejects.toThrow(
      "The workspace's file storage is full (60 bytes of 100 bytes): nothing was saved. Tell the person who asked: an admin can free space or raise the limit.",
    );
    expect(await blobCount()).toBe(blobs);
    expect((await f.db.select().from(schema.artifacts)).map((a) => a.id)).toEqual([first.id]);
    // Exactly up to the limit.
    await upload(40);

    // In the trash, a file takes no space (its blob goes 30 days later).
    await deleteArtifact(f.artifactDeps, f.owner.id, f.org.id, first.id);
    expect((await storageUsage(f.db, f.org.id)).usedBytes).toBe(40);
    await upload(60);

    // Skill files count too, and a refused skill leaves nothing behind.
    await limit({ storageBytes: 110 });
    const skill = (path: string, bytes: number) =>
      saveSkill({ db: f.db, blobs: f.artifactDeps.blobs }, f.owner.id, f.org.id, {
        ...parseSkillMarkdown("---\nname: weekly-report\ndescription: Writes the weekly report.\n---\nSteps."),
        source: "manual",
        files: [{ path, data: new Uint8Array(bytes) }],
      });
    await skill("templates/a.md", 10);
    expect((await storageUsage(f.db, f.org.id)).usedBytes).toBe(110);
    await expect(skill("templates/b.md", 1)).rejects.toMatchObject({ code: "storage.full" });
    expect((await f.db.select().from(schema.skills))[0]?.version).toBe(1);
    // A file never stored (a binary past what a skill keeps) takes no space, even past a limit lowered below what is kept.
    await limit({ storageBytes: 100 });
    await skill("demo.mp4", SKILL_LIMITS.assetBytes + 1);

    // On its own bucket, nothing counts against the limit.
    await ownBucket();
    await upload(500);
    expect((await storageUsage(f.db, f.org.id)).usedBytes).toBe(110);
    expect((await operatorOrg(f.db, f.org.id))?.meters).toEqual({
      storageBytes: 110,
      uploadBytes24h: 170,
      ownStorage: true,
      platformUsdThisMonth: 0,
      connectorUsdThisMonth: 0,
    });
  });

  test("files out of the trash or copied back from its own bucket count again, never as the day's uploads", async () => {
    f = await setup();
    await limit({ storageBytes: 100, uploadBytesPerDay: 120 });
    const first = await upload(60);
    await deleteArtifact(f.artifactDeps, f.owner.id, f.org.id, first.id);
    const second = await upload(50);
    // The trash freed the space a new file took: bringing the old one back would pass the limit.
    await expect(restoreArtifact(f.artifactDeps, f.owner.id, f.org.id, first.id)).rejects.toMatchObject({
      code: "storage.full",
      params: { usedBytes: 50, limitBytes: 100 },
    });
    expect((await storageUsage(f.db, f.org.id)).usedBytes).toBe(50);
    // With room it comes back, though today's uploads (110 of 120 bytes) couldn't take it: it was written before.
    await deleteArtifact(f.artifactDeps, f.owner.id, f.org.id, second.id);
    await restoreArtifact(f.artifactDeps, f.owner.id, f.org.id, first.id);
    expect(await storageUsage(f.db, f.org.id)).toEqual({ usedBytes: 60, uploadBytes24h: 110 });

    // Files on its own bucket count against nothing until they are copied back here.
    await ownBucket();
    await upload(70);
    await saveStorage(f.storage, f.owner.id, f.org.id, { kind: "agentes" });
    await expect(startMigration(f.storage, f.owner.id, f.org.id)).rejects.toMatchObject({
      code: "storage.full",
      params: { usedBytes: 60, limitBytes: 100 },
    });
    expect(await f.db.select().from(schema.storageMigrations)).toEqual([]);
    await limit({ storageBytes: 130, uploadBytesPerDay: 120 });
    expect(await startMigration(f.storage, f.owner.id, f.org.id)).toMatchObject({ status: "running", total: 1 });
  });

  test("at most a day's worth in any 24 hours, the trash included", async () => {
    f = await setup();
    await limit({ uploadBytesPerDay: 100 });
    const first = await upload(60);
    await deleteArtifact(f.artifactDeps, f.owner.id, f.org.id, first.id);
    const refused = upload(60);
    await expect(refused).rejects.toMatchObject({ code: "storage.daily_full", params: { limitBytes: 100 } });
    await expect(refused).rejects.toThrow(
      "Today's uploads to this workspace reached 100 bytes: nothing was saved. Try again in a few hours.",
    );
    await f.db
      .update(schema.artifactVersions)
      .set({ createdAt: sql`now() - interval '25 hours'` })
      .where(eq(schema.artifactVersions.artifactId, first.id));
    await upload(60);
    expect(await storageUsage(f.db, f.org.id)).toEqual({ usedBytes: 60, uploadBytes24h: 60 });
  });
});

describe("the platform's AI", () => {
  /** What Jev cost the workspace, billed to the platform, at `at`. */
  const spend = (usd: number, at = new Date()) =>
    f.db.insert(schema.usageRecords).values({
      orgId: f.org.id,
      kind: "router",
      provider: "typesafe",
      model: "jev-latest",
      requestedModel: "jev-latest",
      inputTokens: 1,
      outputTokens: 1,
      costNanoUsd: Math.round(usd * 1e9),
      billedTo: "platform",
      createdAt: at,
    });
  const question = { stop: { type: "noul" as const, instructions: "Stop?", criteria: { true: "yes", false: "no" } } };

  test("past the cap Jev isn't asked: the workspace's own model answers, and a calibrated question fails", async () => {
    f = await setup();
    const jev = createFakeJudge(() => 0.9);
    const llm = createFakeJudge(() => 0.2);
    const judge = withJudgeFallback(platformCapJudge(f.db, jev), llm);
    const ask = (calibrated?: boolean) =>
      judge.ask({ orgId: f.org.id, kind: "stop_request", state: { message: "para" }, questions: question, calibrated });

    expect((await ask()).stop?.noul).toBe(0.9);
    await limit({ platformUsdPerMonth: 3 });
    // Usage the workspace paid for itself never counts.
    await f.db.insert(schema.usageRecords).values({
      orgId: f.org.id,
      provider: "anthropic",
      model: "m",
      requestedModel: "m",
      inputTokens: 1,
      outputTokens: 1,
      costNanoUsd: 9e9,
    });
    await spend(2.99);
    expect((await ask()).stop?.noul).toBe(0.9);
    await spend(0.01);
    expect((await ask()).stop?.noul).toBe(0.2);
    await expect(ask(true)).rejects.toThrow("platform_cap");
    expect(jev.calls).toHaveLength(2);
    expect(llm.calls).toHaveLength(1);
    // A higher cap applies at once.
    await limit({ platformUsdPerMonth: 4 });
    expect((await ask()).stop?.noul).toBe(0.9);
    // With no small model of its own either, the refusal is what the question fails with: the turn end's self-check
    // (`uncheckedNudge`) tells it from a server with no judge at all.
    await limit({ platformUsdPerMonth: 3 });
    const noModel = withJudgeFallback(
      platformCapJudge(f.db, jev),
      createLlmJudge({ gateway: f.gateway, resolveModel: async () => null }),
    );
    await expect(
      noModel.ask({ orgId: f.org.id, kind: "stop_request", state: { message: "para" }, questions: question }),
    ).rejects.toThrow(PLATFORM_CAP);
  });

  test("past the cap, the workspace's own key refusing the small model is the cap, said plainly, and its admins hear it once a month", async () => {
    const said = "Model blocked by guardrail";
    f = await setup({
      reply: () => new ProviderError(`provider rejected the request (404): ${said}`, false, 404, undefined, said),
    });
    const answers = createFakeJudge(() => 0.9);
    let jevDown = false;
    const jev: typeof answers = {
      ...answers,
      ask: (request) => (jevDown ? Promise.reject(new Error("jev: down")) : answers.ask(request)),
    };
    const month = new Date().toISOString().slice(0, 7);
    const told: string[] = [];
    const judge = platformCapFallback(
      f.db,
      withJudgeFallback(
        platformCapJudge(f.db, jev),
        createLlmJudge({ gateway: f.gateway, resolveModel: async () => "claude-haiku-5-5" }),
      ),
      async (orgId, model, reason) => {
        told.push(`${model}: ${reason}`);
        await notifyPlatformAiRefused({ db: f.db }, orgId, month, { model, reason });
      },
    );
    const ask = (calibrated?: boolean) =>
      judge.ask({ orgId: f.org.id, kind: "stop_request", state: { message: "para" }, questions: question, calibrated });
    const notices = () =>
      f.db
        .select()
        .from(schema.notifications)
        .where(and(eq(schema.notifications.orgId, f.org.id), eq(schema.notifications.kind, "platform_ai_refused")));

    // Under the cap, Jev answers and the key isn't asked.
    expect((await ask()).stop?.noul).toBe(0.9);
    await limit({ platformUsdPerMonth: 3 });
    await spend(3);
    const refused = await ask().catch((e: unknown) => e);
    expect(refused).toBeInstanceOf(PlatformCapRefusedError);
    expect(isPlatformCapError(refused)).toBe(true);
    expect((refused as Error).message).toContain("used up its platform AI for the month");
    expect((refused as Error).message).toContain(`(claude-haiku-5-5): ${said}`);
    expect(told).toEqual([`claude-haiku-5-5: ${said}`]);
    // A calibrated question never reaches the key: the month's refusal is still why nothing answers.
    expect(await ask(true).catch((e: unknown) => e)).toBeInstanceOf(PlatformCapRefusedError);
    // The owner hears it once this month, with the model, the reason and the month.
    await ask().catch(() => {});
    const rows = await notices();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      userId: f.owner.id,
      groupKey: `platform_ai_refused:${month}`,
      count: 1,
      source: { label: "claude-haiku-5-5" },
      latest: { title: month, text: said },
    });
    expect(await notifyPlatformAiRefused({ db: f.db }, f.org.id, month, { model: "m", reason: "r" })).toBe(false);
    // Under the cap again, with Jev down, the key's refusal is the failure it is, not the cap.
    await limit({ platformUsdPerMonth: 30 });
    jevDown = true;
    const raw = await ask().catch((e: unknown) => e);
    expect(raw).toBeInstanceOf(ProviderError);
    expect(isPlatformCapError(raw)).toBe(false);
  });

  test("past the cap, a refusal on the server's own key stays the failure it was: nobody in the workspace is told", async () => {
    const said = "Model blocked by guardrail";
    f = await setup({
      reply: () => new ProviderError(`provider rejected the request (404): ${said}`, false, 404, undefined, said),
      platform: envPlatformCredentials({ anthropic: { apiKey: "sk-ant-platform-test" } }),
    });
    // No key of its own: the small model runs on the platform's, which is ours to fix.
    await f.db.update(schema.providerCredentials).set({ revokedAt: new Date() });
    const told: string[] = [];
    const judge = platformCapFallback(
      f.db,
      withJudgeFallback(
        platformCapJudge(
          f.db,
          createFakeJudge(() => 0.9),
        ),
        createLlmJudge({ gateway: f.gateway, resolveModel: async () => "claude-haiku-5-5" }),
      ),
      async (_orgId, model) => {
        told.push(model);
      },
    );
    const ask = (calibrated?: boolean) =>
      judge.ask({ orgId: f.org.id, kind: "stop_request", state: { message: "para" }, questions: question, calibrated });
    await limit({ platformUsdPerMonth: 3 });
    await spend(3);
    const failed = await ask().catch((e: unknown) => e);
    expect(failed).toBeInstanceOf(ProviderError);
    expect(failed).toMatchObject({ platformKey: true, status: 404 });
    expect(isPlatformCapError(failed)).toBe(false);
    // A calibrated question carries no refusal of the workspace's: the cap as it was.
    expect(await ask(true).catch((e: unknown) => e)).toMatchObject({ message: PLATFORM_CAP });
    expect(told).toEqual([]);
    const rows = await f.db
      .select()
      .from(schema.notifications)
      .where(and(eq(schema.notifications.orgId, f.org.id), eq(schema.notifications.kind, "platform_ai_refused")));
    expect(rows).toEqual([]);
  });

  test("past the cap no step reads a message: nobody is picked and it says so, but @mentions and the conversation with an agent go on", async () => {
    f = await setup();
    // A second agent here, so the rule for a channel's only agent doesn't answer for the cap.
    const ops = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "ops", handle: "ops" },
      { model: "claude-sonnet-5-5" },
    );
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: ops.id });
    const decided: string[] = [];
    const strategy: RouterStrategy = {
      name: "jev",
      decide: async (input) => {
        decided.push(input.message.body);
        return { agents: [{ agentId: f.agent.id, score: 0.9 }] };
      },
    };
    const deps = {
      db: f.db,
      strategy,
      policy: { minScore: 0.5, maxAgents: 2, maxHops: 3 },
      platformCapReached: (orgId: string) => platformCapReached(f.db, orgId),
    };
    const post = (body: string, threadId?: string) =>
      postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body, threadId });
    await limit({ platformUsdPerMonth: 3 });
    await spend(3);

    const plain = await post("anyone around?");
    expect(await routeMessage(deps, { orgId: f.org.id, messageId: plain.id })).toEqual({
      runs: [],
      selected: [],
      reason: PLATFORM_CAP,
    });
    expect(decided).toEqual([]);
    const [decision] = await f.db.select().from(schema.routingDecisions);
    expect(decision).toMatchObject({ messageId: plain.id, candidates: [], error: "platform_cap" });
    const listed = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    expect(listed.find((m) => m.id === plain.id)?.receipts).toMatchObject({ platformCap: true, seenBy: [] });

    const asked = await post("@dev are you there?");
    expect(await f.db.select().from(schema.agentRuns)).toHaveLength(1);

    // The agent answered in the thread under it: the person's reply there, with no @, is for it.
    await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      threadId: asked.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 1, stretchId: null },
      body: "Here. The report is half done.",
    });
    const reply = await post("send me the first half now", asked.id);
    expect((await routeMessage(deps, { orgId: f.org.id, messageId: reply.id })).selected).toEqual([f.agent.id]);
    // Only an emoji, nothing to read without a step: it stays as it was.
    const emoji = await post("👍", asked.id);
    expect(await routeMessage(deps, { orgId: f.org.id, messageId: emoji.id })).toMatchObject({ reason: PLATFORM_CAP });
    expect(decided).toEqual([]);

    // Only Jev bills the platform: the router checks the cap only with Jev in its chain.
    const router = (jev: boolean) =>
      messageRouter({
        ...f.jobDeps,
        router: { enabled: true, model: "claude-haiku-5-5", ...(jev ? { jev: { key: "jev-test" } } : {}) },
      });
    expect(router(true)?.platformCapReached).toBeFunction();
    expect(router(false)?.platformCapReached).toBeUndefined();
  });

  test("past the cap the workspace's own small model still picks who answers: only Jev is skipped", async () => {
    f = await setup();
    const ops = await createAgent(
      f.db,
      f.owner.id,
      f.org.id,
      { name: "ops", handle: "ops" },
      { model: "claude-sonnet-5-5" },
    );
    await f.db.insert(schema.channelMembers).values({ orgId: f.org.id, channelId: f.general.id, agentId: ops.id });
    const asked: string[] = [];
    const step = (name: string): RouterStrategy => ({
      name,
      decide: async () => {
        asked.push(name);
        return { agents: [{ agentId: f.agent.id, score: 0.9 }] };
      },
    });
    const deps = (smallModel: string | null) => ({
      db: f.db,
      strategy: routeChain([platformCapRouter(f.db, step("jev")), step("llm")]),
      policy: { minScore: 0.5, maxAgents: 2, maxHops: 3 },
      platformCapReached: (orgId: string) => platformCapReached(f.db, orgId),
      routing: { jev: async () => true, smallModel: async () => smallModel, plans: null },
    });
    const post = (body: string) =>
      postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
    await limit({ platformUsdPerMonth: 3 });
    await spend(3);

    const own = await post("anyone around?");
    expect((await routeMessage(deps("claude-haiku-5-5"), { orgId: f.org.id, messageId: own.id })).selected).toEqual([
      f.agent.id,
    ]);
    expect(asked).toEqual(["llm"]);
    // With no model of its own no step reads it, but the talk with that agent goes on in code.
    const none = await post("still there?");
    expect((await routeMessage(deps(null), { orgId: f.org.id, messageId: none.id })).selected).toEqual([f.agent.id]);
    expect(asked).toEqual(["llm"]);
  });

  test("the month's sum names the value its index is partial on: a reused plan never sees a parameter's", async () => {
    f = await setup();
    const query = f.db.select().from(schema.usageRecords).where(billedToPlatform).toSQL();
    expect(query.sql).toEndWith("= 'platform'");
    expect(query.params).toEqual([]);
  });

  test("the operator's feed hears 50% and 100% once per month", async () => {
    f = await setup();
    enableOperatorEvents();
    const events = async () =>
      (await f.db.select().from(schema.operatorEvents).where(eq(schema.operatorEvents.type, "platform_ai.threshold")))
        .map((e) => e.data)
        .sort((a, b) => Number(a.percent) - Number(b.percent) || String(a.month).localeCompare(String(b.month)));
    const now = new Date();
    const month = now.toISOString().slice(0, 7);
    await limit({ platformUsdPerMonth: 3 });
    await spend(1.2);
    expect(await platformCapReached(f.db, f.org.id)).toBe(false);
    expect(await events()).toEqual([]);
    await spend(0.4);
    expect(await platformCapReached(f.db, f.org.id)).toBe(false);
    expect(await platformCapReached(f.db, f.org.id)).toBe(false);
    expect(await events()).toEqual([{ month, percent: 50, spentUsd: 1.6, limitUsd: 3 }]);
    await spend(1.5);
    expect(await platformCapReached(f.db, f.org.id)).toBe(true);
    expect(await platformCapReached(f.db, f.org.id)).toBe(true);
    expect(await events()).toEqual([
      { month, percent: 50, spentUsd: 1.6, limitUsd: 3 },
      { month, percent: 100, spentUsd: 3.1, limitUsd: 3 },
    ]);

    // A new month starts from nothing, and is told again.
    const next = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2));
    expect(await platformCapReached(f.db, f.org.id, next)).toBe(false);
    await spend(2, next);
    expect(await platformCapReached(f.db, f.org.id, next)).toBe(false);
    expect((await events()).filter((e) => e.month === next.toISOString().slice(0, 7))).toEqual([
      { month: next.toISOString().slice(0, 7), percent: 50, spentUsd: 2, limitUsd: 3 },
    ]);
  });
});
