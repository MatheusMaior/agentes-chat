import type { BlobStore, BlobStoreResolver, PubSub, SpeechEngine, SpeechFailure } from "@agenteschat/adapters";
import { audioExtensionOf, firstWords, SpeechError, speechFailureOf, typingTopic } from "@agenteschat/adapters";
import {
  and,
  asc,
  count,
  type Database,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  ne,
  or,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { type ArtifactActor, requesterSharedChannels } from "./artifacts";
import { UUID } from "./authority";
import { requireChannelAccess } from "./channels";
import { threadIsConfidential } from "./confidential";
import { markChannelRead } from "./dms";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishTyping, publishUserEvent } from "./events";
import type { Judge } from "./judge";
import { type LiveAskSelection, liveRefFor } from "./live/conversation";
import { surfaceWordsMeta } from "./message-origin";
import { type MessageVoice, voiceOf } from "./message-preview";
import { attachmentRefsFor, MAX_MESSAGE_LENGTH, postPersonMessage } from "./messages";
import { can } from "./organizations";
import { enqueue } from "./outbox";
import { agentSearchChannels } from "./search";
import { billingHold } from "./standing";
import { tellSurfaceVoiceDropped } from "./surfaces/deliveries";

const { voiceClips, agentRuns, agents, channels, messages, organizationMembers, organizationSettings, users } = schema;

/**
 * Voice messages (ADR 0100). To people a voice message is its audio: the app never shows the words. To agents it is
 * those words, in `messages.body`, so routing, context and search work as for any message. The recording is stored
 * first and the message posted from a job, so what was said survives a closed app or a provider's bad minute.
 */
export const VOICE_JOB = "voice.transcribe";
export const VOICE_MAX_MS = 5 * 60_000;
/** The clock in the app and the recording's real end differ a little. */
const VOICE_DURATION_SLACK_MS = 5_000;
/** Five minutes of the apps' recordings, well under what any provider takes. */
export const VOICE_MAX_BYTES = 25 * 1024 * 1024;
export const VOICE_MIN_MS = 300;
/** Bars the player draws, at most. */
const MAX_PEAKS = 200;
const VOICE_ATTEMPTS = 4;
const DAY_MS = 24 * 3600_000;
/** What an agent reads when no engine could make out the words. */
export const VOICE_NO_WORDS_BODY = "(voice message: the words could not be made out)";
/** Sanitized terminal diagnostic for a voice message that could not be transcribed. */
export function voiceFailureBody(failure: SpeechFailure): string {
  return `(voice message: the words could not be made out; provider: ${failure.provider}, category: ${failure.category})`;
}
/** What an agent reads of a recording made while nothing on this server turns voice into text. */
export const VOICE_NO_ENGINE_BODY =
  "(a voice message, and this server has no speech-to-text, so you can't hear it: tell the person, and that typing it works)";

/** What the apps record, and all that is ever served back from our own address. */
/** Bun names a multipart file's type after its extension: `.webm` and `.mp4` arrive as video, and these only hold audio. */
const VOICE_ARRIVES_AS: Record<string, string> = { "video/webm": "audio/webm", "video/mp4": "audio/mp4" };
const VOICE_TYPES = [
  "audio/mp4",
  "audio/m4a",
  "audio/x-m4a",
  "audio/aac",
  "audio/webm",
  "audio/ogg",
  "audio/mpeg",
  "audio/wav",
];

/** Limits on agentes.chat's own servers (ADR 0100); null everywhere else. Zero turns a limit off. */
export interface VoiceLimits {
  personMinutesPerDay: number;
  orgMinutesPerMember: number;
  orgMinMinutesPerDay: number;
}

export interface VoiceDeps {
  db: Database;
  pubsub: PubSub;
  blobs: BlobStoreResolver;
  engines: () => SpeechEngine[];
  limits: VoiceLimits | null;
  /** Days a recording is kept (`VOICE_RETENTION_DAYS`); 0: forever. */
  retentionDays: number;
  judge?: Judge | null;
  /** Tests: how long an engine works alone (`hedgeAfterMs`). */
  hedgeAfterMs?: (durationMs: number) => number;
  /** Tests: how often "gravando áudio…" goes out again while the words are made out (`VOICE_BEAT_MS`). */
  beatMs?: number;
}

