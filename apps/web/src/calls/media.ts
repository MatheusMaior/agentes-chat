import type { CallJoin, MediaRequest, MediaResponse } from "@agenteschat/client";
import { CALL_AUDIO_KEY, type CallAudio, callAudioOf } from "@agenteschat/client/lib/call-audio";
import { CALL_BACKGROUND_KEY, type CallBackground, callBackgroundOf } from "@agenteschat/client/lib/call-backgrounds";
import type { Caption, FaceEvent } from "@agenteschat/client/lib/call-faces";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { createContext } from "react";

/**
 * The media side of a call on this device (ADR 0297): a forwarding unit signaled through core (`media-sfu.ts`), loaded
 * only when a call starts, so the first page load carries none of it; tests and stories pass their own through
 * `CallProvider`'s `connect`.
 */

export type CallMediaStatus = "reconnecting" | "connected" | "lost" | "gone" | "ended" | "removed" | "moved";

export interface CallMediaHandlers {
  /** Everyone in the room now (me first), after any change. */
  members(list: CallMember[]): void;
  face(identity: string, event: FaceEvent): void;
  caption(caption: Caption): void;
  /**
   * The media connection dropped and the library is bringing it back (`reconnecting`), or did (`connected`). Past its
   * own retries the room is `lost` (worth our own rejoin) or `gone` (deleted or closed: the call may have ended, or the
   * media server lost it). `removed`: dropped by the media server, either taken out or let go for my newer device.
   * `moved`: my other device took my seat.
   */
  status(status: CallMediaStatus): void;
  /** I am speaking (for idle auto-end). */
  speaking(): void;
  /** My microphone went off: I turned it off, or an owner or admin did for everyone. */
  micOff(): void;
  /** My camera turned on plain: the background picked for it couldn't start on this device. */
  backgroundFailed(): void;
}

export interface CallMedia {
  setMic(on: boolean): Promise<void>;
  setCamera(on: boolean): Promise<void>;
  setScreen(on: boolean): Promise<void>;
  /** What shows behind me on my camera, now and whenever it turns on in this call. */
  setBackground(background: CallBackground): Promise<void>;
  /**
   * My camera in `el` for my eyes only while it is off in the call, with my background and on my chosen camera; nothing
   * is sent. Returns the stop.
   */
  previewCamera(el: HTMLVideoElement): Promise<() => void>;
  /** The camera this device uses, in the preview and on the call, now and whenever it turns on. */
  setCameraDevice(deviceId: string): Promise<void>;
  /** Shows a participant's camera or screen in a `<video>`; returns the detach. */
  attachVideo(identity: string, source: "camera" | "screen", el: HTMLVideoElement): () => void;
  /** Asks the voice service to turn an agent's camera on or off for everyone in the call. */
  setAgentCamera(agentId: string, on: boolean): Promise<void>;
  /** The smoothed level (0..1) of a participant's voice, read by the faces' loop; never React state. */
  level(identity: string): { current: number };
  /** How loud someone plays on this device only (0 silences them here, "Mute for me"; 1 as they are). */
  setVolume(identity: string, volume: number): void;
  /** Raises or lowers my hand for everyone in the call. */
  setHand(up: boolean): Promise<void>;
  /** Moves my voice to another microphone, or everyone's to another speaker (null: the system's). */
  setDevice?(kind: "audioinput" | "audiooutput", deviceId: string | null): Promise<void>;
  /** The connection's round trip now (ms), or null before one is measured. */
  rtt?(): Promise<number | null>;
  disconnect(): void;
}

export interface CallMediaOptions {
  on: CallMediaHandlers;
  callId: string;
  /** Me, `u:<userId>`. */
  identity: string;
  /** `POST …/calls/{callId}/media` (signaling for an `sfu` join). */
  media(request: MediaRequest): Promise<MediaResponse>;
  /** A new join for this call (`POST …/calls/{callId}/token`): fresh ICE servers. */
  refresh?(): Promise<CallJoin>;
  /** My user events (`call.media`, `call.room` among them); returns the unsubscribe. */
  events(listener: (event: { type: string }) => void): () => void;
}

export type ConnectCallMedia = (join: CallJoin, options: CallMediaOptions) => Promise<CallMedia>;

/** Why media can't start: each has its own way out on screen. */
export class CallMediaError extends Error {
  constructor(readonly problem: "mic_blocked" | "no_webrtc" | "connect") {
    super(problem);
  }
}

/** A browser without WebRTC (the Linux desktop app's web view): calls open in a real browser instead. */
export const webrtcMissing = () => typeof window !== "undefined" && typeof window.RTCPeerConnection !== "function";

/** A browser that can share its screen (not a phone's). */
export const screenShareSupported = () =>
  typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getDisplayMedia === "function";

export const isMicBlocked = (error: unknown) =>
  error instanceof Error && (error.name === "NotAllowedError" || error.name === "SecurityError");

export const connectRoomMedia: ConnectCallMedia = async (join, options) => {
  if (webrtcMissing()) throw new CallMediaError("no_webrtc");
  const { connectSfu } = await import("./media-sfu");
  return connectSfu(join, options);
};

/** How calls reach the media server: the real one, or a test's and a story's stand-in (`AppServices.connectCall`). */
export const CallMediaContext = createContext<ConnectCallMedia>(connectRoomMedia);

/** The camera background this device keeps between calls. */
export function savedBackground(): CallBackground {
  try {
    return callBackgroundOf(localStorage.getItem(CALL_BACKGROUND_KEY));
  } catch {
    return callBackgroundOf(null);
  }
}

export function saveBackground(background: CallBackground) {
  try {
    localStorage.setItem(CALL_BACKGROUND_KEY, background.id);
  } catch {
    // A browser that keeps nothing: this call still has it.
  }
}

/** Where this device keeps the camera it uses in calls. */
const CALL_CAMERA_KEY = "agentes.call.camera";

/** The camera this device picked for calls, or null for the browser's default. */
export function savedCamera(): string | null {
  try {
    return localStorage.getItem(CALL_CAMERA_KEY);
  } catch {
    return null;
  }
}

export function saveCamera(deviceId: string) {
  try {
    localStorage.setItem(CALL_CAMERA_KEY, deviceId);
  } catch {
    // A browser that keeps nothing: this call still has it.
  }
}

/** This device's cameras, named once the browser may say their names (after the camera was allowed). */
export async function cameraDevices(): Promise<{ id: string; label: string }[]> {
  const all = (await navigator.mediaDevices?.enumerateDevices?.().catch(() => [])) ?? [];
  return all.filter((d) => d.kind === "videoinput" && d.deviceId).map((d) => ({ id: d.deviceId, label: d.label }));
}

/** A browser that can open a camera at all. */
export const cameraSupported = () =>
  typeof navigator !== "undefined" && typeof navigator.mediaDevices?.getUserMedia === "function";

/** A browser that can cut a person out of their camera (WebGL 2 for the segmentation). */
export const backgroundsSupported = () =>
  typeof window !== "undefined" && typeof window.WebGL2RenderingContext === "function";

/** What this device joins calls with and hears them through (`call-audio.ts`). */
export function savedAudio(): CallAudio {
  try {
    return callAudioOf(localStorage.getItem(CALL_AUDIO_KEY));
  } catch {
    return callAudioOf(null);
  }
}

export function saveAudio(audio: CallAudio) {
  try {
    localStorage.setItem(CALL_AUDIO_KEY, JSON.stringify(audio));
  } catch {
    // A browser that keeps nothing: this tab still has it.
  }
}

/** A browser that can play a call on a speaker other than the system's. */
export const outputPickSupported = () =>
  typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;
