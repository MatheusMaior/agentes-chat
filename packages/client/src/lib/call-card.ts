import type { TFunction } from "i18next";
import {
  type AgentCallMark,
  type CallAiCode,
  type CallMeetingCard,
  type CallMissedLine,
  type CallParticipantKind,
  type CallRecapCard,
  type CallRecapItem,
  type CallRecapOwner,
  type CallRecapState,
  type CallRecordingCard,
  type CallRecordingFailure,
  type CallTranscriptItem,
  MEETING_INVITE_STATES,
  MEETING_REASONS,
  MEETING_STATES,
  type MeetingInviteAnswer,
  type MeetingInviteCard,
  type MeetingInviteState,
  type MeetingPlatform,
} from "../calls/types";
import { toCsv } from "./artifacts";
import { daysBetween, nextLabel, upcomingAt } from "./format";
import { taskClock } from "./task-manager";
import { slugify } from "./text";

/**
 * A call's recap card from its message's `meta.callRecap` (ADR 0297), checked field by field: a card from a newer
 * server with parts this build doesn't know still shows what it can, and a broken one shows none (null).
 */

/** Someone who just joined a call isn't in the workspace's lists for a moment: past this, they stay unknown. */
export const NAME_WAIT_MS = 8000;

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);
const kindOf = (v: unknown): CallParticipantKind | null => (v === "person" || v === "agent" ? v : null);

function ownerOf(v: unknown): CallRecapOwner | null {
  if (!isObj(v)) return null;
  const kind = kindOf(v.kind);
  const id = str(v.id);
  return kind && id ? { kind, id } : null;
}

function itemOf(v: unknown, i: number): CallRecapItem | null {
  if (!isObj(v)) return null;
  const text = str(v.text)?.trim();
  if (!text) return null;
  return {
    id: str(v.id) ?? String(i),
    text,
    owner: ownerOf(v.owner),
    due: str(v.due),
    taskNumber: typeof v.taskNumber === "number" ? v.taskNumber : null,
  };
}

const AI_CODES: readonly CallAiCode[] = [
  "no_ai",
  "limit",
  "budget",
  "not_yours",
  "getting_ready",
  "offline",
  "failing",
];

/** `CallRecapCard.ai`, checked like the rest. */
export function recapAiOf(v: unknown): Pick<CallRecapCard, "ai"> {
  if (!isObj(v)) return {};
  const code = AI_CODES.find((c) => c === v.code);
  const agentId = str(v.agentId);
  if (!code || !agentId) return {};
  const reason = str(v.reason) as NonNullable<CallRecapCard["ai"]>["reason"] | null;
  const resetsAt = str(v.resetsAt);
  return { ai: { agentId, code, ...(reason ? { reason } : {}), ...(resetsAt ? { resetsAt } : {}) } };
}

export function callRecapOf(meta: unknown): CallRecapCard | null {
  if (!isObj(meta) || !isObj(meta.callRecap)) return null;
  const c = meta.callRecap;
  const callId = str(c.callId);
  const startedAt = str(c.startedAt);
  const endedAt = str(c.endedAt);
  if (!callId || !startedAt || !endedAt) return null;
  const list = (v: unknown) => (Array.isArray(v) ? v : []);
  return {
    v: 1,
    callId,
    title: str(c.title) ?? "",
    startedAt,
    endedAt,
    durationMs:
      typeof c.durationMs === "number" ? c.durationMs : Math.max(0, Date.parse(endedAt) - Date.parse(startedAt)) || 0,
    participants: list(c.participants).flatMap((p) => {
      if (!isObj(p)) return [];
      const kind = kindOf(p.kind);
      const id = str(p.id);
      return kind && id ? [{ kind, id, name: str(p.name) ?? "" }] : [];
    }),
    actionItems: list(c.actionItems).flatMap((v, i) => itemOf(v, i) ?? []),
    decisions: list(c.decisions).flatMap((d) => (typeof d === "string" && d.trim() ? [d.trim()] : [])),
    sections: list(c.sections).flatMap((s) => {
      if (!isObj(s)) return [];
      const text = str(s.text);
      if (!text) return [];
      return [{ title: str(s.title) ?? "", text, atMs: typeof s.atMs === "number" ? s.atMs : null }];
    }),
    words: typeof c.words === "number" ? c.words : 0,
    state: RECAP_STATES.find((st) => st === c.state) ?? "posted",
    ...recapAiOf(c.ai),
    recordings: list(c.recordings).flatMap((r) => {
      if (!isObj(r)) return [];
      const recordingId = str(r.recordingId);
      const messageId = str(r.messageId);
      if (!recordingId || !messageId) return [];
      return [{ recordingId, messageId, artifactId: str(r.artifactId), durationMs: num(r.durationMs) }];
    }),
    ...(c.outside === true ? { outside: true } : {}),
    outsiders: list(c.outsiders).flatMap((p) => {
      const name = isObj(p) && str(p.name);
      return name ? [{ name }] : [];
    }),
  };
}

