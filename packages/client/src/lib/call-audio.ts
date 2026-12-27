/**
 * How much of the room's noise the microphone takes out. `standard`: the browser's and the system's own suppression
 * (WebRTC's, and the system's voice isolation where it has one), on every device. `strong`: a speech model (RNNoise) on
 * top, on a computer, for loud rooms. `off`: none, for music.
 */
export type NoiseSuppression = "standard" | "strong" | "off";
export const NOISE_SUPPRESSIONS: readonly NoiseSuppression[] = ["standard", "strong", "off"];

/**
 * What this device joins calls with and hears them through, kept between calls: the microphone on or off, deafened
 * (every voice in the call silenced here, the microphone off with it), the input and output devices (null: the
 * system's) and the noise suppression. The person changes them in and out of a call; the next call starts as they left
 * them.
 */
export interface CallAudio {
  /** The microphone the person wants, deafened or not: deafening turns it off without changing this. */
  mic: boolean;
  deafened: boolean;
  input: string | null;
  output: string | null;
  noise: NoiseSuppression;
}

export const CALL_AUDIO_KEY = "agentes.call.audio";

export const CALL_AUDIO_DEFAULT: CallAudio = {
  mic: true,
  deafened: false,
  input: null,
  output: null,
  noise: "standard",
};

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
      noise: NOISE_SUPPRESSIONS.includes(v.noise as NoiseSuppression) ? (v.noise as NoiseSuppression) : "standard",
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

/**
 * The microphone's processing asked of the browser: echo cancellation and gain always (a web view need not turn them
 * on by itself), noise suppression and voice isolation (filtering out other people in the room, where the system has
 * it) unless the person turned suppression off.
 */
export const micConstraints = (noise: NoiseSuppression) => ({
  echoCancellation: true,
  autoGainControl: true,
  noiseSuppression: noise !== "off",
  voiceIsolation: noise !== "off",
});

/** Sound that isn't a person at a microphone (a whole meeting's): sent as it is, or the browser would cut voices from it. */
export const RAW_SOUND = {
  echoCancellation: false,
  autoGainControl: false,
  noiseSuppression: false,
  voiceIsolation: false,
};

/** The quietest a voice's level (0..1) is taken as speech at, and the loudest it ever needs to be. */
const SPEAKING_MIN = 0.03;
const SPEAKING_MAX = 0.08;
/** Speech stands this many times over the microphone's own noise floor. */
const OVER_FLOOR = 4;
/** How fast the floor rises to a louder room (per second); it drops to a quieter one at once. */
const FLOOR_RISE_PER_S = 0.02;

/**
 * A voice's noise floor after one more level reading: it follows the quietest readings at once and creeps up slowly,
 * so speech never lifts it but a noisier room does.
 */
export const followFloor = (floor: number, level: number, dtMs: number) =>
  level < floor ? level : floor + (level - floor) * Math.min(1, (FLOOR_RISE_PER_S * dtMs) / 1000);

/**
 * The level a voice counts as speaking at, from its noise floor: a quiet headset's speech is heard as speech, a noisy
 * room's hum is not.
 */
export const speakingThreshold = (floor: number) => Math.min(SPEAKING_MAX, Math.max(SPEAKING_MIN, floor * OVER_FLOOR));

/**
 * Whether my muted microphone's level reads as someone talking into it: well over its own noise floor, with no cap, so
 * a loud room's steady noise never counts (the speaking ring caps its line at `SPEAKING_MAX`; this one doesn't).
 */
export const mutedSpeechLoud = (level: number, floor: number) => level > Math.max(SPEAKING_MIN, floor * OVER_FLOOR);

/** Muted speech: this long (ms) of readings, most of them loud, so a cough or a laugh never counts. */
export const MUTED_SPEECH_MS = 1_500;
const MUTED_SPEECH_SHARE = 0.6;
/** Talking pauses between words; a window with no quiet reading at all is a steady noise, not speech. */
const MUTED_SPEECH_MAX_SHARE = 0.95;

/** `said`: told once already while muted this time; only unmuting starts it over (`MUTED_SPEECH_START`). */
export type MutedSpeech = { since: number | null; loud: number; all: number; said: boolean };
export const MUTED_SPEECH_START: MutedSpeech = { since: null, loud: 0, all: 0, said: false };

/**
 * One reading of my microphone while I'm muted (`loud`: `mutedSpeechLoud`): `say` once I have talked for
 * `MUTED_SPEECH_MS`, most of it loud but with the pauses speech has. Said at most once until I unmute.
 */
