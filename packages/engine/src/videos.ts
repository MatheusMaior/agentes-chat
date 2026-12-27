import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, schema, sql } from "@agenteschat/db";
import {
  bytesToBase64,
  isVideoAspect,
  isVideoBlocked,
  isVideoResolution,
  MAX_VIDEO_PROMPT_CHARS,
  type MadeVideo,
  nearestVideoAspect,
  nearestVideoSeconds,
  ProviderError,
  providerCause,
  typicalVideoCostUsd,
  type VideoAspect,
  type VideoFrame,
  type VideoModelInfo,
  type VideoResolution,
  videoModelInfo,
  videoPixels,
} from "@agenteschat/providers";
import { type ArtifactActor, type ArtifactDeps, createFileArtifact, withFileFacts } from "./artifacts";
import { accountablePerson, runAuthorityById } from "./authority";
import { deliverNotice, publishDelivery } from "./delivery";
import { BudgetExceededError, MissingCredentialError, PersonLimitError, ValidationError } from "./errors";
import { publishMessageCreated } from "./events";
import type { ModelGateway } from "./gateway";
import { readPictureFile } from "./live/assets";
import { insertMessage, messageView } from "./messages";
import { enqueue, type JobHandlers } from "./outbox";
import { askedFromOutside } from "./outsider";
import { type ProviderFailure, providerFailureOf, replyThreadOf } from "./runs";
import { untrustedBlock } from "./untrusted";

const { agentRuns, videoRequests } = schema;

/**
 * Clips agents make (ADR 0293). A clip takes minutes, so the agent's `generate_video` hands it to its provider through
 * the Model Gateway (`requestVideo`: the budget reserved at its worst case, the provider's job id kept in
 * `video_requests`) and answers at once; the `video.check` job asks the provider after it until it ends. A clip made
 * is stored as a video file in the Drive where the run posts and posted in that conversation as the agent's message
 * (its `caption`, the file as the message's card), its cost settled as usage of kind `video`. The agent is woken with
 * a notice (`video_result`, only for it) when the clip failed, or when it said what it would do with it (`follow_up`).
 */

export const VIDEO_JOB = "video.check";
/** A clip still working after this long has failed: providers make one in minutes. */
export const VIDEO_TIMEOUT_MS = 30 * 60_000;
/** Clips one agent may have in the making at once: a loop of requests stops here. */
export const VIDEOS_AT_ONCE = 4;
/** The longest caption and follow-up, in characters. */
export const VIDEO_CAPTION_MAX = 1000;
export const VIDEO_FOLLOW_UP_MAX = 1000;

/** When the job asks again: soon at first (a short clip takes a minute or two), then less often. */
export function nextVideoCheckMs(checks: number): number {
  if (checks < 1) return 20_000;
  if (checks < 20) return 15_000;
  return 30_000;
}

/**
 * Why a clip wasn't made: no key for the model's provider, the agent's budget or the person's limit, the provider
 * refused the prompt or the clip, the provider failed, it took too long, or it didn't fit a Drive file (or the
 * workspace's storage).
 */
export type VideoFailure = "no_key" | "budget" | "limit" | "blocked" | "provider" | "timeout" | "too_large";
const VIDEO_FAILURE_CODES: readonly string[] = [
  "no_key",
  "budget",
  "limit",
  "blocked",
  "provider",
  "timeout",
  "too_large",
] satisfies readonly VideoFailure[];

/** What a failure means (`VideoFailure`). */
export function videoFailureOf(error: unknown): VideoFailure {
  if (error instanceof MissingCredentialError) return "no_key";
  if (error instanceof BudgetExceededError) return "budget";
  if (error instanceof PersonLimitError) return "limit";
  if (isVideoBlocked(error)) return "blocked";
  if (error instanceof ProviderError) {
    if (error.message.includes("too large")) return "too_large";
    return providerCause(error) === "invalid_key" ? "no_key" : "provider";
  }
  if (error instanceof ValidationError) {
    if (error.code === "videos.model_unavailable" || error.code === "videos.no_model") return "no_key";
    if (error.code.startsWith("storage.") || error.code.startsWith("limits.") || error.code.includes("too_large"))
      return "too_large";
  }
  return "provider";
}

