import { createHash, randomBytes } from "node:crypto";
import {
  type CallJoin,
  type KeyWrapper,
  type MeetAccounts,
  type MeetingCalendar,
  type MeetingPlatform,
  recorderTopic,
  type SeatAnswer,
} from "@agenteschat/adapters";
import { and, type Executor, eq, gt, inArray, isNotNull, lt, ne, type SQL, schema, sql } from "@agenteschat/db";
import { serverText } from "@agenteschat/i18n";
import type { AppLocale } from "@agenteschat/i18n/locale";
import { liveText } from "@agenteschat/live";
import { CAMERA_SCENES } from "@agenteschat/ui/camera/catalog";
import { meetingLink } from "@agenteschat/ui/meeting-link";
import { artifactText } from "../artifact-tools";
import { type ArtifactDeps, fileForModel, getArtifact, isLiveArtifactKind, publicLinkFile } from "../artifacts";
import { UUID } from "../authority";
import { openHandoffOn, showsDesktop } from "../browser/handoff";
import { readableChannelIds, requireChannelAccess } from "../channels";
import { openSecret, safeEqual, sealSecret } from "../crypto";
import { requireDesktopAccess } from "../desktop";
import { ConflictError, ForbiddenError, NotFoundError, UnauthorizedError, ValidationError } from "../errors";
import { publishChannelEvent, publishMessageCreated } from "../events";
import { cutText, firstName, genderLine } from "../format";
import { docOf, loadStored } from "../live/store";
import { insertMessage, messageView } from "../messages";
import { can, getMembership } from "../organizations";
import { personLocale } from "../requester";
import { rightHandId, seesSharedSeat } from "../right-hand";
import { viewerSeat } from "../right-hand-seats";
import { tellSurfaceMeeting } from "../surfaces/deliveries";
import { type CallsEngine, callVocabulary, HEARING_NAMES, stopCallWork } from "./bridge";
import {
  callFor,
  callsAvailable,
  endCall,
  inviteAgent,
  MEETING_NAME,
  meetingIdentity,
  outsideCamera,
  outsideLodi,
  outsideMeetingOf,
  personName,
  publishCall,
  setScreenBy,
  voiceConfig,
} from "./calls";
import { type MemberSpeaker, memberThere, workPlace } from "./meeting-people";
import { startedRuns } from "./seats";
import { somethingToShow } from "./tools";

const { agents, calls, callMeetings, callParticipants, channels, messages } = schema;

export type MeetingRow = typeof callMeetings.$inferSelect;
type CallRow = typeof calls.$inferSelect;

/** What outside meetings need past calls; absent: this server sends nobody to one, and every way in says so. */
export interface MeetingSettings {
  keyWrappers: KeyWrapper[];
  /** `PUBLIC_URL`: the meeting's page is `${appUrl}/meeting/<id>`. */
  appUrl: string;
  /** Where people invite Lodi to calendar events (`meeting-invites.ts`); absent: invitations do nothing. */
  calendar?: MeetingCalendar;
  /** Who the people in a Google Meet are, by their Google accounts (`meeting-google.ts`); absent: nobody is recognised. */
  google?: MeetAccounts;
  log?: Record<"info" | "warn", (message: string, data?: Record<string, unknown>) => void>;
}

/** The longest Lodi stays in a meeting. */
export const MEETING_MAX_MS = 3 * 3600_000;
/** What the voice service has to report an end of its own before core does it here. */
const END_GRACE_MS = 5 * 60_000;
/** A guest nobody let in by now is out (the voice service gives up at 10 minutes). */
const LOBBY_MAX_MS = 12 * 60_000;
/** A guest nothing was heard from this long after its start. */
const GUEST_START_MS = 2 * 60_000;
/** Meetings one workspace's Lodi is in at once, and those it asks to join in a day. */
export const MEETINGS_AT_ONCE = 3;
export const MEETINGS_A_DAY = 20;
const DAY_MS = 24 * 3600_000;
/** How long after an end its sender may ask again with one press, and the ends that offer it. */
const AGAIN_MS = 3600_000;
const AGAIN: ReadonlySet<MeetingRow["reason"]> = new Set([
  "not_admitted",
  "refused_by_platform",
  "lost",
  "page_changed",
]);
export const MEETING_BRIEF_CHARS = 4000;
export const MEETING_FILES = 5;
/** All the files' text together: the talker's prompt has 40,000 characters for everything. */
const FILES_CHARS = 20_000;
const HELLO_CHARS = 400;
const nowOf = (deps: Pick<CallsEngine, "now">) => deps.now?.() ?? new Date();
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const linkAad = (m: Pick<MeetingRow, "orgId" | "id">) => `call-meeting|${m.orgId}|${m.id}`;
const live = ne(callMeetings.state, "ended");

/** One thing the meeting's shared window shows: a live file, or the screen of the agent `id`. */
export type MeetingThing = { kind: "file" | "screen"; id: string };

/** `meta.callMeeting` of its card's message, and what every route and event gives: never its address or its brief. */
export type CallMeetingCard = {
  v: 1;
  meetingId: string;
  callId: string;
  agentId: string;
  /** Who sent it there. */
  byUserId: string | null;
  platform: MeetingPlatform;
  state: MeetingRow["state"];
  /** Why it ended; null until then. */
  reason: MeetingRow["reason"];
  /** What people in the meeting see on its shared window now. */
  shown: MeetingThing | null;
  /** Phone apps from before a member could just ask there read a list. */
  asks: [];
  startedAt: string;
  /** When `state` last changed. */
  stateAt: string;
  joinedAt: string | null;
  endedAt: string | null;
  /** Until when who sent it may ask again with no link (`askAgain`); null: this end offers no such thing. */
  againUntil: string | null;
};

