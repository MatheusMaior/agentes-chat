import { bestLayer, type SfuPeer } from "@agenteschat/client";
import {
  followFloor,
  LINK_EVERY_MS,
  LINK_WARNING_START,
  type LinkReading,
  linkReading,
  linkWarningStep,
  MIC_SENSE_START,
  type MicSense,
  type MicTrouble,
  micSensePaused,
  micSenseStep,
  STUCK_READINGS,
  stuckStep,
  VOICES_GONE_START,
  voiceGone,
  voicesGoneStep,
  type WeakVoices,
  weakVoicesStep,
} from "@agenteschat/client/lib/call-audio";
import { sameSet } from "@agenteschat/client/lib/sets";
import { MediaStream, mediaDevices, RTCPeerConnection, registerGlobals } from "@livekit/react-native-webrtc";
import { AppState } from "react-native";
import { followAppActive, INACTIVE_GRACE_MS } from "@/lib/useAppActive";
import { startCallAudioSession, stopCallAudioSession } from "./audio-route";
import {
  callEndedIn,
  callIsOver,
  callMediaListOf,
  identityOf,
  JOIN_LIMIT_MS,
  LEVEL_EVERY_MS,
  type MicReading,
  micReadingOf,
  micRmsBetween,
  type RoomMember,
  roomSignalsOf,
  sfuMembers,
  speakingFrom,
  videoLayerFor,
} from "./logic";
import { type OpenSfu, openSfu } from "./sfu";
import type { CallJoin, CallMediaList, Layer, MediaRequest, MediaResponse, SfuJoin } from "./types";

/**
 * The call's media over plain WebRTC and our own signaling (ADR 0297): one peer connection to the media server, the
 * call's media list and room events from the person's own realtime events. Loaded only when such a call starts
 * (`session.ts` requires it then). Everything the screens need leaves here as plain values (`RoomMember`) and
 * video streams.
 */

registerGlobals();

export interface RoomHandlers {
  onMembers: (members: RoomMember[]) => void;
  onLocalSpeech: () => void;
  onData: (topic: string, from: string, text: string) => void;
  /**
   * Past the library's own retries the room is `lost` (worth a rejoin) or `gone` (deleted or closed: the call may have
   * ended). `removed`: the media server let this device go (taken out, or for this person's newer device); `moved`: the
   * newer device took the seat. `away`: let go while the phone paused the app, for longer than a drop reconnects.
   * `ended`: the call is over for this device.
   */
  onStatus: (status: "connected" | "reconnecting" | "lost" | "gone" | "ended" | "removed" | "moved" | "away") => void;
  /** My microphone went off: I turned it off, or an owner or admin did for everyone. */
  onMicOff: () => void;
  /** My connection has been poor for a while (or is fine again); my camera sends nothing though it is on. */
  onLink: (link: { poor: boolean; cameraStuck: boolean }) => void;
  /** My microphone is on and brings no sound, or only a very faint voice; null once it works again. */
  onMicTrouble: (trouble: MicTrouble | null) => void;
}

/** What someone sends as video. */
export type VideoName = "camera" | "screen";

/** A video to draw: a stream's address for a video view. */
export type VideoSource = { streamURL: string };

/** Which of the phone's cameras: the front (selfie) one or the back one. */
export type CameraFacing = "user" | "environment";

export interface RoomControl {
  setMic(on: boolean): Promise<void>;
  setCamera(on: boolean): Promise<void>;
  /** The camera it uses: switched at once while it is on, and the one it turns on with next. */
  setFacing(facing: CameraFacing): Promise<void>;
  /** A person's camera (or this phone's own), or the screen they share. */
  videoOf(identity: string, name?: VideoName): VideoSource | null;
  /** A view shows this person's camera at `width`, or their screen; the returned function says it no longer does. */
  watch(identity: string, width: number, name?: VideoName): () => void;
  /** How loud someone plays on this phone only (0: "Mute for me"). */
  setVolume(identity: string, volume: number): void;
  /** Raises or lowers my hand for everyone in the call. */
  setHand(up: boolean): Promise<void>;
  /** Turns an agent's camera on or off for everyone in the call (the voice service turns it). */
  setAgentCamera(agentId: string, on: boolean): Promise<void>;
  /** `coming`: the same call comes back in a new room, and its audio session stays up for it (`SfuRoomInput.again`). */
  disconnect(coming?: boolean): Promise<void>;
}