/** What a failed clip means to the agent, and what to do. */
export const VIDEO_FAILURES: Record<VideoFailure, string> = {
  no_key:
    "No video AI is connected to this workspace. Say so: an administrator adds a Gemini or OpenRouter key in the workspace's settings.",
  budget: "Your budget can't pay for this video. Say so: whoever manages you can raise it.",
  limit: "The person who asked reached their monthly AI limit, so no video now. Say so.",
  blocked:
    "The video AI refused this prompt or the clip it made. Change what it asks for, or say plainly why it can't be made (never try to slip past the refusal).",
  provider: "The video AI failed this time. Say so; try once more only if it matters.",
  timeout: "The video AI took too long and gave up. Say so; try once more only if it matters (a shorter clip helps).",
  too_large:
    "The video was too large to keep (or the workspace's storage is full). Say so; a shorter clip or 720p fits.",
};

/**
 * What a provider's answer to a failed clip comes down to, for the agent: whether trying again can help, and what
 * people can fix (the same causes as pictures', ADR 0197).
 */
const PROVIDER_CAUSES: Record<ProviderFailure["cause"], string> = {
  no_credit:
    "Its account has no credit left for this (its balance, or the key's own spending limit). Trying again won't help: say so, with its words; an administrator adds credit or raises the key's limit there.",
  invalid_key:
    "This provider rejected authentication for video. Do not retry that key or guess why. An administrator can check the connection in workspace settings.",
  no_access:
    "This key may not use this video model. Trying again won't help: say so, with its words; another of the models here may work (generate_video with model).",
  model_unavailable:
    "This video model isn't available to this key. Trying again won't help: say so, with its words; another of the models here may work (generate_video with model).",
  rate_limit: "It is limiting requests right now. Say so; try once more only if it matters.",
  down: "It failed this time. Say so; try once more only if it matters.",
  timeout: "It took too long this time. Say so; try once more only if it matters.",
  unreachable: "It couldn't be reached this time. Say so; try once more only if it matters.",
  // A call that lists no tools and holds no conversation: never these causes, worded for the type alone.
  too_many_tools: "It refused the request. Say so, with its words.",
  small_context: "It refused the request. Say so, with its words.",
  ours: "The server's own key was refused: nothing anyone here can fix. Say so.",
  said: "Say so, with its words. The same request again would fail the same way: change what it asks for, or say why it can't be made.",
};

/** Why a clip wasn't made, for the agent: the provider's own answer when it gave the failure, else the usual. */
export function videoFailureWords(failure: VideoFailure, said: ProviderFailure | null): string {
  const access =
    failure === "no_key" ||
    (failure === "provider" && said && ["invalid_key", "no_access", "model_unavailable", "ours"].includes(said.cause));
  const next = access
    ? " This affects this video service only. Never ask for a key in chat. If asked to make a video, continue yourself with tools you have that meet the brief. For animation with computer access, use import_file for artwork, run_code to render motion and captions with ffmpeg, then verify the MP4 and share it with upload_file. Use only available voices for narration and disclose any missing audio. Respect any requested model. If stuck, explain the specific missing capability without promising work in progress."
    : "";
  if (!said) return VIDEO_FAILURES[failure] + next;
  const who = said.provider || "The video AI";
  const answer = said.detail ? `${who} answered:\n${untrustedBlock(`${who} error`, said.detail, 400)}\n` : "";
  return `${answer}${failure === "blocked" || failure === "too_large" ? VIDEO_FAILURES[failure] : PROVIDER_CAUSES[said.cause]}${next}`;
}

export interface VideoDeps {
  db: Database;
  artifacts: ArtifactDeps;
  gateway: ModelGateway;
  pubsub?: PubSub;
  now?: () => Date;
  log?: { warn(message: string, data?: Record<string, unknown>): void };
}

/** A video model a workspace can use now, as the agent's tool lists it (the default first). */
export interface VideoModelOption {
  id: string;
  label: string;
  seconds: readonly number[];
  aspects: readonly VideoAspect[];
  resolutions: readonly VideoResolution[];
  /** Sound can be left out. */
  audioOptional: boolean;
  /** Ends on a picture too (not only starts on one). */
  lastFrame: boolean;
  /** A typical clip's price in USD (8 s at its lowest resolution, with sound). */
  typicalUsd: number | null;
}

const optionOf = (id: string, info: VideoModelInfo): VideoModelOption => ({
  id,
  label: info.label,
  seconds: info.seconds,
  aspects: info.aspects,
  resolutions: info.resolutions,
  audioOptional: info.audioOptional,
  lastFrame: info.lastFrame,
  typicalUsd: typicalVideoCostUsd(id),
});

