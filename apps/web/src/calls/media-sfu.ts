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
import { rttOfStats } from "@agenteschat/client/lib/call-audio";
import { parseCallIdentity } from "@agenteschat/client/lib/call-card";
import { parseCaption, parseFaceEvent, rmsOfBytes } from "@agenteschat/client/lib/call-faces";
import { activityOf, type CallAgentActivity, marksOf } from "@agenteschat/client/lib/call-room";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { followLevel } from "@agenteschat/ui/agent/engine";
import type { Cutout } from "./backgrounds";
import type { CameraPreview } from "./camera-preview";
import {
  type CallMedia,
  CallMediaError,
  type CallMediaOptions,
  isMicBlocked,
  savedAudio,
  savedBackground,
  savedCamera,
} from "./media";

/** How often voices' levels are measured (ms). */
const LEVEL_EVERY_MS = 20;
/** A level (0..1, see `rmsOfBytes`) above this is someone talking; they stay "speaking" this long after. */
const SPEAKING_LEVEL = 0.08;
const SPEAKING_HOLD_MS = 300;
/**
 * The microphone keeps the browser's defaults (echo cancellation, noise suppression, gain) and asks for voice
 * isolation: where the browser has it, other people talking in the room are filtered out before an agent hears them.
 * Browsers without it ignore the constraint.
 */
const MIC: MediaTrackConstraints & { voiceIsolation?: boolean } = { voiceIsolation: true };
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

/** The layer a video element needs: full on the stage, half in the grid, quarter in small tiles. */
const layerFor = (el: HTMLVideoElement) => {
  const width = el.clientWidth || el.getBoundingClientRect().width;
  return width >= 640 ? "f" : width >= 200 || width === 0 ? "h" : "q";
};

type Meter = { analyser: AnalyserNode; bytes: Uint8Array<ArrayBuffer>; loudAt: number };
type View = { el: HTMLVideoElement; layer: "f" | "h" | "q"; show(): void };

/**
 * Joins the call's media through the forwarding unit (`packages/client/src/calls/sfu.ts`): my mic publishes, every
 * other mic plays, cameras and screens only while a tile shows them, faces and captions arrive over core's socket.
 */