/** How long an engine has a recording to itself before the next one starts beside it: 19 s for 88 s of audio. */
export const hedgeAfterMs = (durationMs: number) => 8_000 + durationMs / 8;

export function cleanPeaks(peaks: unknown): number[] {
  if (!Array.isArray(peaks)) return [];
  return peaks.slice(0, MAX_PEAKS).map((p) => {
    const n = Number(p);
    return Number.isFinite(n) ? Math.round(Math.min(1, Math.max(0, n)) * 1000) / 1000 : 0;
  });
}

const minutesSince = async (db: Database, where: ReturnType<typeof eq>, since: Date) => {
  const [row] = await db
    .select({ ms: sql<string>`coalesce(sum(${voiceClips.durationMs}), 0)` })
    .from(voiceClips)
    .where(and(where, gte(voiceClips.createdAt, since)));
  return Number(row?.ms ?? 0) / 60_000;
};

/**
 * Fair use (ADR 0100): whether this person may record now. Checked before a recording starts and again when it
 * arrives, never cutting one short, so at most one recording goes over. Nobody sees a counter or a price.
 */
export async function voiceAllowed(deps: Pick<VoiceDeps, "db" | "limits">, userId: string, orgId: string) {
  const { db, limits } = deps;
  if (!limits) return true;
  const since = new Date(Date.now() - DAY_MS);
  if (
    limits.personMinutesPerDay > 0 &&
    (await minutesSince(db, eq(voiceClips.userId, userId), since)) >= limits.personMinutesPerDay
  ) {
    return false;
  }
  if (limits.orgMinutesPerMember <= 0) return true;
  const [members] = await db
    .select({ n: count() })
    .from(organizationMembers)
    .where(eq(organizationMembers.orgId, orgId));
  const cap = Math.max(limits.orgMinMinutesPerDay, (members?.n ?? 0) * limits.orgMinutesPerMember);
  return (await minutesSince(db, eq(voiceClips.orgId, orgId), since)) < cap;
}

/**
 * Whether this workspace's people see the microphone: its switch alone. With no engine on the server a recording still
 * goes, as audio people play (`noWords`).
 */
export async function voiceOn(deps: Pick<VoiceDeps, "db">, orgId: string) {
  const [row] = await deps.db
    .select({ on: organizationSettings.voiceMessages })
    .from(organizationSettings)
    .where(eq(organizationSettings.orgId, orgId));
  return row?.on ?? true;
}

/**
 * A workspace on a billing hold (ADR 0079) has no plan in force: its recordings aren't turned into words, since the
 * engines are the server's and only a plan pays for them. Without a billing service no workspace is ever on one.
 */
export const voiceNeedsPlan = async (db: Database, orgId: string) => (await billingHold(db, orgId)) !== null;