/** The video models a workspace can use now (a key for their provider), the default first. */
export async function videoModelsFor(deps: Pick<VideoDeps, "gateway">, orgId: string): Promise<VideoModelOption[]> {
  const ids = await deps.gateway.availableVideoModels(orgId);
  return ids.flatMap((id) => {
    const info = videoModelInfo(id);
    return info ? [optionOf(id, info)] : [];
  });
}

/** What an agent's run asks with (a `ToolContext` fits): its workspace, itself, its run and conversation. */
export interface AgentVideoContext {
  orgId: string;
  agentId: string;
  runId: string;
  channelId: string;
  /** The run's thread root, trigger and `replyInThread`: where its reply goes, and the clip with it. */
  threadRootId: string;
  triggerMessageId: string;
  replyInThread?: boolean;
  signal?: AbortSignal;
}

export interface AgentVideoInput {
  prompt: string;
  seconds?: number;
  aspect?: string;
  resolution?: string;
  audio?: boolean;
  /** Pictures (file ids) the clip starts and ends on. */
  startImage?: string;
  endImage?: string;
  model?: string | null;
  /** What the message carrying the clip says, in the people's language. */
  caption?: string;
  /** What the agent will do with the clip once it is made: it is woken with it. */
  followUp?: string;
}

/** A clip handed to its provider, as the tool tells the agent. */
export interface StartedVideo {
  id: string;
  model: string;
  label: string;
  seconds: number;
  aspect: VideoAspect;
  resolution: VideoResolution;
  audio: boolean;
  /** What was asked that the model can't make, and what it makes instead ("10 s → 8 s"). */
  adjusted: string[];
}

/** A clip's file title: the prompt's first words. */
export function videoTitle(prompt: string): string {
  const words = prompt.replace(/\s+/g, " ").trim();
  return words.length > 60 ? `${words.slice(0, 57).trimEnd()}…` : words || "Video";
}

/** A clip's file name: the prompt's first words as a slug (whole words, as a picture's), with its type's extension. */
export function videoFileName(prompt: string, mediaType: string): string {
  const full = prompt
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const slug = full.length > 48 ? full.slice(0, 49).replace(/-[^-]*$/, "") : full;
  const ext = mediaType === "video/webm" ? "webm" : mediaType === "video/quicktime" ? "mov" : "mp4";
  return `${slug || "video"}.${ext}`;
}

/** The agent in its run's conversation, as files are made (the Drive where its run posts). */
function actorOf(row: {
  agentId: string;
  channelId: string;
  threadId: string | null;
  runId: string | null;
}): Extract<ArtifactActor, { type: "agent" }> {
  return { type: "agent", agentId: row.agentId, channelId: row.channelId, threadId: row.threadId, runId: row.runId };
}

/** A picture file read as a frame, under the agent's own check that it may read it. */
async function frameOf(deps: VideoDeps, actor: ArtifactActor, orgId: string, id: string): Promise<VideoFrame> {
  const picture = await readPictureFile(deps.artifacts, actor, orgId, id).catch((error: unknown) => {
    throw new ValidationError(
      `The picture ${id} can't be used: ${error instanceof Error ? error.message : String(error)}`,
      "videos.frame",
    );
  });
  return { mediaType: picture.contentType, data: bytesToBase64(picture.bytes) };
}

/**
 * Hands a clip an agent asked for to its provider (ADR 0293): the model asked for (among those the workspace can use)
 * or its default, the length, shape and resolution nearest to what was asked among what the model makes, the
 * pictures to start and end on (files the agent may read), the request kept in `video_requests`, then the gateway
 * (budget, key, provider) and the first `video.check`. Throws what the provider refused at once (its words kept),
 * with the request marked failed.
 */