/** The parts of the realtime connection a call reads. */
export interface CallRealtime {
  onUserEvent(listener: (event: { type: string }) => void): () => void;
  subscribe(channelId: string, listener: (event: unknown) => void): () => void;
}

export interface SfuRoomInput {
  join: SfuJoin;
  callId: string;
  channelId: string;
  /** I am a guest in the call: its conversation's topic refuses me, and its end comes with my own events. */
  guest?: boolean;
  /** This person's identity (`u:<id>`). */
  me: string;
  /** Whether this person allowed the microphone. Refused, the call is listen-only. */
  mic: boolean;
  /** It joins with the microphone open but off, to turn on later: one never opened can't be. */
  muted?: boolean;
  /** With nothing connected, it starts on the loudspeaker (the default) or at the ear (`startsOnSpeaker`). */
  speaker?: boolean;
  /**
   * The same call coming back: its sound stays where it was. Its audio session outlives a try that fails, or the sound
   * would leave the ear between two tries: who gives up on the call ends it (`stopCallAudioSession`).
   */
  again?: boolean;
  media(req: MediaRequest): Promise<MediaResponse>;
  /** A new join for this call (`POST …/calls/{callId}/token`): fresh ICE servers. */
  refresh?(): Promise<CallJoin>;
  realtime: CallRealtime | null;
  open?: OpenSfu;
  /** Aborted when the person leaves while it connects: the microphone closes at once. */
  signal?: AbortSignal;
  limitMs?: number;
}

/** A phone's camera goes out at half and a quarter of its size: tiles never need more. */
const CAMERA_LAYERS: { rid: Layer; scaleResolutionDownBy: number }[] = [
  { rid: "h", scaleResolutionDownBy: 2 },
  { rid: "q", scaleResolutionDownBy: 4 },
];
const CAMERA = { width: 1280, height: 720, frameRate: 30 };

type Track = MediaStreamTrack;