export function mutedSpeechStep(s: MutedSpeech, loud: boolean, now: number): { next: MutedSpeech; say: boolean } {
  if (s.said) return { next: s, say: false };
  if (s.since === null) return { next: loud ? { ...s, since: now, loud: 1, all: 1 } : s, say: false };
  const next = { ...s, loud: s.loud + (loud ? 1 : 0), all: s.all + 1 };
  if (now - s.since < MUTED_SPEECH_MS) return { next, say: false };
  const share = next.loud / next.all;
  if (share >= MUTED_SPEECH_SHARE && share <= MUTED_SPEECH_MAX_SHARE)
    return { next: { ...MUTED_SPEECH_START, said: true }, say: true };
  return { next: loud ? { ...MUTED_SPEECH_START, since: now, loud: 1, all: 1 } : MUTED_SPEECH_START, say: false };
}

/** My microphone is on and nothing comes from it (`silent`), or my speech comes from it too faint to follow (`faint`). */
export type MicTrouble = "silent" | "faint";

/** Under this RMS (0..1) a reading holds no sound at all: even a quiet room's noise is well over it. */
const MIC_NOTHING = 1e-5;
/** No sound at all for this long (ms) is a microphone that doesn't work, not a person who doesn't talk. */
export const MIC_SILENT_MS = 10_000;
/** A microphone whose room is heard for this long (ms) between words doesn't cut its own silences out. */
const MIC_ROOM_MS = 3_000;
/** A level (0..1) under this is never faint speech. */
const FAINT_MIN = 0.006;
/** Stretches of faint speech (`MUTED_SPEECH_MS` each), with not one word at a speaking level, before it is said. */
const FAINT_TIMES = 6;

/** What my microphone has shown since it opened (`MIC_SENSE_START`), for `micSenseStep`. */
export type MicSense = {
  trouble: MicTrouble | null;
  /** Since when nothing at all comes from it. */
  nothingSince: number | null;
  /** Since when it gives sound with nobody speaking: the room's noise. */
  roomSince: number | null;
  /** It gave any sound. */
  heard: boolean;
  /** It gives the room's noise while nobody speaks (`MIC_ROOM_MS`), so silence from it means it stopped working. */
  room: boolean;
  /** Someone spoke into it at a speaking level: a low voice after that is a person being quiet. */
  spoke: boolean;
  faint: MutedSpeech;
  times: number;
};
export const MIC_SENSE_START: MicSense = {
  trouble: null,
  nothingSince: null,
  roomSince: null,
  heard: false,
  room: false,
  spoke: false,
  faint: MUTED_SPEECH_START,
  times: 0,
};

/**
 * One reading of my microphone while it is on: `rms` as it is, its smoothed `level` and its noise `floor` (both from
 * the raw samples: bytes are too coarse for a faint voice), and whether someone else is talking, whose voice may come
 * back from my speakers. A person who is only quiet never gets a trouble: a working microphone always brings some
 * noise, unless something cuts its silences out (a headset's gate, the system's voice isolation), and one that did that
 * once is never judged by them again.
 */
export function micSenseStep(
  s: MicSense,
  r: { rms: number; level: number; floor: number; othersTalk: boolean },
  now: number,
): MicSense {
  if (r.rms < MIC_NOTHING) {
    const since = s.nothingSince ?? now;
    const dead = (!s.heard || s.room) && now - since >= MIC_SILENT_MS;
    return { ...s, nothingSince: since, roomSince: null, trouble: dead ? "silent" : s.trouble };
  }
  const speaks = r.level > speakingThreshold(r.floor);
  const roomSince = speaks ? null : (s.roomSince ?? now);
  const next: MicSense = {
    ...s,
    nothingSince: null,
    roomSince,
    heard: true,
    room: s.room || (roomSince !== null && now - roomSince >= MIC_ROOM_MS),
    spoke: s.spoke || speaks,
    trouble: speaks || s.trouble === "silent" ? null : s.trouble,
  };
  if (next.spoke) return next;
  if (r.othersTalk) return { ...next, faint: MUTED_SPEECH_START };
  const step = mutedSpeechStep(s.faint, r.level > Math.max(FAINT_MIN, r.floor * OVER_FLOOR), now);
  if (!step.say) return { ...next, faint: step.next };
  const times = s.times + 1;
  return { ...next, faint: MUTED_SPEECH_START, times, trouble: times >= FAINT_TIMES ? "faint" : next.trouble };
}

/** The same microphone on again after I muted it: what it proved stays, its silence and its trouble start over. */
export const micSensePaused = (s: MicSense): MicSense => ({
  ...s,
  trouble: null,
  nothingSince: null,
  roomSince: null,
  faint: MUTED_SPEECH_START,
  times: 0,
});