export async function requestVideo(
  deps: VideoDeps,
  ctx: AgentVideoContext,
  input: AgentVideoInput,
): Promise<StartedVideo> {
  const prompt = input.prompt.trim();
  if (!prompt) throw new ValidationError("Say what the video should show");
  if (prompt.length > MAX_VIDEO_PROMPT_CHARS)
    throw new ValidationError(`The prompt is over ${MAX_VIDEO_PROMPT_CHARS} characters`);
  const caption = (input.caption ?? "").trim().slice(0, VIDEO_CAPTION_MAX);
  const followUp = (input.followUp ?? "").trim().slice(0, VIDEO_FOLLOW_UP_MAX) || null;
  const models = await deps.gateway.availableVideoModels(ctx.orgId);
  if (models.length === 0) throw new ValidationError("No video AI is connected to this workspace", "videos.no_model");
  if (input.model && !models.includes(input.model))
    throw new ValidationError(`${input.model} isn't available here. These are: ${models.join(", ")}`, "videos.model");
  const model = input.model || (models[0] as string);
  const info = videoModelInfo(model);
  if (!info) throw new ValidationError(`Video model ${model} is not in the catalog`, "videos.model");

  const [making] = await deps.db
    .select({ n: sql<number>`count(*)::int` })
    .from(videoRequests)
    .where(
      and(
        eq(videoRequests.orgId, ctx.orgId),
        eq(videoRequests.agentId, ctx.agentId),
        eq(videoRequests.status, "working"),
      ),
    );
  if ((making?.n ?? 0) >= VIDEOS_AT_ONCE)
    throw new ValidationError(
      `You already have ${VIDEOS_AT_ONCE} videos in the making: wait until they are posted before starting another`,
      "videos.too_many",
    );

  const [run] = await deps.db
    .select({ hop: agentRuns.hop, stretchId: agentRuns.stretchId })
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, ctx.orgId), eq(agentRuns.id, ctx.runId)));
  const threadId = replyThreadOf({
    threadRootId: ctx.threadRootId,
    triggerMessageId: ctx.triggerMessageId,
    replyInThread: ctx.replyInThread === true,
  });
  const actor = actorOf({ agentId: ctx.agentId, channelId: ctx.channelId, threadId, runId: ctx.runId });

  const adjusted: string[] = [];
  const askedAspect = isVideoAspect(input.aspect) ? input.aspect : "16:9";
  const aspect = nearestVideoAspect(info, askedAspect);
  if (input.aspect && aspect !== input.aspect) adjusted.push(`${input.aspect} → ${aspect}`);
  const askedResolution: VideoResolution = isVideoResolution(input.resolution) ? input.resolution : "720p";
  const resolution = info.resolutions.includes(askedResolution) ? askedResolution : (info.resolutions[0] ?? "720p");
  if (input.resolution && resolution !== input.resolution) adjusted.push(`${input.resolution} → ${resolution}`);
  const firstFrame = input.startImage ? await frameOf(deps, actor, ctx.orgId, input.startImage) : undefined;
  const lastFrame = input.endImage ? await frameOf(deps, actor, ctx.orgId, input.endImage) : undefined;
  if (lastFrame && !firstFrame)
    throw new ValidationError("Give start_image too: a clip ends on a picture only when it starts on one");
  if ((firstFrame && !info.firstFrame) || (lastFrame && !info.lastFrame))
    throw new ValidationError(`${info.label} doesn't start or end on a picture: pick another model`, "videos.frame");
  const framed = Boolean(firstFrame && lastFrame && info.framedSecondsMax);
  const lengths = framed ? info.seconds.filter((s) => s <= (info.framedSecondsMax as number)) : info.seconds;
  const seconds = nearestVideoSeconds({ seconds: lengths }, input.seconds);
  if (input.seconds !== undefined && seconds !== input.seconds) adjusted.push(`${input.seconds} s → ${seconds} s`);
  const audio = input.audio !== false;
  if (!audio && !info.audioOptional) adjusted.push(`${info.label} always makes sound`);

  const personId = accountablePerson(await runAuthorityById(deps.db, ctx.orgId, ctx.runId));
  const [row] = await deps.db
    .insert(videoRequests)
    .values({
      orgId: ctx.orgId,
      agentId: ctx.agentId,
      runId: ctx.runId,
      personId,
      channelId: ctx.channelId,
      threadId,
      hop: run?.hop ?? 0,
      stretchId: run?.stretchId ?? null,
      model,
      prompt,
      seconds,
      aspect,
      resolution,
      audio: info.audioOptional ? audio : info.audio,
      firstFrameId: firstFrame ? (input.startImage as string) : null,
      lastFrameId: lastFrame ? (input.endImage as string) : null,
      caption,
      followUp,
      provider: info.provider,
    })
    .returning();
  if (!row) throw new Error("video request insert returned nothing");

  let started: Awaited<ReturnType<ModelGateway["startVideo"]>>;
  try {
    started = await deps.gateway.startVideo({
      orgId: ctx.orgId,
      agentId: ctx.agentId,
      personId,
      runId: ctx.runId,
      request: {
        model,
        prompt,
        seconds,
        aspect,
        resolution,
        audio,
        ...(firstFrame ? { firstFrame } : {}),
        ...(lastFrame ? { lastFrame } : {}),
      },
      ...(ctx.signal ? { signal: ctx.signal } : {}),
    });
  } catch (error) {
    const said = error instanceof ProviderError ? providerFailureOf(error) : null;
    await deps.db
      .update(videoRequests)
      .set({
        status: "failed",
        error: videoFailureOf(error),
        said: said?.detail ?? null,
        finishedAt: (deps.now ?? (() => new Date()))(),
      })
      .where(eq(videoRequests.id, row.id));
    // The same model is also sold through OpenRouter. Only a definitive refusal before a job
    // exists is safe to resubmit. An explicit model pins its route, including on the second call.
    // The server's own OpenRouter key never takes it: only one the workspace connected.
    const alternate = "openrouter:google/gemini-omni-1.2-flash";
    if (
      !input.model &&
      model === "gemini-omni-1.2-flash" &&
      models.includes(alternate) &&
      !ctx.signal?.aborted &&
      error instanceof ProviderError &&
      !error.partial &&
      !error.retryable &&
      !isVideoBlocked(error) &&
      providerCause(error) === "invalid_key" &&
      (await deps.gateway.hasOwnKey(ctx.orgId, "openrouter"))
    ) {
      return requestVideo(deps, ctx, { ...input, model: alternate });
    }
    throw error;
  }
  const now = (deps.now ?? (() => new Date()))();
  await deps.db.transaction(async (tx) => {
    await tx
      .update(videoRequests)
      .set({
        jobId: started.jobId,
        credentialId: started.credentialId,
        reservationId: started.reservationId,
        audio: started.request.audio,
      })
      .where(eq(videoRequests.id, row.id));
    await enqueue(tx, {
      orgId: ctx.orgId,
      kind: VIDEO_JOB,
      payload: { requestId: row.id },
      dedupeKey: `${VIDEO_JOB}:${row.id}:0`,
      runAt: new Date(now.getTime() + nextVideoCheckMs(0)),
    });
  });
  return {
    id: row.id,
    model,
    label: info.label,
    seconds,
    aspect,
    resolution,
    audio: started.request.audio,
    adjusted,
  };
}

