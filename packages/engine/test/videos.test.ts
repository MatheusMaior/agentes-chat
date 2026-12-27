import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import { PROVIDER_IDS, ProviderError, videoBlockedError } from "@agenteschat/providers";
import { createFakeProvider, type FakeVideoReply } from "@agenteschat/providers/testing";
import {
  agentBudgetState,
  BudgetExceededError,
  createCredential,
  createLiveFileToolSource,
  createModelGateway,
  createVideos,
  insertMessage,
  type ModelGateway,
  removeChannelMember,
  requestVideo,
  runVideoCheck,
  type ToolContext,
  type ToolOutput,
  type ToolSource,
  VIDEO_JOB,
  VIDEO_TIMEOUT_MS,
  VIDEOS_AT_ONCE,
  type VideoDeps,
} from "../src";
import { type Fixture, setup } from "./fixtures";
import { liveDocsFor } from "./live-fixtures";

/**
 * Clips agents make (ADR 0293): `generate_video` hands one to its provider through the gateway (its worst case
 * reserved), the `video.check` job follows it, and a clip made is a video file posted in the run's conversation as the
 * agent's message and billed as usage of kind `video`; a failure wakes the agent with why.
 */

/** Gemini Omni Flash at 720p, per second (the default with a Gemini key), and 8 s of it. */
const OMNI_SECOND = 69_504_000;
const OMNI_8S = 8 * OMNI_SECOND;

let f: Fixture;
let gateway: ModelGateway;
let deps: VideoDeps;
/** What the fake provider does with the next clips (each test may script it); absent: made on the first check. */
let script: ((call: number) => FakeVideoReply | Error) | null;
/** The providers the server has a key of its own for (none unless a test says so). */
let serverKeys: string[];
let provider: ReturnType<typeof createFakeProvider>;
/** The source, made once the deps exist (the fixture's Tool Gateway reads it through `lazy`). */
let source: ToolSource | null = null;
const lazy: ToolSource = { name: "live-files", tools: async (ctx) => (source ? source.tools(ctx) : []) };

beforeEach(async () => {
  f = await setup({ budgetNanoUsd: 5_000_000_000, toolSources: [lazy] });
  script = null;
  serverKeys = [];
  provider = createFakeProvider(undefined, { video: (_request, call) => script?.(call) ?? {} });
  gateway = createModelGateway({
    db: f.db,
    keyWrappers: [f.keyWrapper],
    providers: Object.fromEntries(PROVIDER_IDS.map((id) => [id, provider])),
    platformCredentials: {
      resolve: async (_orgId, name) => (serverKeys.includes(name) ? { apiKey: "server-owned" } : null),
    },
  });
  deps = { db: f.db, artifacts: f.artifactDeps, gateway, pubsub: f.pubsub };
});
afterEach(async () => {
  source = null;
  await f.close();
});

const gemini = () =>
  createCredential(f.db, f.keyWrapper, f.owner.id, f.org.id, {
    provider: "gemini",
    label: "clips",
    apiKey: "AQ.gemini-test-key-1234",
  });
/** OpenRouter's key check answers without the network: it accepts the key. */
const keyCheck = (async () => new Response("{}")) as unknown as typeof fetch;
const openrouter = () =>
  createCredential(
    f.db,
    f.keyWrapper,
    f.owner.id,
    f.org.id,
    { provider: "openrouter", label: "clips", apiKey: "sk-or-v1-test-key-1234567890" },
    { fetch: keyCheck },
  );

/** A run of the agent answering the owner in #general. */
async function runFor() {
  const msg = await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "person", userId: f.owner.id },
    body: "@dev make a clip",
  });
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: f.general.id,
      threadRootId: msg.id,
      triggerMessageId: msg.id,
      trigger: "mention",
      hop: 1,
      status: "running",
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
}

type Run = Awaited<ReturnType<typeof runFor>>;

