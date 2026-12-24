import { createHash, randomBytes } from "node:crypto";
import type { BlobStoreResolver } from "@agenteschat/adapters";
import { and, type Database, type Executor, eq, inArray, isNotNull, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import { createFileArtifactFromBlob } from "../artifacts";
import { safeEqual } from "../crypto";
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "../errors";
import {
  publishChannelEvent,
  publishMessageCreated,
  publishRecorderEvent,
  publishUserEvent,
  RECORDER_STOP,
} from "../events";
import { assertStorageRoom } from "../limits";
import { insertMessage, messageView } from "../messages";
import { can } from "../organizations";
import { enqueue } from "../outbox";
import { personLocale } from "../requester";
import { seesSharedSeat } from "../right-hand";
import { screenPersonOf, viewerSeat } from "../right-hand-seats";
import { callAskBehind } from "./asked";
import { type CallsDeps, callHere, callRoomTitle, callView, outsideMeetingOf, publishCall, voiceConfig } from "./calls";
import { callRecapOf, recapAuthor } from "./recap";
import { startedRuns } from "./seats";
import type {
  CallJoin,
  CallRecapCard,
  CallRecordingCard,
  CallRecordingEvent,
  CallRecordingView,
  CallView,
  VoiceRecordingEvent,
} from "./types";

const { agents, calls, callParticipants, callRecordings, channels, users, messages } = schema;

/** The longest a recording runs: its worst-case file stays under a bucket's 5 GiB single upload. */
export const RECORDING_MAX_MS = 3 * 3600_000;
/** Nothing heard from the recorder this long after a start: the start failed. */
export const RECORDING_START_TIMEOUT_MS = 30_000;
export const CALL_RECORDING_WATCH_JOB = "call.recording_watch";
export const CALL_RECORDING_LIMIT_JOB = "call.recording_limit";
/** Room a workspace on the platform's storage needs before a recording starts (about an hour of video). */
const PLATFORM_ROOM_BYTES = 512 * 1024 * 1024;
export const RECORDING_MAX_BYTES = 5_000_000_000;
const UPLOAD_URL_SECONDS = 3600;
/** A viewer's secret outlives the longest recording by this much, then opens nothing. */
const TOKEN_GRACE_MS = 5 * 60_000;

/** What recordings need past calls: where the videos go, and the app's address the hidden viewer opens. */
export interface RecordingDeps {
  blobs: BlobStoreResolver;
  /** `PUBLIC_URL`: the viewer opens `${appUrl}/record/<callId>`. */
  appUrl: string;
}

type Deps = CallsDeps & { recordings?: RecordingDeps };
type RecordingRow = typeof callRecordings.$inferSelect;
type CallRow = typeof calls.$inferSelect;
type FailReason = NonNullable<RecordingRow["failReason"]>;
type StopReason = NonNullable<RecordingRow["stopReason"]>;

const nowOf = (deps: Pick<CallsDeps, "now">) => deps.now?.() ?? new Date();
const LIVE = ["starting", "recording"] as const;
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function recordingView(r: RecordingRow): CallRecordingView {
  return {
    id: r.id,
    callId: r.callId,
    state: r.state,
    startedBy: r.startedByUserId,
    startedAt: r.startedAt?.toISOString() ?? null,
    stoppedAt: r.stoppedAt?.toISOString() ?? null,
  };
}

/** The call's live recording, as `CallView.recording`. */
export async function liveRecordingOf(db: Executor, callId: string): Promise<CallView["recording"]> {
  const [r] = await db
    .select({ id: callRecordings.id, state: callRecordings.state, startedAt: callRecordings.startedAt })
    .from(callRecordings)
    .where(and(eq(callRecordings.callId, callId), inArray(callRecordings.state, [...LIVE])));
  if (!r || (r.state !== "starting" && r.state !== "recording")) return null;
  return { id: r.id, state: r.state, startedAt: r.startedAt?.toISOString() ?? null };
}

/** `meta.callRecording` of a message, or null: tolerates anything stored there. */
export function callRecordingOf(meta: Record<string, unknown> | null | undefined): CallRecordingCard | null {
  const card = meta?.callRecording as Partial<CallRecordingCard> | undefined;
  return card && card.v === 1 && typeof card.recordingId === "string" ? (card as CallRecordingCard) : null;
}

async function peopleInCall(db: Executor, callId: string) {
  const rows = await db
    .select({ userId: callParticipants.userId })
    .from(callParticipants)
    .where(
      and(eq(callParticipants.callId, callId), eq(callParticipants.kind, "person"), eq(callParticipants.state, "in")),
    );
  return rows.flatMap((r) => (r.userId ? [r.userId] : []));
}

async function tell(
  deps: Pick<CallsDeps, "db" | "pubsub">,
  call: CallRow,
  row: RecordingRow,
  change: CallRecordingEvent["change"],
  by: CallRecordingEvent["by"],
  reason: CallRecordingEvent["reason"],
  only?: string[],
) {
  const event: CallRecordingEvent = {
    type: "call.recording",
    callId: call.id,
    channelId: call.channelId,
    change,
    by,
    reason,
    recording: recordingView(row),
  };
  for (const userId of only ?? (await peopleInCall(deps.db, call.id))) {
    await publishUserEvent(deps.pubsub, call.orgId, userId, event);
  }
}

/** Who a person's start or stop is told as: the agent they asked aloud, else them. */
const actorOf = (userId: string | null, agentId?: string | null): CallRecordingEvent["by"] =>
  agentId ? { kind: "agent", id: agentId } : userId ? { kind: "person", id: userId } : null;

/**
 * Who may start or stop the call's recording: someone in it with the role's permission. In it is their seat in the
 * call, on whichever of their devices: a device on its way counts as for its media steps. `heard`: an agent moves the
 * recording for a person the voice service just heard speak in the call, which proves them there.
 */
async function requireRecorder(deps: Deps, userId: string, orgId: string, callId: string, heard = false) {
  const { call, membership, guest } = await callHere(deps, userId, orgId, callId);
  if (guest)
    throw new ForbiddenError("Only people in the direct conversation can record this call.", "recording.guest");
  if (call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  const [me] = await deps.db
    .select({ state: callParticipants.state })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, call.id), eq(callParticipants.userId, userId)));
  if (!heard && me?.state !== "in" && me?.state !== "joining") {
    throw new ForbiddenError("Join the call to record it", "call.not_in");
  }
  if (!can(membership, "record_calls")) {
    throw new ForbiddenError("Your role can't record calls. An admin can allow it in Roles.", "recording.forbidden");
  }
  return call;
}