/** Stores a recording and queues its words. A resend with the same `clientId` finds what the first one stored. */
export async function acceptVoiceClip(
  deps: VoiceDeps,
  userId: string,
  orgId: string,
  channelId: string,
  input: {
    audio: Uint8Array;
    contentType: string;
    durationMs: number;
    peaks: unknown;
    clientId: string;
    threadId?: string | null;
    replyTo?: string | null;
    language?: string | null;
    /** Typed beside the take, with the same limit as a typed message. */
    text?: string | null;
    /** Files (artifact ids) sent with it, checked as a typed message's. */
    attachments?: string[] | null;
    /** Where it came from when not an app (an outside chat surface): posted as the message's `meta.via`. */
    via?: Record<string, unknown> | null;
    /** A key taken out of the typed text (ADR 0187): kept in the clip's `via`, posted as `meta.keyHidden`. */
    keyHidden?: { name: string } | null;
    /** In a live file's conversation (ADR 0199): what was selected in the file, checked as a typed message's. */
    liveRef?: { artifactId: string; selection?: LiveAskSelection } | null;
    /** Sent from the thread panel ("Responder"), as a typed message's `openThread`. */
    openThread?: boolean;
  },
): Promise<{ clipId: string }> {
  const { membership, channel } = await requireChannelAccess(deps.db, userId, orgId, channelId);
  if (!can(membership, "post")) throw new ForbiddenError();
  const clientId = input.clientId.trim().slice(0, 64);
  if (!clientId) throw new ValidationError("clientId is required", "voice.client_id_required");
  const [existing] = await deps.db
    .select({ id: voiceClips.id })
    .from(voiceClips)
    .where(and(eq(voiceClips.orgId, orgId), eq(voiceClips.userId, userId), eq(voiceClips.clientId, clientId)));
  if (existing) return { clipId: existing.id };
  if (!(await voiceOn(deps, orgId))) throw new ValidationError("Voice messages are off here", "voice.unavailable");
  if (await voiceNeedsPlan(deps.db, orgId)) {
    throw new ValidationError("Voice messages come with an agentes.chat plan", "voice.plan");
  }
  if (input.audio.length === 0 || input.audio.length > VOICE_MAX_BYTES) {
    throw new ValidationError("The recording is too large", "voice.too_large");
  }
  if (input.durationMs < VOICE_MIN_MS || input.durationMs > VOICE_MAX_MS + VOICE_DURATION_SLACK_MS) {
    throw new ValidationError("The recording is too long or too short", "voice.bad_duration");
  }
  if (!(await voiceAllowed(deps, userId, orgId))) throw new ValidationError("Too many voice messages", "voice.limit");
  const text = input.text?.trim() || null;
  if (text && text.length > MAX_MESSAGE_LENGTH) {
    throw new ValidationError(`Message is longer than ${MAX_MESSAGE_LENGTH} characters`, "message.too_long", {
      length: text.length,
      max: MAX_MESSAGE_LENGTH,
    });
  }
  const attachments = input.attachments?.length
    ? (await attachmentRefsFor(deps.db, userId, orgId, channelId, input.attachments)).map((f) => f.id)
    : null;
  let liveRef: { artifactId: string; selection?: LiveAskSelection } | null = null;
  if (input.liveRef) {
    if (channel.kind !== "file") {
      throw new ValidationError("Only a message in a live file's conversation points at the file", "message.live_ref");
    }
    const ref = await liveRefFor(deps.db, orgId, channelId, input.liveRef);
    liveRef = { artifactId: ref.artifactId, ...(ref.selection ? { selection: ref.selection } : {}) };
  }
  const declared = input.contentType.split(";")[0]?.trim().toLowerCase() || "audio/mp4";
  const contentType = VOICE_ARRIVES_AS[declared] ?? declared;
  if (!VOICE_TYPES.includes(contentType)) throw new ValidationError("Not a voice recording", "voice.bad_type");
  const id = crypto.randomUUID();
  const place = await deps.blobs.forOrg(orgId);
  const blobKey = `${place.prefix}voice/${id}`;
  await place.store.put(blobKey, input.audio, { contentType });
  const written = await deps.db.transaction(async (tx) => {
    const [row] = await tx
      .insert(voiceClips)
      .values({
        id,
        orgId,
        channelId,
        threadId: input.threadId ?? null,
        userId,
        clientId,
        replyTo: input.replyTo ?? null,
        storageConfigId: place.storageConfigId,
        blobKey,
        contentType,
        size: input.audio.length,
        durationMs: Math.round(input.durationMs),
        peaks: cleanPeaks(input.peaks),
        language: input.language?.slice(0, 8) ?? null,
        text,
        attachments,
        via: input.via ? { ...input.via, ...(input.keyHidden ? { keyHidden: input.keyHidden } : {}) } : null,
        liveRef,
        openThread: Boolean(input.openThread && input.threadId),
      })
      .onConflictDoNothing()
      .returning({ id: voiceClips.id });
    if (row) await enqueue(tx, { orgId, kind: VOICE_JOB, payload: { clipId: id }, maxAttempts: VOICE_ATTEMPTS });
    return row ?? null;
  });
  if (written) return { clipId: written.id };
  // Two sends of the same recording raced: the other one's row stands.
  await place.store.delete(blobKey).catch(() => undefined);
  const [winner] = await deps.db
    .select({ id: voiceClips.id })
    .from(voiceClips)
    .where(and(eq(voiceClips.orgId, orgId), eq(voiceClips.userId, userId), eq(voiceClips.clientId, clientId)));
  if (!winner) throw new NotFoundError();
  return { clipId: winner.id };
}