/** Packets lost, or a round trip slower than this (ms), over a stretch: a connection the call suffers on. */
const POOR_LOSS = 0.05;
const POOR_RTT_MS = 500;
/** Readings in a row (one every `LINK_EVERY_MS`) before the warning shows, and before it goes. */
export const LINK_EVERY_MS = 2_000;
const LINK_STREAK = 3;

/** What one reading of a peer connection's stats says, kept for the next one's differences. */
export type LinkReading = {
  rtt: number | null;
  /** My voice going out: packets sent so far, and lost on the way as the media server reports them. */
  up: { sent: number; lost: number };
  /** Each voice coming in (by its stats id): packets received and lost so far, and its track's id. */
  down: Record<string, { received: number; lost: number; track?: string }>;
  /** Bytes sent so far per local track id, and frames decoded so far per remote video track id. */
  sent: Record<string, number>;
  decoded: Record<string, number>;
  /** Packets received so far per remote voice's track id. */
  heard: Record<string, number>;
  /** Everything that reached this device so far, connection checks included: it stands still only when my own link does. */
  arrived: number;
};

/** One reading of a peer connection's stats (`RTCStatsReport` values). */
export function linkReading(stats: Iterable<Record<string, unknown>>): LinkReading {
  const all = [...stats];
  const sources = new Map<string, string>();
  for (const s of all)
    if (s.type === "media-source" && typeof s.id === "string" && typeof s.trackIdentifier === "string")
      sources.set(s.id, s.trackIdentifier);
  const out: LinkReading = {
    rtt: rttOfStats(all),
    up: { sent: 0, lost: 0 },
    down: {},
    sent: {},
    decoded: {},
    heard: {},
    arrived: 0,
  };
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  for (const s of all) {
    if (s.type === "inbound-rtp" && s.kind === "audio") {
      const track = typeof s.trackIdentifier === "string" ? s.trackIdentifier : undefined;
      if (track) out.heard[track] = num(s.packetsReceived);
      const lost = Math.max(0, num(s.packetsLost));
      out.down[String(s.id ?? s.ssrc)] = { received: num(s.packetsReceived), lost, ...(track ? { track } : {}) };
    } else if (s.type === "remote-inbound-rtp" && s.kind === "audio") {
      // What the media server says of my own voice reaching it.
      out.up.lost += Math.max(0, num(s.packetsLost));
    } else if (s.type === "outbound-rtp" && s.kind === "audio") {
      out.up.sent += num(s.packetsSent);
    } else if (s.type === "candidate-pair") {
      out.arrived += num(s.bytesReceived) + num(s.responsesReceived);
    }
    if (s.type === "outbound-rtp" && typeof s.mediaSourceId === "string") {
      const track = sources.get(s.mediaSourceId);
      if (track) out.sent[track] = (out.sent[track] ?? 0) + num(s.bytesSent);
    }
    if (s.type === "inbound-rtp" && s.kind === "video" && typeof s.trackIdentifier === "string")
      out.decoded[s.trackIdentifier] = num(s.framesDecoded);
  }
  return out;
}

/** The share of a voice lost on its way here between two readings, null when nothing of it came. */
function voiceLoss(before: LinkReading["down"][string] | undefined, v: LinkReading["down"][string]): number | null {
  if (!before) return null;
  const got = v.received - before.received;
  const lost = Math.max(0, v.lost - before.lost);
  return got + lost > 0 ? lost / (got + lost) : null;
}

/**
 * How much of my own connection loses, between two readings: my voice on its way up, and what comes down. A voice
 * that comes in broken may be broken on its sender's side, so only loss every voice coming in shares (the least of
 * them, two or more) is mine.
 */
function myLoss(prev: LinkReading, now: LinkReading): { up: number; down: number } {
  const sent = now.up.sent - prev.up.sent;
  const lostUp = now.up.lost - prev.up.lost;
  const up = sent > 0 ? Math.min(1, Math.max(0, lostUp) / sent) : 0;
  const voices = Object.entries(now.down).flatMap(([id, v]) => voiceLoss(prev.down[id], v) ?? []);
  // ponytail: with one voice coming in, its loss can't be told from its sender's; it never warns of my own link.
  return { up, down: voices.length >= 2 ? Math.min(...voices) : 0 };
}

/** The link's warning between readings: `bad` readings or `good` ones in a row, and whether it shows. */
export type LinkWarning = { poor: boolean; streak: number };
export const LINK_WARNING_START: LinkWarning = { poor: false, streak: 0 };

/** My own connection over one stretch: losing over 5% up or down (`myLoss`), or a round trip over half a second. */
function linkBad(prev: LinkReading, now: LinkReading): boolean {
  const loss = myLoss(prev, now);
  return loss.up >= POOR_LOSS || loss.down >= POOR_LOSS || (now.rtt !== null && now.rtt >= POOR_RTT_MS);
}

