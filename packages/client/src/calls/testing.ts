/**
 * Test fakes for `sfu.ts`: a peer connection that keeps transceivers and descriptions, and the signaling route with
 * one call's media list and canned SDP. No network, no WebRTC.
 */

import type { CallMarks } from "../lib/call-room";
import type { SfuPeer, SfuTransceiver } from "./sfu";
import type { CallMediaList, CallTrack, MediaRequest, MediaResponse } from "./types";

export type FakeTrack = { kind: string; enabled: boolean; id: string };

/** A peer connection that keeps transceivers and descriptions, and makes up receive tracks from the server's offers. */
export class FakePeer<T = FakeTrack> implements SfuPeer<T> {
  localDescription: { type: string; sdp: string } | null = null;
  iceGatheringState = "complete";
  connectionState = "new";
  closed = false;
  /** Every `setConfiguration`, newest last. */
  configured: unknown[] = [];
  transceivers: (SfuTransceiver<T> & { mid: string | null; stopped: boolean; sent: T | null })[] = [];
  private nextMid = 0;
  private listeners = new Map<string, Set<() => void>>();
  /** Receive tracks for the server's offers; the default is a plain `FakeTrack`. */
  constructor(private readonly remoteTrack: (id: string) => T = (id) => ({ kind: "remote", enabled: true, id }) as T) {}
  addTransceiver(track: T) {
    const tr = {
      mid: null as string | null,
      stopped: false,
      sent: track as T | null,
      receiver: { track },
      sender: {
        replaceTrack: async (next: T) => {
          tr.sent = next;
        },
      },
      stop: () => {
        tr.stopped = true;
      },
    };
    this.transceivers.push(tr);
    return tr;
  }
  getTransceivers() {
    return this.transceivers;
  }
  async createOffer() {
    return { type: "offer", sdp: "client-offer" };
  }
  async createAnswer() {
    return { type: "answer", sdp: "client-answer" };
  }
  async setLocalDescription(d: { type: string; sdp?: string }) {
    for (const t of this.transceivers) t.mid ??= String(this.nextMid++);
    this.localDescription = { type: d.type, sdp: d.sdp ?? "" };
  }
  async setRemoteDescription(d: { type: string; sdp: string }) {
    if (d.type !== "offer") return;
    // The fake server's offers list the receiving mids: "sfu-offer:5,6".
    for (const mid of d.sdp.split(":")[1]?.split(",") ?? []) {
      const track = this.remoteTrack(`track-${mid}`);
      const tr = {
        mid: mid as string | null,
        stopped: false,
        sent: null as T | null,
        receiver: { track },
        sender: {
          replaceTrack: async (next: T) => {
            tr.sent = next;
          },
        },
        stop: () => {
          tr.stopped = true;
        },
      };
      this.transceivers.push(tr);
    }
  }
  addEventListener(type: string, cb: () => void) {
    const set = this.listeners.get(type) ?? new Set();
    set.add(cb);
    this.listeners.set(type, set);
  }
  removeEventListener(type: string, cb: () => void) {
    this.listeners.get(type)?.delete(cb);
  }
  setConfiguration(configuration: unknown) {
    this.configured.push(configuration);
  }
  setConnection(state: string) {
    this.connectionState = state;
    for (const cb of this.listeners.get("connectionstatechange") ?? []) cb();
  }
  close() {
    this.closed = true;
  }
}