/**
 * Starts filming the call for everyone in it: a hidden viewer of the call's own screen, run by the voice service. It
 * answers `starting`; the `call.recording` event tells everyone once filming began. At most one per call.
 */
export async function startRecording(
  deps: Deps,
  userId: string,
  orgId: string,
  callId: string,
  input: { captions: boolean; theme: "light" | "dark"; agentId?: string },
): Promise<CallRecordingView> {
  const { db } = deps;
  const call = await requireRecorder(deps, userId, orgId, callId, Boolean(input.agentId));
  // People from outside agreed to nothing here.
  if (await outsideMeetingOf(db, call)) {
    throw new ConflictError("A meeting with people from outside isn't recorded.", "meeting.not_recorded");
  }
  const config = await voiceConfig(deps);
  if (!deps.recordings || config.recording !== "on") {
    throw new ConflictError("Call recording isn't turned on here.", "recording.off");
  }
  const location = await deps.recordings.blobs.forOrg(orgId);
  const probe = await location.store.signedPutUrl?.(`${location.prefix}probe`, {
    expiresInSeconds: 60,
    contentType: "video/mp4",
  });
  if (!probe) {
    throw new ConflictError(
      "Recording needs file storage that takes direct uploads. An admin can change the workspace's storage in its settings.",
      "recording.storage_unsupported",
    );
  }
  if (location.storageConfigId === null) {
    await assertStorageRoom(db, orgId, PLATFORM_ROOM_BYTES, { daily: false }).catch((error) => {
      if (error instanceof ConflictError) {
        throw new ConflictError(
          "There's no room left in this workspace's files for a recording. Free some space in the Drive.",
          "recording.storage_full",
        );
      }
      throw error;
    });
  }
  const id = crypto.randomUUID();
  const token = `${id}.${randomBytes(32).toString("base64url")}`;
  const [row] = await db
    .insert(callRecordings)
    .values({
      id,
      orgId,
      callId: call.id,
      state: "starting",
      startedByUserId: userId,
      startedByAgentId: input.agentId ?? null,
      tokenHash: sha256(token),
      captions: input.captions,
      theme: input.theme,
      locale: await personLocale(db, userId),
      createdAt: nowOf(deps),
    })
    .onConflictDoNothing()
    .returning();
  if (!row) {
    const live = await liveRecordingOf(db, call.id);
    throw new ConflictError("This call is already being recorded", "recording.already", {
      recordingId: live?.id ?? null,
    });
  }
  const answer = await deps.voice
    .startRecording(orgId, call.id, {
      recordingId: id,
      viewUrl: `${deps.recordings.appUrl.replace(/\/$/, "")}/record/${call.id}`,
      token,
      maxMs: RECORDING_MAX_MS,
    })
    .catch(async (error) => {
      await db.update(callRecordings).set({ state: "failed", tokenHash: null }).where(eq(callRecordings.id, id));
      throw error;
    });
  if (answer !== "starting") {
    await db.update(callRecordings).set({ state: "failed", tokenHash: null }).where(eq(callRecordings.id, id));
    if (answer === "off") throw new ConflictError("Call recording isn't turned on here.", "recording.off");
    throw new ConflictError(
      "Recording can't start right now: too many calls are recording. Try again in a few minutes.",
      "recording.busy",
    );
  }
  await enqueue(db, {
    orgId,
    kind: CALL_RECORDING_WATCH_JOB,
    payload: { recordingId: id },
    dedupeKey: `${CALL_RECORDING_WATCH_JOB}:${id}`,
    runAt: new Date(nowOf(deps).getTime() + RECORDING_START_TIMEOUT_MS),
  });
  deps.wake?.();
  await publishCall(deps, call, "call.updated");
  return recordingView(row);
}