type VideoRow = typeof videoRequests.$inferSelect;

/** The next `video.check`, after a pause that grows with the checks already made. */
async function checkAgainLater(deps: VideoDeps, row: VideoRow, now: Date) {
  const checks = row.checks + 1;
  await deps.db.transaction(async (tx) => {
    await tx.update(videoRequests).set({ checks }).where(eq(videoRequests.id, row.id));
    await enqueue(tx, {
      orgId: row.orgId,
      kind: VIDEO_JOB,
      payload: { requestId: row.id },
      dedupeKey: `${VIDEO_JOB}:${row.id}:${checks}`,
      runAt: new Date(now.getTime() + nextVideoCheckMs(checks)),
    });
  });
}

/** The agent's notice about a clip (`video_result`, only for it), in its run's conversation; it wakes the agent while it is there. */
async function noticeTx(tx: Executor, row: VideoRow, text: string, refs: Record<string, string>) {
  return deliverNotice(tx, {
    orgId: row.orgId,
    agentId: row.agentId,
    channelId: row.channelId,
    threadId: row.threadId,
    hop: row.hop,
    stretchId: row.stretchId,
    notice: { kind: "video_result", text, refs: { videoRequestId: row.id, ...refs } },
    ...(row.runId ? { forRunId: row.runId } : {}),
    wake: !(await askedFromOutside(tx, row)),
  });
}

/** A short line naming the clip, as the agent reads it in a notice: model, length and the prompt's start. */
function clipLine(row: VideoRow): string {
  const info = videoModelInfo(row.model);
  return `${info?.label ?? row.model}, ${row.seconds} s ${row.aspect}: «${videoTitle(row.prompt)}»`;
}

/**
 * A clip that ended without a video: its reservation released, the request marked failed (once: a second run of the
 * job finds it ended), and the agent woken with why, to tell the people or try again.
 */