export async function connectSfuRoom(o: SfuRoomInput, h: RoomHandlers): Promise<RoomControl> {
  let pc: RTCPeerConnection | null = null;
  let closed = false;
  /** Joined: what this room says reaches the call from here on. */
  let joined = false;
  let limit: ReturnType<typeof setTimeout> | undefined;
  const givenUp = new Promise<never>((_, reject) => {
    limit = setTimeout(() => reject(new Error("The call's media didn't connect in time")), o.limitMs ?? JOIN_LIMIT_MS);
    o.signal?.addEventListener("abort", () => reject(new Error("Left while joining")));
  });
  let over = false;
  givenUp.catch(() => {
    over = true;
  });
  let flows: () => void = () => undefined;
  const flowing = new Promise<void>((resolve) => {
    flows = resolve;
  });
  const end = (why: "ended" | "moved" | "removed" = "ended") => {
    if (closed) return;
    closed = true;
    h.onStatus(why);
  };
  const media = (req: MediaRequest) =>
    o.media(req).catch((error: unknown) => {
      if (callIsOver(error)) end();
      throw error;
    });
  let micTrack = null as Track | null;
  let sfu: Awaited<ReturnType<OpenSfu>>;
  const refresh = o.refresh;
  const audioUp = startCallAudioSession({ speaker: o.speaker, again: o.again });
  const start = async () => {
    await audioUp;
    // Echo cancellation, noise suppression and gain are on without asking: the library turns one off only for a
    // constraint that says so (`echoCancellation: false`).
    if (o.mic)
      micTrack = ((await mediaDevices.getUserMedia({ audio: true })).getAudioTracks()[0] as unknown as Track) ?? null;
    if (micTrack && o.muted) micTrack.enabled = false;
    // Given up while the microphone opened: asking for the seat now would take it from the person's other device.
    if (over) throw new Error("Given up while joining");
    return (o.open ?? openSfu)(
      {
        media,
        createPeer: (iceServers) => {
          const next = new RTCPeerConnection({ iceServers });
          pc = next;
          const peer = next as unknown as SfuPeer<Track>;
          peer.addEventListener("connectionstatechange", () => peer.connectionState === "connected" && flows());
          return peer;
        },
        iceServers: o.join.iceServers,
        expiresAt: o.join.expiresAt,
        identity: o.me,
        ...(refresh
          ? {
              refresh: async () => {
                const next = await refresh();
                return { iceServers: next.iceServers, expiresAt: next.expiresAt };
              },
            }
          : {}),
      },
      { mic: micTrack },
    );
  };
  const starting = start();
  try {
    sfu = await Promise.race([starting, givenUp]);
  } catch (error) {
    clearTimeout(limit);
    micTrack?.stop();
    // Answered after all, it holds a seat nobody is in, and a microphone nobody closes.
    void starting
      .then((late) => late.close())
      .catch(() => undefined)
      .finally(() => micTrack?.stop());
    // Left while the session was still starting: stopped only after, or it would stay on with no call.
    await audioUp.catch(() => undefined);
    if (!o.again) await stopCallAudioSession();
    throw error;
  }

  let list: CallMediaList = { version: 0, members: [], tracks: [] };
  let mic = micTrack !== null && !o.muted;
  let camera: Track | null = null;
  let facing: CameraFacing = "user";
  let hand: number | null = null;
  /** My connection has been poor for a while: told to everyone with my state. */
  let weak = false;
  /** People whose voice comes in broken here though my own link is fine (`weakVoicesStep`). */
  let broken = new Set<string>();
  let speaking = new Set<string>();
  let activity: Record<string, string> = {};
  /** Whose voice stopped coming: their connection dropped. */
  let away: ReadonlySet<string> = new Set();
  const loudAt = new Map<string, number>();
  /** `identity/name` → the track it arrives on. */
  const remote = new Map<string, Track>();
  /** `identity/name` → the layer each view showing that video asks for. */
  const watching = new Map<string, Map<symbol, Layer>>();
  /** With the app out of sight nobody looks at them: each video comes in at its smallest until it is back. */
  let inFront = AppState.currentState !== "background";
  const wantVideo = (key: string) => {
    const [identity, name] = key.split("/") as [string, VideoName];
    const layer = bestLayer(watching.get(key)?.values() ?? []);
    sfu.want(identity, name, layer && !inFront ? "q" : layer);
  };
  /** A remote microphone's track id → whose it is, for the levels. */
  const owners = new Map<string, string>();
  /** "Mute for me": how loud each one plays on this phone, kept for a voice that comes back. */
  const volumes = new Map<string, number>();
  // The library's own volume for a remote audio track (0..10, 1 as it is); not on the standard track type.
  const playAt = (track: Track, volume: number) =>
    (track as unknown as { _setVolume?(v: number): void })._setVolume?.(volume);
  /** Track id → the stream a video view draws it from (one per track: each new one is a native object). */
  const streams = new Map<string, MediaStream>();
  const streamURL = (track: Track) => {
    let s = streams.get(track.id);
    if (!s) {
      s = new MediaStream([track as never]);
      streams.set(track.id, s);
    }
    return s.toURL();
  };
  const dropStream = (track: Track) => {
    streams.get(track.id)?.release();
    streams.delete(track.id);
  };

  const members = () => {
    if (!closed && joined)
      h.onMembers(sfuMembers({ list, me: o.me, mic, camera: camera !== null, hand, speaking, broken, activity, away }));
  };
  const state = () => sfu.setState({ mic, camera: camera !== null, screen: false, hand, weak });

  const offs: (() => void)[] = [
    followAppActive((active) => {
      if (active === inFront) return;
      inFront = active;
      for (const key of watching.keys()) wantVideo(key);
    }, INACTIVE_GRACE_MS),
    sfu.onList((next) => {
      const myMic = (l: CallMediaList) => l.tracks.find((t) => t.identity === o.me && t.name === "mic");
      // My microphone went from on to muted in the room though I didn't turn it: an owner or admin did, for everyone. It
      // stops sending here too, or the others would still hear it and my next state would turn it back on. Not while a
      // state turning my microphone is on its way: the list may answer my own mute, a click before my unmute.
      const hostMuted = !sfu.micPending && mic && myMic(list)?.muted === false && myMic(next)?.muted === true;
      list = next;
      if (hostMuted) {
        if (micTrack) micTrack.enabled = false;
        mic = false;
        state();
        h.onMicOff();
      }
      members();
    }),
    sfu.onTrack((identity, name, track) => {
      const key = `${identity}/${name}`;
      const was = remote.get(key);
      if (was) {
        owners.delete(was.id);
        dropStream(was);
      }
      if (track) {
        remote.set(key, track);
        if (name === "mic") {
          owners.set(track.id, identity);
          const volume = volumes.get(identity);
          if (volume !== undefined) playAt(track, volume);
        }
      } else remote.delete(key);
      members();
    }),
    sfu.onStatus((status) => {
      // Moved: the person's newer device has the call. Ended here without a leave, which would take it from that one.
      if (status === "ended" || status === "moved" || status === "removed") end(status);
      else if (!closed && joined) h.onStatus(status);
    }),
  ];
  if (o.realtime) {
    offs.push(
      o.realtime.onUserEvent((event) => {
        const next = callMediaListOf(event, o.callId);
        if (next) sfu.apply(next);
        for (const r of roomSignalsOf(event, o.callId)) {
          if (r.kind === "activity") {
            activity = { ...activity, [r.from]: r.activity };
            members();
          } else h.onData(r.kind, r.from, r.text);
        }
        if (callEndedIn(event, o.callId)) end();
      }),
    );
    if (!o.guest)
      offs.push(
        o.realtime.subscribe(o.channelId, (event) => {
          if (callEndedIn(event, o.callId)) end();
        }),
      );
  }

  /** Whether my microphone brings anything while it is on, by the web's rules (`micSenseStep`). */
  let sense = MIC_SENSE_START;
  let micAt: MicReading | null = null;
  let floor = 1;
  const senseMic = (next: MicSense) => {
    const was = sense.trouble;
    sense = next;
    if (next.trouble !== was && !closed && joined) h.onMicTrouble(next.trouble);
  };
  const readMic = (now: MicReading | null) => {
    const before = micAt;
    micAt = now;
    if (!mic || !now || pc?.connectionState !== "connected") return senseMic(micSensePaused(sense));
    // Fewer samples than before: another microphone, or a rebuilt connection counting from zero.
    if (!before || now.seconds < before.seconds) return;
    floor = followFloor(floor, now.level, LEVEL_EVERY_MS);
    const othersTalk = speaking.size > (speaking.has(o.me) ? 1 : 0);
    senseMic(micSenseStep(sense, { rms: micRmsBetween(before, now), level: now.level, floor, othersTalk }, Date.now()));
  };

  let reading = false;
  const levels = setInterval(() => {
    const peer = pc;
    if (!peer || reading) return;
    reading = true;
    void peer
      .getStats()
      .then((report: Parameters<typeof speakingFrom>[0]) => {
        const next = speakingFrom(report, owners, o.me, loudAt, Date.now());
        if (next.has(o.me) && !speaking.has(o.me) && mic) h.onLocalSpeech();
        const changed = !sameSet(next, speaking);
        speaking = next;
        if (changed) members();
        readMic(micReadingOf(report));
      })
      .catch(() => undefined)
      .finally(() => {
        reading = false;
      });
  }, LEVEL_EVERY_MS);

  /**
   * The connection read every couple of seconds: a lasting bad link warns, my camera that sends nothing says so to me,
   * someone's camera that stopped bringing frames is asked for again once, and a person whose voice stopped coming shows
   * as reconnecting.
   */
  let linkAt: LinkReading | null = null;
  let readFrom: RTCPeerConnection | null = null;
  let warning = LINK_WARNING_START;
  let weakVoices: WeakVoices = {};
  let sentStuck: Record<string, number> = {};
  let seenStuck: Record<string, number> = {};
  const askedAgain = new Set<string>();
  let voices = VOICES_GONE_START;
  let told = { poor: false, cameraStuck: false };
  const link = setInterval(() => {
    const peer = pc;
    if (!peer) return;
    void peer
      .getStats()
      .then((report: { forEach(cb: (s: Record<string, unknown>) => void): void }) => {
        if (closed) return;
        if (peer !== readFrom) {
          readFrom = peer;
          linkAt = null;
          weakVoices = {};
          voices = VOICES_GONE_START;
        }
        const all: Record<string, unknown>[] = [];
        report.forEach((s) => {
          all.push(s);
        });
        const next = linkReading(all);
        warning = linkWarningStep(warning, linkAt, next);
        weakVoices = weakVoicesStep(weakVoices, linkAt, next, warning);
        sentStuck = stuckStep(sentStuck, linkAt, next, "sent");
        seenStuck = stuckStep(seenStuck, linkAt, next, "decoded");
        // An agent's voice comes only while it speaks.
        const people = [...owners].filter(([, who]) => identityOf(who)?.kind === "person");
        const micOff = (who: string) => list.tracks.some((t) => t.identity === who && t.name === "mic" && t.muted);
        voices = voicesGoneStep(voices, linkAt, next, Object.fromEntries(people.map(([id, who]) => [id, micOff(who)])));
        const gone = new Set(people.flatMap(([id, who]) => (voiceGone(voices, id) ? [who] : [])));
        if (!sameSet(gone, away)) {
          away = gone;
          members();
        }
        linkAt = next;
        const cameraStuck = !!camera && (sentStuck[camera.id] ?? 0) >= STUCK_READINGS;
        if (warning.poor !== told.poor || cameraStuck !== told.cameraStuck) {
          told = { poor: warning.poor, cameraStuck };
          h.onLink(told);
        }
        if (warning.poor !== weak) {
          weak = warning.poor;
          state();
        }
        const heard = new Set([...owners].flatMap(([id, who]) => (weakVoices[id]?.poor ? [who] : [])));
        if (!sameSet(heard, broken)) {
          broken = heard;
          members();
        }
        for (const [key, track] of remote) {
          const [identity, name] = key.split("/") as [string, string];
          const live = list.tracks.some((t) => t.identity === identity && t.name === name && !t.muted);
          if (name !== "camera" || !live || askedAgain.has(track.id) || (seenStuck[track.id] ?? 0) < STUCK_READINGS)
            continue;
          askedAgain.add(track.id);
          sfu.resubscribe(identity, "camera");
        }
      })
      .catch(() => undefined);
  }, LINK_EVERY_MS);

  const room: RoomControl = {
    setMic: async (on) => {
      if (!micTrack) return;
      // Muted, the track still sends silence: a publication with no packets is dropped by the media server.
      micTrack.enabled = on;
      mic = on;
      state();
      members();
    },
    setCamera: async (on) => {
      if (on && !camera) {
        const stream = await mediaDevices.getUserMedia({ video: { ...CAMERA, facingMode: facing } });
        const track = stream.getVideoTracks()[0] as unknown as Track | undefined;
        if (!track) return;
        camera = track;
        members();
        try {
          await sfu.publish("camera", track, CAMERA_LAYERS);
        } catch (error) {
          camera = null;
          track.stop();
          dropStream(track);
          members();
          throw error;
        }
      } else if (!on && camera) {
        // Unpublished and stopped rather than disabled: the system's camera-in-use light goes out with it.
        const track = camera;
        camera = null;
        members();
        await sfu.unpublish("camera").finally(() => {
          track.stop();
          dropStream(track);
        });
      }
      state();
    },
    setFacing: async (next) => {
      facing = next;
      await camera?.applyConstraints({ facingMode: next });
    },
    videoOf: (identity, name = "camera") => {
      const track = identity === o.me ? camera : (remote.get(`${identity}/${name}`) ?? null);
      return track ? { streamURL: streamURL(track) } : null;
    },
    setVolume: (identity, volume) => {
      volumes.set(identity, volume);
      const track = remote.get(`${identity}/mic`);
      if (track) playAt(track, volume);
    },
    setHand: async (up) => {
      hand = up ? Math.round(Date.now()) : null;
      state();
      members();
    },
    setAgentCamera: async (agentId, on) => {
      await media({ op: "agent_camera", sessionId: sfu.sessionId, agentId, on });
    },
    watch: (identity, width, name = "camera") => {
      if (identity === o.me) return () => undefined;
      // Several tiles may show one camera (the grid and full screen): it plays at the largest, until the last goes.
      const key = `${identity}/${name}`;
      const tiles = watching.get(key) ?? new Map<symbol, Layer>();
      watching.set(key, tiles);
      const tile = Symbol(key);
      // A screen's words are read: always all of it.
      tiles.set(tile, name === "screen" ? "f" : videoLayerFor(width));
      wantVideo(key);
      return () => {
        tiles.delete(tile);
        if (!tiles.size) watching.delete(key);
        wantVideo(key);
      };
    },
    disconnect: async (coming = false) => {
      closed = true;
      clearInterval(levels);
      clearInterval(link);
      for (const off of offs) off();
      // Not waited for: with the network gone its goodbye may never be answered, and the microphone closes now.
      void sfu.close().catch(() => undefined);
      micTrack?.stop();
      camera?.stop();
      for (const s of streams.values()) s.release();
      streams.clear();
      if (!coming) await stopCallAudioSession();
    },
  };

  // Nothing of mine to send, nothing connects until there is someone to hear.
  if (micTrack)
    try {
      await Promise.race([flowing, givenUp]);
    } catch (error) {
      clearTimeout(limit);
      await room.disconnect(o.again);
      throw error;
    }
  clearTimeout(limit);
  joined = true;
  if (!closed) h.onStatus("connected");
  state();
  members();
  return room;
}
