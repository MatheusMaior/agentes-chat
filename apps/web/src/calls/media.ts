import type { CallJoin } from "@agenteschat/client";
import type { Caption, FaceEvent } from "@agenteschat/client/lib/call-faces";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { createContext } from "react";

/**
 * The media side of a call on this device (ADR 0297): one room on the media server, joined with the address and
 * token core handed out. The real one (`media-room.ts`) is loaded only when a call starts, so the first page load
 * carries none of it; tests and stories pass their own through `CallProvider`'s `connect`.
 */

export type CallMediaStatus = "reconnecting" | "connected" | "lost" | "gone" | "ended";

export interface CallMediaHandlers {
  /** Everyone in the room now (me first), after any change. */
  members(list: CallMember[]): void;
  face(identity: string, event: FaceEvent): void;
  caption(caption: Caption): void;
  /**
   * The media connection dropped and the library is bringing it back (`reconnecting`), or did (`connected`). Past its
   * own retries the room is `lost` (worth our own rejoin) or `gone` (deleted or closed: the call may have ended, or the
   * media server lost it). `ended`: I was removed, or the same person joined elsewhere.
   */
  status(status: CallMediaStatus): void;
  /** I am speaking (for idle auto-end). */
  speaking(): void;
}

export interface CallMedia {
  setMic(on: boolean): Promise<void>;
  setCamera(on: boolean): Promise<void>;
  setScreen(on: boolean): Promise<void>;
  /** Shows a participant's camera or screen in a `<video>`; returns the detach. */
  attachVideo(identity: string, source: "camera" | "screen", el: HTMLVideoElement): () => void;
  /** The smoothed level (0..1) of a participant's voice, read by the faces' loop; never React state. */
  level(identity: string): { current: number };
  disconnect(): void;
}

export type ConnectCallMedia = (join: CallJoin, options: { on: CallMediaHandlers }) => Promise<CallMedia>;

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
  const { connectRoom } = await import("./media-room");
  return connectRoom(join, options);
};

/** How calls reach the media server: the real room, or a test's and a story's stand-in (`AppServices.connectCall`). */
export const CallMediaContext = createContext<ConnectCallMedia>(connectRoomMedia);
