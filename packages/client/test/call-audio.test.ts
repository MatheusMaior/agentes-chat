import { expect, test } from "bun:test";
import {
  CALL_AUDIO_DEFAULT,
  callAudioOf,
  callQualityOf,
  followFloor,
  heardVolume,
  LINK_WARNING_START,
  type LinkReading,
  linkReading,
  linkWarningStep,
  MIC_SENSE_START,
  MIC_SILENT_MS,
  type MicSense,
  MUTED_SPEECH_START,
  micConstraints,
  micLive,
  micSensePaused,
  micSenseStep,
  mutedSpeechLoud,
  mutedSpeechStep,
  rttOfStats,
  speakingThreshold,
  stuckStep,
  VOICES_GONE_START,
  voiceGone,
  voicesGoneStep,
  type WeakVoices,
  weakVoicesStep,
  withDeafenPressed,
  withMicPressed,
} from "../src/lib/call-audio";

test("a kept choice reads back, anything unreadable is the defaults", () => {
  const kept = { mic: false, deafened: true, input: "mic-2", output: "spk-1", noise: "strong" as const };
  expect(callAudioOf(JSON.stringify({ ...kept, noise: "loud" })).noise).toBe("standard");
  expect(callAudioOf(JSON.stringify(kept))).toEqual(kept);
  expect(callAudioOf(null)).toEqual(CALL_AUDIO_DEFAULT);
  expect(callAudioOf("{not json")).toEqual(CALL_AUDIO_DEFAULT);
  expect(callAudioOf(JSON.stringify({ input: "", output: 3 }))).toEqual(CALL_AUDIO_DEFAULT);
});

test("deafening turns the microphone off and back as it was; the microphone pressed while deafened brings the sound back", () => {
  const on = CALL_AUDIO_DEFAULT;
  const deaf = withDeafenPressed(on);
  expect(micLive(deaf)).toBe(false);
  expect(micLive(withDeafenPressed(deaf))).toBe(true);
  const mutedThenDeaf = withDeafenPressed(withMicPressed(on));
  expect(micLive(withDeafenPressed(mutedThenDeaf))).toBe(false);
  const talking = withMicPressed(mutedThenDeaf);
  expect(talking.deafened).toBe(false);
  expect(micLive(talking)).toBe(true);
});

test("deafened, every voice is silent; otherwise only those turned down here", () => {
  expect(heardVolume("a:ada", { deafened: true, silenced: [] })).toBe(0);
  expect(heardVolume("a:ada", { deafened: false, silenced: ["a:ada"] })).toBe(0);
  expect(heardVolume("u:maya", { deafened: false, silenced: ["a:ada"] })).toBe(1);
});

test("the connection reads good, slow or poor from its round trip, nothing before one is measured", () => {
  expect(callQualityOf(null)).toBeNull();
  expect(callQualityOf(40)).toBe("good");
  expect(callQualityOf(200)).toBe("fair");
  expect(callQualityOf(450)).toBe("poor");
});

test("the round trip comes from the selected pair, else a working one", () => {
  const pair = (id: string, rtt: number, extra = {}) => ({
    type: "candidate-pair",
    id,
    currentRoundTripTime: rtt,
    ...extra,
  });
  expect(rttOfStats([{ type: "transport", selectedCandidatePairId: "b" }, pair("a", 0.5), pair("b", 0.042)])).toBe(42);
  expect(rttOfStats([pair("a", 0.08, { state: "succeeded", nominated: true })])).toBe(80);
  expect(rttOfStats([pair("a", 0.08, { state: "in-progress" })])).toBeNull();
});

test("the microphone always asks for echo cancellation and gain; suppression off drops only the noise filters", () => {
  expect(micConstraints("standard")).toEqual({
    echoCancellation: true,
    autoGainControl: true,
    noiseSuppression: true,
    voiceIsolation: true,
  });
  expect(micConstraints("off")).toMatchObject({
    echoCancellation: true,
    autoGainControl: true,
    noiseSuppression: false,
  });
});

test("a quiet headset's speech counts as speech over its own low floor; a noisy room's hum does not", () => {
  let floor = 1;
  // A quiet headset: the room at 0.004, the voice at 0.04 (under the fixed 0.08 it used to need).
  for (let i = 0; i < 100; i++) floor = followFloor(floor, i % 10 < 3 ? 0.04 : 0.004, 20);
  expect(0.04).toBeGreaterThan(speakingThreshold(floor));
  // A noisy room: its hum at 0.05 sits under the line it raises.
  let noisy = 0.05;
  for (let i = 0; i < 500; i++) noisy = followFloor(noisy, 0.05, 20);
  expect(0.05).toBeLessThan(speakingThreshold(noisy));
});