/** Names the recording most likely says: the workspace's agents, its people and channels. */
async function namesFor(db: Database, orgId: string): Promise<string[]> {
  const [agentRows, people, rooms] = await Promise.all([
    db
      .select({ name: agents.name })
      .from(agents)
      .where(eq(agents.orgId, orgId))
      .orderBy(desc(agents.createdAt))
      .limit(40),
    db
      .select({ name: users.name })
      .from(organizationMembers)
      .innerJoin(users, eq(users.id, organizationMembers.userId))
      .where(eq(organizationMembers.orgId, orgId))
      .limit(40),
    db
      .select({ name: channels.name })
      .from(channels)
      .where(and(eq(channels.orgId, orgId), eq(channels.kind, "channel")))
      .limit(20),
  ]);
  return [...agentRows, ...people, ...rooms].flatMap((r) => (r.name ? [r.name.replace(/[-_]+/g, " ")] : []));
}

type Clip = typeof voiceClips.$inferSelect;

/** When a recording made at `createdAt` goes; null when recordings stay. */
const expiryOf = (createdAt: Date, retentionDays: number) =>
  retentionDays > 0 ? new Date(createdAt.getTime() + retentionDays * DAY_MS) : null;

async function dropClip(deps: VoiceDeps, clip: Clip, reason: "silent" | "refused") {
  await deps.db
    .update(voiceClips)
    .set({ status: "dropped", audioDeletedAt: new Date() })
    .where(eq(voiceClips.id, clip.id));
  if (clip.userId) {
    await publishUserEvent(deps.pubsub, clip.orgId, clip.userId, {
      type: "voice.dropped",
      clientId: clip.clientId,
      channelId: clip.channelId,
      reason,
    });
  }
  const place = await deps.blobs.forConfig(clip.orgId, clip.storageConfigId);
  await place.delete(clip.blobKey).catch(() => undefined);
  // Sent from an outside chat surface: the in-app event reaches nobody there.
  if (clip.via && clip.userId) {
    await tellSurfaceVoiceDropped(deps, { orgId: clip.orgId, userId: clip.userId, via: clip.via });
  }
}

/**
 * The words of a recording, from the first engine that answers; null when none could. A failing engine hands over at
 * once, and one still working after `hedgeAfterMs` gets the next one beside it: the first words win. The other's
 * answer is dropped (a hosted engine still bills that call).
 */
async function wordsOf(
  deps: VoiceDeps,
  clip: Clip,
  audio: Uint8Array,
): Promise<{ engine: SpeechEngine; text: string }> {
  const terms = await namesFor(deps.db, clip.orgId);
  const input = {
    audio,
    contentType: clip.contentType,
    language: clip.language,
    terms,
    orgId: clip.orgId,
    durationMs: clip.durationMs,
  };
  return firstWords(deps.engines(), input, (deps.hedgeAfterMs ?? hedgeAfterMs)(clip.durationMs));
}

/** The apps' pace for "gravando áudio…", within its 5 s (`TYPING_TTL_MS`). */
const VOICE_BEAT_MS = 3000;

/**
 * "Marina está gravando áudio…" for the others while her recording's words are made out, until the stop this returns:
 * the apps keep it while recording and uploading, and the message clears it as it comes. Writing takes over, as in the
 * apps: her typing frame in that channel ends it.
 */