const ctxOf = (run: Run): ToolContext => ({
  db: f.db,
  orgId: f.org.id,
  agentId: f.agent.id,
  runId: run.id,
  channelId: run.channelId,
  threadRootId: run.threadRootId,
  triggerMessageId: run.triggerMessageId,
});

const requestRow = async (id: string) =>
  (await f.db.select().from(schema.videoRequests).where(eq(schema.videoRequests.id, id)))[0];
const videoUsage = () =>
  f.db
    .select()
    .from(schema.usageRecords)
    .where(and(eq(schema.usageRecords.orgId, f.org.id), eq(schema.usageRecords.kind, "video")));
const checkJobs = () =>
  f.db
    .select()
    .from(schema.outbox)
    .where(and(eq(schema.outbox.orgId, f.org.id), eq(schema.outbox.kind, VIDEO_JOB)));
/** The agent's messages in #general after the trigger: the clip and the notices. */
const agentMessages = () =>
  f.db
    .select()
    .from(schema.messages)
    .where(and(eq(schema.messages.orgId, f.org.id), eq(schema.messages.authorType, "agent")));
const noticeOf = (m: { meta: unknown }) =>
  (m.meta as { notice?: { kind: string; refs?: Record<string, string> } }).notice;

describe("which video models a workspace has", () => {
  test("none without a Gemini or OpenRouter key; Gemini's model first with one", async () => {
    const videos = createVideos(deps);
    expect(await videos.models(f.org.id)).toEqual([]);
    await gemini();
    const models = await videos.models(f.org.id);
    expect(models.map((m) => m.id)).toEqual(["gemini-omni-1.2-flash"]);
    expect(models[0]).toMatchObject({ label: expect.any(String), audioOptional: false, lastFrame: true });
    await openrouter();
    const both = (await videos.models(f.org.id)).map((m) => m.id);
    expect(both[0]).toBe("gemini-omni-1.2-flash");
    expect(both).toContain("openrouter:google/veo-3.1-fast");
  });
});