test("muted speech is said after a second and a half of talking, never for a cough, and once until I unmute", () => {
  const run = (pattern: (ms: number) => boolean, ms: number, start = MUTED_SPEECH_START, from = 0) => {
    let s = start;
    let said = -1;
    let times = 0;
    for (let t = from; t <= from + ms; t += 20) {
      const step = mutedSpeechStep(s, pattern(t - from), t);
      s = step.next;
      if (step.say && said < 0) said = t;
      if (step.say) times++;
    }
    return { s, said, times };
  };
  // A cough: 300 ms loud, then quiet.
  expect(run((t) => t < 300, 3000).said).toBe(-1);
  // Talking: loud with short gaps between words.
  const talk = run((t) => t % 500 < 400, 3000);
  expect(talk.said).toBeGreaterThanOrEqual(1500);
  expect(talk.said).toBeLessThan(2000);
  // Still muted, talking on for two minutes in a noisy room: never said again.
  expect(run((t) => t % 500 < 400, 120_000, talk.s, 13_000).times).toBe(0);
  // Unmuted and muted again: a new stretch, said once more.
  expect(run((t) => t % 500 < 400, 3000, MUTED_SPEECH_START, 200_000).times).toBe(1);
});

test("a steady loud room never reads as muted speech; talking over the room's own floor does", () => {
  // A fan or a vacuum over the old capped line, with no pause: never speech.
  expect(run((_t) => true)).toBe(0);
  // The room's hum at 0.1 sits under the line its floor sets (0.4); the speaking ring's capped line (0.08) is under it.
  let floor = 1;
  for (let i = 0; i < 500; i++) floor = followFloor(floor, 0.1, 20);
  expect(mutedSpeechLoud(0.1, floor)).toBe(false);
  expect(0.1).toBeGreaterThan(speakingThreshold(floor));
  expect(mutedSpeechLoud(0.5, floor)).toBe(true);
  function run(loud: (ms: number) => boolean) {
    let s = MUTED_SPEECH_START;
    let times = 0;
    for (let t = 0; t <= 10_000; t += 20) {
      const step = mutedSpeechStep(s, loud(t), t);
      s = step.next;
      if (step.say) times++;
    }
    return times;
  }
});

/** My microphone read every 50 ms for `ms`, its raw level at each moment given by `rms`; every trouble it showed. */
function micHeard(
  rms: (ms: number) => number,
  ms: number,
  from: MicSense = MIC_SENSE_START,
  start = 0,
  othersTalk = false,
) {
  let s = from;
  let level = 0;
  let floor = 1;
  const seen = new Set<string>();
  for (let t = 0; t <= ms; t += 50) {
    const next = Math.min(1, rms(t) * 3);
    level += (next - level) * (1 - Math.exp(-50 / (next > level ? 30 : 120)));
    floor = followFloor(floor, level, 50);
    s = micSenseStep(s, { rms: rms(t), level, floor, othersTalk }, start + t);
    if (s.trouble) seen.add(s.trouble);
  }
  return { s, seen: [...seen] };
}
/** After a second of the room's noise, words of 450 ms with short gaps over it. */
const words = (loud: number, noise: number) => (t: number) => (t > 1000 && t % 600 < 450 ? loud : noise);

test("a microphone that gives nothing at all says so after ten seconds, and stops saying it at the first sound", () => {
  expect(micHeard(() => 0, MIC_SILENT_MS - 100).seen).toEqual([]);
  const dead = micHeard(() => 0, MIC_SILENT_MS + 100);
  expect(dead.s.trouble).toBe("silent");
  expect(micHeard(() => 0.001, 100, dead.s, 20_000).s.trouble).toBeNull();
  // One that worked, its room heard between words, then unplugged or muted on the headset.
  const worked = micHeard((t) => (t < 4000 ? 0.001 : 0.05), 6000);
  expect(worked.seen).toEqual([]);
  expect(micHeard(() => 0, MIC_SILENT_MS + 100, worked.s, 10_000).s.trouble).toBe("silent");
});

test("a person who is muted, quiet, or whose headset cuts its silences out never gets a microphone warning", () => {
  // Minutes in a quiet room without a word.
  expect(micHeard(() => 0.0004, 180_000).seen).toEqual([]);
  // A headset that sends nothing between words, then a long listen.
  const gated = micHeard(words(0.05, 0), 5000);
  expect(micHeard(() => 0, 120_000, gated.s, 10_000).seen).toEqual([]);
  // Spoke at a normal level before: a low voice after is a low voice.
  const spoke = micHeard(words(0.05, 0.0003), 5000);
  expect(micHeard(words(0.003, 0.0003), 60_000, spoke.s, 10_000).seen).toEqual([]);
  // Muted: what it was saying goes, and its ten seconds start over.
  const dead = micHeard(() => 0, MIC_SILENT_MS + 100);
  expect(micHeard(() => 0, 5000, micSensePaused(dead.s), 60_000).seen).toEqual([]);
});