const shownThing = (m: Pick<MeetingRow, "shownFileId" | "shownAgentId">): MeetingThing | null =>
  m.shownAgentId ? { kind: "screen", id: m.shownAgentId } : m.shownFileId ? { kind: "file", id: m.shownFileId } : null;

export const meetingCard = (m: MeetingRow): CallMeetingCard => ({
  v: 1,
  meetingId: m.id,
  callId: m.callId,
  agentId: m.agentId,
  byUserId: m.byUserId,
  platform: m.platform,
  state: m.state,
  reason: m.reason,
  shown: shownThing(m),
  asks: [],
  startedAt: m.startedAt.toISOString(),
  stateAt: m.updatedAt.toISOString(),
  joinedAt: m.joinedAt?.toISOString() ?? null,
  endedAt: m.endedAt?.toISOString() ?? null,
  againUntil: m.endedAt && m.linkEnc ? new Date(m.endedAt.getTime() + AGAIN_MS).toISOString() : null,
});

/** Where Lodi can join a meeting from this workspace now: nowhere while the server or its voice service offers none. */
export async function meetingPlatforms(
  deps: Pick<CallsEngine, "db" | "voice" | "now" | "meetings">,
  orgId: string,
): Promise<MeetingPlatform[]> {
  if (!deps.meetings) return [];
  // The service's word first, kept in memory: every run lists its tools, and most servers offer none of this.
  const offered = (await voiceConfig(deps)).meetings?.guest ?? [];
  return offered.length && (await callsAvailable(deps, orgId)) ? offered : [];
}

export const MEETING_PLATFORM = { meet: "Google Meet", teams: "Teams" } as const;

export const meetingForbidden = () =>
  new ForbiddenError(
    "Your role can't send Lodi to outside meetings. An admin can allow it in Roles.",
    "meeting.forbidden",
  );

const platformOff = (platform: MeetingPlatform, offered: readonly MeetingPlatform[]) => {
  const [other] = offered.filter((p) => p !== platform);
  const works = other ? ` A ${MEETING_PLATFORM[other]} link works.` : "";
  const said = `Lodi can't get into ${MEETING_PLATFORM[platform]} right now.${works}`;
  return new ConflictError(said, "meeting.platform_off", { platform });
};
const voiceCapped = () =>
  new ConflictError("This workspace used its voice time for the month.", "meeting.voice_capped");
const workspaceFull = () =>
  new ConflictError(
    `Lodi is in ${MEETINGS_AT_ONCE} meetings for this workspace already. End one to send Lodi here.`,
    "meeting.workspace_full",
  );

/** The voice service's answer to a seat asked for, when it seats nobody. */
function seatRefusal(answer: Exclude<SeatAnswer, "starting">, platform: MeetingPlatform, offered: MeetingPlatform[]) {
  switch (answer) {
    case "off":
      return platformOff(platform, offered);
    case "capped":
      return voiceCapped();
    case "workspace_busy":
      return workspaceFull();
    case "already_there":
      return new ConflictError(
        "Lodi is already in this meeting, sent from another workspace. The recap goes to whoever sent it.",
        "meeting.other_workspace",
      );
    // Nothing of the other workspace: its host's yes was for Lodi there, and this one learns no more than that.
    case "other_workspace_before":
      return new ConflictError(
        "Lodi can't join this meeting from this workspace. Create a new meeting link and send that one.",
        "meeting.not_from_here",
      );
    case "seats_busy":
      return new ConflictError("Every seat Lodi has is taken right now. Try again in a few minutes.", "meeting.busy");
  }
}

export interface MeetingInput {
  link: string;
  brief?: string | undefined;
  fileIds?: string[] | undefined;
}

/**
 * Sends the workspace's right hand to a meeting held elsewhere, as a call of its own in this conversation: the voice
 * service asks the meeting to let it in. The person needs the role's `bring_agents_out` and whatever talking to it here
 * takes.
 */
