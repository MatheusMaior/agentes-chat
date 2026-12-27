import type { TFunction } from "i18next";
import type { MessageVoice, OrgSettings } from "../api/types";

/**
 * Voice messages (ADR 0100), the half the web and the phone app share. To people a voice message is its audio, with
 * the text typed beside it above the player: a list, a quote or a notification shows that text or names the audio,
 * and its words open only on demand, in the player.
 */

type Meta = Record<string, unknown> | null | undefined;

/** The longest recording, as the server takes it. */
export const VOICE_MAX_MS = 5 * 60_000;
/** The clock counts down over the last seconds. */
export const VOICE_COUNTDOWN_MS = 15_000;
/** Below this a recording is a slip of the finger. */
export const VOICE_MIN_MS = 700;
/** Bars of the wave sent with a recording. */
export const VOICE_PEAKS = 48;

/** The speeds a voice message plays at, 1x first (the kit's VoicePlayer offers the same). */
export const VOICE_SPEEDS = [1, 1.5, 2] as const;

/** A speed as a device kept it: one of `VOICE_SPEEDS`, anything else 1x. */
export function voiceSpeedOf(kept: string | null): number {
  const n = Number(kept);
  return VOICE_SPEEDS.find((s) => s === n) ?? 1;
}

/** A message's voice recording, read the way the server writes it; null for any other message. */
export function voiceOf(meta: Meta): MessageVoice | null {
  const v = meta?.voice;
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (typeof o.clipId !== "string" || typeof o.durationMs !== "number") return null;
  return {
    clipId: o.clipId,
    durationMs: o.durationMs,
    peaks: Array.isArray(o.peaks) ? o.peaks.filter((p): p is number => typeof p === "number") : [],
    ...(typeof o.expiresAt === "string" ? { expiresAt: o.expiresAt } : {}),
    // `unheard`: the server's `noWords` for a take with typed text (see the engine's `MessageVoice`).
    ...(o.noWords === true || o.unheard === true ? { noWords: true } : {}),
    ...(typeof o.text === "string" && o.text ? { text: o.text } : {}),
  };
}

/**
 * A voice message's two halves: what was typed beside the take, shown as text above the player, and the words said,
 * for the player's transcript (null when there are none to open). The server writes `body` as the typed text, a
 * blank line, then the words, and `meta.voice.text` as the typed text. A body that doesn't start that way (a message
 * from before typed text could go with a take) is all words.
 */
export function voiceParts(message: { body: string; meta?: Meta }): { typed: string; words: string | null } {
  const voice = voiceOf(message.meta);
  const typed = voice?.text ?? "";
  if (voice?.noWords) return { typed, words: null };
  const body = message.body;
  const words = !typed
    ? body
    : body === typed
      ? ""
      : body.startsWith(`${typed}\n\n`)
        ? body.slice(typed.length + 2)
        : body;
  return { typed, words: words.trim() ? words : null };
}

/** The words of a message itself: of a voice message only what was typed beside it, its words being in the player. */
export function ownText(body: string, meta: Meta) {
  const voice = voiceOf(meta);
  return voice ? (voice.text ?? "") : body;
}

/**
 * A message's text where a list or a quote shows it: its own (`ownText`), and of one that only passes another on (ADR
 * 0337) the words it passes on, but a voice message's.
 */
export function listedText(body: string, meta: Meta) {
  const own = ownText(body, meta);
  if (own.trim() || voiceOf(meta)) return own;
  const passed = meta?.forwarded as { body?: unknown; voice?: unknown } | undefined;
  return typeof passed?.body === "string" && passed.voice !== true ? passed.body : own;
}

/** Whether its date passed. The server may also answer 410 before that (`voiceAudioGone`). */
export function voiceExpired(voice: Pick<MessageVoice, "expiresAt">, now = Date.now()) {
  if (!voice.expiresAt) return false;
  const at = Date.parse(voice.expiresAt);
  return Number.isFinite(at) && at <= now;
}

/** "0:12". */
export function voiceClock(ms: number) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** What stands for a voice message where its text would show: "Mensagem de voz · 0:12". */
export function voiceWord(t: TFunction, durationMs?: number | null) {
  return typeof durationMs === "number" && durationMs > 0
    ? t("voice.wordTime", { time: voiceClock(durationMs) })
    : t("voice.word");
}

/** A voice message's length in a message's `meta` or a list's preview `meta`; undefined for any other. */
export function voiceLength(meta: Meta): number | undefined {
  const v = meta?.voice;
  if (typeof v !== "object" || v === null) return undefined;
  const ms = (v as { durationMs?: unknown }).durationMs;
  return typeof ms === "number" ? ms : undefined;
}

/** Whether a message's `meta` or a preview's says it is a voice message. */
export const isVoiceMeta = (meta: Meta) => voiceLength(meta) !== undefined;

/** Where a recording plays from. `base` is the server for the phone app (`""` on the web: the same origin). */
export function voiceAudioUrl(orgId: string, clipId: string, base = "") {
  const path = `/api/app/organizations/${encodeURIComponent(orgId)}/voice/${encodeURIComponent(clipId)}/audio`;
  return `${base.replace(/\/+$/, "")}${path}`;
}

/**
 * Asks whether a recording is gone (410), without downloading it: a redirect to the store isn't followed, and a
 * recording the server sends itself is cut off once its headers are in. No answer counts as not gone, so a bad
 * connection never reads as expired.
 */
export async function voiceAudioGone(url: string, request: typeof fetch = fetch) {
  const stop = new AbortController();
  try {
    const res = await request(url, { credentials: "include", redirect: "manual", signal: stop.signal });
    return res.status === 410;
  } catch {
    return false;
  } finally {
    stop.abort();
  }
}

/**
 * A sound's wave as a voice message draws it: the loudness (RMS) of `bars` equal slices of its samples, the loudest one
 * at 1, so a quiet file still shows its shape.
 */
export function wavePeaks(samples: ArrayLike<number>, bars = VOICE_PEAKS): number[] {
  const n = Math.min(bars, samples.length);
  if (n === 0) return [];
  const rms = Array.from({ length: n }, (_, i) => {
    const from = Math.floor((i * samples.length) / n);
    const to = Math.floor(((i + 1) * samples.length) / n);
    let sum = 0;
    for (let j = from; j < to; j++) sum += (samples[j] ?? 0) ** 2;
    return Math.sqrt(sum / Math.max(1, to - from));
  });
  const top = Math.max(...rms);
  return rms.map((r) => (top > 0 ? Math.round((r / top) * 1000) / 1000 : 0));
}

type VoiceSettings = Pick<OrgSettings, "voiceMessages" | "voiceAvailable" | "speechState" | "speechOwner">;

/**
 * Whether the composer shows the microphone: the workspace's switch. A server older than `speechState` records only
 * with an engine (`voiceAvailable`).
 */
export const micShown = (s: VoiceSettings | undefined): boolean =>
  Boolean(s && (s.speechState !== undefined || s.voiceAvailable) && s.voiceMessages);

/**
 * What the first press of the microphone asks where voice doesn't become text yet: the server's owner chooses what
 * turns it into text, anyone else asks them (`owner`, null when they aren't here) or records anyway. Null: it records.
 * `fresh`: this person hasn't answered it on this device yet.
 */
export function voiceSetupAsk(
  s: VoiceSettings | undefined,
  meId: string | null,
  fresh: boolean,
): { isOwner: boolean; owner: { userId: string; name: string } | null } | null {
  if (!meId || !fresh || !s?.speechState || s.speechState === "ready") return null;
  const owner = s.speechOwner ?? null;
  return { isOwner: owner?.userId === meId, owner };
}
