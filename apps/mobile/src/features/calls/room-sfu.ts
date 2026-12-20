import { bestLayer, type SfuPeer } from "@agenteschat/client";
import { MediaStream, mediaDevices, RTCPeerConnection, registerGlobals } from "@livekit/react-native-webrtc";
import { routeToSpeaker, startCallAudioSession, stopCallAudioSession } from "./audio-route";
import {
  callEndedIn,
  callIsOver,
  callMediaListOf,
  LEVEL_EVERY_MS,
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
   * newer device took the seat. `ended`: the call is over for this device.
   */
  onStatus: (status: "connected" | "reconnecting" | "lost" | "gone" | "ended" | "removed" | "moved") => void;
  /** My microphone went off: I turned it off, or an owner or admin did for everyone. */
  onMicOff: () => void;
}

/** A camera to draw: a stream's address for a video view. */
export type VideoSource = { streamURL: string };

/** Which of the phone's cameras: the front (selfie) one or the back one. */
export type CameraFacing = "user" | "environment";

export interface RoomControl {
  setMic(on: boolean): Promise<void>;
  setCamera(on: boolean): Promise<void>;
  /** The camera it uses: switched at once while it is on, and the one it turns on with next. */
  setFacing(facing: CameraFacing): Promise<void>;
  setSpeaker(on: boolean): Promise<void>;
  /** A person's camera, or this phone's own. */
  videoOf(identity: string): VideoSource | null;
  /** A tile shows this person's camera at `width`; the returned function says it no longer does. */
  watch(identity: string, width: number): () => void;
  /** How loud someone plays on this phone only (0: "Mute for me"). */
  setVolume(identity: string, volume: number): void;
  /** Raises or lowers my hand for everyone in the call. */
  setHand(up: boolean): Promise<void>;
  /** Turns an agent's camera on or off for everyone in the call (the voice service turns it). */
  setAgentCamera(agentId: string, on: boolean): Promise<void>;
  disconnect(): Promise<void>;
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
  /** This person's identity (`u:<id>`). */
  me: string;
  /** Whether this person allowed the microphone. Refused, the call is listen-only. */
  mic: boolean;
  media(req: MediaRequest): Promise<MediaResponse>;
  /** A new join for this call (`POST …/calls/{callId}/token`): fresh ICE servers. */
  refresh?(): Promise<CallJoin>;
  realtime: CallRealtime | null;
  open?: OpenSfu;
}

/** A phone's camera goes out at half and a quarter of its size: tiles never need more. */
const CAMERA_LAYERS: { rid: Layer; scaleResolutionDownBy: number }[] = [
  { rid: "h", scaleResolutionDownBy: 2 },
  { rid: "q", scaleResolutionDownBy: 4 },
];
const CAMERA = { width: 1280, height: 720, frameRate: 30 };

type Track = MediaStreamTrack;

export async function connectSfuRoom(o: SfuRoomInput, h: RoomHandlers): Promise<RoomControl> {
  await startCallAudioSession();
  let pc: RTCPeerConnection | null = null;
  let closed = false;
  const end = (why: "ended" | "moved" = "ended") => {
    if (closed) return;
    closed = true;
    h.onStatus(why);
  };
  const media = (req: MediaRequest) =>
    o.media(req).catch((error: unknown) => {
      if (callIsOver(error)) end();
      throw error;
    });
  let micTrack: Track | null = null;
  let sfu: Awaited<ReturnType<OpenSfu>>;
  const refresh = o.refresh;
  try {
    if (o.mic)
      micTrack = ((await mediaDevices.getUserMedia({ audio: true })).getAudioTracks()[0] as unknown as Track) ?? null;
    sfu = await (o.open ?? openSfu)(
      {
        media,
        createPeer: (iceServers) => {
          pc = new RTCPeerConnection({ iceServers });
          return pc as unknown as SfuPeer<Track>;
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
  } catch (error) {
    micTrack?.stop();
    await stopCallAudioSession();
    throw error;
  }

  let list: CallMediaList = { version: 0, members: [], tracks: [] };
  let mic = micTrack !== null;
  let camera: Track | null = null;
  let facing: CameraFacing = "user";
  let hand: number | null = null;
  let speaking = new Set<string>();
  let activity: Record<string, string> = {};
  const loudAt = new Map<string, number>();
  /** `identity/name` → the track it arrives on. */
  const remote = new Map<string, Track>();
  /** Per person, the layer each tile showing their camera asks for. */
  const watching = new Map<string, Map<symbol, Layer>>();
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
    if (!closed) h.onMembers(sfuMembers({ list, me: o.me, mic, camera: camera !== null, hand, speaking, activity }));
  };
  const state = () => sfu.setState({ mic, camera: camera !== null, screen: false, hand });

  const offs: (() => void)[] = [
    sfu.onList((next) => {
      list = next;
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
      if (status === "ended" || status === "moved") end(status);
      else if (!closed) h.onStatus(status);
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
      }),
      o.realtime.subscribe(o.channelId, (event) => {
        if (callEndedIn(event, o.callId)) end();
      }),
    );
  }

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
        const changed = next.size !== speaking.size || [...next].some((who) => !speaking.has(who));
        speaking = next;
        if (changed) members();
      })
      .catch(() => undefined)
      .finally(() => {
        reading = false;
      });
  }, LEVEL_EVERY_MS);

  h.onStatus("connected");
  state();
  members();

  return {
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
    setSpeaker: routeToSpeaker,
    videoOf: (identity) => {
      const track = identity === o.me ? camera : (remote.get(`${identity}/camera`) ?? null);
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
    watch: (identity, width) => {
      if (identity === o.me) return () => undefined;
      // Several tiles may show one camera (the grid and full screen): it plays at the largest, until the last goes.
      const tiles = watching.get(identity) ?? new Map<symbol, Layer>();
      watching.set(identity, tiles);
      const tile = Symbol(identity);
      tiles.set(tile, videoLayerFor(width));
      const want = () => sfu.want(identity, "camera", bestLayer(tiles.values()));
      want();
      return () => {
        tiles.delete(tile);
        if (!tiles.size) watching.delete(identity);
        want();
      };
    },
    disconnect: async () => {
      closed = true;
      clearInterval(levels);
      for (const off of offs) off();
      await sfu.close().catch(() => undefined);
      micTrack?.stop();
      camera?.stop();
      for (const s of streams.values()) s.release();
      streams.clear();
      await stopCallAudioSession();
    },
  };
}