/** A missed call's line from its message's `meta.callMissed`, checked like the recap (null when broken). */
export function callMissedOf(meta: unknown): CallMissedLine | null {
  const line = isObj(meta) && isObj(meta.callMissed) ? meta.callMissed : null;
  const from = ownerOf(line?.from);
  if (!line || !from) return null;
  const to = ownerOf(line.to);
  const how = line.how === "missed" || line.how === "declined" || line.how === "answered" ? line.how : null;
  const reason = str(line.reason);
  const words = str(line.words);
  return {
    from,
    ...(to ? { to } : {}),
    ...(how ? { how } : {}),
    ...(reason ? { reason } : {}),
    ...(words ? { words } : {}),
  };
}

/** The call an agent's own message was left for, missed or declined; null for any other message. */
export function agentMissedOf(m: { author: { type: string }; meta?: unknown }): CallMissedLine | null {
  const line = m.author.type === "agent" ? callMissedOf(m.meta) : null;
  return line?.from.kind === "agent" ? line : null;
}

const AGENT_CALL_SAID = {
  missed: "chat.body.call_missed",
  declined: "call.missed.declined",
  answered: "chat.body.call_answered",
} as const;

/** The line over that message, or alone (`answered`): how the call ended, and why the agent called. */
export function agentMissedText(t: TFunction, line: CallMissedLine): string {
  const said = t(AGENT_CALL_SAID[line.how ?? "missed"]);
  return line.reason ? t("call.missed.why", { said, reason: line.reason }) : said;
}

/** The mark of a call an agent placed (`meta.agentCall`), checked like the rest. */
export function agentCallMarkOf(meta: unknown): AgentCallMark | null {
  const mark = isObj(meta) && isObj(meta.agentCall) ? meta.agentCall : null;
  const callId = str(mark?.callId);
  const personId = str(mark?.personId);
  const reason = str(mark?.reason);
  return callId && personId ? { callId, personId, ...(reason ? { reason } : {}), closed: mark?.closed === true } : null;
}

/** What "Don't call me for this" acts on: the call, when it is me an agent called. A server from before marks none. */
export function agentCallOf(meta: unknown, me: string | null): AgentCallMark | null {
  const mark = agentCallMarkOf(meta);
  return mark && mark.personId === me ? mark : null;
}

/** What a missed call's line says to this person, and the way to call: the caller reads its other side. */
export const missedCallWords = (line: CallMissedLine, me: string | null) =>
  line.from.kind === "person" && line.from.id === me
    ? ({ said: "call.missed.noAnswer", call: "call.ended.again" } as const)
    : ({ said: "chat.body.call_missed", call: "call.missed.callBack" } as const);

/** Everyone a recap names: the workspace's own, then the people its meeting showed that nobody recognised. */
export const recapPeople = (
  card: Pick<CallRecapCard, "participants" | "outsiders">,
): { kind: CallParticipantKind; id: string | null; name: string }[] => [
  ...card.participants,
  ...(card.outsiders ?? []).map(({ name }) => ({ kind: "person" as const, id: null, name })),
];

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const RECORDING_CARD_STATES: readonly CallRecordingCard["state"][] = ["processing", "ready", "failed"];
const RECORDING_FAILURES: readonly CallRecordingFailure[] = ["recorder", "upload", "disk", "storage"];

