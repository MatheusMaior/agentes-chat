/**
 * What this device joins calls with and hears them through, kept between calls: the microphone on or off, deafened
 * (every voice in the call silenced here, the microphone off with it), and the input and output devices (null: the
 * system's). The person changes them in and out of a call; the next call starts as they left them.
 */
export interface CallAudio {
  /** The microphone the person wants, deafened or not: deafening turns it off without changing this. */
  mic: boolean;
  deafened: boolean;
  input: string | null;
  output: string | null;
}

export const CALL_AUDIO_KEY = "agentes.call.audio";

export const CALL_AUDIO_DEFAULT: CallAudio = { mic: true, deafened: false, input: null, output: null };

const idOf = (v: unknown) => (typeof v === "string" && v ? v : null);

/** A kept choice, the defaults for anything missing or unreadable. */
export function callAudioOf(raw: string | null | undefined): CallAudio {
  try {
    const v = raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
    if (!v || typeof v !== "object") return CALL_AUDIO_DEFAULT;
    return {
      mic: v.mic !== false,
      deafened: v.deafened === true,
      input: idOf(v.input),
      output: idOf(v.output),
    };
  } catch {
    return CALL_AUDIO_DEFAULT;
  }
}

/** Whether the microphone is live: wanted and not deafened. */
export const micLive = (v: CallAudio) => v.mic && !v.deafened;

/** The microphone pressed: while deafened it turns the sound back on with it, as the person means to talk. */
export const withMicPressed = (v: CallAudio): CallAudio =>
  v.deafened ? { ...v, mic: true, deafened: false } : { ...v, mic: !v.mic };

/** Deafen pressed: the microphone comes back as it was when the sound does. */
export const withDeafenPressed = (v: CallAudio): CallAudio => ({ ...v, deafened: !v.deafened });

/** How loud someone plays on this device: silent while deafened, or when turned down here ("Mute for me"). */
export const heardVolume = (identity: string, s: { deafened: boolean; silenced: readonly string[] }) =>
  s.deafened || s.silenced.includes(identity) ? 0 : 1;

export type CallQuality = "good" | "fair" | "poor";

/** Round trips under these (ms) read as a good and a fair connection; slower is poor. */
const GOOD_RTT_MS = 150;
const FAIR_RTT_MS = 300;

/** How the connection reads from its round trip (ms), or null before one is measured. */
export function callQualityOf(rttMs: number | null): CallQuality | null {
  if (rttMs === null || !Number.isFinite(rttMs) || rttMs < 0) return null;
  return rttMs < GOOD_RTT_MS ? "good" : rttMs < FAIR_RTT_MS ? "fair" : "poor";
}

/**
 * The round trip (ms) of a peer connection's stats: its selected pair's current one, else any pair that works. Null
 * when none is measured yet.
 */
export function rttOfStats(stats: Iterable<Record<string, unknown>>): number | null {
  let selected: string | null = null;
  const pairs = new Map<string, Record<string, unknown>>();
  for (const s of stats) {
    if (s.type === "transport" && typeof s.selectedCandidatePairId === "string") selected = s.selectedCandidatePairId;
    if (s.type === "candidate-pair" && typeof s.id === "string") pairs.set(s.id, s);
  }
  const rtt = (p: Record<string, unknown> | undefined) =>
    typeof p?.currentRoundTripTime === "number" ? Math.round(p.currentRoundTripTime * 1000) : null;
  const chosen = selected ? rtt(pairs.get(selected)) : null;
  if (chosen !== null) return chosen;
  for (const p of pairs.values()) if (p.state === "succeeded" && p.nominated === true && rtt(p) !== null) return rtt(p);
  return null;
}
