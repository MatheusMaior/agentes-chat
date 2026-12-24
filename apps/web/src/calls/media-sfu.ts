import {
  bestLayer,
  type CallJoinSfu,
  type CallMediaList,
  callMediaOf,
  callRoomOf,
  type LayerSpec,
  openSfu,
  type SfuPeer,
  type SfuSession,
  type SfuState,
  type TrackName,
} from "@agenteschat/client";
import { reconnectStep } from "@agenteschat/client/lib/backoff";
import {
  followFloor,
  LINK_EVERY_MS,
  LINK_WARNING_START,
  type LinkReading,
  linkReading,
  linkWarningStep,
  MIC_SENSE_START,
  type MicSense,
  MUTED_SPEECH_START,
  micSensePaused,
  micSenseStep,
  mutedSpeechLoud,
  mutedSpeechStep,
  rttOfStats,
  STUCK_READINGS,
  speakingThreshold,
  stuckStep,
  VOICES_GONE_START,
  voiceGone,
  voicesGoneStep,
  type WeakVoices,
  weakVoicesStep,
} from "@agenteschat/client/lib/call-audio";
import { parseCallIdentity } from "@agenteschat/client/lib/call-card";
import { levelOfRms, parseCaption, parseFaceEvent, rmsOf, rmsOfBytes } from "@agenteschat/client/lib/call-faces";
import { activityOf, type CallAgentActivity, marksOf } from "@agenteschat/client/lib/call-room";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { sameSet } from "@agenteschat/client/lib/sets";
import { followLevel } from "@agenteschat/ui/agent/engine";
import { onUnseen } from "../lib/unseen";
import type { Cutout } from "./backgrounds";
import type { CameraPreview } from "./camera-preview";
import {
  type CallMedia,
  CallMediaError,
  type CallMediaOptions,
  micListKey,
  openMicTrack,
  savedAudio,
  savedBackground,
  savedCamera,
  type VideoSource,
} from "./media";
import type { NoiseFilter } from "./noise";

/**
 * How often voices' levels are measured (ms). Faces draw at most 25 times a second and the speaking ring holds for
 * `SPEAKING_HOLD_MS`, so a faster reader only costs timer work on every voice. Each reading covers about this long
 * (`METER_FFT` samples at 48 kHz).
 */
const LEVEL_EVERY_MS = 50;
const METER_FFT = 2048;
/**
 * What a shared screen captures: a Retina screen at full size and the browser's 30 frames a second, encoded twice
 * (`SCREEN_LAYERS`), keeps the sharer's GPU and CPU busy for detail nobody on a call needs.
 */
export const SCREEN_CAPTURE: DisplayMediaStreamOptions = {
  video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { max: 15 } },
  audio: false,
};
/** Someone stays "speaking" this long after their level (0..1, see `rmsOfBytes`) was over their speaking line. */
const SPEAKING_HOLD_MS = 300;
/**
 * A microphone just plugged in or out can refuse to start for a moment while the system switches: moving to another
 * is tried this many times, waits doubling from `MIC_RETRY_MS`, before the call gives up on it.
 */
const MIC_TRIES = 3;
const MIC_RETRY_MS = 400;
/** Signaling writes have no deadline of their own: a join still unanswered after this failed, never a wait for good. */
export const OPEN_LIMIT_MS = 30_000;
/** Quarter, half and full size: each viewer gets the layer its tile needs. */
const CAMERA_LAYERS: LayerSpec[] = [
  { rid: "q", scaleResolutionDownBy: 4, maxBitrate: 150_000 },
  { rid: "h", scaleResolutionDownBy: 2, maxBitrate: 500_000 },
  { rid: "f", scaleResolutionDownBy: 1, maxBitrate: 1_500_000 },
];
const SCREEN_LAYERS: LayerSpec[] = [
  { rid: "h", scaleResolutionDownBy: 2, maxBitrate: 800_000 },
  { rid: "f", scaleResolutionDownBy: 1, maxBitrate: 2_500_000 },
];

/**
 * The layer a video element needs: full on the stage, half in the grid, quarter in small tiles. One zoomed in
 * (`data-zoomed`, `ZoomScreen`) needs the full one whatever its box: a transform doesn't change its size.
 */
const layerFor = (el: HTMLVideoElement) => {
  if (el.dataset.zoomed !== undefined) return "f";
  const width = el.clientWidth || el.getBoundingClientRect().width;
  return width >= 640 ? "f" : width >= 200 || width === 0 ? "h" : "q";
};