/** A recording card from its message's `meta.callRecording`, checked like the recap (null when broken). */
export function callRecordingOf(meta: unknown): CallRecordingCard | null {
  if (!isObj(meta) || !isObj(meta.callRecording)) return null;
  const c = meta.callRecording;
  const recordingId = str(c.recordingId);
  const callId = str(c.callId);
  const startedAt = str(c.startedAt);
  const endedAt = str(c.endedAt);
  if (!recordingId || !callId || !startedAt || !endedAt) return null;
  const by = isObj(c.by) && (c.by.kind === "person" || c.by.kind === "agent") && str(c.by.id) ? c.by : null;
  const artifactId = str(c.artifactId);
  const stated = RECORDING_CARD_STATES.find((st) => st === c.state) ?? "processing";
  return {
    v: 1,
    recordingId,
    callId,
    title: str(c.title) ?? "",
    by: by ? { kind: by.kind === "agent" ? "agent" : "person", id: str(by.id) ?? "", name: str(by.name) ?? "" } : null,
    startedAt,
    endedAt,
    durationMs: num(c.durationMs),
    // Ready with no file to play is no card to play: it reads as failed rather than an empty player.
    state: stated === "ready" && !artifactId ? "failed" : stated,
    artifactId,
    size: num(c.size),
    width: num(c.width),
    height: num(c.height),
    reason: RECORDING_FAILURES.find((r) => r === c.reason) ?? null,
  };
}

/** The services an outside meeting is held on: the name people know each by, and its own mark. */
export const MEETING_PLATFORMS = {
  meet: { name: "Google Meet", mark: "/brands/googlemeet.svg" },
  teams: { name: "Teams", mark: "/brands/microsoftteams.svg" },
} as const satisfies Record<MeetingPlatform, { name: string; mark: string }>;

/** The option of a company's Teams that keeps AI guests out, as its admin finds it (and in PowerShell). */
export const TEAMS_BOTS_SETTING = "Manage external bots and their access to meetings (ExternalBotAccessMode)";

/** An outside meeting's card from its message's `meta.callMeeting`, checked like the recap (null when broken). */
export function callMeetingOf(meta: unknown): CallMeetingCard | null {
  if (!isObj(meta) || !isObj(meta.callMeeting)) return null;
  const c = meta.callMeeting;
  const meetingId = str(c.meetingId);
  const callId = str(c.callId);
  const agentId = str(c.agentId);
  const startedAt = str(c.startedAt);
  const platform = c.platform === "meet" || c.platform === "teams" ? c.platform : null;
  const state = MEETING_STATES.find((s) => s === c.state);
  if (!meetingId || !callId || !agentId || !startedAt || !platform || !state) return null;
  const { shown } = c;
  const shownId = isObj(shown) && (shown.kind === "file" || shown.kind === "screen") ? str(shown.id) : null;
  return {
    v: 1,
    meetingId,
    callId,
    agentId,
    byUserId: str(c.byUserId),
    platform,
    state,
    reason: MEETING_REASONS.find((r) => r === c.reason) ?? null,
    shown: shownId && isObj(shown) ? { kind: shown.kind === "file" ? "file" : "screen", id: shownId } : null,
    startedAt,
    stateAt: str(c.stateAt) ?? startedAt,
    joinedAt: str(c.joinedAt),
    endedAt: str(c.endedAt),
    againUntil: str(c.againUntil),
  };
}

/** What a meeting's card says of it now: where Lodi is, or why Lodi is out of it. */
export function meetingLine(t: TFunction, card: CallMeetingCard): string {
  if (card.state !== "ended") return t(`callMeeting.${card.state}`);
  const platform = MEETING_PLATFORMS[card.platform].name;
  const reason =
    card.reason === "left" && !card.joinedAt
      ? "canceled"
      : // The words for a company's own rule name Teams' admin, the only service with that rule.
        card.reason === "bots_blocked" && card.platform !== "teams"
        ? "refused_by_platform"
        : (card.reason ?? "other");
  return t(`callMeeting.ended.${reason}`, { platform });
}

/** Since when the card's clock runs: the way there, the wait at the door, the meeting; null once it is over. */
export const meetingClock = (card: CallMeetingCard): string | null =>
  card.state === "ended" ? null : ((card.state === "in" ? card.joinedAt : null) ?? card.stateAt);

/**
 * The card's way on from where it is: stop the asking or the meeting, ask again with the link kept (`againUntil`, for
 * who sent Lodi), copy what a company's admin must change, read the recap (`recap`: there is one), or send a link.
 */