export class FakeApiError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** Core's `…/media` route in front of a forwarding unit: one call's media list, canned SDP, and a refusal of overlapping requests like the real one. */
export function fakeSfuServer(initial: CallTrack[] = []) {
  const s = {
    requests: [] as MediaRequest[],
    tracks: [...initial],
    version: 1,
    sessions: 0,
    inFlight: 0,
    overlapped: false,
    nextMid: 100,
    failNext: null as null | { op: string; code: string },
    /** The next subscribe's tracks fail on the media server (a track it doesn't know yet). */
    failTracks: false,
    /** Who this device is: its state's hand becomes its marks. */
    me: "u:me",
    marks: {} as Record<string, Partial<CallMarks>>,
    list(): CallMediaList {
      return {
        version: s.version,
        members: [...new Set(s.tracks.map((t) => t.identity))],
        tracks: s.tracks.map((t) => ({ ...t })),
        marks: { ...s.marks },
      };
    },
    async media(req: MediaRequest): Promise<MediaResponse> {
      s.requests.push(req);
      if (s.inFlight > 0) s.overlapped = true;
      s.inFlight++;
      await new Promise((r) => setTimeout(r, 1));
      s.inFlight--;
      if (s.failNext && s.failNext.op === req.op) {
        const code = s.failNext.code;
        s.failNext = null;
        throw new FakeApiError(code);
      }
      switch (req.op) {
        case "open":
          s.sessions++;
          return {
            op: "open",
            sessionId: `s${s.sessions}`,
            answer: req.offer ? { type: "answer", sdp: "sfu-answer" } : null,
            ...s.list(),
          };
        case "publish":
        case "unpublish":
          return { op: req.op, answer: { type: "answer", sdp: "sfu-answer" } };
        case "subscribe": {
          if (s.failTracks) {
            s.failTracks = false;
            return {
              op: "subscribe",
              offer: null,
              tracks: req.tracks.map((t) => ({ ...t, mid: null, error: "media_server" })),
            };
          }
          const tracks = req.tracks.map((t) => ({ ...t, mid: String(s.nextMid++) }));
          return {
            op: "subscribe",
            offer: { type: "offer", sdp: `sfu-offer:${tracks.map((t) => t.mid).join(",")}` },
            tracks,
          };
        }
        case "state":
          if (req.hand !== undefined && (s.marks[s.me]?.hand ?? null) !== req.hand) {
            s.marks = { ...s.marks, [s.me]: { hand: req.hand } };
            s.version++;
          }
          return { op: "state", ...s.list() };
        default:
          return { op: req.op } as MediaResponse;
      }
    },
    ops: () => s.requests.map((r) => r.op),
  };
  return s;
}

/**
 * Marks as the call's media list carries them, and what every device shows; the web's and the phone's tests run all
 * of them.
 */
export const MARK_SCENARIOS: {
  name: string;
  identity: string;
  sfu: Partial<CallMarks>;
  shows: CallMarks;
}[] = [
  {
    name: "a person's raised hand",
    identity: "u:ana",
    sfu: { hand: 1_765_000_000_000 },
    shows: { hand: 1_765_000_000_000, quiet: false, screen: false, camera: true, scene: null },
  },
  {
    name: "a person's hand back down",
    identity: "u:ana",
    sfu: { hand: null },
    shows: { hand: null, quiet: false, screen: false, camera: true, scene: null },
  },
  {
    name: "an agent quieted from its tile's menu",
    identity: "a:ada",
    sfu: { hand: null, quiet: true, screen: false, camera: true, scene: null },
    shows: { hand: null, quiet: true, screen: false, camera: true, scene: null },
  },
  {
    name: "an agent with its hand up, showing its computer's screen",
    identity: "a:ada",
    sfu: { hand: 1_765_000_000_500, quiet: false, screen: true, camera: true, scene: null },
    shows: { hand: 1_765_000_000_500, quiet: false, screen: true, camera: true, scene: null },
  },
  {
    name: "an agent's camera turned off, in the room it moved to",
    identity: "a:ada",
    sfu: { hand: null, quiet: false, screen: false, camera: false, scene: "cabin" },
    shows: { hand: null, quiet: false, screen: false, camera: false, scene: "cabin" },
  },
  {
    name: "an agent with nothing to show",
    identity: "a:ada",
    sfu: {},
    shows: { hand: null, quiet: false, screen: false, camera: true, scene: null },
  },
];