/** Stops the recording (safe twice: a stopped one comes back as it is). */
export async function stopRecording(
  deps: Deps,
  userId: string,
  orgId: string,
  callId: string,
  recordingId: string,
  agentId?: string,
): Promise<CallRecordingView> {
  const call = await requireRecorder(deps, userId, orgId, callId, Boolean(agentId));
  const [row] = await deps.db
    .select()
    .from(callRecordings)
    .where(
      and(eq(callRecordings.orgId, orgId), eq(callRecordings.callId, call.id), eq(callRecordings.id, recordingId)),
    );
  if (!row) throw new NotFoundError("Recording not found", "recording.not_found");
  return recordingView((await endRecording(deps, call, row, { by: userId, agentId, reason: "person" })) ?? row);
}

/** The call ended, or its recording reached the length limit: its live recording stops and saves what it has. */
export async function stopCallRecording(deps: Deps, callId: string, reason: "call_ended" | "max_length") {
  const [row] = await deps.db
    .select()
    .from(callRecordings)
    .where(and(eq(callRecordings.callId, callId), inArray(callRecordings.state, [...LIVE])));
  if (!row) return;
  const [call] = await deps.db.select().from(calls).where(eq(calls.id, callId));
  if (call) await endRecording(deps, call, row, { by: null, reason });
}

/**
 * A live recording ends: one that filmed goes on to `processing` (its card posts, the recorder uploads), one that
 * never began is `failed`. Decided once: of two stops, the second finds it ended and returns null.
 */