describe("a clip from start to post", () => {
  test("started at once with its worst case reserved; working, then a video file posted as the agent's message", async () => {
    await gemini();
    script = () => ({ workingChecks: 1, costNanoUsd: 1 });
    const run = await runFor();
    const started = await requestVideo(deps, ctxOf(run), {
      prompt: "A lighthouse at dusk, the camera slowly pushing in",
      caption: "Aqui está o vídeo do farol.",
    });
    expect(started).toMatchObject({
      model: "gemini-omni-1.2-flash",
      seconds: 8,
      aspect: "16:9",
      resolution: "720p",
      audio: true,
      adjusted: [],
    });
    // The provider got its own model id on the workspace's Gemini key; nothing was billed yet, the worst case held.
    expect(provider.videoCalls[0]).toMatchObject({
      apiKey: "AQ.gemini-test-key-1234",
      request: { model: "gemini-omni-1.2-flash", seconds: 8, aspect: "16:9", resolution: "720p" },
    });
    expect(await videoUsage()).toHaveLength(0);
    expect((await agentBudgetState(f.db, f.org.id, f.agent.id)).reservedNanoUsd).toBe(OMNI_8S);
    const row = await requestRow(started.id);
    expect(row).toMatchObject({ status: "working", jobId: "fake-video-1", personId: f.owner.id, checks: 0 });
    expect(await checkJobs()).toHaveLength(1);

    // Still working: asked again later.
    await runVideoCheck(deps, f.org.id, started.id);
    expect((await requestRow(started.id))?.checks).toBe(1);
    expect(await checkJobs()).toHaveLength(2);
    expect(await agentMessages()).toHaveLength(0);

    // Made: a video file where the run posts, the agent's message with the caption, billed at the catalog's price
    // (Gemini reports no cost: its `1` is ignored), the reservation released.
    await runVideoCheck(deps, f.org.id, started.id);
    const done = await requestRow(started.id);
    expect(done).toMatchObject({ status: "done", costNanoUsd: OMNI_8S });
    const [file] = await f.db
      .select()
      .from(schema.artifacts)
      .where(eq(schema.artifacts.id, done?.fileId ?? ""));
    expect(file).toMatchObject({ kind: "file", channelId: f.general.id, threadId: null, createdByType: "agent" });
    const [version] = await f.db
      .select()
      .from(schema.artifactVersions)
      .where(eq(schema.artifactVersions.artifactId, done?.fileId ?? ""));
    expect(version).toMatchObject({
      contentType: "video/mp4",
      fileName: "a-lighthouse-at-dusk-the-camera-slowly-pushing.mp4",
    });
    const [posted, ...rest] = await agentMessages();
    expect(rest).toHaveLength(0);
    expect(posted).toMatchObject({
      id: done?.messageId,
      channelId: f.general.id,
      authorAgentId: f.agent.id,
      body: "Aqui está o vídeo do farol.",
    });
    expect((posted?.meta as { artifacts: unknown[] } | undefined)?.artifacts).toEqual([
      expect.objectContaining({
        id: done?.fileId,
        version: 1,
        contentType: "video/mp4",
        name: "a-lighthouse-at-dusk-the-camera-slowly-pushing.mp4",
        width: 1280,
        height: 720,
      }),
    ]);
    const [usage] = await videoUsage();
    expect(usage).toMatchObject({
      id: done?.usageRecordId,
      agentId: f.agent.id,
      personId: f.owner.id,
      runId: run.id,
      provider: "gemini",
      model: "gemini-omni-1.2-flash",
      costNanoUsd: OMNI_8S,
    });
    const budget = await agentBudgetState(f.db, f.org.id, f.agent.id);
    expect(budget.reservedNanoUsd).toBe(0);
    expect(budget.spentNanoUsd).toBe(OMNI_8S);

    // The job running again changes nothing.
    await runVideoCheck(deps, f.org.id, started.id);
    expect(await agentMessages()).toHaveLength(1);
    expect(await videoUsage()).toHaveLength(1);
  });

  test("a rejected default Gemini key starts the same clip through connected OpenRouter and bills once", async () => {
    await gemini();
    await openrouter();
    script = (call) => (call === 1 ? new ProviderError("Unauthorized", false, 401) : {});
    const started = await requestVideo(deps, ctxOf(await runFor()), {
      prompt: "a kite",
      seconds: 8,
      aspect: "9:16",
      caption: "Flight",
    });
    expect(provider.videoCalls[1]).toMatchObject({
      apiKey: "sk-or-v1-test-key-1234567890",
      request: { model: "google/gemini-omni-1.2-flash", prompt: "a kite", seconds: 8, aspect: "9:16" },
    });
    expect(await checkJobs()).toHaveLength(1);
    expect((await agentBudgetState(f.db, f.org.id, f.agent.id)).reservedNanoUsd).toBe(OMNI_8S);
    await runVideoCheck(deps, f.org.id, started.id);
    expect(await requestRow(started.id)).toMatchObject({ status: "done", provider: "openrouter" });
    expect(await videoUsage()).toHaveLength(1);
    expect((await agentMessages()).map((m) => m.body)).toEqual(["Flight"]);
  });

  test("with only the server's OpenRouter key, a rejected Gemini key sends the clip nowhere else", async () => {
    serverKeys = ["openrouter"];
    await gemini();
    script = () => new ProviderError("Unauthorized", false, 401);
    await expect(requestVideo(deps, ctxOf(await runFor()), { prompt: "a kite" })).rejects.toThrow();
    expect(provider.videoCalls).toHaveLength(1);
    expect(await checkJobs()).toHaveLength(0);
  });

  test("a pinned route, an ambiguous timeout or a content refusal never sends the clip elsewhere", async () => {
    await gemini();
    await openrouter();
    const ctx = ctxOf(await runFor());
    script = () => new ProviderError("Unauthorized", false, 401);
    await expect(requestVideo(deps, ctx, { prompt: "kite", model: "gemini-omni-1.2-flash" })).rejects.toThrow();
    script = () => new ProviderError("timeout", true, 504);
    await expect(requestVideo(deps, ctx, { prompt: "kite" })).rejects.toThrow();
    script = () => videoBlockedError("refused");
    await expect(requestVideo(deps, ctx, { prompt: "kite" })).rejects.toThrow();
    expect(provider.videoCalls).toHaveLength(3);
    expect(await checkJobs()).toHaveLength(0);
  });

  test("what the model can't make is adjusted and said; OpenRouter's reported cost is what is billed", async () => {
    await openrouter();
    script = () => ({ costNanoUsd: 700_000_000 });
    const run = await runFor();
    const started = await requestVideo(deps, ctxOf(run), {
      prompt: "a red fox in snow",
      model: "openrouter:google/veo-3.1-fast",
      seconds: 10,
      aspect: "1:1",
      resolution: "1080p",
      audio: false,
    });
    expect(started).toMatchObject({ seconds: 8, aspect: "16:9", resolution: "1080p", audio: false });
    expect(started.adjusted).toEqual(["1:1 → 16:9", "10 s → 8 s"]);
    expect(provider.videoCalls[0]?.request).toMatchObject({ model: "google/veo-3.1-fast", audio: false });
    await runVideoCheck(deps, f.org.id, started.id);
    const [usage] = await videoUsage();
    expect(usage?.costNanoUsd).toBe(700_000_000);
    // A clip with no caption is the file alone.
    const [posted] = await agentMessages();
    expect(posted?.body).toBe("");
  });

  test("`follow_up`: the agent is woken when its clip is posted, with what it said it would do", async () => {
    await gemini();
    const run = await runFor();
    const started = await requestVideo(deps, ctxOf(run), { prompt: "scene one", followUp: "join it with scene two" });
    await runVideoCheck(deps, f.org.id, started.id);
    const notices = (await agentMessages()).filter((m) => noticeOf(m));
    expect(notices).toHaveLength(1);
    expect(noticeOf(notices[0] as { meta: unknown })).toMatchObject({
      kind: "video_result",
      refs: { videoRequestId: started.id, fileId: (await requestRow(started.id))?.fileId },
    });
    expect(notices[0]?.body).toContain("join it with scene two");
  });
});