function keepRecording(
  deps: Pick<VoiceDeps, "pubsub" | "beatMs">,
  where: { channelId: string; threadId: string | null; userId: string },
) {
  let beat = publishTyping(deps.pubsub, { ...where, kind: "voice" });
  const timer = setInterval(() => {
    beat = publishTyping(deps.pubsub, { ...where, kind: "voice" });
  }, deps.beatMs ?? VOICE_BEAT_MS);
  const off = deps.pubsub.subscribe(typingTopic, (e) => {
    if (e.type === "user.typing" && !e.kind && e.userId === where.userId && e.channelId === where.channelId)
      clearInterval(timer);
  });
  return async () => {
    clearInterval(timer);
    off();
    // Out before the message, never after it: a late one would bring the line back over her message.
    await beat;
  };
}

const costOf = (engine: SpeechEngine, durationMs: number) =>
  Math.round((Math.max(durationMs / 1000, engine.minBilledSeconds) / 3600) * engine.nanoUsdPerHour);

/**
 * Job `voice.transcribe`: the recording's words, then the message, as if the person had sent it, with the text typed
 * beside the take first and its files. Nothing said and nothing typed or attached drops the recording and tells its
 * sender; words nobody can make out after every try still go out, as audio people can hear, and the agent is told so.
 */
export async function transcribeVoiceClip(deps: VoiceDeps, clipId: string, options: { finalAttempt: boolean }) {
  const [clip] = await deps.db.select().from(voiceClips).where(eq(voiceClips.id, clipId));
  if (clip?.status !== "pending") return;
  if (!clip.userId) return dropClip(deps, clip, "refused");
  const place = await deps.blobs.forConfig(clip.orgId, clip.storageConfigId);
  const stored = await place.get(clip.blobKey);
  if (!stored) return dropClip(deps, clip, "refused");
  let words: { engine: SpeechEngine; text: string } | null = null;
  let failure: SpeechFailure | null = null;
  // No engine at all: nothing to wait for, the recording goes now as audio.
  const noEngine = deps.engines().length === 0;
  if (!noEngine) {
    const recorded = keepRecording(deps, { channelId: clip.channelId, threadId: clip.threadId, userId: clip.userId });
    try {
      words = await wordsOf(deps, clip, stored.body);
    } catch (error) {
      const terminal = error instanceof SpeechError && (error.reason === "refused" || error.reason === "auth");
      if (!options.finalAttempt && !terminal) throw error;
      failure = speechFailureOf(error);
    } finally {
      await recorded();
    }
  }
  const typed = clip.text ?? "";
  if (words && !words.text && !typed && !clip.attachments?.length) return dropClip(deps, clip, "silent");
  const expiresAt = expiryOf(clip.createdAt, deps.retentionDays);
  const voice: MessageVoice = {
    clipId: clip.id,
    durationMs: clip.durationMs,
    peaks: clip.peaks,
    ...(expiresAt ? { expiresAt: expiresAt.toISOString() } : {}),
    ...(words ? {} : typed ? { unheard: true as const } : { noWords: true as const }),
    ...(typed ? { text: typed } : {}),
  };
  // Typed first, so agents, mentions and search read both: the apps show `meta.voice.text` as text, the rest as words.
  // The typed text may use the whole length a message has: the words then keep what is left of it.
  const spoken = words
    ? words.text
    : noEngine
      ? VOICE_NO_ENGINE_BODY
      : failure
        ? voiceFailureBody(failure)
        : VOICE_NO_WORDS_BODY;
  const said = typed ? spoken.slice(0, Math.max(0, MAX_MESSAGE_LENGTH - typed.length - 2)) : spoken;
  const { keyHidden, ...via } = clip.via ?? {};
  let message: Awaited<ReturnType<typeof postPersonMessage>>;
  try {
    message = await postPersonMessage(
      { db: deps.db, pubsub: deps.pubsub, judge: deps.judge ?? undefined },
      clip.userId,
      clip.orgId,
      clip.channelId,
      {
        body: typed && said ? `${typed}\n\n${said}` : typed || said,
        threadId: clip.threadId,
        attachments: clip.attachments ?? undefined,
        clientId: clip.clientId,
        replyTo: clip.replyTo,
        liveRef: (clip.liveRef as { artifactId: string; selection?: LiveAskSelection } | null) ?? null,
        ...(clip.openThread ? { openThread: true } : {}),
        // Only a surface hands a clip its `via` (ADR 0187): one recorded in our apps has none.
        origin: clip.via ? "surface" : "app",
        meta: {
          voice,
          ...(clip.via ? { via, ...surfaceWordsMeta(via), ...(keyHidden ? { keyHidden } : {}) } : {}),
        },
      },
    );
    await deps.db
      .update(voiceClips)
      .set({
        status: "sent",
        messageId: message.id,
        engine: words?.engine.id ?? null,
        costNanoUsd: words ? costOf(words.engine, clip.durationMs) : 0,
      })
      .where(eq(voiceClips.id, clip.id));
  } catch (error) {
    if (error instanceof ForbiddenError || error instanceof NotFoundError || error instanceof ValidationError) {
      return dropClip(deps, clip, "refused");
    }
    throw error;
  }
  // Heard on the surface, not in an app: the person has read their DM up to it, as a typed surface message. After
  // the clip is sent, so losing the DM now can't drop a recording a message already plays.
  if (clip.via) {
    await markChannelRead(
      deps.db,
      clip.userId,
      clip.orgId,
      clip.channelId,
      new Date(message.createdAt),
      deps.pubsub,
    ).catch((error: unknown) => {
      if (!(error instanceof NotFoundError)) throw error;
    });
  }
}