test("speech too faint to follow, never once at a speaking level, says the microphone is faint until it is heard well", () => {
  const faint = micHeard(words(0.003, 0.0002), 15_000);
  expect(faint.s.trouble).toBe("faint");
  // The same while others talk may be their voices back from my speakers: a person who only listens isn't told.
  expect(micHeard(words(0.003, 0.0002), 60_000, MIC_SENSE_START, 0, true).seen).toEqual([]);
  // Put away and muted for a moment, it isn't said again at the first word.
  expect(micHeard(words(0.003, 0.0002), 5000, micSensePaused(faint.s), 20_000).seen).toEqual([]);
  // A single faint remark isn't enough.
  expect(micHeard((t) => (t < 3500 ? words(0.003, 0.0002)(t) : 0.0002), 30_000).seen).toEqual([]);
  expect(micHeard(words(0.05, 0.0002), 3000, faint.s, 20_000).s.trouble).toBeNull();
});

const reading = (r: Partial<LinkReading>): LinkReading => ({
  rtt: 50,
  up: { sent: 0, lost: 0 },
  down: {},
  sent: {},
  decoded: {},
  heard: {},
  arrived: 0,
  ...r,
});

test("a link reading keeps my voice's packets out and each voice's packets in apart, and maps bytes and frames", () => {
  const r = linkReading([
    { type: "media-source", id: "ms1", trackIdentifier: "cam" },
    { type: "outbound-rtp", kind: "video", mediaSourceId: "ms1", bytesSent: 1000 },
    { type: "outbound-rtp", kind: "audio", packetsSent: 90 },
    { type: "remote-inbound-rtp", kind: "audio", packetsLost: 2 },
    { type: "candidate-pair", id: "cp", bytesReceived: 5000, responsesReceived: 12 },
    {
      type: "inbound-rtp",
      id: "in-bo",
      kind: "audio",
      trackIdentifier: "bo-mic",
      packetsReceived: 100,
      packetsLost: 3,
    },
    { type: "inbound-rtp", id: "in-ada", kind: "audio", packetsReceived: 50, packetsLost: 0 },
    { type: "inbound-rtp", kind: "video", trackIdentifier: "bo-cam", framesDecoded: 40 },
  ]);
  expect(r).toEqual({
    rtt: null,
    up: { sent: 90, lost: 2 },
    down: { "in-bo": { received: 100, lost: 3, track: "bo-mic" }, "in-ada": { received: 50, lost: 0 } },
    sent: { cam: 1000 },
    decoded: { "bo-cam": 40 },
    heard: { "bo-mic": 100 },
    arrived: 5012,
  });
});

/** Readings 2 s apart: my voice out, two voices in, each step adding packets and losses. */
function linkSteps() {
  let w = LINK_WARNING_START;
  let prev = reading({ down: { bo: { received: 0, lost: 0 }, ada: { received: 0, lost: 0 } } });
  return (r: { up?: number; bo?: number; ada?: number; rtt?: number } = {}) => {
    const add = (v: { received: number; lost: number } | undefined, lost = 0) => ({
      received: (v?.received ?? 0) + 100 - lost,
      lost: (v?.lost ?? 0) + lost,
    });
    const now = reading({
      rtt: r.rtt ?? 50,
      up: { sent: prev.up.sent + 100, lost: prev.up.lost + (r.up ?? 0) },
      down: { bo: add(prev.down.bo, r.bo), ada: add(prev.down.ada, r.ada) },
    });
    w = linkWarningStep(w, prev, now);
    prev = now;
    return w.poor;
  };
}

test("the bad-connection warning shows after three poor readings of my own link in a row and goes after three good ones", () => {
  const step = linkSteps();
  // One lossy moment says nothing.
  expect([step({ up: 20 }), step(), step({ up: 20 }), step()]).toEqual([false, false, false, false]);
  // My voice losing on its way up, a slow round trip, every voice coming in losing alike.
  expect([step({ up: 10 }), step({ rtt: 700 }), step({ bo: 10, ada: 8 })]).toEqual([false, false, true]);
  expect([step(), step(), step()]).toEqual([true, true, false]);
});

test("someone else's bad connection never shows the warning on mine", () => {
  const step = linkSteps();
  // Bo's voice arrives broken (his side), Ada's whole: my own link is fine.
  expect([step({ bo: 30 }), step({ bo: 30 }), step({ bo: 30 }), step({ bo: 30 })]).toEqual([
    false,
    false,
    false,
    false,
  ]);
  // With one voice coming in, its loss can't be told from its sender's: no warning either.
  let w = LINK_WARNING_START;
  let prev = reading({ down: { bo: { received: 0, lost: 0 } } });
  for (let i = 1; i <= 4; i++) {
    const now = reading({ up: { sent: i * 100, lost: 0 }, down: { bo: { received: i * 70, lost: i * 30 } } });
    w = linkWarningStep(w, prev, now);
    prev = now;
  }
  expect(w.poor).toBe(false);
});