export type MeetingWay = "cancel" | "leave" | "again" | "setting" | "recap" | "link";
export function meetingWay(card: CallMeetingCard, at: { me: string; now: number; recap: boolean }): MeetingWay {
  if (card.state !== "ended") return card.state === "in" ? "leave" : "cancel";
  if (card.byUserId === at.me && card.againUntil && Date.parse(card.againUntil) > at.now) return "again";
  if (card.reason === "bots_blocked" && card.platform === "teams") return "setting";
  return at.recap ? "recap" : "link";
}

/** A calendar invitation's card from its message's `meta.meetingInvite`, checked like the recap (null when broken). */
export function meetingInviteOf(meta: unknown): MeetingInviteCard | null {
  if (!isObj(meta) || !isObj(meta.meetingInvite)) return null;
  const c = meta.meetingInvite;
  const inviteId = str(c.inviteId);
  const startsAt = str(c.startsAt);
  const platform = c.platform === "meet" || c.platform === "teams" ? c.platform : null;
  const state = MEETING_INVITE_STATES.find((s) => s === c.state);
  if (!inviteId || !startsAt || Number.isNaN(Date.parse(startsAt)) || !platform || !state) return null;
  const code = isObj(c.error) ? str(c.error.code) : null;
  return {
    inviteId,
    platform,
    title: str(c.title) ?? "",
    startsAt,
    endsAt: str(c.endsAt),
    repeats: c.repeats === true,
    role: c.role === "organizer" ? "organizer" : "guest",
    organizer: str(c.organizer),
    state,
    by: c.by === "yes" || c.by === "always" ? c.by : null,
    soon: c.soon === true,
    joined: c.joined === true,
    error: code && isObj(c.error) ? { code, ...(isObj(c.error.params) ? { params: c.error.params } : {}) } : null,
  };
}

/** An invitation as it stands at `now`: one still open when its meeting's time ran out is over. */
export const inviteStateAt = (card: MeetingInviteCard, now: number): MeetingInviteState =>
  (card.state === "asked" || card.state === "going") && now >= Date.parse(card.endsAt ?? card.startsAt)
    ? "past"
    : card.state;

/** How long past its end a meeting's invitation may still change. */
const INVITE_KEPT_MS = 24 * 3600_000;

/** Whether the server may still change this card, so one whose events were missed is worth reading again. */
export const inviteMayChange = (card: MeetingInviteCard, now: number): boolean =>
  ["asked", "going", "no", "skipped"].includes(card.state) &&
  now < Date.parse(card.endsAt ?? card.startsAt) + INVITE_KEPT_MS;

/** The organizer's yes, or no, to a repeating event covers every date; a guest is asked again for each. */
export const answerRepeats = (card: MeetingInviteCard): boolean => card.repeats && card.role === "organizer";

/**
 * What an invitation's card says in `state` (`inviteStateAt`), a key under `meetingInvite`. `named`: the sentence says
 * which meeting; for any other the card's head does.
 */
export function inviteWords(card: MeetingInviteCard, state: MeetingInviteState) {
  switch (state) {
    case "asked":
      return { key: `asked.${card.role}`, named: true } as const;
    case "going":
      if (card.soon) return { key: "soon", named: true } as const;
      if (card.by === "always") return { key: "goingAlways", named: false } as const;
      return { key: card.by === "yes" && answerRepeats(card) ? "goingRepeats" : "going", named: false } as const;
    case "no":
      return { key: answerRepeats(card) ? "declinedRepeats" : "declined", named: false } as const;
    case "skipped":
    case "changed":
      return { key: state, named: false } as const;
    default:
      return { key: state, named: true } as const;
  }
}

/**
 * What the person may answer an invitation's card with at `now`, the main one first. A question, and a no, stay open
 * until the meeting's end; what Lodi was already told to do changes until its start, or until Lodi was sent.
 */
export function inviteAnswers(card: MeetingInviteCard, now: number): MeetingInviteAnswer[] {
  const state = inviteStateAt(card, now);
  if (state === "asked") return card.role === "organizer" ? ["yes", "no", "always"] : ["yes", "no"];
  if (state === "no") return now < Date.parse(card.endsAt ?? card.startsAt) ? ["undo"] : [];
  if (now >= Date.parse(card.startsAt)) return [];
  if (state === "skipped") return ["undo"];
  if (state !== "going" || card.joined) return [];
  if (!card.soon) return ["undo"];
  return card.by === "always" || (card.by === "yes" && answerRepeats(card)) ? ["skip", "ask_first"] : ["skip"];
}