/** The warning after one more reading, `bad` or not: it turns only after `LINK_STREAK` in a row. */
function streakStep(w: LinkWarning, bad: boolean): LinkWarning {
  if (bad === w.poor) return { poor: w.poor, streak: 0 };
  const streak = w.streak + 1;
  return streak >= LINK_STREAK ? { poor: bad, streak: 0 } : { poor: w.poor, streak };
}

/**
 * The warning after one more reading: shown after `LINK_STREAK` poor readings in a row (`linkBad`), gone after as many good
 * ones. A single bad moment never shows it, and someone else's bad connection never shows it on mine.
 */
export function linkWarningStep(w: LinkWarning, prev: LinkReading | null, now: LinkReading): LinkWarning {
  return prev ? streakStep(w, linkBad(prev, now)) : w;
}

/** A voice that loses this much of itself on the way here breaks audibly. */
const WEAK_VOICE_LOSS = 0.1;

/** Each voice coming in broken, by its track's id: `poor` once it lasted. */
export type WeakVoices = Record<string, LinkWarning>;

/**
 * Whose voices come in broken after one more reading: their connection, as far as this device can tell, shown and gone
 * after as many readings in a row as my own warning (`mine`). While mine shows nobody else is blamed, and a bad moment
 * of my own link counts for no one. A voice that brings nothing at all is no loss: silence never marks anyone.
 */
export function weakVoicesStep(
  s: WeakVoices,
  prev: LinkReading | null,
  now: LinkReading,
  mine: LinkWarning,
): WeakVoices {
  if (mine.poor) return {};
  if (!prev || linkBad(prev, now)) return s;
  const out: WeakVoices = {};
  for (const [id, v] of Object.entries(now.down)) {
    if (!v.track) continue;
    const was = s[v.track] ?? LINK_WARNING_START;
    const loss = voiceLoss(prev.down[id], v);
    out[v.track] = loss === null ? was : streakStep(was, loss >= WEAK_VOICE_LOSS);
  }
  return out;
}

/** Readings in a row with no bytes out of a track (or no frames into one) before it counts as stuck. */
export const STUCK_READINGS = 3;

/**
 * Tracks that moved nothing since the last reading: my own tracks that sent no bytes (`sent`), others' videos that
 * decoded no frames (`decoded`), others' voices that brought no packets (`heard`). Counted per track id; a track that moves again starts over.
 */
export function stuckStep(
  counts: Record<string, number>,
  prev: LinkReading | null,
  now: LinkReading,
  key: "sent" | "decoded" | "heard",
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!prev) return out;
  for (const [id, v] of Object.entries(now[key])) {
    const before = prev[key][id];
    out[id] = before !== undefined && v <= before ? (counts[id] ?? 0) + 1 : 0;
  }
  return out;
}

/**
 * People whose voice stopped coming though the room still lists it: their connection dropped, and is coming back or
 * leaving. A browser's microphone sends packets muted too and an Android phone's sends none, so one that never did in
 * the state it is in now isn't judged by it. `off`: each one's state at the last reading, as the packets of a reading in
 * which it changed may be from before.
 */
export type VoicesGone = {
  counts: Record<string, number>;
  flowed: Record<string, boolean>;
  off: Readonly<Record<string, boolean>>;
};
export const VOICES_GONE_START: VoicesGone = { counts: {}, flowed: {}, off: {} };
/** Readings in a row with nothing from someone before they show as reconnecting. */
const GONE_READINGS = 2;

/**
 * One more reading of the voices (`muted`: each one's track id and whether its microphone is off). A stretch in which
 * nothing at all reached this device is my own drop: it says nothing of anyone else.
 */
export function voicesGoneStep(
  s: VoicesGone,
  prev: LinkReading | null,
  now: LinkReading,
  muted: Readonly<Record<string, boolean>>,
): VoicesGone {
  if (!prev) return { ...s, off: muted };
  if (now.arrived <= prev.arrived) return s;
  const counts = stuckStep(s.counts, prev, now, "heard");
  const flowed: Record<string, boolean> = {};
  for (const [id, off] of Object.entries(muted)) {
    const came = s.off[id] === off && (now.heard[id] ?? 0) > (prev.heard[id] ?? Number.POSITIVE_INFINITY);
    if (came || s.flowed[id] === off) flowed[id] = off;
    else counts[id] = 0;
  }
  return { counts, flowed, off: muted };
}

/** Whether the voice of this track stopped coming (`voicesGoneStep`). */
export const voiceGone = (s: VoicesGone, trackId: string) =>
  trackId in s.flowed && (s.counts[trackId] ?? 0) >= GONE_READINGS;