async function endRecording(
  deps: Deps,
  call: CallRow,
  row: RecordingRow,
  end: { by: string | null; agentId?: string | undefined; reason: StopReason | "recorder" } | { fail: FailReason },
): Promise<RecordingRow | null> {
  const { db } = deps;
  const now = nowOf(deps);
  const filmed = row.startedAt !== null || row.state === "recording";
  const failed = "fail" in end;
  const [ended] = await db
    .update(callRecordings)
    .set({
      state: filmed && !failed ? "processing" : "failed",
      stoppedAt: now,
      tokenHash: null,
      ...(failed
        ? { failReason: end.fail }
        : { stoppedByUserId: end.by, stopReason: end.reason === "recorder" ? null : end.reason }),
    })
    .where(and(eq(callRecordings.id, row.id), inArray(callRecordings.state, [...LIVE])))
    .returning();
  if (!ended) return null;
  await publishRecorderEvent(deps.pubsub, call.id, { type: RECORDER_STOP });
  if (failed) await dropReservedBlob(deps, ended);
  await deps.voice.stopRecording(call.orgId, call.id, row.id).catch(() => "gone");
  if (filmed) {
    await postRecordingCard(deps, call, ended);
    await tell(
      deps,
      call,
      ended,
      failed ? "failed" : "stopped",
      failed ? null : actorOf(end.by, end.agentId),
      failed ? end.fail : end.reason,
    );
  } else if (failed && ended.startedByUserId) {
    // Nobody else heard it start: only who asked learns it didn't.
    await tell(deps, call, ended, "failed", null, end.fail, [ended.startedByUserId]);
  }
  if (call.state === "live") {
    const [fresh] = await db.select().from(calls).where(eq(calls.id, call.id));
    if (fresh?.state === "live") await publishCall(deps, fresh, "call.updated");
  }
  return ended;
}

/** The recorder's word on a recording (`POST /api/voice/v1/events`); each one safe twice, a state never going back. */
export async function applyRecordingEvent(deps: Deps, event: VoiceRecordingEvent) {
  const { db } = deps;
  const [row] = await db
    .select()
    .from(callRecordings)
    .where(and(eq(callRecordings.id, event.recordingId), eq(callRecordings.callId, event.callId)));
  if (!row) return;
  const [call] = await db.select().from(calls).where(eq(calls.id, row.callId));
  if (!call) return;
  const now = nowOf(deps);
  switch (event.state) {
    case "recording": {
      const at = new Date(event.at);
      const startedAt = Number.isNaN(at.getTime()) || at > now ? now : at;
      const [started] = await db
        .update(callRecordings)
        .set({ state: "recording", startedAt })
        .where(and(eq(callRecordings.id, row.id), eq(callRecordings.state, "starting")))
        .returning();
      if (!started) {
        // Stopped while it started: the recorder stops too.
        if (row.state !== "recording") await deps.voice.stopRecording(call.orgId, call.id, row.id).catch(() => "gone");
        return;
      }
      await enqueue(db, {
        orgId: call.orgId,
        kind: CALL_RECORDING_LIMIT_JOB,
        payload: { recordingId: row.id },
        dedupeKey: `${CALL_RECORDING_LIMIT_JOB}:${row.id}`,
        runAt: new Date(startedAt.getTime() + RECORDING_MAX_MS),
      });
      deps.wake?.();
      await tell(deps, call, started, "started", actorOf(started.startedByUserId, started.startedByAgentId), null);
      await publishCall(deps, call, "call.updated");
      return;
    }
    case "failed": {
      if (row.state === "starting" || row.state === "recording") {
        await endRecording(deps, call, row, { fail: event.reason });
        return;
      }
      if (row.state !== "processing") return;
      const [failed] = await db
        .update(callRecordings)
        .set({ state: "failed", failReason: event.reason })
        .where(and(eq(callRecordings.id, row.id), eq(callRecordings.state, "processing")))
        .returning();
      if (!failed) return;
      await dropReservedBlob(deps, failed);
      await updateRecordingCard(deps, call, failed);
      return;
    }
    case "stopped": {
      // Filming ended before core asked (the view saw the call end, the limit, or the recorder broke): the file
      // still uploads, so the recording goes on to `processing` with its card.
      if (row.state === "starting" || row.state === "recording") {
        await endRecording(deps, call, row, {
          by: null,
          reason: event.reason === "ended" ? "call_ended" : event.reason,
        });
      }
      return;
    }
    case "uploaded": {
      // The recorder stopped by itself (its length limit, or it saw the call end) before core did.
      let current: RecordingRow | null = row;
      if (row.state === "starting" || row.state === "recording") {
        current = await endRecording(deps, call, row, { by: null, reason: "max_length" });
      }
      if (current?.state !== "processing" || !current.blobKey) return;
      await saveRecording(deps, call, current, event);
      return;
    }
  }
}

