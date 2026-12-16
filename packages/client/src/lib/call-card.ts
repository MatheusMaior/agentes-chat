import type { TFunction } from "i18next";
import type {
  CallParticipantKind,
  CallRecapCard,
  CallRecapItem,
  CallRecapOwner,
  CallRecapState,
  CallTranscriptItem,
} from "../calls/types";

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
  };
}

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