/** A recording to play, for who can read its channel: a signed link where the store has them, else where it is kept. */
export async function voiceClipAudio(
  deps: Pick<VoiceDeps, "db" | "blobs" | "retentionDays">,
  userId: string,
  orgId: string,
  clipId: string,
): Promise<{ expired: true } | { url: string } | { store: BlobStore; key: string; size: number; contentType: string }> {
  const [clip] = await deps.db
    .select()
    .from(voiceClips)
    .where(and(eq(voiceClips.id, clipId), eq(voiceClips.orgId, orgId)));
  if (!clip || clip.status === "dropped") throw new NotFoundError();
  await requireChannelAccess(deps.db, userId, orgId, clip.channelId);
  // Its message deleted: the recording waits for Undo, and nobody hears it.
  const [said] = clip.messageId
    ? await deps.db
        .select({ deletedAt: messages.deletedAt })
        .from(messages)
        .where(and(eq(messages.orgId, orgId), eq(messages.id, clip.messageId)))
    : [];
  if (said?.deletedAt) throw new NotFoundError();
  const expiry = expiryOf(clip.createdAt, deps.retentionDays);
  if (clip.audioDeletedAt || (clip.status !== "pending" && expiry && expiry.getTime() <= Date.now())) {
    return { expired: true };
  }
  const store = await deps.blobs.forConfig(orgId, clip.storageConfigId);
  const url = await store.signedUrl(clip.blobKey, { expiresInSeconds: 300, contentType: clip.contentType });
  if (url) return { url };
  return { store, key: clip.blobKey, size: clip.size, contentType: clip.contentType };
}

/**
 * A voice message's recording as a file, by its clip id (ADR 0100, addendum 2026-12-15): what the file tools resolve
 * when an agent hands one the id its context names (`attachedLine`). Null when `id` names no posted voice message, so
 * the caller goes on to the Drive. An agent reaches a clip where its run reads the conversation: this conversation, a
 * public channel it is in, or one it shares with the person behind the run when `requester` says so (`shareArtifact`).
 * A confidential thread's clip only from a model-brain run of that thread. `agent` null: a link this server signed after that check
 * (`storedFileById`). A recording past its retention, or taken out with its thread, answers that only the words remain.
 */