/** When an invitation's meeting is, in the reader's words: "today 15:00", "Thu 15:00", past a week "Mon 20 Oct, 15:00". */
export function inviteTime(t: TFunction, locale: string, startsAt: string, now = new Date()): string {
  const days = -daysBetween(startsAt, now);
  return days >= 0 && days < 7 ? upcomingAt(t, locale, startsAt, now) : nextLabel(locale, startsAt);
}

/** A recording's length as the recap and the phone's card say it: seconds under a minute, else whole minutes. */
export function recordingLength(ms: number): { unit: "seconds" | "minutes"; count: number } {
  const s = Math.max(1, Math.round(ms / 1000));
  return s < 60 ? { unit: "seconds", count: s } : { unit: "minutes", count: Math.round(s / 60) };
}

/** Past this after it stopped, a recording still saving lost its upload: it reads as failed, never a loader forever. */
export const RECORDING_SAVING_MAX_MS = 2 * 3600_000;

export function recordingStateOf(card: CallRecordingCard, now = Date.now()): CallRecordingCard["state"] {
  return card.state === "processing" && now - Date.parse(card.endedAt) > RECORDING_SAVING_MAX_MS
    ? "failed"
    : card.state;
}

/** How long a recording ran (ms): what the recorder measured, else its start to its stop. */
export const recordingDurationOf = (card: Pick<CallRecordingCard, "durationMs" | "startedAt" | "endedAt">) =>
  card.durationMs ?? Math.max(0, Date.parse(card.endedAt) - Date.parse(card.startedAt) || 0);

const RECAP_STATES: readonly CallRecapState[] = ["writing", "posted", "tasks_made", "failed"];

/** Past this after its call ended, a card still writing lost its job (its worker stopped): it reads as failed. */
export const RECAP_WRITING_MAX_MS = 10 * 60_000;

/**
 * A card's state as it shows: one still writing long after its call is failed, never a loader forever, and so is one
 * that waits for an agent's AI (`ai`), until it is written after all.
 */
export function recapStateOf(card: CallRecapCard, now = Date.now()): CallRecapState {
  const stopped = card.ai !== undefined || now - Date.parse(card.endedAt) > RECAP_WRITING_MAX_MS;
  return card.state === "writing" && stopped ? "failed" : card.state;
}

/** Whether "Make tasks" can still be pressed: once, and only with items to make. */
export const recapCanMakeTasks = (card: CallRecapCard) => card.state === "posted" && card.actionItems.length > 0;

/** `u:<userId>` / `a:<agentId>`: how the media server and the transcript name who speaks. */
export function callIdentity(kind: CallParticipantKind, id: string): string {
  return `${kind === "agent" ? "a" : "u"}:${id}`;
}

export function parseCallIdentity(identity: string): { kind: CallParticipantKind; id: string } | null {
  const m = /^([ua]):(.+)$/.exec(identity);
  if (!m?.[2]) return null;
  return { kind: m[1] === "a" ? "agent" : "person", id: m[2] };
}

/** A raised hand going up or down: a row of its own, never run into the words around it. */
export const isHandMark = (item: Pick<CallTranscriptItem, "mark">) => item.mark === "hand" || item.mark === "hand_down";

/**
 * The transcript's rows as both apps show them: a hand in the reader's words, and a line someone talked over ending
 * in a dash where it was cut.
 */
export function transcriptShown<T extends Pick<CallTranscriptItem, "text" | "mark">>(
  items: readonly T[],
  words: { handUp: string; handDown: string },
): T[] {
  return items.map((item) => {
    if (item.mark === "hand") return { ...item, text: words.handUp };
    if (item.mark === "hand_down") return { ...item, text: words.handDown };
    return item.mark === "cut" ? { ...item, text: `${item.text}—` } : item;
  });
}

/** Two lines of one speaker: an outside meeting is one speaker for all its people, told apart by the name it showed. */
export const sameSpeaker = (a: Pick<CallTranscriptItem, "speaker" | "name">, b: typeof a) =>
  a.speaker === b.speaker && a.name === b.name;

/** The transcript's lines with one speaker's turns run together, in time order. */
export function transcriptTurns(items: readonly CallTranscriptItem[]): CallTranscriptItem[] {
  const out: CallTranscriptItem[] = [];
  for (const item of [...items].sort((a, b) => a.startMs - b.startMs)) {
    const last = out[out.length - 1];
    if (last && !isHandMark(last) && !isHandMark(item) && sameSpeaker(last, item) && item.startMs - last.endMs < 2000) {
      out[out.length - 1] = { ...last, endMs: item.endMs, text: `${last.text} ${item.text}` };
    } else out.push({ ...item });
  }
  return out;
}