/** A voice's level reader: its noise floor sets the level it counts as speaking at (`speakingThreshold`). */
type Meter = { analyser: AnalyserNode; bytes: Uint8Array<ArrayBuffer>; loudAt: number; floor: number };
type View = { el: HTMLVideoElement; layer: "f" | "h" | "q"; unseen: boolean; show(): void };

/**
 * Joins the call's media through the forwarding unit (`packages/client/src/calls/sfu.ts`): my mic publishes, every
 * other mic plays, cameras and screens only while a tile shows them, faces and captions arrive over core's socket.
 */
export async function connectSfu(join: CallJoinSfu, options: CallMediaOptions): Promise<CallMedia> {
  const { on, identity, callId, refresh, signal } = options;
  let list: CallMediaList = { version: -1, members: [], tracks: [] };
  let session: SfuSession<MediaStreamTrack> | null = null;
  let leaving = false;
  let state: SfuState = { mic: false, camera: false, screen: false, hand: null, weak: false };
  const local: Partial<Record<TrackName, MediaStreamTrack>> = {};
  const remote = new Map<string, MediaStreamTrack>();
  const audio = new Map<string, HTMLAudioElement>();
  const meters = new Map<string, Meter>();
  const levels = new Map<string, { current: number }>();
  const speaking = new Set<string>();
  const activity = new Map<string, CallAgentActivity>();
  /** People whose voice stopped coming: their connection dropped (`voicesGoneStep`). */
  let away = new Set<string>();
  /** People whose voice comes in broken here though my own link is fine (`weakVoicesStep`). */
  let broken = new Set<string>();
  const views = new Map<string, Set<View>>();
  /** "Mute for me": how loud each one plays on this device, kept for a voice that comes back. */
  const volumes = new Map<string, number>();
  let { input, output, noise } = savedAudio();
  if (options.rawSound) noise = "off";
  /** The newest peer connection, for the round trip. */
  let pc: RTCPeerConnection | null = null;
  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioContext();
  } catch {
    // No level meters in this browser: faces still show Speaking from the agents' activity.
  }

  const keyOf = (who: string, name: VideoSource | TrackName) => `${who}\n${name}`;
  const levelRef = (who: string) => {
    let ref = levels.get(who);
    if (!ref) {
      ref = { current: 0 };
      levels.set(who, ref);
    }
    return ref;
  };

  const members = () => {
    const ids = new Set([identity, ...list.members, ...list.tracks.map((t) => t.identity)]);
    const live = (who: string, name: TrackName) =>
      list.tracks.some((t) => t.identity === who && t.name === name && !t.muted);
    const out: CallMember[] = [];
    for (const who of ids) {
      const parsed = parseCallIdentity(who);
      if (!parsed) continue;
      const mine = who === identity;
      const agent = parsed.kind === "agent";
      const marks = marksOf(list.marks?.[who]);
      out.push({
        identity: who,
        kind: parsed.kind,
        id: parsed.id,
        speaking: speaking.has(who),
        micOn: mine ? state.mic : live(who, "mic"),
        reconnecting: away.has(who),
        // My own tile has words of its own for it (`link`).
        weak: !mine && !agent && (marks.weak || broken.has(who)),
        // An agent's camera is drawn here, on unless turned off.
        cameraOn: mine ? state.camera : agent ? marks.camera : live(who, "camera"),
        // An agent shows its computer's live view instead of a track.
        screenOn: mine ? state.screen : agent ? marks.screen : live(who, "screen"),
        scene: agent ? marks.scene : null,
        activity: agent ? (activity.get(who) ?? "listening") : null,
        // The agents' voice time comes from the call itself (`useStageMembers`).
        voice: agent ? "on" : null,
        hand: mine ? (state.hand ?? null) : marks.hand,
        quiet: agent && marks.quiet,
      });
    }
    on.members(out);
  };

  const meter = (who: string, track: MediaStreamTrack) => {
    if (!ctx) return;
    try {
      const source = ctx.createMediaStreamSource(new MediaStream([track]));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = METER_FFT;
      source.connect(analyser);
      meters.set(who, { analyser, bytes: new Uint8Array(new ArrayBuffer(analyser.fftSize)), loudAt: 0, floor: 1 });
    } catch {
      // No level for this voice: its face still moves on the agent's activity.
    }
  };
  let muted = MUTED_SPEECH_START;
  /** Whether my microphone brings anything, with a level and a floor of its own: bytes read a faint voice as noise. */
  let sense = MIC_SENSE_START;
  let fine = { level: 0, floor: 1 };
  const micSamples = new Float32Array(METER_FFT);
  const senseMic = (next: MicSense) => {
    const was = sense.trouble;
    sense = next;
    if (next.trouble !== was) on.micTrouble(next.trouble);
  };
  const ticker = setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const [who, m] of meters) {
      m.analyser.getByteTimeDomainData(m.bytes);
      const ref = levelRef(who);
      ref.current = followLevel(ref.current, rmsOfBytes(m.bytes), LEVEL_EVERY_MS);
      m.floor = followFloor(m.floor, ref.current, LEVEL_EVERY_MS);
      if (who === identity && !state.mic) {
        senseMic(micSensePaused(sense));
        // My microphone's copy still hears me while I'm muted: talking for a while says so, once until I unmute.
        const step = mutedSpeechStep(muted, mutedSpeechLoud(ref.current, m.floor), now);
        muted = step.next;
        if (step.say) on.mutedSpeech();
      } else {
        if (who === identity) {
          muted = MUTED_SPEECH_START;
          // Suspended (the page not touched yet), the meter reads silence whatever the microphone says.
          if (ctx?.state !== "running") senseMic(micSensePaused(sense));
          else {
            m.analyser.getFloatTimeDomainData(micSamples);
            const rms = rmsOf(micSamples);
            const level = followLevel(fine.level, levelOfRms(rms), LEVEL_EVERY_MS);
            fine = { level, floor: followFloor(fine.floor, level, LEVEL_EVERY_MS) };
            const othersTalk = speaking.size > (speaking.has(identity) ? 1 : 0);
            senseMic(micSenseStep(sense, { rms, ...fine, othersTalk }, now));
          }
        }
        if (ref.current > speakingThreshold(m.floor)) m.loudAt = now;
      }
      const talking = now - m.loudAt < SPEAKING_HOLD_MS;
      if (talking === speaking.has(who)) continue;
      changed = true;
      if (!talking) speaking.delete(who);
      else {
        speaking.add(who);
        if (who === identity) on.speaking();
      }
    }
    if (changed) members();
  }, LEVEL_EVERY_MS);

  // Browsers that refuse to play until the person touches the page: play everything on the next touch or key.
  const unlock = () => {
    for (const el of audio.values()) void el.play().catch(() => {});
    void ctx?.resume().catch(() => {});
  };
  const unlockSoon = () => {
    document.addEventListener("pointerdown", unlock, { once: true });
    document.addEventListener("keydown", unlock, { once: true });
  };
  if (ctx?.state === "suspended") void ctx.resume().catch(unlockSoon);

  const play = (who: string, track: MediaStreamTrack | null) => {
    audio.get(who)?.remove();
    audio.delete(who);
    meters.delete(who);
    if (speaking.delete(who)) members();
    if (!track) return;
    const el = document.createElement("audio");
    el.autoplay = true;
    el.setAttribute("playsinline", "");
    el.hidden = true;
    el.srcObject = new MediaStream([track]);
    el.volume = volumes.get(who) ?? 1;
    if (output) void el.setSinkId?.(output).catch(() => {});
    document.body.append(el);
    audio.set(who, el);
    void el.play().catch(unlockSoon);
    meter(who, track);
  };

  const showAll = () => {
    for (const set of views.values()) for (const v of set) v.show();
  };

  const room = (event: { type: string }) => {
    const next = callMediaOf(event, callId);
    if (next) {
      if (session) session.apply(next);
      else if (next.version > list.version) list = next;
      return;
    }
    for (const e of callRoomOf(event, callId) ?? []) {
      // Faces, captions and activity come from the agents' side only: no one can put words in anyone's mouth.
      if (typeof e?.from !== "string" || parseCallIdentity(e.from)?.kind !== "agent") continue;
      if (e.kind === "face") {
        const face = parseFaceEvent(e.face);
        if (face) on.face(e.from, face);
      } else if (e.kind === "caption") {
        const caption = parseCaption(e.caption);
        if (caption) on.caption(caption);
      } else if (e.kind === "activity" && activity.get(e.from) !== activityOf(e.activity)) {
        activity.set(e.from, activityOf(e.activity));
        members();
      }
    }
  };
  const offEvents = options.events(room);

  /** Strong suppression's filter on my microphone: what goes out instead of it. */
  let filter: NoiseFilter | null = null;
  /** A copy of my microphone that stays on while I'm muted: my own level, and speech while muted, read from it. */
  let micCopy: MediaStreamTrack | null = null;
  type OpenedMic = { raw: MediaStreamTrack; filter: NoiseFilter | null; fellBack: boolean };
  /**
   * My microphone, ready to go out. A kept one that is gone or won't start gives the system's (`fellBack`), never
   * none; strong suppression that can't start here drops to standard for good and says so (`noiseFellBack`). `early`:
   * one already opening with these settings.
   */
  const openMic = async (early?: Promise<MediaStreamTrack>): Promise<OpenedMic> => {
    let raw: MediaStreamTrack;
    let fellBack = false;
    try {
      raw = await (early ?? openMicTrack(input, noise, signal, options.rawSound));
    } catch (error) {
      if (!input || error instanceof CallMediaError) throw error;
      raw = await openMicTrack(null, noise, signal, options.rawSound);
      fellBack = true;
    }
    let f: NoiseFilter | null = null;
    if (noise === "strong") {
      f = await import("./noise").then((n) => n.startNoiseFilter(raw)).catch(() => null);
      if (!f) {
        noise = "standard";
        on.noiseFellBack();
      }
    }
    return { raw, filter: f, fellBack };
  };
  const takeMic = (m: OpenedMic) => {
    local.mic = m.raw;
    filter = m.filter;
    micCopy = m.raw.clone();
    micCopy.enabled = true;
    meter(identity, micCopy);
    fine = { level: 0, floor: 1 };
    senseMic(MIC_SENSE_START);
    // Unplugged (or taken by the system): the call moves to another microphone by itself.
    m.raw.addEventListener("ended", () => {
      if (local.mic === m.raw) recoverMic(m.raw, micLost);
    });
  };
  const dropMic = (raw: MediaStreamTrack | undefined, f: NoiseFilter | null, copy: MediaStreamTrack | null) => {
    raw?.stop();
    f?.stop();
    copy?.stop();
  };
  // Asked from the Join click, so the browser's prompt and its "may play sound" both come with it.
  const early = options.mic;
  const asChosen = early?.input === input && early.noise === noise;
  // Another microphone picked while the call was starting: the first one closes.
  if (!asChosen) void early?.track.then((t) => t.stop()).catch(() => {});
  const firstMic = await openMic(asChosen ? early.track : undefined).catch(() => undefined);

  let background = savedBackground();
  /** My last camera choice: a camera still starting (its cut-out loading) that I turned off meanwhile never goes out. */
  let cameraWanted = false;
  /** The background's cut-out on my live camera; it goes with the camera's track and comes back with the next one. */
  let cutout: Cutout | null = null;
  /** What my camera sends and my own tile shows. */
  const camera = () => cutout?.track ?? local.camera;
  const dropCutout = () => {
    const c = cutout;
    cutout = null;
    void c?.stop().catch(() => {});
  };
  const cutoutFor = async (raw: MediaStreamTrack) => {
    if (background.kind === "off") return null;
    const { startCutout } = await import("./backgrounds");
    return startCutout(raw, background);
  };

  /** What stops with the call besides the above (the link's sampler, the device watch). */
  const stops: (() => void)[] = [];
  const cleanup = () => {
    clearInterval(ticker);
    for (const stop of stops) stop();
    filter?.stop();
    micCopy?.stop();
    dropCutout();
    offEvents();
    document.removeEventListener("pointerdown", unlock);
    document.removeEventListener("keydown", unlock);
    for (const t of Object.values(local)) t?.stop();
    for (const el of audio.values()) el.remove();
    audio.clear();
    meters.clear();
    void ctx?.close().catch(() => {});
  };

  let openTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    if (signal?.aborted) throw new CallMediaError("connect");
    const pending = list;
    const opening = openSfu<MediaStreamTrack>(
      {
        media: options.media,
        createPeer: (iceServers) => {
          pc = new RTCPeerConnection({ iceServers });
          return pc as unknown as SfuPeer<MediaStreamTrack>;
        },
        iceServers: join.iceServers,
        expiresAt: join.expiresAt,
        ...(refresh ? { refresh: () => freshIce(refresh) } : {}),
        identity,
      },
      { mic: firstMic ? (firstMic.filter?.track ?? firstMic.raw) : null },
    );
    session = await Promise.race([
      opening,
      new Promise<never>((_, reject) => {
        const giveUp = () => {
          // Answered after all, it holds a seat nobody is in.
          void opening.then((late) => late.close()).catch(() => {});
          reject(new CallMediaError("connect"));
        };
        openTimer = setTimeout(giveUp, OPEN_LIMIT_MS);
        signal?.addEventListener("abort", giveUp, { once: true });
      }),
    ]);
    if (pending.version >= 0) session.apply(pending);
  } catch {
    if (firstMic) dropMic(firstMic.raw, firstMic.filter, null);
    cleanup();
    throw new CallMediaError("connect");
  } finally {
    clearTimeout(openTimer);
  }
  const s = session;
  list = s.list;
  if (firstMic) {
    state.mic = true;
    takeMic(firstMic);
  }

  /**
   * My microphone opened again (another device picked, one unplugged, the suppression changed) and swapped into the
   * call in place, with no new offer: the old one stops only once the new one goes out.
   */
  const reopenMic = async (): Promise<OpenedMic | null> => {
    const old = local.mic;
    if (!old || leaving) return null;
    const oldFilter = filter;
    const oldCopy = micCopy;
    const next = await openMic();
    if (leaving) {
      dropMic(next.raw, next.filter, null);
      return null;
    }
    next.raw.enabled = old.enabled;
    try {
      await s.replace("mic", next.filter?.track ?? next.raw);
    } catch (error) {
      dropMic(next.raw, next.filter, null);
      throw error;
    }
    takeMic(next);
    dropMic(old, oldFilter, oldCopy);
    return next;
  };
  let moving: Promise<OpenedMic | null> | null = null;
  let movingNext: Promise<OpenedMic | null> | null = null;
  /**
   * Asked while one is opening, it opens again after it: the one on its way may be the very device just unplugged, or
   * the one picked before.
   */
  const moveMic = (): Promise<OpenedMic | null> => {
    if (moving) {
      movingNext ??= moving
        .catch(() => {})
        .then(() => {
          movingNext = null;
          return moveMic();
        });
      return movingNext;
    }
    moving = reopenMic().finally(() => {
      moving = null;
    });
    return moving;
  };
  /** No microphone at all any more: off, as if muted, until the person turns it on again. */
  const micLost = () => {
    // The dead track stays sent, silent, until a microphone opens again: whatever reopens it starts muted.
    if (local.mic) local.mic.enabled = false;
    sendState({ mic: false });
    on.micOff();
  };
  /** Moves the microphone, tried again shortly while the system is still switching; `lost` once every try failed. */
  let micRetry: ReturnType<typeof setTimeout> | undefined;
  const recoverMic = (mic: MediaStreamTrack, lost: () => void, attempt = 0) => {
    clearTimeout(micRetry);
    void moveMic().catch(() => {
      if (leaving || local.mic !== mic) return;
      if (attempt + 1 >= MIC_TRIES) return lost();
      micRetry = setTimeout(() => recoverMic(mic, lost, attempt + 1), reconnectStep(attempt, MIC_RETRY_MS));
    });
  };
  stops.push(() => clearTimeout(micRetry));
  /**
   * A device plugged in or out: a microphone that is gone moves to the system's, and on the system's default the call
   * opens it again, as call apps do. The browser's word on which device the default is can't be trusted (it may name
   * the new one while the call still records the unplugged one, in silence), so it isn't asked. A change that leaves
   * the microphones as they were (a camera, speakers, a monitor) doesn't touch it.
   */
  let micList = "";
  void navigator.mediaDevices
    ?.enumerateDevices?.()
    .then((all) => {
      micList = micListKey(all);
    })
    .catch(() => {});
  const onDevices = () => {
    void navigator.mediaDevices
      ?.enumerateDevices?.()
      .then((all) => {
        // Read now, not when the devices changed: a move that ended meanwhile may have opened the old one.
        const mic = local.mic;
        if (!mic) return;
        const mine = mic.getSettings?.() ?? {};
        const inputs = all.filter((d) => d.kind === "audioinput");
        const list = micListKey(all);
        const changed = list !== micList;
        micList = list;
        const gone = !!mine.deviceId && !inputs.some((d) => d.deviceId === mine.deviceId);
        // Lost before (unplugged, nothing to move to): the same device plugged back keeps its id, so only this tells.
        if (mic.readyState === "ended") return recoverMic(mic, () => {});
        if (gone) return recoverMic(mic, micLost);
        // Still working where it is: a move that fails keeps it.
        if (!input && changed) return recoverMic(mic, () => {});
      })
      .catch(() => {});
  };
  navigator.mediaDevices?.addEventListener?.("devicechange", onDevices);
  stops.push(() => navigator.mediaDevices?.removeEventListener?.("devicechange", onDevices));

  /**
   * The connection read every couple of seconds: a lasting bad link warns (`link`), my camera that sends nothing says
   * so to me, and someone's camera that stopped bringing frames is asked for again once.
   */
  let reading: LinkReading | null = null;
  let readFrom: RTCPeerConnection | null = null;
  let warning = LINK_WARNING_START;
  let sentStuck: Record<string, number> = {};
  let seenStuck: Record<string, number> = {};
  const askedAgain = new Set<string>();
  let voices = VOICES_GONE_START;
  let weakVoices: WeakVoices = {};
  let told = { poor: false, cameraStuck: false };
  const sample = async () => {
    const peer = pc;
    const report = await peer?.getStats().catch(() => null);
    if (!peer || !report || leaving) return;
    if (peer !== readFrom) {
      // A rebuilt connection counts from zero.
      readFrom = peer;
      reading = null;
      sentStuck = {};
      seenStuck = {};
      voices = VOICES_GONE_START;
      weakVoices = {};
    }
    const next = linkReading(report.values() as Iterable<Record<string, unknown>>);
    warning = linkWarningStep(warning, reading, next);
    sentStuck = stuckStep(sentStuck, reading, next, "sent");
    seenStuck = stuckStep(seenStuck, reading, next, "decoded");
    const people = [...remote].flatMap(([key, track]) => {
      const [who, name] = key.split("\n") as [string, TrackName];
      return name === "mic" && parseCallIdentity(who)?.kind === "person" ? [{ who, id: track.id }] : [];
    });
    const micOff = (who: string) => list.tracks.some((t) => t.identity === who && t.name === "mic" && t.muted);
    voices = voicesGoneStep(voices, reading, next, Object.fromEntries(people.map((p) => [p.id, micOff(p.who)])));
    const gone = new Set(people.filter((p) => voiceGone(voices, p.id)).map((p) => p.who));
    weakVoices = weakVoicesStep(weakVoices, reading, next, warning);
    const weak = new Set(people.filter((p) => weakVoices[p.id]?.poor).map((p) => p.who));
    if (!sameSet(gone, away) || !sameSet(weak, broken)) {
      away = gone;
      broken = weak;
      members();
    }
    if (warning.poor !== state.weak) sendState({ weak: warning.poor });
    reading = next;
    const cam = state.camera ? camera() : undefined;
    const cameraStuck = !!cam && (sentStuck[cam.id] ?? 0) >= STUCK_READINGS;
    if (warning.poor !== told.poor || cameraStuck !== told.cameraStuck) {
      told = { poor: warning.poor, cameraStuck };
      on.link(told);
    }
    for (const [key, track] of remote) {
      const [who, name] = key.split("\n") as [string, TrackName];
      const live = list.tracks.some((t) => t.identity === who && t.name === name && !t.muted);
      if (name !== "camera" || !live || askedAgain.has(track.id) || (seenStuck[track.id] ?? 0) < STUCK_READINGS)
        continue;
      askedAgain.add(track.id);
      s.resubscribe(who, name);
    }
  };
  const sampler = setInterval(() => void sample(), LINK_EVERY_MS);
  stops.push(() => clearInterval(sampler));
  s.onList((next) => {
    const myMic = (l: CallMediaList) => l.tracks.find((t) => t.identity === identity && t.name === "mic");
    // My microphone went from on to muted in the room though I didn't turn it: an owner or admin did, for everyone. It
    // stops sending here too, or the people's devices would still play it and my next state would turn it back on.
    // Not while a state turning my microphone is on its way: the list may answer my own mute, a click before my unmute.
    const hostMuted = !s.micPending && state.mic && myMic(list)?.muted === false && myMic(next)?.muted === true;
    list = next;
    if (hostMuted) {
      if (local.mic) local.mic.enabled = false;
      sendState({ mic: false });
      on.micOff();
      return;
    }
    members();
  });
  s.onTrack((who, name, track) => {
    const key = keyOf(who, name);
    if (track) remote.set(key, track);
    else remote.delete(key);
    if (name === "mic") play(who, track);
    else for (const v of views.get(key) ?? []) v.show();
  });
  s.onStatus((status) => {
    if (status === "ended" || status === "moved" || status === "removed") {
      if (leaving) return;
      cleanup();
    }
    // Moved (my newer device has the call) ends it here without a leave, which would take it from that device.
    on.status(status);
    if (status === "connected") members();
  });
  members();

  const sendState = (patch: Partial<typeof state>) => {
    state = { ...state, ...patch };
    s.setState(state);
    members();
  };

  let preview: CameraPreview | null = null;
  const startVideo = async (name: "camera" | "screen", get: () => Promise<MediaStream>, layers: LayerSpec[]) => {
    const track = (await get()).getVideoTracks()[0];
    if (!track) throw new CallMediaError("connect");
    if (name === "screen") track.contentHint = "detail";
    // A camera with a background picked goes out with it already on, so nobody ever sees the room it hides.
    const cut =
      name === "camera"
        ? await cutoutFor(track).catch(() => {
            on.backgroundFailed();
            return null;
          })
        : null;
    if (name === "camera" && (!cameraWanted || local.camera)) {
      track.stop();
      void cut?.stop().catch(() => {});
      return;
    }
    try {
      await s.publish(name, cut?.track ?? track, layers);
    } catch (error) {
      track.stop();
      void cut?.stop().catch(() => {});
      throw error;
    }
    local[name] = track;
    if (name === "camera") cutout = cut;
    sendState({ [name]: true });
    showAll();
    // The browser's own Stop sharing (or a camera unplugged) ends the track: unpublish it the same way.
    track.addEventListener("ended", () => {
      if (local[name] !== track) return;
      void stopVideo(name);
      on.videoEnded(name);
    });
  };
  const startCamera = () => {
    const deviceId = savedCamera();
    return startVideo(
      "camera",
      () =>
        navigator.mediaDevices.getUserMedia({ video: { width: 1280, height: 720, ...(deviceId ? { deviceId } : {}) } }),
      CAMERA_LAYERS,
    );
  };
  const stopVideo = async (name: "camera" | "screen") => {
    const track = local[name];
    delete local[name];
    if (name === "camera") dropCutout();
    track?.stop();
    sendState({ [name]: false });
    showAll();
    if (track) await s.unpublish(name);
  };

  return {
    async setMic(next) {
      if (next && !local.mic) {
        const opened = await openMic();
        await s.publish("mic", opened.filter?.track ?? opened.raw).catch((error) => {
          dropMic(opened.raw, opened.filter, null);
          throw error;
        });
        takeMic(opened);
      } else if (next && local.mic?.readyState === "ended") await moveMic();
      // Muted keeps the track and its packets: the forwarding unit drops a track that goes quiet for long.
      if (local.mic) local.mic.enabled = next;
      sendState({ mic: next });
    },
    async setCamera(next) {
      cameraWanted = next;
      if (next === Boolean(local.camera)) return;
      // Off unpublishes, so the camera's light goes off too.
      if (next) await startCamera();
      else await stopVideo("camera");
    },
    async setScreen(next) {
      if (next === Boolean(local.screen)) return;
      if (next) await startVideo("screen", () => navigator.mediaDevices.getDisplayMedia(SCREEN_CAPTURE), SCREEN_LAYERS);
      else await stopVideo("screen");
    },
    attachVideo(who, source, el) {
      const key = keyOf(who, source);
      const mine = who === identity;
      const want = () => {
        if (mine || source === "plain") return;
        const seen = [...(views.get(key) ?? [])].filter((v) => !v.unseen);
        s.want(who, source, bestLayer(seen.map((v) => v.layer)));
      };
      /** Not streamed while nobody saw it: its last picture stays until the video is back. */
      let still = false;
      // The tile shows as soon as the camera is on, often before its track arrives here: show it when it does.
      const view: View = {
        el,
        layer: layerFor(el),
        unseen: false,
        show() {
          const own = { camera: camera(), screen: local.screen, plain: local.camera ?? preview?.plain() };
          const track = mine ? own[source] : remote.get(key);
          const current = el.srcObject instanceof MediaStream ? el.srcObject.getVideoTracks()[0] : undefined;
          if (track === current || (!track && still)) return;
          still = false;
          el.srcObject = track ? new MediaStream([track]) : null;
          if (track) void el.play().catch(() => {});
        },
      };
      const set = views.get(key) ?? new Set();
      set.add(view);
      views.set(key, set);
      view.show();
      want();
      const relayer = () => {
        const layer = layerFor(el);
        if (layer === view.layer) return;
        view.layer = layer;
        want();
      };
      const resize = typeof ResizeObserver === "function" ? new ResizeObserver(relayer) : null;
      resize?.observe(el);
      const zoom = new MutationObserver(relayer);
      zoom.observe(el, { attributeFilter: ["data-zoomed"] });
      const offUnseen =
        mine || source === "plain"
          ? null
          : onUnseen(el, (unseen) => {
              view.unseen = unseen;
              still ||= unseen;
              want();
            });
      return () => {
        resize?.disconnect();
        zoom.disconnect();
        offUnseen?.();
        set.delete(view);
        if (!set.size) views.delete(key);
        el.srcObject = null;
        want();
      };
    },
    level: levelRef,
    async setBackground(next) {
      background = next;
      await preview?.setBackground(next);
      // A camera that is off takes the pick when it turns on.
      const raw = local.camera;
      if (!raw) return;
      if (next.kind === "off") {
        if (!cutout) return;
        await s.replace("camera", raw);
        dropCutout();
      } else if (next.kind === "blur" && cutout?.kind === "blur") {
        // Another strength is one number for the running cut-out. A new one loads its model again.
        await cutout.switchTo(next);
        return;
      } else {
        // What goes out now (the plain camera, or the last background) keeps going until the new cut-out has its
        // first picture, then the sent track is swapped: switching a running one to a picture froze the camera.
        const old = cutout;
        const cut = await cutoutFor(raw);
        if (!cut) return;
        if (local.camera !== raw || cutout !== old || background !== next) {
          void cut.stop().catch(() => {});
          return;
        }
        cutout = cut;
        try {
          await s.replace("camera", cut.track);
        } catch (error) {
          if (cutout === cut) {
            cutout = old;
            void cut.stop().catch(() => {});
          }
          throw error;
        }
        void old?.stop().catch(() => {});
      }
      showAll();
    },
    async previewCamera(el) {
      const { openCameraPreview } = await import("./camera-preview");
      const mine = await openCameraPreview(el, savedCamera(), savedBackground());
      preview = mine;
      showAll();
      return () => {
        if (preview === mine) preview = null;
        mine.stop();
        showAll();
      };
    },
    async setCameraDevice(deviceId) {
      await preview?.setDevice(deviceId);
      showAll();
      // ponytail: a live camera goes off and back on with the new device; swapping it in place (`s.replace`, with a
      // fresh cut-out) would skip the gap.
      if (local.camera) {
        await stopVideo("camera");
        await startCamera();
      }
    },
    setVolume(who, volume) {
      volumes.set(who, volume);
      const el = audio.get(who);
      if (el) el.volume = volume;
    },
    async setHand(up) {
      sendState({ hand: up ? Math.round(Date.now()) : null });
    },
    async setDevice(kind, deviceId) {
      if (kind === "audiooutput") {
        output = deviceId;
        await Promise.all([...audio.values()].map((el) => el.setSinkId?.(deviceId ?? "").catch(() => {})));
        return;
      }
      input = deviceId;
      // A failed switch keeps the microphone the call has; one that couldn't start gives the system's and says so.
      const moved = await moveMic();
      if (moved?.fellBack) throw new CallMediaError("device");
    },
    async setNoise(next) {
      noise = next;
      await moveMic();
    },
    async rtt() {
      const report = await pc?.getStats().catch(() => null);
      return report ? rttOfStats(report.values() as Iterable<Record<string, unknown>>) : null;
    },
    async setAgentCamera(agentId, on) {
      await options.media({ op: "agent_camera", sessionId: s.sessionId, agentId, on });
    },
    disconnect() {
      if (leaving) return;
      leaving = true;
      preview?.stop();
      cleanup();
      void s.close();
    },
  };
}

/** A new join's ICE servers. */
async function freshIce(refresh: NonNullable<CallMediaOptions["refresh"]>) {
  const join = await refresh();
  return { iceServers: join.iceServers, expiresAt: join.expiresAt };
}