export async function startMeeting(
  deps: CallsEngine,
  userId: string,
  orgId: string,
  channelId: string,
  input: MeetingInput,
): Promise<CallMeetingCard> {
  const { db } = deps;
  const { channel, membership } = await requireChannelAccess(db, userId, orgId, channelId);
  if (channel.kind !== "dm" && channel.kind !== "channel") {
    throw new ValidationError("Calls happen in channels and direct conversations", "call.not_here");
  }
  if (!can(membership, "bring_agents_out")) throw meetingForbidden();
  const offered = await meetingPlatforms(deps, orgId);
  const settings = deps.meetings;
  if (!settings || offered.length === 0) {
    throw new ConflictError("Lodi can't join outside meetings on this server yet.", "meeting.off");
  }
  const link = meetingLink(input.link);
  if (!link) throw new ValidationError("That isn't the link of a Google Meet or Teams meeting.", "meeting.link");
  const { platform } = link;
  if (platform === "zoom") {
    throw new ConflictError(
      "Zoom doesn't let an AI join from a link, so Lodi can't come to this one. A Google Meet or Teams link works.",
      "meeting.zoom",
    );
  }
  if (!offered.includes(platform)) throw platformOff(platform, offered);
  const agentId = await rightHandId(db, orgId);
  if (!agentId) throw new NotFoundError("Agent not found", "agent.not_found");
  const fileIds = [...new Set(input.fileIds ?? [])].slice(0, MEETING_FILES);
  if (fileIds.length && !deps.files) throw new NotFoundError("File not found", "artifact.not_found");
  for (const id of fileIds) await getArtifact(deps.files as ArtifactDeps, { type: "person", userId }, orgId, id);

  const now = nowOf(deps);
  const callId = crypto.randomUUID();
  const id = crypto.randomUUID();
  // The room's title is the talker's to say: an outside meeting's names nobody of the workspace.
  await deps.voice.createCall({ callId, orgId, kind: channel.kind, title: "" });
  const token = `${id}.${randomBytes(32).toString("base64url")}`;
  const call = await db
    .transaction(async (tx) => {
      await requireRoom(tx, settings, { orgId, userId, key: link.key, now });
      const [call] = await tx
        .insert(calls)
        .values({ id: callId, orgId, channelId, startedByUserId: userId, startedAt: now, lastActivityAt: now })
        .onConflictDoNothing()
        .returning();
      if (!call) {
        const there = await meetingIn(tx, orgId, channelId);
        throw new ConflictError(
          "Lodi is already busy in this conversation. End that one, or send the link in another channel.",
          "meeting.call_live",
          there?.messageId ? { channelId, messageId: there.messageId } : {},
        );
      }
      await tx.insert(callMeetings).values({
        id,
        orgId,
        callId,
        agentId,
        byUserId: userId,
        platform,
        linkEnc: await sealSecret(settings.keyWrappers[0] as KeyWrapper, link.url, linkAad({ orgId, id })),
        brief: (input.brief ?? "").trim().slice(0, MEETING_BRIEF_CHARS),
        fileIds,
        mayShow: [],
        tokenHash: sha256(token),
        startedAt: now,
        updatedAt: now,
      });
      return call;
    })
    .catch(async (error) => {
      await deps.voice.endCall(orgId, callId).catch(() => "gone");
      throw error;
    });

  try {
    // Who may talk to it here, and its voice time, as in any call.
    await inviteAgent(deps, userId, orgId, callId, agentId);
    const [seat] = await db
      .select({ voice: callParticipants.voice })
      .from(callParticipants)
      .where(and(eq(callParticipants.callId, callId), eq(callParticipants.agentId, agentId)));
    if (seat?.voice === "capped") throw voiceCapped();
    const answer = await deps.voice.startSeat(orgId, callId, {
      seatId: id,
      link: link.url,
      key: link.key,
      platform,
      name: `${outsideLodi().name} AI`,
      viewUrl: meetingPage(settings, id),
      token,
      maxMs: MEETING_MAX_MS,
      hello: await meetingHello(db, userId),
      people: true,
    });
    if (answer !== "starting") throw seatRefusal(answer, platform, offered);
    await publishCall(deps, call, "call.started");
    return await postCard(deps, call, id, userId);
  } catch (error) {
    // `left`: nobody saw it start, so nothing of it stays to ask again from.
    await endMeeting(deps, id, "left");
    throw error;
  }
}

/** Its one line in the meeting's chat, in its sender's language: an AI, who sent it, what it does, how to call it and send it away. */
async function meetingHello(db: Executor, userId: string) {
  const sender = cutText(firstName(await personName(db, userId)), 40);
  const key = sender ? "call.outside.hello" : "call.outside.helloNoSender";
  const said = serverText(await personLocale(db, userId), key, { name: outsideLodi().name, sender });
  return cutText(said, HELLO_CHARS);
}

/** Once more to a meeting that ended with nobody having refused it, for who sent it: one press, one request to join. */
export async function askAgain(deps: CallsEngine, userId: string, orgId: string, meetingId: string) {
  const { meeting, call } = await meetingFor(deps, userId, orgId, meetingId);
  if (meeting.byUserId !== userId) {
    throw new ForbiddenError("Only who sent Lodi to this meeting can ask again.", "meeting.not_sender");
  }
  const { againUntil } = meetingCard(meeting);
  if (!deps.meetings || !meeting.linkEnc || !againUntil || nowOf(deps) > new Date(againUntil)) {
    throw new ConflictError("Send the meeting's link again.", "meeting.link_gone");
  }
  const link = await openSecret(deps.meetings.keyWrappers, meeting.linkEnc, linkAad(meeting));
  const { brief, fileIds } = meeting;
  const next = await startMeeting(deps, userId, orgId, call.channelId, { link, brief, fileIds });
  // The new card asks from now on: from the old one, a host's no to it could be gone round.
  await change(deps, meeting.id, { linkEnc: null }, ["ended"]);
  return next;
}

export const meetingPage = (settings: MeetingSettings, meetingId: string) =>
  `${settings.appUrl.replace(/\/$/, "")}/meeting/${meetingId}`;

/** The meetings this workspace's Lodi is in, or on its way to, each with its link's `key`; null: it can't be read. */
export async function liveMeetings(db: Executor, settings: MeetingSettings, orgId: string) {
  const rows = await meetingsOn(db, orgId);
  return Promise.all(
    rows.map(async ({ meeting, channelId }) => {
      const { linkEnc } = meeting;
      const link = linkEnc && (await openSecret(settings.keyWrappers, linkEnc, linkAad(meeting)).catch(() => ""));
      return { meeting, channelId, key: (link && meetingLink(link)?.key) || null };
    }),
  );
}

/**
 * Room for one more meeting: one Lodi per meeting, two there would speak over and to each other; a few at once and so
 * many a day. One start at a time per workspace, until its transaction ends: stored encrypted, two equal addresses
 * can't be told by an index.
 */