async function dropReservedBlob(deps: Deps, row: RecordingRow) {
  if (!deps.recordings || !row.blobKey) return;
  const store = await deps.recordings.blobs.forConfig(row.orgId, row.storageConfigId).catch(() => null);
  await store?.delete(row.blobKey).catch(() => {});
}

/** The uploaded video becomes a file in the call's conversation, and the card shows it. */
async function saveRecording(
  deps: Deps,
  call: CallRow,
  row: RecordingRow,
  event: Extract<VoiceRecordingEvent, { state: "uploaded" }>,
) {
  if (!deps.recordings || !row.blobKey) return;
  const { db } = deps;
  const [channel] = await db.select().from(channels).where(eq(channels.id, call.channelId));
  if (!channel) return;
  const locale = await personLocale(db, row.startedByUserId, row.locale);
  const title = serverText(locale, "chat.body.call_recording", { name: await callRoomTitle(db, channel) });
  const startedAt = row.startedAt ?? row.createdAt;
  const stamp = startedAt.toISOString().slice(0, 16).replace("T", "-").replace(":", "");
  const author = await cardAuthor(db, call);
  const actor = row.startedByUserId
    ? ({ type: "person", userId: row.startedByUserId } as const)
    : author
      ? ({ type: "agent", agentId: author, channelId: call.channelId } as const)
      : null;
  if (!actor) return;
  const artifact = await createFileArtifactFromBlob({ db, blobs: deps.recordings.blobs, pubsub: deps.pubsub }, actor, {
    id: row.id,
    orgId: call.orgId,
    title,
    name: `recording-${stamp}.mp4`,
    channelId: call.channelId,
    blob: {
      storageConfigId: row.storageConfigId,
      key: row.blobKey,
      contentType: "video/mp4",
      size: event.size,
      sha: event.sha256,
      width: event.width,
      height: event.height,
    },
  });
  const [ready] = await db
    .update(callRecordings)
    .set({
      state: "ready",
      artifactId: artifact.id,
      sizeBytes: event.size,
      durationMs: event.durationMs,
      readyAt: nowOf(deps),
    })
    .where(and(eq(callRecordings.id, row.id), eq(callRecordings.state, "processing")))
    .returning();
  if (ready) await updateRecordingCard(deps, call, ready, { width: event.width, height: event.height });
}

/** Who posts a recording's card: the right hand, else the first agent that was in the call. */
async function cardAuthor(db: Database, call: CallRow) {
  const [firstAgent] = await db
    .select({ agentId: callParticipants.agentId })
    .from(callParticipants)
    .where(and(eq(callParticipants.callId, call.id), isNotNull(callParticipants.agentId)))
    .limit(1);
  return recapAuthor(db, call.orgId, firstAgent?.agentId ?? null);
}

async function cardOf(db: Database, call: CallRow, row: RecordingRow, size?: { width: number; height: number }) {
  const [channel] = await db.select().from(channels).where(eq(channels.id, call.channelId));
  const [who] = row.startedByAgentId
    ? await db.select({ name: agents.name }).from(agents).where(eq(agents.id, row.startedByAgentId))
    : row.startedByUserId
      ? await db.select({ name: users.name }).from(users).where(eq(users.id, row.startedByUserId))
      : [];
  const by = actorOf(row.startedByUserId, row.startedByAgentId);
  const startedAt = row.startedAt ?? row.createdAt;
  const endedAt = row.stoppedAt ?? nowOf({});
  const card: CallRecordingCard = {
    v: 1,
    recordingId: row.id,
    callId: call.id,
    title: channel ? await callRoomTitle(db, channel) : "",
    by: by ? { ...by, name: who?.name ?? "" } : null,
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    durationMs: row.durationMs ?? Math.max(0, endedAt.getTime() - startedAt.getTime()),
    state: row.state === "ready" ? "ready" : row.state === "failed" ? "failed" : "processing",
    artifactId: row.artifactId,
    size: row.sizeBytes,
    width: size?.width ?? null,
    height: size?.height ?? null,
    reason: row.state === "failed" ? (row.failReason ?? "recorder") : null,
  };
  return card;
}