export async function voiceRecording(
  deps: { db: Database; blobs: BlobStoreResolver },
  agent: Extract<ArtifactActor, { type: "agent" }> | null,
  orgId: string,
  id: string,
  options: { requester?: string | null } = {},
) {
  if (!UUID.test(id) || !UUID.test(orgId)) return null;
  const [row] = await deps.db
    .select({ clip: voiceClips, threadId: messages.threadId, meta: messages.meta })
    .from(voiceClips)
    .innerJoin(messages, and(eq(messages.orgId, voiceClips.orgId), eq(messages.id, voiceClips.messageId)))
    .where(
      and(
        eq(voiceClips.id, id),
        eq(voiceClips.orgId, orgId),
        eq(voiceClips.status, "sent"),
        isNull(messages.deletedAt),
      ),
    );
  if (!row) return null;
  const { clip } = row;
  if (agent) {
    const reaches =
      clip.channelId === agent.channelId ||
      (await agentSearchChannels(deps.db, orgId, agent.agentId, agent.channelId)).includes(clip.channelId) ||
      (!!options.requester &&
        (await requesterSharedChannels(deps.db, orgId, agent.agentId, options.requester)).includes(clip.channelId));
    if (!reaches) {
      throw new ForbiddenError(
        `Voice clip ${id} is in a conversation you don't read from here, so its recording can't be used here. Say so: someone in that conversation can send it here.`,
      );
    }
    const root = row.threadId ?? clip.messageId ?? "";
    if (await threadIsConfidential(deps.db, orgId, root)) {
      const [run] = agent.runId
        ? await deps.db
            .select({ root: agentRuns.threadRootId, brain: agentRuns.brain })
            .from(agentRuns)
            .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, agent.runId)))
        : [];
      // A program on a computer reads that thread's words as the stub (ADR 0190): the audio would hand them over.
      if (run?.root !== root || run.brain !== "model") {
        throw new ForbiddenError(
          `Voice clip ${id} is in a confidential thread: its recording is used only from that thread.`,
        );
      }
    }
  }
  const until = voiceOf(row.meta)?.expiresAt;
  if (clip.audioDeletedAt || (until && Date.parse(until) <= Date.now())) {
    throw new NotFoundError(
      `The recording of voice clip ${id} is no longer kept (recordings leave storage after a while): only its words remain, in its message. Say so: for the voice itself, the person sends the audio again.`,
    );
  }
  const stamp = clip.createdAt.toISOString().slice(0, 16).replace(/[T:]/g, "-");
  const name = `voice-message-${stamp}.${audioExtensionOf(clip.contentType) ?? "m4a"}`;
  const read = async () => {
    const stored = await (await deps.blobs.forConfig(orgId, clip.storageConfigId)).get(clip.blobKey);
    if (!stored) throw new NotFoundError("The stored recording is missing");
    return stored.body;
  };
  return {
    name,
    contentType: clip.contentType,
    storageConfigId: clip.storageConfigId,
    blobKey: clip.blobKey,
    size: clip.size,
    channelId: clip.channelId,
    read,
  };
}

const SWEEP_PAGE = 200;

/**
 * The daily sweep: recordings past `VOICE_RETENTION_DAYS` leave storage a page at a time. The row stays for fair use,
 * and the message keeps its words for agents and search. A recording still waiting for its words is never touched;
 * one that can't be deleted now stays for the next sweep.
 */