/** A cell a spreadsheet would run as a formula (=, +, -, @) reads as the words it is. */
const plainCell = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

/** A transcript's turn as both apps hold it. */
type Turn = Pick<CallTranscriptItem, "speaker" | "startMs" | "text" | "name">;

/**
 * A call's transcript to keep (the recap's Transcript tab, "Download text"): its title, then one line a turn,
 * "[1:05] Ada: words". `nameOf`: who said a line.
 */
export function transcriptText(title: string, turns: readonly Turn[], nameOf: (turn: Turn) => string) {
  const lines = turns.map((t) => `[${taskClock(t.startMs)}] ${nameOf(t) || "?"}: ${t.text}`);
  return [title, "", ...lines, ""].join("\n");
}

/** The same as a CSV: time, speaker and words, a header row in the reader's words first. */
export function transcriptCsv(
  header: [time: string, speaker: string, words: string],
  turns: readonly Turn[],
  nameOf: (turn: Turn) => string,
) {
  return toCsv(
    header,
    turns.map((t) => [taskClock(t.startMs), plainCell(nameOf(t)), plainCell(t.text)]),
  );
}

/** A file name for a call's transcript: its title made safe, and the day it started ("standup-2026-12-15.csv"). */
export function transcriptFileName(title: string, startedAt: string, ext: "txt" | "csv") {
  const base = slugify(title).slice(0, 48) || "call";
  return `${base}-${startedAt.slice(0, 10)}.${ext}`;
}

/** When a workspace's voice time comes back after the monthly cap: the first of next month, UTC. */
export function voiceBackDate(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}

/**
 * The listed voice an agent's `voiceId` stands under: itself, or the entry whose `also` names it (the voice service may
 * give several voices one sound and list only the first). An id the list doesn't know comes back as it is.
 */
export function listedVoiceId(
  voices: readonly { id: string; also?: readonly string[] }[],
  voiceId: string | null | undefined,
): string | null {
  if (!voiceId) return null;
  return voices.find((v) => v.id === voiceId || v.also?.includes(voiceId))?.id ?? voiceId;
}

/** Each voice's word and, when two share a word, its number ("Warm 2"); unknown words read as the first word. */
export function voiceNames(
  voices: readonly { id: string; word: string }[],
  known: readonly string[],
): Map<string, { word: string; n: number | null }> {
  const seen = new Map<string, number>();
  const counts = new Map<string, number>();
  const wordOf = (w: string) => (known.includes(w) ? w : (known[0] ?? w));
  for (const v of voices) counts.set(wordOf(v.word), (counts.get(wordOf(v.word)) ?? 0) + 1);
  const out = new Map<string, { word: string; n: number | null }>();
  for (const v of voices) {
    const word = wordOf(v.word);
    const n = (seen.get(word) ?? 0) + 1;
    seen.set(word, n);
    out.set(v.id, { word, n: (counts.get(word) ?? 0) > 1 ? n : null });
  }
  return out;
}

/**
 * Someone's call in words, for a member row or a profile card: "In the call" in the call's own channel (`here`), "In a
 * call in #standup" where its channel is named to me (`channelName`), else "In a call" (a DM, or a channel I don't see).
 */
export function inCallWords(
  t: TFunction,
  where: { channelId: string | null },
  channelName: string | undefined,
  here?: string,
): string {
  if (here && where.channelId === here) return t("presence.inThisCall");
  return where.channelId && channelName ? t("presence.inCallAt", { channel: channelName }) : t("presence.inCall");
}

/** A recording's file name, from when it began in UTC (`recording-2026-12-15-1004.mp4`), as the server names it. */
export function recordingFileName(startedAt: string): string {
  const d = new Date(startedAt);
  if (Number.isNaN(d.getTime())) return "recording.mp4";
  const two = (n: number) => String(n).padStart(2, "0");
  return `recording-${d.getUTCFullYear()}-${two(d.getUTCMonth() + 1)}-${two(d.getUTCDate())}-${two(d.getUTCHours())}${two(d.getUTCMinutes())}.mp4`;
}