export async function connectSfu(join: CallJoinSfu, options: CallMediaOptions): Promise<CallMedia> {
  const { on, identity, callId, refresh } = options;
  let list: CallMediaList = { version: -1, members: [], tracks: [] };
  let session: SfuSession<MediaStreamTrack> | null = null;
  let leaving = false;
  let state: SfuState = { mic: false, camera: false, screen: false, hand: null };
  const local: Partial<Record<TrackName, MediaStreamTrack>> = {};
  const remote = new Map<string, MediaStreamTrack>();
  const audio = new Map<string, HTMLAudioElement>();
  const meters = new Map<string, Meter>();
  const levels = new Map<string, { current: number }>();
  const speaking = new Set<string>();
  const activity = new Map<string, CallAgentActivity>();
  const views = new Map<string, Set<View>>();
  /** "Mute for me": how loud each one plays on this device, kept for a voice that comes back. */
  const volumes = new Map<string, number>();
  let { input, output } = savedAudio();
  /** The newest peer connection, for the round trip. */
  let pc: RTCPeerConnection | null = null;
  let ctx: AudioContext | null = null;
  try {
    ctx = new AudioContext();
  } catch {
    // No level meters in this browser: faces still show Speaking from the agents' activity.
  }

  const keyOf = (who: string, name: TrackName) => `${who}\n${name}`;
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
      analyser.fftSize = 512;
      source.connect(analyser);
      meters.set(who, { analyser, bytes: new Uint8Array(new ArrayBuffer(analyser.fftSize)), loudAt: 0 });
    } catch {
      // No level for this voice: its face still moves on the agent's activity.
    }
  };
  const ticker = setInterval(() => {
    const now = Date.now();
    let changed = false;
    for (const [who, m] of meters) {
      m.analyser.getByteTimeDomainData(m.bytes);
      const ref = levelRef(who);
      ref.current = followLevel(ref.current, rmsOfBytes(m.bytes), LEVEL_EVERY_MS);
      if (ref.current > SPEAKING_LEVEL && (who !== identity || state.mic)) m.loudAt = now;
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

  const getMic = async () => {
    try {
      // The kept microphone if it is still there, else the system's.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { ...MIC, ...(input ? { deviceId: input } : {}) },
      });
      const track = stream.getAudioTracks()[0];
      if (!track) throw new CallMediaError("mic_blocked");
      return track;
    } catch (error) {
      throw isMicBlocked(error) ? new CallMediaError("mic_blocked") : error;
    }
  };
  // Asked from the Join click, so the browser's prompt and its "may play sound" both come with it.
  local.mic = await getMic().catch(() => undefined);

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

  const cleanup = () => {
    clearInterval(ticker);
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

  try {
    const pending = list;
    session = await openSfu<MediaStreamTrack>(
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
      { mic: local.mic ?? null },
    );
    if (pending.version >= 0) session.apply(pending);
  } catch {
    cleanup();
    throw new CallMediaError("connect");
  }
  const s = session;
  list = s.list;
  if (local.mic) {
    state.mic = true;
    meter(identity, local.mic);
  }
  s.onList((next) => {
    list = next;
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
    if (status === "ended" || status === "moved") {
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
      if (local[name] === track) void stopVideo(name);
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
        const track = await getMic();
        await s.publish("mic", track).catch((error) => {
          track.stop();
          throw error;
        });
        local.mic = track;
        meter(identity, track);
      }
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
      if (next)
        await startVideo(
          "screen",
          () => navigator.mediaDevices.getDisplayMedia({ video: true, audio: false }),
          SCREEN_LAYERS,
        );
      else await stopVideo("screen");
    },
    attachVideo(who, source, el) {
      const key = keyOf(who, source);
      const mine = who === identity;
      const want = () => {
        if (mine) return;
        s.want(who, source, bestLayer([...(views.get(key) ?? [])].map((v) => v.layer)));
      };
      // The tile shows as soon as the camera is on, often before its track arrives here: show it when it does.
      const view: View = {
        el,
        layer: layerFor(el),
        show() {
          const track = mine ? (source === "camera" ? camera() : local.screen) : remote.get(key);
          const current = el.srcObject instanceof MediaStream ? el.srcObject.getVideoTracks()[0] : undefined;
          if (track === current) return;
          el.srcObject = track ? new MediaStream([track]) : null;
          if (track) void el.play().catch(() => {});
        },
      };
      const set = views.get(key) ?? new Set();
      set.add(view);
      views.set(key, set);
      view.show();
      want();
      const resize =
        typeof ResizeObserver === "function"
          ? new ResizeObserver(() => {
              const layer = layerFor(el);
              if (layer === view.layer) return;
              view.layer = layer;
              want();
            })
          : null;
      resize?.observe(el);
      return () => {
        resize?.disconnect();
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
      } else if (cutout) {
        await cutout.switchTo(next);
        return;
      } else {
        // The plain camera keeps going out until the cut-out has its first picture: no freeze, no black frame.
        const cut = await cutoutFor(raw);
        if (!cut) return;
        if (local.camera !== raw || cutout) {
          void cut.stop().catch(() => {});
          return;
        }
        cutout = cut;
        try {
          await s.replace("camera", cut.track);
        } catch (error) {
          if (cutout === cut) dropCutout();
          throw error;
        }
      }
      showAll();
    },
    async previewCamera(el) {
      const { openCameraPreview } = await import("./camera-preview");
      const mine = await openCameraPreview(el, savedCamera(), savedBackground());
      preview = mine;
      return () => {
        if (preview === mine) preview = null;
        mine.stop();
      };
    },
    async setCameraDevice(deviceId) {
      await preview?.setDevice(deviceId);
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
      const old = local.mic;
      if (!old) return;
      const track = await getMic();
      track.enabled = old.enabled;
      await s.unpublish("mic");
      await s.publish("mic", track).catch(async (error) => {
        // The old microphone back on the call: a failed switch never leaves the person unheard.
        track.stop();
        await s.publish("mic", old).catch(() => {});
        throw error;
      });
      local.mic = track;
      old.stop();
      meter(identity, track);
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