export async function sweepExpiredVoice(
  deps: Pick<VoiceDeps, "db" | "blobs" | "retentionDays">,
  options: { pageSize?: number; now?: number } = {},
) {
  const result = { swept: 0, failed: 0 };
  if (deps.retentionDays <= 0) return result;
  const pageSize = options.pageSize ?? SWEEP_PAGE;
  const cutoff = new Date((options.now ?? Date.now()) - deps.retentionDays * DAY_MS);
  let cursor: string | null = null;
  for (;;) {
    const page: { id: string; orgId: string; storageConfigId: string | null; blobKey: string }[] = await deps.db
      .select({
        id: voiceClips.id,
        orgId: voiceClips.orgId,
        storageConfigId: voiceClips.storageConfigId,
        blobKey: voiceClips.blobKey,
      })
      .from(voiceClips)
      .where(
        and(
          isNull(voiceClips.audioDeletedAt),
          ne(voiceClips.status, "pending"),
          lt(voiceClips.createdAt, cutoff),
          cursor ? gt(voiceClips.id, cursor) : undefined,
        ),
      )
      .orderBy(asc(voiceClips.id))
      .limit(pageSize);
    for (const clip of page) {
      try {
        await dropAudio(deps, clip);
        result.swept++;
      } catch {
        result.failed++;
      }
    }
    if (page.length < pageSize) return result;
    cursor = page[page.length - 1]?.id ?? null;
  }
}

type ClipAudio = { id: string; orgId: string; storageConfigId: string | null; blobKey: string };

/** A recording leaves storage; its row stays for fair use. */
async function dropAudio(deps: Pick<VoiceDeps, "db" | "blobs">, clip: ClipAudio) {
  const store = await deps.blobs.forConfig(clip.orgId, clip.storageConfigId);
  await store.delete(clip.blobKey);
  await deps.db.update(voiceClips).set({ audioDeletedAt: new Date() }).where(eq(voiceClips.id, clip.id));
}

type DropDeps = { db: Database; blobs?: BlobStoreResolver };

/**
 * A thread's voice messages lose the words made out of them, and their recordings leave storage where `blobs` says
 * how (one that can't be deleted now stays for the next call).
 */
export const dropThreadVoice = (deps: DropDeps, thread: { orgId: string; channelId: string; rootMessageId: string }) =>
  dropClips(
    deps,
    and(
      eq(voiceClips.orgId, thread.orgId),
      eq(voiceClips.channelId, thread.channelId),
      or(eq(voiceClips.threadId, thread.rootMessageId), eq(voiceClips.messageId, thread.rootMessageId)),
    ),
  );

/** `dropThreadVoice` for one message, deleted for good. */
export const dropMessageVoice = (deps: DropDeps, m: { orgId: string; channelId: string; messageId: string }) =>
  dropClips(
    deps,
    and(eq(voiceClips.orgId, m.orgId), eq(voiceClips.channelId, m.channelId), eq(voiceClips.messageId, m.messageId)),
  );

async function dropClips(deps: DropDeps, which: SQL | undefined) {
  const clips = await deps.db
    .select({
      id: voiceClips.id,
      orgId: voiceClips.orgId,
      storageConfigId: voiceClips.storageConfigId,
      blobKey: voiceClips.blobKey,
      heard: voiceClips.audioDeletedAt,
    })
    .from(voiceClips)
    .where(and(which, or(isNotNull(voiceClips.text), isNull(voiceClips.audioDeletedAt))));
  if (clips.length === 0) return;
  await deps.db
    .update(voiceClips)
    .set({ text: null })
    .where(
      inArray(
        voiceClips.id,
        clips.map((c) => c.id),
      ),
    );
  const blobs = deps.blobs;
  if (!blobs) return;
  for (const clip of clips) if (!clip.heard) await dropAudio({ db: deps.db, blobs }, clip).catch(() => undefined);
}

/** A deleted channel's recordings leave storage now, whatever the retention (a failure throws, so its job retries). */
export async function dropChannelVoice(deps: Pick<VoiceDeps, "db" | "blobs">, orgId: string, channelId: string) {
  const clips = await deps.db
    .select({
      id: voiceClips.id,
      orgId: voiceClips.orgId,
      storageConfigId: voiceClips.storageConfigId,
      blobKey: voiceClips.blobKey,
    })
    .from(voiceClips)
    .where(and(eq(voiceClips.orgId, orgId), eq(voiceClips.channelId, channelId), isNull(voiceClips.audioDeletedAt)));
  for (const clip of clips) await dropAudio(deps, clip);
}
