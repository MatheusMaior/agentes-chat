import type { CallJoin } from "@agenteschat/client";
import { parseCallIdentity } from "@agenteschat/client/lib/call-card";
import {
  CAPTIONS_TOPIC,
  FACE_TOPIC,
  packetJson,
  parseCaption,
  parseFaceEvent,
  rmsOfBytes,
} from "@agenteschat/client/lib/call-faces";
import type { CallAgentActivity, CallMember } from "@agenteschat/client/lib/call-store";
import { followLevel } from "@agenteschat/ui/agent/engine";
import {
  DisconnectReason,
  type Participant,
  type RemoteParticipant,
  type RemoteTrack,
  Room,
  RoomEvent,
  Track,
} from "livekit-client";
import { type CallMedia, CallMediaError, type CallMediaHandlers, type CallMediaStatus, isMicBlocked } from "./media";

/** How often voices' levels are measured (ms). */
const LEVEL_EVERY_MS = 20;
const ACTIVITIES = new Set<string>(["listening", "addressed", "thinking", "speaking"]);

function memberOf(p: Participant): CallMember | null {
  const who = parseCallIdentity(p.identity);
  if (!who) return null;
  const agent = who.kind === "agent";
  const state = p.attributes.state ?? "";
  return {
    identity: p.identity,
    kind: who.kind,
    id: who.id,
    speaking: p.isSpeaking,
    micOn: p.isMicrophoneEnabled,
    cameraOn: p.isCameraEnabled,
    screenOn: p.isScreenShareEnabled,
    activity: agent ? (ACTIVITIES.has(state) ? (state as CallAgentActivity) : "listening") : null,
    voice: agent ? (p.attributes.voice === "capped" ? "capped" : "on") : null,
  };
}

/** Why the room let go of me, for what comes next: final, the room gone, or a connection worth rejoining. */
function closedBy(reason: DisconnectReason | undefined): CallMediaStatus {
  if (reason === DisconnectReason.PARTICIPANT_REMOVED || reason === DisconnectReason.DUPLICATE_IDENTITY) return "ended";
  if (reason === DisconnectReason.ROOM_DELETED || reason === DisconnectReason.ROOM_CLOSED) return "gone";
  return "lost";
}