/** The card for a recording that filmed, posted once as it stops, "processing" until the video lands. */
async function postRecordingCard(deps: Deps, call: CallRow, row: RecordingRow) {
  const { db } = deps;
  if (row.messageId) return;
  const author = await cardAuthor(db, call);
  if (!author) return;
  const card = await cardOf(db, call, row);
  const locale = await personLocale(db, row.startedByUserId, row.locale);
  const bodyParams = { name: card.title };
  const posted = await db.transaction(async (tx) => {
    const [fresh] = await tx.select().from(callRecordings).where(eq(callRecordings.id, row.id)).for("update");
    if (!fresh || fresh.messageId) return null;
    const m = await insertMessage(tx, {
      orgId: call.orgId,
      channelId: call.channelId,
      author: { type: "agent", agentId: author, runId: null, hop: 1, stretchId: null },
      body: serverText(locale, "chat.body.call_recording", bodyParams),
      meta: { bodyCode: "call_recording", bodyParams, callRecording: card },
      origin: "system",
    });
    await tx.update(callRecordings).set({ messageId: m.id }).where(eq(callRecordings.id, row.id));
    return m;
  });
  if (posted && deps.pubsub) await publishMessageCreated(deps.pubsub, messageView(posted));
  await linkRecap(deps, call.id);
}

async function updateRecordingCard(
  deps: Deps,
  call: CallRow,
  row: RecordingRow,
  size?: { width: number; height: number },
) {
  const { db } = deps;
  const [fresh] = await db.select().from(callRecordings).where(eq(callRecordings.id, row.id));
  if (!fresh?.messageId) return;
  const card = await cardOf(db, call, fresh, size);
  const [m] = await db
    .update(messages)
    .set({ meta: sql`jsonb_set(${messages.meta}, '{callRecording}', ${JSON.stringify(card)}::jsonb)` })
    .where(eq(messages.id, fresh.messageId))
    .returning({ threadId: messages.threadId });
  if (!m) return;
  await publishChannelEvent(deps.pubsub, {
    type: "call_recording.updated",
    channelId: call.channelId,
    threadId: m.threadId,
    messageId: fresh.messageId,
    recording: card,
  });
  await linkRecap(deps, call.id);
}

/** The call's recordings as its recap card lists them. */
export async function recapRecordings(db: Executor, callId: string): Promise<CallRecapCard["recordings"]> {
  const rows = await db
    .select()
    .from(callRecordings)
    .where(and(eq(callRecordings.callId, callId), isNotNull(callRecordings.messageId)))
    .orderBy(callRecordings.createdAt);
  return rows.map((r) => ({
    recordingId: r.id,
    messageId: r.messageId ?? "",
    artifactId: r.artifactId,
    durationMs: r.durationMs,
  }));
}

/** The recap card, when the call has one, lists its recordings as they are now. */
async function linkRecap(deps: Pick<CallsDeps, "db" | "pubsub">, callId: string) {
  const { db } = deps;
  const [call] = await db.select().from(calls).where(eq(calls.id, callId));
  if (!call?.recapMessageId) return;
  const list = (await recapRecordings(db, callId)) ?? [];
  const [m] = await db
    .update(messages)
    .set({ meta: sql`jsonb_set(${messages.meta}, '{callRecap,recordings}', ${JSON.stringify(list)}::jsonb)` })
    .where(and(eq(messages.id, call.recapMessageId), sql`${messages.meta}->'callRecap' is not null`))
    .returning({ meta: messages.meta, threadId: messages.threadId });
  const recap = callRecapOf(m?.meta as Record<string, unknown>);
  if (!m || !recap) return;
  await publishChannelEvent(deps.pubsub, {
    type: "call_recap.updated",
    channelId: call.channelId,
    threadId: m.threadId,
    messageId: call.recapMessageId,
    recap,
  });
}