describe("a clip that isn't made", () => {
  test("an agent taken out of the channel meanwhile isn't woken there", async () => {
    await gemini();
    script = () => ({ fail: videoBlockedError("the prompt names a real person") });
    const started = await requestVideo(deps, ctxOf(await runFor()), { prompt: "someone famous dancing" });
    await removeChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: f.agent.id });
    const runs = () => f.db.select().from(schema.agentRuns);
    const before = (await runs()).length;
    await runVideoCheck(deps, f.org.id, started.id);
    expect((await agentMessages()).filter((m) => noticeOf(m)?.kind === "video_result")).toHaveLength(1);
    expect(await runs()).toHaveLength(before);
  });

  test("refused by the provider: nothing billed, the request failed, the agent told why", async () => {
    await gemini();
    script = () => ({ fail: videoBlockedError("the prompt names a real person") });
    const run = await runFor();
    const started = await requestVideo(deps, ctxOf(run), { prompt: "someone famous dancing" });
    await runVideoCheck(deps, f.org.id, started.id);
    expect(await requestRow(started.id)).toMatchObject({
      status: "failed",
      error: "blocked",
      said: "the prompt names a real person",
    });
    expect(await videoUsage()).toHaveLength(0);
    expect((await agentBudgetState(f.db, f.org.id, f.agent.id)).reservedNanoUsd).toBe(0);
    const [notice] = await agentMessages();
    expect(noticeOf(notice as { meta: unknown })).toMatchObject({ kind: "video_result", refs: { failure: "blocked" } });
    expect(notice?.body).toContain("the prompt names a real person");
    // Told once.
    await runVideoCheck(deps, f.org.id, started.id);
    expect(await agentMessages()).toHaveLength(1);
  });

  test("still working past the timeout: failed as too long, the reservation released", async () => {
    await gemini();
    script = () => ({ workingChecks: 99 });
    const run = await runFor();
    const started = await requestVideo(deps, ctxOf(run), { prompt: "a slow one" });
    const later = new Date(Date.now() + VIDEO_TIMEOUT_MS + 60_000);
    await runVideoCheck({ ...deps, now: () => later }, f.org.id, started.id);
    expect(await requestRow(started.id)).toMatchObject({ status: "failed", error: "timeout" });
    expect((await agentBudgetState(f.db, f.org.id, f.agent.id)).reservedNanoUsd).toBe(0);
  });

  test("a budget that can't pay the worst case is refused before the provider is asked", async () => {
    await f.db
      .update(schema.agents)
      .set({ monthlyBudgetNanoUsd: OMNI_8S - 1 })
      .where(eq(schema.agents.id, f.agent.id));
    await gemini();
    const run = await runFor();
    await expect(requestVideo(deps, ctxOf(run), { prompt: "a lighthouse" })).rejects.toBeInstanceOf(
      BudgetExceededError,
    );
    expect(provider.videoCalls).toHaveLength(0);
    const [row] = await f.db.select().from(schema.videoRequests);
    expect(row).toMatchObject({ status: "failed", error: "budget" });
  });

  test("no more than four in the making at once", async () => {
    await gemini();
    script = () => ({ workingChecks: 99 });
    const run = await runFor();
    for (let i = 0; i < VIDEOS_AT_ONCE; i++) await requestVideo(deps, ctxOf(run), { prompt: `clip ${i}` });
    await expect(requestVideo(deps, ctxOf(run), { prompt: "one more" })).rejects.toMatchObject({
      code: "videos.too_many",
    });
  });
});