/** Joins the call's room on the media server: everyone's audio plays, my mic publishes, faces and captions arrive. */
export async function connectRoom(join: CallJoin, options: { on: CallMediaHandlers }): Promise<CallMedia> {
  const { on } = options;
  const room = new Room({ adaptiveStream: true, dynacast: true });
  const audio = new Map<string, HTMLMediaElement>();
  const meters = new Map<
    string,
    { analyser: AnalyserNode; bytes: Uint8Array<ArrayBuffer>; ref: { current: number } }
  >();
  const levels = new Map<string, { current: number }>();
  let ctx: AudioContext | null = null;
  let leaving = false;

  const levelRef = (identity: string) => {
    let ref = levels.get(identity);
    if (!ref) {
      ref = { current: 0 };
      levels.set(identity, ref);
    }
    return ref;
  };
  const publish = () => {
    const list = [room.localParticipant, ...room.remoteParticipants.values()].flatMap((p) => memberOf(p) ?? []);
    on.members(list);
  };
  const meter = (track: RemoteTrack, p: RemoteParticipant) => {
    if (!p.identity.startsWith("a:")) return;
    try {
      ctx ??= new AudioContext();
      const source = ctx.createMediaStreamSource(new MediaStream([track.mediaStreamTrack]));
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      source.connect(analyser);
      meters.set(track.sid ?? p.identity, {
        analyser,
        bytes: new Uint8Array(new ArrayBuffer(analyser.fftSize)),
        ref: levelRef(p.identity),
      });
    } catch {
      // No level meter in this browser: the face still shows Speaking from the agent's state.
    }
  };
  const ticker = setInterval(() => {
    for (const m of meters.values()) {
      m.analyser.getByteTimeDomainData(m.bytes);
      m.ref.current = followLevel(m.ref.current, rmsOfBytes(m.bytes), LEVEL_EVERY_MS);
    }
  }, LEVEL_EVERY_MS);

  room
    .on(RoomEvent.ParticipantConnected, publish)
    .on(RoomEvent.ParticipantDisconnected, publish)
    .on(RoomEvent.ParticipantAttributesChanged, publish)
    .on(RoomEvent.TrackMuted, publish)
    .on(RoomEvent.TrackUnmuted, publish)
    .on(RoomEvent.LocalTrackPublished, publish)
    .on(RoomEvent.LocalTrackUnpublished, publish)
    .on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
      if (speakers.some((s) => s.identity === room.localParticipant.identity)) on.speaking();
      publish();
    })
    .on(RoomEvent.TrackSubscribed, (track, _pub, p) => {
      if (track.kind === Track.Kind.Audio) {
        const el = track.attach();
        el.hidden = true;
        document.body.append(el);
        audio.set(track.sid ?? p.identity, el);
        meter(track, p);
      }
      publish();
    })
    .on(RoomEvent.TrackUnsubscribed, (track, _pub, p) => {
      const key = track.sid ?? p.identity;
      for (const el of track.detach()) el.remove();
      audio.delete(key);
      meters.delete(key);
      publish();
    })
    .on(RoomEvent.DataReceived, (payload, p, _kind, topic) => {
      // Faces and captions come from the agents' side only: a person's packets can't put words in anyone's mouth.
      if (!p || parseCallIdentity(p.identity)?.kind !== "agent") return;
      const data = packetJson(payload);
      if (topic === FACE_TOPIC) {
        const event = parseFaceEvent(data);
        if (event) on.face(p.identity, event);
      } else if (topic === CAPTIONS_TOPIC) {
        const caption = parseCaption(data);
        if (caption) on.caption(caption);
      }
    })
    .on(RoomEvent.Reconnecting, () => on.status("reconnecting"))
    .on(RoomEvent.Reconnected, () => {
      on.status("connected");
      publish();
    })
    .on(RoomEvent.Disconnected, (reason) => {
      if (!leaving) on.status(closedBy(reason));
    });

  const cleanup = () => {
    clearInterval(ticker);
    for (const el of audio.values()) el.remove();
    audio.clear();
    meters.clear();
    void ctx?.close().catch(() => {});
  };

  try {
    await room.connect(join.url, join.token);
  } catch {
    cleanup();
    throw new CallMediaError("connect");
  }
  await room.startAudio().catch(() => {});
  publish();

  const media: CallMedia = {
    async setMic(next) {
      try {
        await room.localParticipant.setMicrophoneEnabled(next);
      } catch (error) {
        throw isMicBlocked(error) ? new CallMediaError("mic_blocked") : error;
      } finally {
        publish();
      }
    },
    async setCamera(next) {
      await room.localParticipant.setCameraEnabled(next).finally(publish);
    },
    async setScreen(next) {
      await room.localParticipant.setScreenShareEnabled(next, { audio: false }).finally(publish);
    },
    attachVideo(identity, source, el) {
      // The tile shows as soon as the camera is on, often before its track arrives here: attach it when it does.
      let track: Track | undefined;
      const tryAttach = () => {
        if (track) return;
        const p =
          identity === room.localParticipant.identity ? room.localParticipant : room.remoteParticipants.get(identity);
        track = p?.getTrackPublication(source === "camera" ? Track.Source.Camera : Track.Source.ScreenShare)?.track;
        track?.attach(el);
      };
      tryAttach();
      room.on(RoomEvent.TrackSubscribed, tryAttach).on(RoomEvent.LocalTrackPublished, tryAttach);
      return () => {
        room.off(RoomEvent.TrackSubscribed, tryAttach).off(RoomEvent.LocalTrackPublished, tryAttach);
        track?.detach(el);
      };
    },
    level: levelRef,
    disconnect() {
      leaving = true;
      cleanup();
      void room.disconnect();
    },
  };
  return media;
}
