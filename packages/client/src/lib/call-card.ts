import type { TFunction } from "i18next";
import type {
  CallParticipantKind,
  CallRecapCard,
  CallRecapItem,
  CallRecapOwner,
  CallRecapState,
  CallRecordingCard,
  CallRecordingFailure,
  CallTranscriptItem,
} from "../calls/types";
import { toCsv } from "./artifacts";
import { taskClock } from "./task-manager";
import { slugify } from "./text";

/**
 * A call's recap card from its message's `meta.callRecap` (ADR 0297), checked field by field: a card from a newer
 * server with parts this build doesn't know still shows what it can, and a broken one shows none (null).
 */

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
    recordings: list(c.recordings).flatMap((r) => {
      if (!isObj(r)) return [];
      const recordingId = str(r.recordingId);
      const messageId = str(r.messageId);
      if (!recordingId || !messageId) return [];
      return [{ recordingId, messageId, artifactId: str(r.artifactId), durationMs: num(r.durationMs) }];
    }),
  };
}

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

/** A card's state as it shows: one still writing long after its call is failed, never a loader forever. */
export function recapStateOf(card: CallRecapCard, now = Date.now()): CallRecapState {
  return card.state === "writing" && now - Date.parse(card.endedAt) > RECAP_WRITING_MAX_MS ? "failed" : card.state;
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

/** The transcript's lines with one speaker's turns run together, in time order. */
export function transcriptTurns(items: readonly CallTranscriptItem[]): CallTranscriptItem[] {
  const out: CallTranscriptItem[] = [];
  for (const item of [...items].sort((a, b) => a.startMs - b.startMs)) {
    const last = out[out.length - 1];
    if (last && last.speaker === item.speaker && item.startMs - last.endMs < 2000) {
      out[out.length - 1] = { ...last, endMs: item.endMs, text: `${last.text} ${item.text}` };
    } else out.push({ ...item });
  }
  return out;
}

/** A cell a spreadsheet would run as a formula (=, +, -, @) reads as the words it is. */
const plainCell = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

/** A transcript's turn as both apps hold it. */
type Turn = Pick<CallTranscriptItem, "speaker" | "startMs" | "text">;

/**
 * A call's transcript to keep (the recap's Transcript tab, "Download text"): its title, then one line a turn,
 * "[1:05] Ada: words". `nameOf`: a speaker identity's name.
 */
export function transcriptText(title: string, turns: readonly Turn[], nameOf: (speaker: string) => string) {
  const lines = turns.map((t) => `[${taskClock(t.startMs)}] ${nameOf(t.speaker) || "?"}: ${t.text}`);
  return [title, "", ...lines, ""].join("\n");
}

/** The same as a CSV: time, speaker and words, a header row in the reader's words first. */
export function transcriptCsv(
  header: [time: string, speaker: string, words: string],
  turns: readonly Turn[],
  nameOf: (speaker: string) => string,
) {
  return toCsv(
    header,
    turns.map((t) => [taskClock(t.startMs), plainCell(nameOf(t.speaker)), plainCell(t.text)]),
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