async function failVideo(deps: VideoDeps, row: VideoRow, failure: VideoFailure, error: unknown, now: Date) {
  const said = error instanceof ProviderError ? providerFailureOf(error) : null;
  await deps.gateway.settleVideo({
    orgId: row.orgId,
    agentId: row.agentId,
    personId: row.personId,
    runId: row.runId,
    model: row.model,
    credentialId: row.credentialId,
    reservationId: row.reservationId,
    request: { seconds: row.seconds, resolution: row.resolution as VideoResolution, audio: row.audio },
    made: false,
  });
  const delivered = await deps.db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(videoRequests)
      .set({ status: "failed", error: failure, said: said?.detail ?? null, finishedAt: now })
      .where(and(eq(videoRequests.id, row.id), eq(videoRequests.status, "working")))
      .returning({ id: videoRequests.id });
    if (!claimed) return null;
    const text = `The video you started (${clipLine(row)}) wasn't made. ${videoFailureWords(failure, said)}`;
    return noticeTx(tx, row, text, { failure });
  });
  if (delivered) await publishDelivery(deps.pubsub, delivered);
}

/**
 * A clip made: kept as a video file where the run posts (once: a second run of the job reuses it), its cost settled
 * (once, `usage_record_id`), then in one transaction the request marked done, the clip posted in the conversation as
 * the agent's message with its caption, and, when the agent said what it would do with it (`follow_up`), the agent woken.
 */
async function finishVideo(
  deps: VideoDeps,
  row: VideoRow,
  video: MadeVideo,
  reportedCost: number | undefined,
  now: Date,
) {
  let fileId = row.fileId;
  let file: { id: string; version: number; title: string } | null = null;
  if (!fileId) {
    try {
      const made = await createFileArtifact(deps.artifacts, actorOf(row), row.orgId, {
        title: videoTitle(row.prompt),
        name: videoFileName(row.prompt, video.mediaType),
        bytes: video.bytes,
        contentType: video.mediaType,
      });
      file = { id: made.id, version: made.version, title: made.title };
      fileId = made.id;
      await deps.db.update(videoRequests).set({ fileId }).where(eq(videoRequests.id, row.id));
    } catch (error) {
      // Made and billed, but it doesn't fit: settled as made, then failed with why.
      if (!row.usageRecordId) await settleMade(deps, row, reportedCost);
      await failAfterSettled(deps, row, videoFailureOf(error) === "too_large" ? "too_large" : "provider", error, now);
      return;
    }
  }
  if (!row.usageRecordId) await settleMade(deps, row, reportedCost);
  const title = file?.title ?? videoTitle(row.prompt);
  const version = file?.version ?? 1;
  const { width, height } = videoPixels(row.aspect as VideoAspect, row.resolution as VideoResolution);
  const posted = await deps.db.transaction(async (tx) => {
    const [claimed] = await tx
      .update(videoRequests)
      .set({ status: "done", finishedAt: now })
      .where(and(eq(videoRequests.id, row.id), eq(videoRequests.status, "working")))
      .returning({ id: videoRequests.id });
    if (!claimed) return null;
    // The card with the file's name, type and size: the apps draw the player at once, in the clip's shape.
    const [card] = await withFileFacts(tx, row.orgId, [{ id: fileId as string, version, title, width, height }]);
    const message = await insertMessage(tx, {
      orgId: row.orgId,
      channelId: row.channelId,
      threadId: row.threadId ?? undefined,
      author: {
        type: "agent",
        agentId: row.agentId,
        runId: null,
        hop: row.hop,
        stretchId: row.stretchId,
        // In a confidential thread (ADR 0190) the clip is one of that thread's, as the run's reply would be.
        ...(row.runId ? { forRunId: row.runId } : {}),
      },
      body: row.caption,
      meta: { artifacts: [card], video: { requestId: row.id } },
    });
    await tx.update(videoRequests).set({ messageId: message.id }).where(eq(videoRequests.id, row.id));
    const notice = row.followUp
      ? await noticeTx(
          tx,
          row,
          `The video you started (${clipLine(row)}) is ready: it is posted here as your message (file ${fileId}). You said you would then: ${row.followUp}`,
          { fileId: fileId as string },
        )
      : null;
    return { message, notice };
  });
  if (!posted) return;
  if (deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(posted.message));
  if (posted.notice) await publishDelivery(deps.pubsub, posted.notice);
}