/**
 * Where the recorder puts the video: a URL that takes one `PUT` straight to the workspace's bucket (core never holds
 * the bytes). The key is kept on the row, so a second ask signs the same key again.
 */
export async function recordingUpload(
  deps: Deps,
  recordingId: string,
  input: { size: number; contentType: "video/mp4" },
): Promise<{ url: string; method: "PUT"; headers: Record<string, string>; expiresAt: string }> {
  const { db } = deps;
  if (!deps.recordings) throw new ConflictError("Call recording isn't turned on here.", "recording.off");
  if (input.size > RECORDING_MAX_BYTES) throw new ValidationError("The video is too large", "recording.too_large");
  const [row] = await db.select().from(callRecordings).where(eq(callRecordings.id, recordingId));
  if (!row) throw new NotFoundError("Recording not found", "recording.not_found");
  if (row.state !== "recording" && row.state !== "processing") {
    throw new ConflictError("This recording takes no upload now", "recording.not_uploading");
  }
  let place: { storageConfigId: string | null; key: string };
  if (row.blobKey) place = { storageConfigId: row.storageConfigId, key: row.blobKey };
  else {
    const location = await deps.recordings.blobs.forOrg(row.orgId);
    place = {
      storageConfigId: location.storageConfigId,
      key: `${location.prefix}artifacts/${row.id}/v1-${Bun.randomUUIDv7()}`,
    };
  }
  // Counted once it lands; refused here while it can still go nowhere.
  if (place.storageConfigId === null) await assertStorageRoom(db, row.orgId, input.size, { daily: false });
  const store = await deps.recordings.blobs.forConfig(row.orgId, place.storageConfigId);
  const url = await store.signedPutUrl?.(place.key, {
    expiresInSeconds: UPLOAD_URL_SECONDS,
    contentType: input.contentType,
  });
  if (!url) {
    throw new ConflictError("This workspace's file storage takes no direct uploads", "recording.storage_unsupported");
  }
  if (!row.blobKey) {
    await db
      .update(callRecordings)
      .set({ storageConfigId: place.storageConfigId, blobKey: place.key })
      .where(eq(callRecordings.id, row.id));
  }
  return {
    url,
    method: "PUT",
    headers: { "content-type": input.contentType },
    expiresAt: new Date(nowOf(deps).getTime() + UPLOAD_URL_SECONDS * 1000).toISOString(),
  };
}

/**
 * The hidden viewer's secret: its recording while it is live, its call live, and not past the longest recording.
 * The hash is compared in constant time.
 */
export async function recorderAuth(deps: Pick<CallsDeps, "db" | "now">, token: string) {
  const id = token.split(".")[0] ?? "";
  const refuse = () => new UnauthorizedError("This recording's viewer can't open the call now", "recording.token");
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw refuse();
  const [row] = await deps.db.select().from(callRecordings).where(eq(callRecordings.id, id));
  if (!row?.tokenHash || !safeEqual(sha256(token), row.tokenHash)) throw refuse();
  if (row.state !== "starting" && row.state !== "recording") throw refuse();
  if (nowOf(deps).getTime() > row.createdAt.getTime() + RECORDING_MAX_MS + TOKEN_GRACE_MS) throw refuse();
  const [call] = await deps.db.select().from(calls).where(eq(calls.id, row.callId));
  if (call?.state !== "live") throw refuse();
  return { recording: row, call };
}

/**
 * The recording view's look at the computer of an agent in the call, watch only, as the person who started the
 * recording: their own right to watch that computer still decides what the film shows. `busy`: nothing of it now, since
 * the agent is on work that is neither the call's conversation's nor asked in the call, or in a confidential thread.
 * Whoever may read that work, the video goes to everyone who reads the call's conversation. The right hand's work in
 * another person's place is on a screen of its own.
 */