test("a voice that loses a tenth of itself for three readings is its sender's weak connection, never while mine is bad", () => {
  let voices: WeakVoices = {};
  let prev = reading({
    down: { bo: { received: 0, lost: 0, track: "bo" }, ada: { received: 0, lost: 0, track: "ada" } },
  });
  const poor = { poor: true, streak: 0 };
  /** One reading more: what Bo's voice loses of 100 packets (null: nothing of it comes), and my own link. */
  const step = (bo: number | null, rtt = 50, mine = LINK_WARNING_START) => {
    const add = (id: string, lost: number | null) => {
      const was = prev.down[id] ?? { received: 0, lost: 0 };
      if (lost === null) return { ...was, track: id };
      return { received: was.received + 100 - lost, lost: was.lost + lost, track: id };
    };
    const now = reading({ rtt, down: { bo: add("bo", bo), ada: add("ada", 0) } });
    voices = weakVoicesStep(voices, prev, now, mine);
    prev = now;
    return [voices.bo?.poor ?? false, voices.ada?.poor ?? false];
  };
  const [no, yes] = [
    [false, false],
    [true, false],
  ];
  // Under a tenth, or not three in a row: nothing.
  expect([step(8), step(8), step(8), step(20), step(20), step(0)]).toEqual([no, no, no, no, no, no]);
  // A slow moment of my own counts for nobody, and three broken readings mark him alone.
  expect([step(20), step(20), step(20, 700), step(20)]).toEqual([no, no, no, yes]);
  // Silent now: that is no loss, and no good reading either. Three good ones take it back.
  expect([step(null), step(null), step(0), step(0), step(0)]).toEqual([yes, yes, yes, yes, no]);
  // My own warning up: nobody else is blamed.
  expect([step(20), step(20), step(20), step(20, 50, poor)]).toEqual([no, no, yes, no]);
});

test("a track that moved nothing for readings in a row counts up; one that moves starts over", () => {
  let counts: Record<string, number> = {};
  const a = reading({ sent: { cam: 100 } });
  const b = reading({ sent: { cam: 100 } });
  const c = reading({ sent: { cam: 100 } });
  const d = reading({ sent: { cam: 500 } });
  counts = stuckStep(counts, a, b, "sent");
  counts = stuckStep(counts, b, c, "sent");
  expect(counts).toEqual({ cam: 2 });
  expect(stuckStep(counts, c, d, "sent")).toEqual({ cam: 0 });
});

test("someone whose voice stops coming reads as dropped until it comes back; my own drop and a mute say nothing of them", () => {
  let s = VOICES_GONE_START;
  let prev: LinkReading | null = null;
  let arrived = 0;
  /** Each step: the packets of Bo's voice so far, whether anything reached me at all, and whether Bo is muted. */
  const step = (bo: number, link = true, muted = false) => {
    arrived += link ? 100 : 0;
    const now = reading({ heard: { bo }, arrived });
    s = voicesGoneStep(s, prev, now, { bo: muted });
    prev = now;
    return voiceGone(s, "bo");
  };
  expect([step(0), step(100), step(200)]).toEqual([false, false, false]);
  expect([step(200), step(200)]).toEqual([false, true]);
  expect(step(300)).toBe(false);
  // My own link down: nothing from anyone.
  expect([step(300, false), step(300, false), step(300, false)]).toEqual([false, false, false]);
  expect(step(400)).toBe(false);
  // A device that sends nothing while muted is muted, not gone; one that did send while muted, then stops, is.
  expect([step(400, true, true), step(400, true, true), step(400, true, true)]).toEqual([false, false, false]);
  expect([step(500, true, true), step(500, true, true), step(500, true, true)]).toEqual([false, false, true]);
});

test("a phone that sends nothing once muted isn't dropped, though its last packets came with the news of the mute", () => {
  let s = VOICES_GONE_START;
  let prev: LinkReading | null = null;
  let arrived = 0;
  const step = (bo: number, muted: boolean) => {
    arrived += 100;
    const now = reading({ heard: { bo }, arrived });
    s = voicesGoneStep(s, prev, now, { bo: muted });
    prev = now;
    return voiceGone(s, "bo");
  };
  expect([step(0, false), step(100, false), step(150, true)]).toEqual([false, false, false]);
  expect([step(150, true), step(150, true), step(150, true), step(150, true)]).toEqual([false, false, false, false]);
  // Speaking again, then really gone.
  expect([step(180, false), step(280, false), step(280, false), step(280, false)]).toEqual([false, false, false, true]);
});
