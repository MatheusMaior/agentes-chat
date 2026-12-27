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
  /** What `getStats` reports (an `RTCStatsReport`'s values). */
  stats: Record<string, unknown>[] = [];
  transceivers: (SfuTransceiver<T> & { mid: string | null; stopped: boolean; sent: T | null })[] = [];
  /** The ICE candidates found so far (`foundRoute`), kept in every later description as a browser does. */
  private routes = "";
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
    this.localDescription = { type: d.type, sdp: `${d.sdp ?? ""}${this.routes}` };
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
  async getStats() {
    return new Map(this.stats.map((s, i) => [String(i), s]));
  }
  setConfiguration(configuration: unknown) {
    this.configured.push(configuration);
  }
  private emit(type: string) {
    for (const cb of this.listeners.get(type) ?? []) cb();
  }
  setConnection(state: string) {
    this.connectionState = state;
    this.emit("connectionstatechange");
  }
  /** One more ICE candidate found, of type `typ`. */
  foundRoute(typ: "host" | "srflx" | "relay") {
    const line = `\r\na=candidate:1 1 udp 1 192.0.2.1 9 typ ${typ}`;
    this.routes += line;
    if (this.localDescription) this.localDescription.sdp += line;
    this.emit("icecandidate");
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
    failNext: null as null | { op: string; code: string; params?: Record<string, unknown> },
    /** The next subscribe's tracks fail on the media server (a track it doesn't know yet). */
    failTracks: false,
    /** Who this device is: its state's hand and weak connection become its marks, its published tracks join the list. */
    me: "u:me",
    /** A state sets my microphone's mute from its `mic`, as the media server does. */
    stateMutes: false,
    /** Tracks of mine the next open leaves out of the list, as if the media server lost them. */
    dropOnOpen: [] as CallTrack["name"][],
    mids: new Map<string, CallTrack["name"]>(),
    publish(tracks: { mid: string; name: CallTrack["name"]; layers?: CallTrack["layers"] }[]) {
      for (const t of tracks) {
        s.mids.set(t.mid, t.name);
        s.tracks = s.tracks.filter((x) => !(x.identity === s.me && x.name === t.name));
        s.tracks.push({ identity: s.me, name: t.name, gen: s.version, muted: false, layers: t.layers ?? [] });
      }
    },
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
        const { code, params } = s.failNext;
        s.failNext = null;
        throw Object.assign(new FakeApiError(code), { params });
      }
      switch (req.op) {
        case "open":
          s.sessions++;
          s.tracks = s.tracks.filter((t) => t.identity !== s.me);
          s.publish((req.tracks ?? []).filter((t) => !s.dropOnOpen.includes(t.name)));
          s.dropOnOpen = [];
          return {
            op: "open",
            sessionId: `s${s.sessions}`,
            answer: req.offer ? { type: "answer", sdp: "sfu-answer" } : null,
            ...s.list(),
          };
        case "publish":
          s.publish(req.tracks);
          return { op: req.op, answer: { type: "answer", sdp: "sfu-answer" } };
        case "unpublish": {
          const names = req.mids.flatMap((mid) => s.mids.get(mid) ?? []);
          s.tracks = s.tracks.filter((t) => !(t.identity === s.me && names.includes(t.name)));
          return { op: req.op, answer: { type: "answer", sdp: "sfu-answer" } };
        }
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
        case "state": {
          const myMic = s.stateMutes ? s.tracks.find((t) => t.identity === s.me && t.name === "mic") : undefined;
          if (myMic && myMic.muted === req.mic) {
            myMic.muted = !req.mic;
            s.version++;
          }
          const was = s.marks[s.me];
          const hand = req.hand === undefined ? (was?.hand ?? null) : req.hand;
          if ((was?.hand ?? null) !== hand || (was?.weak ?? false) !== (req.weak ?? false)) {
            s.marks = { ...s.marks, [s.me]: { hand, ...(req.weak ? { weak: true } : {}) } };
            s.version++;
          }
          return { op: "state", ...s.list() };
        }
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
    shows: { hand: 1_765_000_000_000, weak: false, quiet: false, screen: false, camera: true, scene: null },
  },
  {
    name: "a person on a weak connection, their hand still up",
    identity: "u:ana",
    sfu: { hand: 1_765_000_000_000, weak: true },
    shows: { hand: 1_765_000_000_000, weak: true, quiet: false, screen: false, camera: true, scene: null },
  },
  {
    name: "an agent marked weak: its connection is the service's own, so no tile says it",
    identity: "a:ada",
    sfu: { weak: true },
    shows: { hand: null, weak: true, quiet: false, screen: false, camera: true, scene: null },
  },
  {
    name: "a person's hand back down",
    identity: "u:ana",
    sfu: { hand: null },
    shows: { hand: null, weak: false, quiet: false, screen: false, camera: true, scene: null },
  },
  {
    name: "an agent quieted from its tile's menu",
    identity: "a:ada",
    sfu: { hand: null, quiet: true, screen: false, camera: true, scene: null },
    shows: { hand: null, weak: false, quiet: true, screen: false, camera: true, scene: null },
  },
  {
    name: "an agent with its hand up, showing its computer's screen",
    identity: "a:ada",
    sfu: { hand: 1_765_000_000_500, quiet: false, screen: true, camera: true, scene: null },
    shows: { hand: 1_765_000_000_500, weak: false, quiet: false, screen: true, camera: true, scene: null },
  },
  {
    name: "an agent's camera turned off, in the room it moved to",
    identity: "a:ada",
    sfu: { hand: null, quiet: false, screen: false, camera: false, scene: "cabin" },
    shows: { hand: null, weak: false, quiet: false, screen: false, camera: false, scene: "cabin" },
  },
  {
    name: "an agent with nothing to show",
    identity: "a:ada",
    sfu: {},
    shows: { hand: null, weak: false, quiet: false, screen: false, camera: true, scene: null },
  },
];