export async function recorderAgentViewer(deps: Pick<CallsDeps, "db" | "now">, token: string, agentId: string) {
  const { recording, call } = await recorderAuth(deps, token);
  const refuse = () =>
    new ForbiddenError("This recording can't show that agent's computer", "recording.agent_not_in_call");
  if (!/^[0-9a-f-]{36}$/i.test(agentId)) throw refuse();
  const [inCall] = await deps.db
    .select({ id: callParticipants.id })
    .from(callParticipants)
    .where(
      and(
        eq(callParticipants.callId, call.id),
        eq(callParticipants.agentId, agentId),
        eq(callParticipants.state, "in"),
      ),
    );
  if (!inCall || !recording.startedByUserId) throw refuse();
  const userId = recording.startedByUserId;
  // The right hand's screen in a call others are in is its shared place (ADR 0175): the starter's own stays theirs.
  const shared = await seesSharedSeat(deps.db, call.orgId, call.channelId, userId, agentId);
  const seat = viewerSeat({ userId, shared });
  let busy = false;
  for (const run of await startedRuns(deps.db, call.orgId, agentId)) {
    const place = await screenPersonOf(deps.db, { ...run, runId: run.id });
    const asked = await callAskBehind(deps.db, run, undefined, { unheard: true });
    const ours = run.channelId === call.channelId || asked?.callId === call.id;
    if ((run.confidential || !ours) && (!place || place === seat)) busy = true;
  }
  return { userId, orgId: call.orgId, recording: call.id, shared, busy };
}

/** What the recording view loads: the call as everyone sees it, how to draw it, and a hidden, receive-only join. */
export async function recorderSession(deps: Deps, token: string) {
  const { recording, call } = await recorderAuth(deps, token);
  const [channel] = await deps.db.select().from(channels).where(eq(channels.id, call.channelId));
  if (!channel) throw new NotFoundError("Call not found", "call.not_found");
  const join: CallJoin = await deps.voice.token(call.orgId, call.id, {
    identity: `r:${recording.id}`,
    name: "",
    kind: "recorder",
    publish: { audio: false, video: false, screen: false },
  });
  const ever = await deps.db
    .select({ userId: callParticipants.userId, agentId: callParticipants.agentId })
    .from(callParticipants)
    .where(eq(callParticipants.callId, call.id));
  return {
    recording,
    session: {
      recordingId: recording.id,
      orgId: call.orgId,
      locale: await personLocale(deps.db, recording.startedByUserId, recording.locale),
      theme: recording.theme,
      captions: recording.captions,
      call: await callView(deps.db, call, channel.kind),
      channel: {
        id: channel.id,
        kind: channel.kind === "dm" ? ("dm" as const) : ("channel" as const),
        title: await callRoomTitle(deps.db, channel),
      },
      join,
    },
    /** Who was ever in the call: the route draws them as the apps' own lists do. */
    userIds: ever.flatMap((p) => (p.userId ? [p.userId] : [])),
    agentIds: ever.flatMap((p) => (p.agentId ? [p.agentId] : [])),
  };
}

/** `call.recording_watch`: still starting after `RECORDING_START_TIMEOUT_MS`, the start failed. */
export async function recordingStartTimedOut(deps: Deps, recordingId: string) {
  const [row] = await deps.db.select().from(callRecordings).where(eq(callRecordings.id, recordingId));
  if (row?.state !== "starting") return;
  const [call] = await deps.db.select().from(calls).where(eq(calls.id, row.callId));
  if (call) await endRecording(deps, call, row, { fail: "no_start" });
}

/** `call.recording_limit`: a recording that reached `RECORDING_MAX_MS` stops and saves. */
export async function recordingLimitReached(deps: Deps, recordingId: string) {
  const [row] = await deps.db.select().from(callRecordings).where(eq(callRecordings.id, recordingId));
  if (row?.state !== "recording") return;
  await stopCallRecording(deps, row.callId, "max_length");
}