async function requireRoom(
  tx: Executor,
  settings: MeetingSettings,
  at: { orgId: string; userId: string; key: string; now: Date },
) {
  const { orgId } = at;
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`call-meeting:${orgId}`}))`);
  const rows = await liveMeetings(tx, settings, orgId);
  for (const { meeting, channelId, key } of rows) {
    if (key !== at.key) continue;
    // Where it is, only for someone who reads that conversation.
    const readable = await readableChannelIds(tx, orgId, at.userId, [channelId]);
    throw new ConflictError(
      "Lodi is already in this meeting.",
      "meeting.already_there",
      readable.has(channelId) ? { channelId, messageId: meeting.messageId } : {},
    );
  }
  if (rows.length >= MEETINGS_AT_ONCE) throw workspaceFull();
  const [today] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(callMeetings)
    .where(
      and(
        eq(callMeetings.orgId, orgId),
        gt(callMeetings.startedAt, new Date(at.now.getTime() - DAY_MS)),
        // One refused before it asked anybody has no card.
        isNotNull(callMeetings.messageId),
      ),
    );
  if (Number(today?.n ?? 0) >= MEETINGS_A_DAY) {
    throw new ConflictError(
      `Lodi asked to join ${MEETINGS_A_DAY} meetings for this workspace in the last day. Try again tomorrow.`,
      "meeting.daily_limit",
    );
  }
}

/** The card in the conversation, posted once as Lodi: every later state changes it in place. */
async function postCard(deps: CallsEngine, call: CallRow, meetingId: string, userId: string) {
  const { db } = deps;
  const locale = await personLocale(db, userId);
  const { message, card } = await db.transaction(async (tx) => {
    // Held while it posts: a state the voice service reports meanwhile waits, then finds the message to change.
    const [m] = await tx.select().from(callMeetings).where(eq(callMeetings.id, meetingId)).for("update");
    if (!m) throw new NotFoundError("Meeting not found", "meeting.not_found");
    const card = meetingCard(m);
    const bodyParams = { name: outsideLodi().name };
    const message = await insertMessage(tx, {
      orgId: call.orgId,
      channelId: call.channelId,
      author: { type: "agent", agentId: m.agentId, runId: null, hop: 1, stretchId: null },
      body: serverText(locale, "chat.body.call_meeting", bodyParams),
      meta: { bodyCode: "call_meeting", bodyParams, callMeeting: card },
      origin: "system",
    });
    await tx.update(callMeetings).set({ messageId: message.id }).where(eq(callMeetings.id, meetingId));
    return { message, card };
  });
  await publishMessageCreated(deps.pubsub, messageView(message));
  return card;
}

/** A live meeting's row changed: its card too, for everyone in the conversation and its own page. */
async function change(
  deps: Pick<CallsEngine, "db" | "pubsub" | "now">,
  meetingId: string,
  set: Partial<Omit<MeetingRow, "mayShow">> & { mayShow?: SQL },
  only?: MeetingRow["state"][],
): Promise<MeetingRow | null> {
  const { db } = deps;
  const changed = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(callMeetings)
      .set(set.state ? { ...set, updatedAt: nowOf(deps) } : set)
      .where(and(eq(callMeetings.id, meetingId), only ? inArray(callMeetings.state, only) : live))
      .returning();
    if (!row) return null;
    const [message] = row.messageId
      ? await tx
          .update(messages)
          .set({ meta: sql`jsonb_set(${messages.meta}, '{callMeeting}', ${JSON.stringify(meetingCard(row))}::jsonb)` })
          .where(eq(messages.id, row.messageId))
          .returning({ channelId: messages.channelId, threadId: messages.threadId })
      : [];
    return { row, message };
  });
  if (!changed) return null;
  const meeting = meetingCard(changed.row);
  // Stored already: a push that fails never keeps a guest in a meeting that ended.
  if (changed.message && changed.row.messageId) {
    await publishChannelEvent(deps.pubsub, {
      type: "call_meeting.updated",
      ...changed.message,
      messageId: changed.row.messageId,
      meeting,
    }).catch(() => {});
  }
  await deps.pubsub.publish(recorderTopic(changed.row.callId), { type: MEETING_CHANGED, meeting }).catch(() => {});
  return changed.row;
}

/** What the meeting's page hears as its meeting changes, its end included. */
export const MEETING_CHANGED = "meeting.changed";

/**
 * Lodi leaves the meeting, once: its page's secret is forgotten, and its address too unless this end offers to ask
 * again; the guest goes, and the call, which was only ever this meeting, ends (its recap follows as any call's).
 */
export async function endMeeting(deps: CallsEngine, meetingId: string, reason: NonNullable<MeetingRow["reason"]>) {
  const row = await change(deps, meetingId, {
    state: "ended",
    reason,
    endedAt: nowOf(deps),
    ...(AGAIN.has(reason) ? {} : { linkEnc: null }),
    tokenHash: null,
    shownFileId: null,
    shownAgentId: null,
  });
  if (!row) return null;
  await deps.voice.endSeat(row.orgId, row.callId, row.id).catch(() => "gone");
  await endCall(deps, row.callId, "empty");
  // `left`: someone took it out from here, and hears so there.
  if (reason !== "left") {
    await tellSender(deps, row, (l) =>
      serverText(l, `callMeeting.ended.${reason}`, { platform: MEETING_PLATFORM[row.platform] }),
    );
  }
  return meetingCard(row);
}

/** What changed, said to who sent Lodi there where a card doesn't reach them. The card has it all: a line may fail. */
async function tellSender(deps: CallsEngine, m: MeetingRow, line: (locale: AppLocale) => string) {
  if (!m.byUserId) return;
  const [call] = await deps.db.select({ channelId: calls.channelId }).from(calls).where(eq(calls.id, m.callId));
  if (!call) return;
  const at = { orgId: m.orgId, channelId: call.channelId, userId: m.byUserId };
  await tellSurfaceMeeting(deps, at, line).catch(() => {});
}

/** A meeting, for someone who reads its conversation. */
async function meetingFor(deps: Pick<CallsEngine, "db">, userId: string, orgId: string, meetingId: string) {
  const [meeting] = await deps.db
    .select()
    .from(callMeetings)
    .where(and(eq(callMeetings.orgId, orgId), eq(callMeetings.id, meetingId)));
  if (!meeting) throw new NotFoundError("Meeting not found", "meeting.not_found");
  return { meeting, ...(await callFor(deps, userId, orgId, meeting.callId)) };
}

export async function getMeeting(deps: CallsEngine, userId: string, orgId: string, meetingId: string) {
  return meetingCard((await meetingFor(deps, userId, orgId, meetingId)).meeting);
}

/** Someone who may write in the conversation takes the agent out of the meeting (safe twice). */
export async function leaveMeeting(deps: CallsEngine, userId: string, orgId: string, meetingId: string) {
  const { meeting, membership } = await meetingFor(deps, userId, orgId, meetingId);
  if (!can(membership, "post")) throw new ForbiddenError();
  return (await endMeeting(deps, meeting.id, "left")) ?? getMeeting(deps, userId, orgId, meetingId);
}

/**
 * Whether this person may show `thing` to people from outside: a file only as who could give it a public link, a
 * screen only as who may watch it, never with an empty desktop. A file in the meeting is a live one: the page draws no
 * other. `channelId`: where the agent works for them, which says whose screen of the right hand's it is.
 */
async function requireShowable(
  deps: Pick<CallsEngine, "db" | "files" | "hub">,
  userId: string,
  { orgId, channelId }: { orgId: string; channelId: string },
  t: MeetingThing,
) {
  if (t.kind === "screen") {
    const { db, hub } = deps;
    await requireDesktopAccess(db, userId, orgId, t.id, await seesSharedSeat(db, orgId, channelId, userId, t.id));
    if (!(await showsDesktop(db, orgId, t.id)))
      throw new ConflictError("That agent has no screen to show.", "meeting.no_screen");
    if (!(await somethingToShow(hub, { db, orgId, agentId: t.id, channelId })))
      throw new ConflictError(
        "Nothing is open on that agent's screen, or its computer didn't answer.",
        "meeting.no_screen",
      );
    return;
  }
  if (!deps.files) throw new NotFoundError("File not found", "artifact.not_found");
  const file = await publicLinkFile(deps.files, orgId, userId, t.id);
  if (!isLiveArtifactKind(file.kind)) {
    throw new ValidationError(
      "Only documents, spreadsheets, slides and canvases can be shown in a meeting.",
      "meeting.file_kind",
    );
  }
}

/** `may_show` without the thing `id` names. */
const mayShowBut = (id: SQL) =>
  sql`jsonb_path_query_array(${callMeetings.mayShow}, '$[*] ? (@.id != $id)', jsonb_build_object('id', ${id}))`;

/**
 * One person's word to show one thing to everyone in the meeting, in place of what is shown, with their rights. Null:
 * nothing is shown. `askedThere`: they asked in the meeting itself, so they need not read its conversation; `at` is where
 * the agent works for them (`workPlace`).
 */
export async function showInMeeting(
  deps: CallsEngine,
  userId: string,
  orgId: string,
  meetingId: string,
  thing: MeetingThing | null,
  askedThere?: { at: string },
) {
  const { meeting, call, membership } = askedThere
    ? await meetingAsMember(deps, userId, orgId, meetingId)
    : await meetingFor(deps, userId, orgId, meetingId);
  if (!membership || !can(membership, "post")) throw new ForbiddenError();
  const at = askedThere?.at ?? call.channelId;
  if (thing) await requireShowable(deps, userId, { orgId, channelId: at }, thing);
  const allowed = thing && [{ ...thing, by: userId, ...(askedThere ? { at } : {}) }];
  const row = await setShown(deps, meeting.id, thing, {
    mayShow: allowed
      ? sql`${mayShowBut(sql`${thing.id}::text`)} || ${JSON.stringify(allowed)}::jsonb`
      : mayShowBut(sql`coalesce(${callMeetings.shownAgentId}, ${callMeetings.shownFileId})`),
  });
  if (!row) throw new ConflictError("This meeting has ended", "meeting.ended");
  // Theirs no more while it opened: what ends with them was over before this was shown.
  if (askedThere) await hideUnproven(deps, meetingId);
  return meetingCard(row);
}

/** A member of the workspace who asks in a meeting itself: what they may do there is theirs, whoever sent Lodi. */
async function meetingAsMember(deps: Pick<CallsEngine, "db">, userId: string, orgId: string, meetingId: string) {
  const [row] = await deps.db
    .select({ meeting: callMeetings, call: calls })
    .from(callMeetings)
    .innerJoin(calls, eq(calls.id, callMeetings.callId))
    .where(and(eq(callMeetings.orgId, orgId), eq(callMeetings.id, meetingId)));
  if (!row) throw new NotFoundError("Meeting not found", "meeting.not_found");
  return { ...row, membership: await getMembership(deps.db, userId, orgId) };
}

/** Lodi's own screen, for a member who asks for it in the meeting. */
export async function showOwnScreen(deps: CallsEngine, call: CallRow, member: MemberSpeaker) {
  const meeting = await outsideMeetingOf(deps.db, call);
  if (!meeting) throw new NotFoundError("Meeting not found", "meeting.not_found");
  const at = await workPlace(deps, call, meeting.agentId, member);
  const thing = { kind: "screen" as const, id: meeting.agentId };
  await showInMeeting(deps, member.userId, call.orgId, meeting.id, thing, { at });
}

/** What the shared window shows from now on, which Lodi in the meeting is told too. */
type ShowDeps = Pick<CallsEngine, "db" | "pubsub" | "now" | "voice">;

async function setShown(deps: ShowDeps, meetingId: string, thing: MeetingThing | null, set: { mayShow: SQL }) {
  const row = await change(deps, meetingId, {
    ...set,
    shownFileId: thing?.kind === "file" ? thing.id : null,
    shownAgentId: thing?.kind === "screen" ? thing.id : null,
  });
  if (!row) return null;
  // An earlier spoken stop is over, or the voice service's word that it shows would be read as against it.
  if (thing) await setScreenBy(deps.db, row.callId, row.agentId, "ask", true);
  await deps.voice.shareAgent(row.orgId, row.callId, row.agentId, thing !== null).catch(() => {});
  return row;
}

/**
 * What a member had shown by asking in the meeting goes once no tile there is proven to be theirs, or strangers would go
 * on watching their agent at work.
 */
export async function hideUnproven(deps: ShowDeps, meetingId: string) {
  const [m] = await deps.db.select().from(callMeetings).where(eq(callMeetings.id, meetingId));
  const shown = m && shownThing(m);
  const by = m?.mayShow.find((t) => t.id === shown?.id && t.at)?.by;
  if (m && shown && by && !(await memberThere(deps, { id: m.callId, orgId: m.orgId }, by)).speaker)
    await setShown(deps, m.id, null, { mayShow: mayShowBut(sql`${shown.id}::text`) });
}

/**
 * What follows once nobody in the meeting is this member any more (`unproveInMeetings`): what they had shown there with
 * their rights goes too, and the work asked there as them stops.
 */
export async function endProven(deps: CallsEngine, meetingId: string, userId: string) {
  const [row] = await deps.db
    .select({ m: callMeetings, call: calls })
    .from(callMeetings)
    .innerJoin(calls, eq(calls.id, callMeetings.callId))
    .where(and(eq(callMeetings.id, meetingId), live));
  // Also with a tile that is theirs again by now: what was shown and asked may be another's, who had passed for them.
  if (!row) return;
  const { m, call } = row;
  const shown = m.shownAgentId ?? m.shownFileId;
  if (m.mayShow.some((t) => t.id === shown && t.by === userId))
    await setShown(deps, m.id, null, { mayShow: mayShowBut(sql`${shown}::text`) });
  // Somebody no longer of the workspace stops nothing in it, as in the app.
  if (await getMembership(deps.db, userId, m.orgId))
    await stopCallWork(deps, call, m.agentId, userId, { theirs: true });
}

/** Someone there told Lodi to stop showing: the window empties. */
export async function toldToHide(deps: CallsEngine, event: { callId: string; identity: string }) {
  const [meeting] = await deps.db
    .select({ id: callMeetings.id })
    .from(callMeetings)
    .where(
      and(eq(callMeetings.callId, event.callId), sql`'a:' || ${callMeetings.agentId}::text = ${event.identity}`, live),
    );
  if (meeting) await change(deps, meeting.id, { shownFileId: null, shownAgentId: null });
}

/**
 * A guest page's secret: its meeting while it goes on, its call live, and not past the longest meeting. It opens
 * nothing else. The hash is compared in constant time.
 */
export async function meetingAuth(deps: Pick<CallsEngine, "db" | "now">, token: string) {
  const refuse = () => new UnauthorizedError("This meeting's page can't open it now", "meeting.token");
  const id = token.split(".")[0] ?? "";
  if (!UUID.test(id)) throw refuse();
  const [row] = await deps.db
    .select({ meeting: callMeetings, call: calls })
    .from(callMeetings)
    .innerJoin(calls, eq(calls.id, callMeetings.callId))
    .where(eq(callMeetings.id, id));
  if (!row?.meeting.tokenHash || !safeEqual(sha256(token), row.meeting.tokenHash)) throw refuse();
  if (row.meeting.state === "ended" || row.call.state !== "live") throw refuse();
  if (nowOf(deps).getTime() > row.meeting.startedAt.getTime() + MEETING_MAX_MS + END_GRACE_MS) throw refuse();
  return row;
}

/** What a guest's page loads: its meeting, how to draw it, its Lodi, and a join that only sends sound. */
export async function meetingSession(deps: CallsEngine, token: string) {
  const { meeting, call } = await meetingAuth(deps, token);
  const join: CallJoin = await deps.voice.token(call.orgId, call.id, {
    identity: meetingIdentity(meeting.id),
    name: MEETING_NAME,
    kind: "person",
    publish: MEETING_PUBLISH,
  });
  const lodi = outsideLodi();
  return {
    orgId: call.orgId,
    /** Who the page is in the call's media. */
    identity: meetingIdentity(meeting.id),
    meeting: meetingCard(meeting),
    locale: await personLocale(deps.db, meeting.byUserId),
    agent: {
      id: meeting.agentId,
      name: lodi.name,
      appearance: lodi.appearance,
      callLook: lodi.look,
      camera: outsideCamera(),
    },
    join,
  };
}

/**
 * An agent of the workspace as people in the meeting see it at work: named on the strip over what is shown, its cursor
 * in the file. Only while something is shown, and by an id the page learned from what it shows.
 */
export async function meetingAgent(deps: Pick<CallsEngine, "db" | "now">, token: string, agentId: string) {
  const { meeting } = await meetingAuth(deps, token);
  const [agent] =
    (meeting.shownFileId || meeting.shownAgentId === agentId) && UUID.test(agentId)
      ? await deps.db
          .select({ id: agents.id, name: agents.name, appearance: agents.appearance })
          .from(agents)
          .where(and(eq(agents.orgId, meeting.orgId), eq(agents.id, agentId)))
      : [];
  if (!agent) throw new NotFoundError("Agent not found", "agent.not_found");
  return agent;
}

/**
 * The meeting's look at the screen it is shown, watch only and only while it is shown, as the person who allowed it:
 * their right to watch it still decides. `busy`: nobody outside sees it now, since the agent is on work in a conversation
 * that person doesn't read or in a confidential thread, or someone has the screen in hand (a password may be typed there).
 * `recording`: the stream is no person's (`ControlViewer`), and a meeting's id is no call's, so it closes the moment
 * anyone takes that control, from a call included.
 */
export async function meetingAgentViewer(deps: Pick<CallsEngine, "db" | "now">, token: string, agentId: string) {
  const { db } = deps;
  const { meeting, call } = await meetingAuth(deps, token);
  const { by, at } = meeting.mayShow.find((t) => t.kind === "screen" && t.id === agentId) ?? {};
  if (!by || meeting.shownAgentId !== agentId) {
    throw new ForbiddenError("This meeting doesn't show that agent's screen", "meeting.not_shown");
  }
  const { orgId } = meeting;
  const shared = await seesSharedSeat(db, orgId, at ?? call.channelId, by, agentId);
  await requireDesktopAccess(db, by, orgId, agentId, shared);
  const working = await startedRuns(db, orgId, agentId);
  const readable = await readableChannelIds(
    db,
    orgId,
    by,
    working.map((r) => r.channelId),
  );
  const busy =
    working.some((r) => r.confidential || !readable.has(r.channelId)) ||
    (await openHandoffOn(db, orgId, agentId, "desktop", viewerSeat({ userId: by, shared })))?.status === "active";
  return { userId: by, orgId, recording: meeting.id, shared, busy };
}

/** The meeting sends its sound into the call and nothing else. */
export const MEETING_PUBLISH = { audio: true, video: false, screen: false } as const;

export type SeatEvent = {
  type: "seat";
  callId: string;
  seatId: string;
  state: MeetingRow["state"];
  reason?: MeetingRow["reason"];
  at: string;
};

/** The voice service's word on a guest; each one safe twice, a state never going back. */
export async function applySeatEvent(deps: CallsEngine, event: SeatEvent) {
  const [meeting] = await deps.db
    .select()
    .from(callMeetings)
    .where(and(eq(callMeetings.id, event.seatId), eq(callMeetings.callId, event.callId)));
  if (!meeting) return;
  if (meeting.state === "ended") {
    // Taken out while it was on its way in: the guest hears it again.
    if (event.state !== "ended") {
      await deps.voice.endSeat(meeting.orgId, meeting.callId, meeting.id).catch(() => "gone");
    }
    return;
  }
  if (event.state === "ended") await endMeeting(deps, meeting.id, event.reason ?? "lost");
  else if (event.state === "in") {
    const row = await change(deps, meeting.id, { state: "in", joinedAt: nowOf(deps) }, ["starting", "waiting"]);
    if (row) await tellSender(deps, row, (l) => serverText(l, "callMeeting.in"));
  } else if (event.state === "waiting") {
    const row = await change(deps, meeting.id, { state: "waiting" }, ["starting"]);
    const admit = meeting.platform === "meet" ? "callMeeting.admitMeet" : "callMeeting.admitTeams";
    if (row) await tellSender(deps, row, (l) => `${serverText(l, "callMeeting.waiting")} ${serverText(l, admit)}`);
  }
}

/** Someone in the meeting told Lodi to go: it leaves the meeting, not only the call, or the service would seat it again. */
export async function toldToLeave(deps: CallsEngine, event: { callId: string; agentId: string }) {
  const [meeting] = await deps.db
    .select({ id: callMeetings.id })
    .from(callMeetings)
    .where(and(eq(callMeetings.callId, event.callId), eq(callMeetings.agentId, event.agentId), live));
  if (meeting) await endMeeting(deps, meeting.id, "asked_to_leave");
}

/**
 * Before each `call.sweep`: ends the meetings nobody will end (the call is over, nobody let the guest in, nothing was
 * heard from it, the longest stay passed, its agent or who sent it is gone), forgets the addresses nobody asks again from
 * any more, and marks the others' calls as active: a meeting may be quiet, with nobody of the workspace in its call, for
 * as long as it lasts, and the call's own rules would end it within a minute.
 */
export async function sweepMeetings(deps: CallsEngine): Promise<number> {
  if (!deps.meetings) return 0;
  const now = nowOf(deps);
  await deps.db
    .update(callMeetings)
    .set({ linkEnc: null })
    .where(and(isNotNull(callMeetings.linkEnc), lt(callMeetings.endedAt, new Date(now.getTime() - AGAIN_MS))));
  const rows = await deps.db
    .select({
      meeting: callMeetings,
      call: calls,
      agentGone: sql<boolean>`exists (select 1 from call_participants p where p.call_id = ${calls.id}
        and p.agent_id = ${callMeetings.agentId} and p.state in ('left', 'missed'))`,
      bringerGone: sql<boolean>`not exists (select 1 from organization_members m where m.org_id = ${calls.orgId}
        and m.user_id = ${callMeetings.byUserId})`,
    })
    .from(callMeetings)
    .innerJoin(calls, eq(calls.id, callMeetings.callId))
    .where(live);
  let ended = 0;
  const failed: unknown[] = [];
  for (const { meeting, call, agentGone, bringerGone } of rows) {
    try {
      const over = await overdue(deps, meeting, call, now);
      const reason = over ?? (agentGone ? "lost" : bringerGone ? "left" : null);
      if (reason) {
        if (await endMeeting(deps, meeting.id, reason)) ended++;
      } else {
        await deps.db.update(calls).set({ lastActivityAt: now }).where(eq(calls.id, call.id));
      }
    } catch (error) {
      // One that fails never leaves the others unmarked, which would end them.
      failed.push(error);
    }
  }
  if (failed.length) throw failed[0];
  return ended;
}

async function overdue(deps: CallsEngine, m: MeetingRow, call: CallRow, now: Date) {
  if (call.state !== "live") return call.endReason === "service" || call.endReason === "stale" ? "lost" : "left";
  const since = now.getTime() - m.updatedAt.getTime();
  if (m.state === "starting" && since > GUEST_START_MS) return "lost";
  if (m.state === "waiting" && since > LOBBY_MAX_MS) return "not_admitted";
  if (m.state === "in" && since > MEETING_MAX_MS + END_GRACE_MS) return "time_limit";
  if (!(await deps.voice.hasCall(call.orgId, call.id).catch(() => true))) return "lost";
  return null;
}

/** The meetings this workspace's Lodi is in now, each with the conversation it was sent from. */
export const meetingsOn = (db: Executor, orgId: string) =>
  db
    .select({ meeting: callMeetings, channelId: calls.channelId })
    .from(callMeetings)
    .innerJoin(calls, eq(calls.id, callMeetings.callId))
    .where(and(eq(callMeetings.orgId, orgId), live));

/** The live meeting Lodi is in from this conversation, or null. */
const meetingIn = async (db: Executor, orgId: string, channelId: string) =>
  (await meetingsOn(db, orgId)).find((m) => m.channelId === channelId)?.meeting ?? null;

/**
 * What Lodi needs to speak in a meeting with people from outside, in place of `voiceContext`; null for any other call.
 * Anyone there may ask it for all it holds, so it holds its own name and role as every workspace starts with them, the
 * first name of who sent it, their language, the words and files they gave it for this meeting: no instructions,
 * nothing of the workspace, of the conversation or of who is in either. `hearingNames` is for what turns speech into
 * words, never for what it is told; a member's own part comes with their turn (`memberPart`).
 */
export async function outsideContext(deps: CallsEngine, callId: string, agentId: string) {
  const { db } = deps;
  const [row] = await db
    .select({ meeting: callMeetings, call: calls, kind: channels.kind })
    .from(callMeetings)
    // Both columns, for the index: every agent's context in any call asks this.
    .innerJoin(calls, and(eq(calls.orgId, callMeetings.orgId), eq(calls.id, callMeetings.callId)))
    .innerJoin(channels, eq(channels.id, calls.channelId))
    .where(eq(calls.id, callId));
  if (!row) return null;
  const { meeting, call } = row;
  if (meeting.state === "ended" || call.state !== "live") throw new ConflictError("This call has ended", "call.ended");
  if (meeting.agentId !== agentId) throw new ForbiddenError("This agent isn't in the call", "call.agent_not_in");
  const { name, role } = outsideLodi();
  const sender = meeting.byUserId ? firstName(await personName(db, meeting.byUserId)) : "";
  return {
    call: {
      orgId: call.orgId,
      channelId: call.channelId,
      kind: row.kind === "dm" ? ("dm" as const) : ("channel" as const),
      title: "",
      recording: false,
    },
    agent: {
      name,
      role,
      persona: "",
      computer: false,
      screen: false,
      camera: outsideCamera(),
      gender: genderLine(name),
    },
    org: { name: "", context: "" },
    cameraRooms: CAMERA_SCENES.map(({ id, name, line, kind }) => ({ id, name, line, office: kind === "offices" })),
    roster: [
      { identity: `a:${agentId}`, name, kind: "agent" as const },
      { identity: meetingIdentity(meeting.id), name: MEETING_NAME, kind: "person" as const },
    ],
    names: [name, sender].filter(Boolean),
    hearingNames: (await callVocabulary(db, call.orgId)).slice(0, HEARING_NAMES),
    recentChat: [],
    outside: {
      sender,
      language: await personLocale(db, meeting.byUserId),
      brief: meeting.brief,
      files: await briefFiles(deps, meeting),
    },
  };
}

/** The card's files as text, read as the person who attached them; one they no longer read is left out. */
async function briefFiles(deps: CallsEngine, m: MeetingRow) {
  const { files } = deps;
  const { byUserId } = m;
  if (!files || !byUserId || m.fileIds.length === 0) return [];
  const each = Math.floor(FILES_CHARS / m.fileIds.length);
  const read = await Promise.all(
    m.fileIds.map(async (id) => {
      try {
        const actor = { type: "person" as const, userId: byUserId };
        const file = await getArtifact(files, actor, m.orgId, id);
        const text =
          file.content.kind === "file"
            ? ((await fileForModel(files, actor, m.orgId, id)).text ?? "")
            : file.content.kind === "document"
              ? file.content.markdown
              : isLiveArtifactKind(file.kind)
                ? await wordsOf(files, m.orgId, id)
                : artifactText(file.content);
        return [{ title: file.title.slice(0, 200), text: cutText(text, each) }];
      } catch {
        return [];
      }
    }),
  );
  return read.flat();
}

/** A live spreadsheet's, deck's or canvas's words, as it is now. */
async function wordsOf(files: ArtifactDeps, orgId: string, fileId: string) {
  const stored = await loadStored(files.db, orgId, fileId);
  if (!stored) return "";
  const doc = docOf(stored.state, stored.changes);
  try {
    return liveText(doc);
  } finally {
    doc.destroy();
  }
}