describe("generate_video, as a run calls it", () => {
  async function call(run: Run, input: Record<string, unknown>): Promise<ToolOutput> {
    const r = await f.tools?.invoke(ctxOf(run), {
      toolUseId: `tu_${crypto.randomUUID()}`,
      name: "generate_video",
      input,
    });
    if (r?.type !== "result") throw new Error(`expected a result, got ${r?.type}`);
    return r.output;
  }

  test("with only Gemini, an authentication failure leaves no work pending or key in the tool reply", async () => {
    const docs = liveDocsFor(f, "a");
    try {
      await gemini();
      source = createLiveFileToolSource({ artifacts: f.artifactDeps, live: docs, videos: createVideos(deps) });
      script = () => new ProviderError("API key not valid: AQ.gemini-test-key-1234", false, 400);
      const out = await call(await runFor(), { prompt: "a kite" });
      expect(out.isError).toBe(true);
      expect(out.content).toContain("Gemini");
      expect(out.content).not.toContain("AQ.gemini-test-key-1234");
      expect(provider.videoCalls).toHaveLength(1);
      expect(await checkJobs()).toHaveLength(0);
      expect((await agentBudgetState(f.db, f.org.id, f.agent.id)).reservedNanoUsd).toBe(0);
    } finally {
      await docs.stop();
    }
  });

  test("offered only with a video model; answers at once that the clip is on its way", async () => {
    const docs = liveDocsFor(f, "a");
    try {
      source = createLiveFileToolSource({ artifacts: f.artifactDeps, live: docs, videos: createVideos(deps) });
      const run = await runFor();
      const before = await lazy.tools(ctxOf(run));
      expect(before.some((t) => t.name === "generate_video")).toBe(false);
      await gemini();
      const tool = (await lazy.tools(ctxOf(run))).find((t) => t.name === "generate_video");
      expect(tool?.scope).toBe("drive:write");
      expect(tool?.description).toContain("gemini-omni-1.2-flash");
      const out = await call(run, { prompt: "a lighthouse at dusk", caption: "Seu vídeo", seconds: 2 });
      expect(out.isError).toBeFalsy();
      expect(out.content).toContain("Started the video");
      expect(out.content).toContain("posted here by itself");
      expect(out.content).toContain("2 s → 3 s");
      expect(await checkJobs()).toHaveLength(1);
    } finally {
      await docs.stop();
    }
  });
});