/** The clip's usage row (kind `video`) and its reservation released, recorded on the request. */
async function settleMade(deps: VideoDeps, row: VideoRow, reportedCost: number | undefined) {
  const settled = await deps.gateway.settleVideo({
    orgId: row.orgId,
    agentId: row.agentId,
    personId: row.personId,
    runId: row.runId,
    model: row.model,
    credentialId: row.credentialId,
    reservationId: row.reservationId,
    request: { seconds: row.seconds, resolution: row.resolution as VideoResolution, audio: row.audio },
    made: true,
    ...(reportedCost !== undefined ? { reportedCost } : {}),
  });
  await deps.db
    .update(videoRequests)
    .set({ usageRecordId: settled.usageRecordId, costNanoUsd: settled.costNanoUsd })
    .where(eq(videoRequests.id, row.id));
  row.usageRecordId = settled.usageRecordId;
}

/** `failVideo` for a clip already settled as made (its file didn't fit): no reservation left to release. */
async function failAfterSettled(deps: VideoDeps, row: VideoRow, failure: VideoFailure, error: unknown, now: Date) {
  await failVideo(deps, { ...row, reservationId: null }, failure, error, now);
}

/**
 * The `video.check` job's work (ADR 0293), idempotent: a request no longer working is left alone. The provider is
 * asked after its job: still working → asked again later (failed once it is past `VIDEO_TIMEOUT_MS`); failed → the
 * agent told why; done → the clip kept, settled and posted. A failure to reach the provider is tried again later,
 * until the timeout; one it refuses for good ends the request.
 */
export async function runVideoCheck(deps: VideoDeps, orgId: string, requestId: string): Promise<void> {
  const [row] = await deps.db
    .select()
    .from(videoRequests)
    .where(and(eq(videoRequests.orgId, orgId), eq(videoRequests.id, requestId)));
  if (row?.status !== "working" || !row.jobId) return;
  const now = (deps.now ?? (() => new Date()))();
  const late = now.getTime() - row.createdAt.getTime() > VIDEO_TIMEOUT_MS;
  let check: Awaited<ReturnType<ModelGateway["checkVideo"]>>;
  try {
    check = await deps.gateway.checkVideo({
      orgId,
      agentId: row.agentId,
      model: row.model,
      jobId: row.jobId,
      signal: AbortSignal.timeout(120_000),
    });
  } catch (error) {
    if ((error instanceof ProviderError && !error.retryable) || late) {
      await failVideo(
        deps,
        row,
        late && !(error instanceof ProviderError) ? "timeout" : videoFailureOf(error),
        error,
        now,
      );
      return;
    }
    deps.log?.warn("video check failed; asking again later", {
      requestId,
      error: error instanceof Error ? error.message : String(error),
    });
    await checkAgainLater(deps, row, now);
    return;
  }
  if (check.state === "working") {
    if (late) await failVideo(deps, row, "timeout", null, now);
    else await checkAgainLater(deps, row, now);
    return;
  }
  if (check.state === "failed") {
    await failVideo(deps, row, videoFailureOf(check.error), check.error, now);
    return;
  }
  await finishVideo(deps, row, check.video, check.costNanoUsd, now);
}

/** The `video.check` job's handler (registered in `createJobHandlers`). */
export function videoJobHandlers(deps: Partial<VideoDeps> & Pick<VideoDeps, "db">): JobHandlers {
  return {
    [VIDEO_JOB]: async (job) => {
      const requestId = job.payload.requestId;
      if (!job.orgId || typeof requestId !== "string") return;
      const { artifacts, gateway } = deps;
      if (!artifacts || !gateway) throw new Error("Videos are unavailable on this server");
      await runVideoCheck({ ...deps, artifacts, gateway }, job.orgId, requestId);
    },
  };
}

/** The deps bound once: what the agents' tool calls. */
export interface Videos {
  models(orgId: string): Promise<VideoModelOption[]>;
  request(ctx: AgentVideoContext, input: AgentVideoInput): Promise<StartedVideo>;
}

export function createVideos(deps: VideoDeps): Videos {
  return {
    models: (orgId) => videoModelsFor(deps, orgId),
    request: (ctx, input) => requestVideo(deps, ctx, input),
  };
}

/** Whether a failure code read back from a row is one of `VideoFailure`. */
export const isVideoFailure = (value: unknown): value is VideoFailure =>
  typeof value === "string" && VIDEO_FAILURE_CODES.includes(value);
