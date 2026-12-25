import { afterEach, beforeAll, describe, expect, mock, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CallTrack } from "@agenteschat/client";
import { FakePeer, fakeSfuServer, MARK_SCENARIOS } from "@agenteschat/client/calls/testing";
import { LINK_EVERY_MS } from "@agenteschat/client/lib/call-audio";
import { CALL_BACKGROUND_KEY, type CallBackground } from "@agenteschat/client/lib/call-backgrounds";
import type { FaceEvent } from "@agenteschat/client/lib/call-faces";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { type CallMedia, CallMediaError, type CallMediaHandlers, type CallMediaOptions } from "../src/calls/media";
import { connectSfu, OPEN_LIMIT_MS } from "../src/calls/media-sfu";

import { pageSight } from "./unseen";

class FakeMediaTrack {
  enabled = true;
  stopped = false;
  readyState: "live" | "ended" = "live";
  contentHint = "";
  private ended = new Set<() => void>();
  constructor(
    readonly kind: string,
    readonly id: string,
    readonly deviceId = "",
  ) {}
  clone() {
    return newTrack(this.kind, `${this.id}-copy`);
  }
  getSettings() {
    return { deviceId: this.deviceId, groupId: this.deviceId };
  }
  stop() {
    this.stopped = true;
    this.readyState = "ended";
  }
  addEventListener(_type: "ended", cb: () => void) {
    this.ended.add(cb);
  }
  end() {
    this.readyState = "ended";
    for (const cb of this.ended) cb();
  }
}

class FakeStream {
  constructor(readonly tracks: FakeMediaTrack[]) {}
  getAudioTracks() {
    return this.tracks.filter((t) => t.kind === "audio");
  }
  getVideoTracks() {
    return this.tracks.filter((t) => t.kind === "video");
  }
}

/** Each cut-out started on my camera (the real one needs WebGL); `ready` holds the next one's first picture. */
let cutouts: { camera: string; track: FakeMediaTrack; stopped: boolean; switched: string[] }[] = [];
let cutoutReady: Promise<void> = Promise.resolve();
let cutoutFails = false;
mock.module("../src/calls/backgrounds", () => ({
  startCutout: async (camera: FakeMediaTrack, background: CallBackground) => {
    if (cutoutFails) throw new Error("no WebGL");
    await cutoutReady;
    const c = {
      camera: camera.id,
      track: newTrack("video", `${background.id}-on-${camera.id}-${cutouts.length}`),
      stopped: false,
      switched: [] as string[],
    };
    cutouts.push(c);
    return {
      track: c.track,
      kind: background.kind,
      switchTo: async (next: CallBackground) => void c.switched.push(next.id),
      stop: async () => {
        c.stopped = true;
      },
    };
  },
}));

/** Strong suppression's filter: the microphone it filters, by id. */
let filtered: string[] = [];
/** Strong suppression can't start on this device (its audio worklet fails). */
let noiseFails = false;
/** My camera's preview while it is off in the call: its own track, of another device after `setDevice`. */
mock.module("../src/calls/camera-preview", () => ({
  openCameraPreview: async () => {
    let track = newTrack("video", "preview-camera");
    return {
      plain: () => track,
      setBackground: async () => {},
      setDevice: async (id: string) => {
        track = newTrack("video", `preview-${id}`);
      },
      stop: () => track.stop(),
    };
  },
}));
mock.module("../src/calls/noise", () => ({
  startNoiseFilter: async (raw: FakeMediaTrack) => {
    if (noiseFails) throw new Error("no audio worklet");
    filtered.push(raw.id);
    const track = newTrack("audio", `filtered-${raw.id}`);
    return { track, stop: () => track.stop() };
  },
}));

let peers: FakePeer<FakeMediaTrack>[] = [];
let micDenied = false;
/** Microphones that are there but won't start. */
let brokenMics: string[] = [];
let mics = 0;
const deviceListeners = new Set<() => void>();
let devices: { kind: string; deviceId: string; groupId: string }[] = [];
let micAsked: unknown[] = [];
let screenAsked: unknown[] = [];
let made: FakeMediaTrack[] = [];
const newTrack = (kind: string, id: string, deviceId = "") => {
  const t = new FakeMediaTrack(kind, id, deviceId);
  made.push(t);
  return t;
};

beforeAll(() => {
  const g = globalThis as Record<string, unknown>;
  g.RTCPeerConnection = class extends FakePeer<FakeMediaTrack> {
    constructor() {
      super((id) => new FakeMediaTrack(id.endsWith("0") ? "audio" : "video", id));
      peers.push(this);
    }
  };
  g.MediaStream = FakeStream;
  g.AudioContext = undefined;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async (c: { audio?: { deviceId?: string }; video?: unknown }) => {
        if (c.audio) micAsked.push(c.audio);
        if (c.audio && micDenied) throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
        const device = c.audio?.deviceId ?? "system";
        if (c.audio && brokenMics.includes(device))
          throw Object.assign(new Error("busy"), { name: "NotReadableError" });
        return new FakeStream([
          c.audio ? newTrack("audio", mics++ ? `my-mic-${mics}` : "my-mic", device) : newTrack("video", "my-camera"),
        ]);
      },
      enumerateDevices: async () => devices,
      addEventListener: (_: string, cb: () => void) => deviceListeners.add(cb),
      removeEventListener: (_: string, cb: () => void) => deviceListeners.delete(cb),
      getDisplayMedia: async (c: unknown) => {
        screenAsked.push(c);
        return new FakeStream([newTrack("video", "my-screen")]);
      },
    },
  });
  HTMLMediaElement.prototype.play = () => Promise.resolve();
  // The page's own MediaStream check would refuse the fake streams.
  Object.defineProperty(HTMLMediaElement.prototype, "srcObject", {
    configurable: true,
    get(this: { _src?: unknown }) {
      return this._src ?? null;
    },
    set(this: { _src?: unknown }, value: unknown) {
      this._src = value;
    },
  });
});

afterEach(() => {
  peers = [];
  made = [];
  micDenied = false;
  micAsked = [];
  screenAsked = [];
  brokenMics = [];
  mics = 0;
  filtered = [];
  noiseFails = false;
  devices = [];
  deviceListeners.clear();
  cutouts = [];
  cutoutReady = Promise.resolve();
  cutoutFails = false;
  localStorage.clear();
  document.body.innerHTML = "";
});

const realTimeout = globalThis.setTimeout;
const settle = () => new Promise((r) => setTimeout(r, 30));
/** Up to 3 s for `done`: a microphone that won't start is tried again after a growing wait. */
const until = async (done: () => boolean) => {
  for (let waited = 0; !done() && waited < 3000; waited += 50) await new Promise((r) => setTimeout(r, 50));
};
const ME = "u:me";
const mic = (identity: string, gen = 1): CallTrack => ({ identity, name: "mic", gen, muted: false, layers: [] });

async function join(tracks: CallTrack[], options: Partial<CallMediaOptions> = {}) {
  const server = fakeSfuServer(tracks);
  const seen = {
    members: [] as CallMember[],
    faces: [] as [string, FaceEvent][],
    captions: [] as string[],
    status: [] as string[],
    backgroundFailed: 0,
    micOff: 0,
    noiseFellBack: 0,
    videoEnded: [] as string[],
    micTrouble: [] as unknown[],
    link: [] as { poor: boolean; cameraStuck: boolean }[],
  };
  let push: (event: { type: string }) => void = () => {};
  const on: CallMediaHandlers = {
    members: (list) => {
      seen.members = list;
    },
    face: (who, e) => void seen.faces.push([who, e]),
    caption: (c) => void seen.captions.push(c.text),
    status: (s) => void seen.status.push(s),
    speaking: () => {},
    micOff: () => {
      seen.micOff++;
    },
    backgroundFailed: () => {
      seen.backgroundFailed++;
    },
    mutedSpeech: () => {},
    micTrouble: (trouble) => void seen.micTrouble.push(trouble),
    noiseFellBack: () => {
      seen.noiseFellBack++;
    },
    videoEnded: (source) => void seen.videoEnded.push(source),
    link: (l) => void seen.link.push(l),
  };
  const media: CallMedia = await connectSfu(
    { kind: "sfu", iceServers: [{ urls: "stun:stun.example.com" }], expiresAt: "2030-01-01T00:00:00Z" },
    {
      on,
      callId: "call-1",
      identity: ME,
      media: server.media,
      events: (listener) => {
        push = listener;
        return () => {
          push = () => {};
        };
      },
      ...options,
    },
  );
  await settle();
  const event = (e: Record<string, unknown>) => push({ callId: "call-1", ...e } as unknown as { type: string });
  return { server, seen, media, event };
}

const byId = (members: CallMember[]) => Object.fromEntries(members.map((m) => [m.identity, m]));

describe("call media through the forwarding unit (web)", () => {
  test("joins with my mic, lists me first, and plays everyone else's voice", async () => {
    const { server, seen, media } = await join([mic(ME), mic("u:bo"), mic("a:ada")]);
    expect(server.requests[0]).toMatchObject({ op: "open", tracks: [{ name: "mic" }] });
    expect(seen.members.map((m) => m.identity)).toEqual([ME, "u:bo", "a:ada"]);
    expect(byId(seen.members)["a:ada"]).toMatchObject({
      kind: "agent",
      micOn: true,
      activity: "listening",
      voice: "on",
    });
    // Who is there is known before their sound arrives, by more than the join's own wait on a busy machine.
    await until(() => document.querySelectorAll("audio").length === 2);
    expect(document.querySelectorAll("audio").length).toBe(2);
    media.disconnect();
    await settle();
    expect(document.querySelectorAll("audio").length).toBe(0);
    expect(made.find((t) => t.id === "my-mic")?.stopped).toBe(true);
    expect(server.requests.at(-1)).toEqual({ op: "close", sessionId: "s1" });
  });

  test("my mic asks for echo cancellation, gain, noise suppression and voice isolation, on the kept device too", async () => {
    const { media } = await join([mic(ME)]);
    await media.setDevice?.("audioinput", "desk-mic");
    const all = { echoCancellation: true, autoGainControl: true, noiseSuppression: true, voiceIsolation: true };
    expect(micAsked).toEqual([all, { ...all, deviceId: "desk-mic" }]);
    media.disconnect();
  });

  test("the microphone already opening goes out as it is; one that is no longer my choice closes and mine opens", async () => {
    const early = (input: string | null) => {
      const track = newTrack("audio", `early-${input}`);
      return {
        track,
        mic: { input, noise: "standard" as const, track: Promise.resolve(track as unknown as MediaStreamTrack) },
      };
    };
    const same = early(null);
    const first = await join([], { mic: same.mic });
    expect(peers[0]?.transceivers[0]?.sent).toBe(same.track);
    expect(micAsked).toEqual([]);
    first.media.disconnect();
    expect(same.track.stopped).toBe(true);
    const other = early("old-mic");
    const second = await join([], { mic: other.mic });
    expect(other.track.stopped).toBe(true);
    expect(peers[1]?.transceivers[0]?.sent?.id).toBe("my-mic");
    second.media.disconnect();
  });

  test("another meeting's sound goes out as it is, whatever suppression this device keeps for a person", async () => {
    localStorage.setItem("agentes.call.audio", JSON.stringify({ noise: "strong" }));
    const { media } = await join([mic(ME)], { rawSound: true });
    expect(micAsked).toEqual([
      { echoCancellation: false, autoGainControl: false, noiseSuppression: false, voiceIsolation: false },
    ]);
    expect(filtered).toEqual([]);
    media.disconnect();
  });

  test("another microphone swaps in place with no new offer; one that won't start leaves the system's, never a dead one", async () => {
    const { server, media } = await join([]);
    const asked = server.requests.length;
    await media.setDevice?.("audioinput", "desk-mic");
    expect(peers[0]?.transceivers[0]?.sent?.id).toBe("my-mic-2");
    expect(made.find((t) => t.id === "my-mic")?.stopped).toBe(true);
    brokenMics = ["usb-mic"];
    await expect(media.setDevice?.("audioinput", "usb-mic")).rejects.toEqual(new CallMediaError("device"));
    const sent = peers[0]?.transceivers[0]?.sent;
    expect(sent?.deviceId).toBe("system");
    expect(sent?.stopped).toBe(false);
    expect(server.requests.slice(asked).filter((r) => r.op === "publish" || r.op === "unpublish")).toEqual([]);
    media.disconnect();
  });

  test("a microphone unplugged moves the call to the system's by itself; no microphone at all turns it off", async () => {
    const { seen, media } = await join([]);
    await media.setDevice?.("audioinput", "headset");
    const headset = peers[0]?.transceivers[0]?.sent;
    expect(headset?.deviceId).toBe("headset");
    brokenMics = ["headset"];
    headset?.end();
    await settle();
    expect(peers[0]?.transceivers[0]?.sent?.deviceId).toBe("system");
    expect(headset?.stopped).toBe(true);
    // Gone from the list without its track ending: the same.
    const now = peers[0]?.transceivers[0]?.sent;
    devices = [{ kind: "audioinput", deviceId: "other", groupId: "other" }];
    brokenMics = ["headset", "system"];
    for (const cb of deviceListeners) cb();
    await until(() => seen.micOff > 0);
    expect(seen.micOff).toBe(1);
    expect(peers[0]?.transceivers[0]?.sent).toBe(now);
    media.disconnect();
  });

  test("the only microphone unplugged and plugged back: it opens again, muted until I turn it on", async () => {
    const { seen, media } = await join([]);
    await media.setDevice?.("audioinput", "headset");
    const sent = () => peers[0]?.transceivers[0]?.sent;
    // Nothing else to move to: off.
    brokenMics = ["headset", "system"];
    sent()?.end();
    await until(() => seen.micOff > 0);
    expect(seen.micOff).toBe(1);
    // Back with the same id: turned on, a new track goes out, not the dead one.
    brokenMics = [];
    await media.setMic(true);
    expect(sent()?.readyState).toBe("live");
    expect(sent()?.deviceId).toBe("headset");
    expect(sent()?.enabled).toBe(true);
    // Lost again, then plugged back while off: it opens by itself, still muted, and turns on when asked.
    brokenMics = ["headset", "system"];
    sent()?.end();
    await until(() => seen.micOff > 1);
    expect(seen.micOff).toBe(2);
    brokenMics = [];
    devices = [{ kind: "audioinput", deviceId: "headset", groupId: "headset" }];
    for (const cb of deviceListeners) cb();
    await settle();
    expect(sent()?.readyState).toBe("live");
    expect(sent()?.enabled).toBe(false);
    await media.setMic(true);
    expect(sent()?.enabled).toBe(true);
    media.disconnect();
  });

  test("on the system's microphone, a device unplugged opens it again, tried again while the system still switches", async () => {
    const { seen, media } = await join([]);
    const sent = () => peers[0]?.transceivers[0]?.sent;
    const first = sent();
    // The browser still names the same default device, and the first try to open it fails mid-switch.
    devices = [{ kind: "audioinput", deviceId: "system", groupId: "system" }];
    brokenMics = ["system"];
    for (const cb of deviceListeners) cb();
    await settle();
    expect(sent()).toBe(first);
    brokenMics = [];
    await until(() => sent() !== first);
    expect(sent()?.readyState).toBe("live");
    expect(first?.stopped).toBe(true);
    expect(seen.micOff).toBe(0);
    // A camera plugged in leaves the microphones as they were: the one sending stays.
    const reopened = sent();
    const asked = micAsked.length;
    devices = [...devices, { kind: "videoinput", deviceId: "cam", groupId: "cam" }];
    for (const cb of deviceListeners) cb();
    await settle();
    expect(sent()).toBe(reopened);
    expect(micAsked.length).toBe(asked);
    media.disconnect();
  });

  test("devices that change while a microphone is still opening open it once more: that one may be the one unplugged", async () => {
    const { media } = await join([]);
    const { getUserMedia } = navigator.mediaDevices;
    let open = () => {};
    const slow = new Promise<void>((resolve) => {
      open = resolve;
    });
    navigator.mediaDevices.getUserMedia = async (c) => {
      const stream = await getUserMedia(c);
      await slow;
      return stream;
    };
    try {
      const sent = () => peers[0]?.transceivers[0]?.sent;
      sent()?.end();
      await settle();
      // Asked for before the system had switched: the old default.
      const stale = made.at(-1);
      devices = [{ kind: "audioinput", deviceId: "built-in", groupId: "built-in" }];
      for (const cb of deviceListeners) cb();
      const picked = media.setDevice?.("audioinput", "built-in");
      await settle();
      open();
      await picked;
      expect(stale?.stopped).toBe(true);
      expect(sent()?.deviceId).toBe("built-in");
      expect(sent()?.readyState).toBe("live");
    } finally {
      navigator.mediaDevices.getUserMedia = getUserMedia;
      media.disconnect();
    }
  });

  test("strong suppression sends my microphone filtered; off asks for no noise filter", async () => {
    const { media } = await join([]);
    await media.setNoise?.("strong");
    expect(filtered).toEqual(["my-mic-2"]);
    expect(peers[0]?.transceivers[0]?.sent?.id).toBe("filtered-my-mic-2");
    await media.setMic(false);
    expect(made.find((t) => t.id === "my-mic-2")?.enabled).toBe(false);
    await media.setNoise?.("off");
    expect(micAsked.at(-1)).toMatchObject({ noiseSuppression: false, voiceIsolation: false, echoCancellation: true });
    expect(peers[0]?.transceivers[0]?.sent?.id).toBe("my-mic-3");
    expect(peers[0]?.transceivers[0]?.sent?.enabled).toBe(false);
    expect(made.find((t) => t.id === "filtered-my-mic-2")?.stopped).toBe(true);
    media.disconnect();
  });

  test("strong suppression kept from before that can't start sends my microphone plain and says so once", async () => {
    noiseFails = true;
    localStorage.setItem("agentes.call.audio", JSON.stringify({ noise: "strong" }));
    const { seen, media } = await join([]);
    expect(seen.noiseFellBack).toBe(1);
    expect(peers[0]?.transceivers[0]?.sent?.id).toBe("my-mic");
    // The microphone opened again (another device picked): standard now, nothing tried or said again.
    await media.setDevice?.("audioinput", "desk-mic");
    expect(seen.noiseFellBack).toBe(1);
    expect(micAsked.at(-1)).toMatchObject({ noiseSuppression: true, deviceId: "desk-mic" });
    // Picked again on purpose: tried again, and said again when it fails again.
    await media.setNoise?.("strong");
    expect(seen.noiseFellBack).toBe(2);
    expect(peers[0]?.transceivers[0]?.sent?.id).toBe("my-mic-3");
    media.disconnect();
  });

  test(
    "my camera that sends nothing says so to me; someone's camera that brings no frames is asked for again once",
    async () => {
      const { server, seen, media, event } = await join([mic("u:bo")]);
      server.tracks.push({ identity: "u:bo", name: "camera", gen: 1, muted: false, layers: ["h"] });
      server.version++;
      event({ type: "call.media", list: server.list() });
      await settle();
      const el = document.createElement("video");
      media.attachVideo("u:bo", "camera", el);
      await media.setCamera(true);
      await settle();
      const peer = peers[0];
      if (!peer) throw new Error("no peer");
      const bo = (el.srcObject as unknown as FakeStream).tracks[0]?.id;
      peer.stats = [
        { type: "media-source", id: "ms1", trackIdentifier: "my-camera" },
        { type: "outbound-rtp", kind: "video", mediaSourceId: "ms1", bytesSent: 5000 },
        { type: "inbound-rtp", kind: "video", trackIdentifier: bo, framesDecoded: 10 },
      ];
      const asked = server.requests.length;
      await new Promise((r) => setTimeout(r, 2000 * 4 + 300));
      expect(seen.link.at(-1)).toEqual({ poor: false, cameraStuck: true });
      expect(server.requests.slice(asked).map((r) => r.op)).toEqual(["unsubscribe", "subscribe", "answer"]);
      media.disconnect();
    },
    { timeout: 15_000 },
  );

  test("someone whose connection dropped shows as reconnecting for me, and an agent that says nothing never does", async () => {
    const { seen, media } = await join([mic("u:bo"), mic("a:ada")]);
    const peer = peers[0];
    if (!peer) throw new Error("no peer");
    const ids = [...document.querySelectorAll("audio")].map(
      (el) => (el.srcObject as unknown as FakeStream).tracks[0]?.id,
    );
    let packets = 0;
    let arrived = 0;
    let dropped = false;
    peer.getStats = async () => {
      arrived += 100;
      if (!dropped) packets += 100;
      const voice = (trackIdentifier: string | undefined, packetsReceived: number) => ({
        type: "inbound-rtp",
        kind: "audio",
        trackIdentifier,
        packetsReceived,
      });
      const stats = [
        { type: "candidate-pair", id: "cp", bytesReceived: arrived },
        voice(ids[0], packets),
        // An agent sends nothing while it is silent, after it spoke.
        voice(ids[1], packets),
      ];
      return new Map(stats.map((s, i) => [String(i), s]));
    };
    const away = () => byId(seen.members)["u:bo"]?.reconnecting;
    const upTo = async (done: () => boolean) => {
      for (let waited = 0; !done() && waited < 9000; waited += 100) await new Promise((r) => setTimeout(r, 100));
    };
    await new Promise((r) => setTimeout(r, 4300));
    expect(away()).toBeFalsy();
    dropped = true;
    await upTo(() => away() === true);
    expect(away()).toBe(true);
    expect(byId(seen.members)["a:ada"]?.reconnecting).toBeFalsy();
    dropped = false;
    await upTo(() => away() === false);
    expect(away()).toBe(false);
    media.disconnect();
  }, 25_000);

  test("faces, captions and activity come from agents only", async () => {
    const { seen, media, event } = await join([mic("a:ada")]);
    event({
      type: "call.room",
      events: [
        { from: "a:ada", kind: "face", face: { k: "nod", amp: 0.2 } },
        { from: "u:bo", kind: "face", face: { k: "nod", amp: 0.2 } },
        { from: "u:bo", kind: "caption", caption: { id: "c0", speaker: "a:ada", text: "Fake words", final: true } },
        { from: "a:ada", kind: "caption", caption: { id: "c1", speaker: "a:ada", text: "Hello", final: true } },
        { from: "a:ada", kind: "activity", activity: "thinking" },
      ],
    });
    event({
      type: "call.room",
      callId: "another-call",
      events: [{ from: "a:ada", kind: "activity", activity: "speaking" }],
    });
    expect(seen.faces).toEqual([["a:ada", { k: "nod", amp: 0.2 }]]);
    expect(seen.captions).toEqual(["Hello"]);
    expect(byId(seen.members)["a:ada"]?.activity).toBe("thinking");
    media.disconnect();
  });

  test("a camera that comes on shows in its tile at the tile's layer, and stops when the tile goes", async () => {
    const { server, seen, media, event } = await join([mic("u:bo")]);
    server.tracks.push({ identity: "u:bo", name: "camera", gen: 1, muted: false, layers: ["q", "h", "f"] });
    server.version++;
    event({ type: "call.media", list: server.list() });
    await settle();
    expect(byId(seen.members)["u:bo"]?.cameraOn).toBe(true);
    const el = document.createElement("video");
    const detach = media.attachVideo("u:bo", "camera", el);
    await settle();
    expect(server.requests.find((r) => r.op === "subscribe" && r.tracks[0]?.name === "camera")).toMatchObject({
      tracks: [{ identity: "u:bo", name: "camera", layer: "h" }],
    });
    expect((el.srcObject as unknown as FakeStream | null)?.tracks[0]?.id).toBe("track-101");
    detach();
    await settle();
    expect(server.requests.at(-1)).toEqual({ op: "unsubscribe", sessionId: "s1", mids: ["101"] });
    expect(el.srcObject).toBeNull();
    media.disconnect();
  });

  test("a shared screen zoomed in comes at its full size whatever its tile's, and at its tile's own again after", async () => {
    const { server, media } = await join([
      mic("u:bo"),
      { identity: "u:bo", name: "screen", gen: 1, muted: false, layers: ["h", "f"] },
    ]);
    const el = document.createElement("video");
    Object.defineProperty(el, "clientWidth", { value: 420 });
    const detach = media.attachVideo("u:bo", "screen", el);
    await settle();
    const layers = () => server.requests.flatMap((r) => (r.op === "layer" ? [r.layer] : []));
    el.setAttribute("data-zoomed", "true");
    await settle();
    expect(layers()).toEqual(["f"]);
    el.removeAttribute("data-zoomed");
    await settle();
    expect(layers()).toEqual(["f", "h"]);
    detach();
    // Shown again while zoomed, it is asked for at its full size at once.
    el.setAttribute("data-zoomed", "true");
    media.attachVideo("u:bo", "screen", el);
    await settle();
    expect(layers()).toEqual(["f", "h", "f"]);
    media.disconnect();
  });

  test("a camera nobody sees stops streaming over its last picture, and streams again once seen", async () => {
    const page = pageSight();
    try {
      const { server, media } = await join([
        mic("u:bo"),
        { identity: "u:bo", name: "camera", gen: 1, muted: false, layers: ["q", "h", "f"] },
      ]);
      const el = document.createElement("video");
      document.body.append(el);
      const detach = media.attachVideo("u:bo", "camera", el);
      await settle();
      const shown = el.srcObject;
      expect(shown).not.toBeNull();
      const asked = server.requests.length;
      const since = () => server.requests.slice(asked).map((r) => r.op);
      await page.hide();
      await settle();
      expect(since()).toEqual(["unsubscribe"]);
      expect(el.srcObject).toBe(shown);
      page.see();
      await settle();
      expect(since()).toEqual(["unsubscribe", "subscribe", "answer"]);
      expect(el.srcObject).not.toBe(shown);
      expect(el.srcObject).not.toBeNull();
      detach();
      media.disconnect();
    } finally {
      page.restore();
    }
  });

  test("mute keeps the track and tells the others; the camera publishes three layers and goes away when off", async () => {
    const { server, seen, media } = await join([]);
    await media.setMic(false);
    expect(made.find((t) => t.id === "my-mic")?.enabled).toBe(false);
    await settle();
    expect(server.requests.at(-1)).toMatchObject({ op: "state", mic: false, camera: false, screen: false });
    expect(byId(seen.members)[ME]?.micOn).toBe(false);
    await media.setCamera(true);
    expect(server.requests.find((r) => r.op === "publish")).toMatchObject({
      tracks: [{ name: "camera", layers: ["q", "h", "f"] }],
    });
    expect(byId(seen.members)[ME]?.cameraOn).toBe(true);
    await media.setCamera(false);
    expect(made.find((t) => t.id === "my-camera")?.stopped).toBe(true);
    expect(server.requests.at(-1)).toMatchObject({ op: "unpublish" });
    media.disconnect();
  });

  test("an owner or admin muting me for everyone turns my microphone off here, once", async () => {
    const { server, seen, media, event } = await join([]);
    expect(byId(seen.members)[ME]?.micOn).toBe(true);
    const mine = server.tracks.find((t) => t.identity === ME && t.name === "mic");
    if (!mine) throw new Error("no mic in the room");
    mine.muted = true;
    server.version++;
    event({ type: "call.media", list: server.list() });
    await settle();
    expect(seen.micOff).toBe(1);
    expect(made.find((t) => t.id === "my-mic")?.enabled).toBe(false);
    expect(byId(seen.members)[ME]?.micOn).toBe(false);
    expect(server.requests.at(-1)).toMatchObject({ op: "state", mic: false });
    // Still muted in the next list: nothing more. Turned back on by me, it stays on.
    server.version++;
    event({ type: "call.media", list: server.list() });
    await settle();
    expect(seen.micOff).toBe(1);
    mine.muted = false;
    await media.setMic(true);
    server.version++;
    event({ type: "call.media", list: server.list() });
    await settle();
    expect(made.find((t) => t.id === "my-mic")?.enabled).toBe(true);
    expect(seen.micOff).toBe(1);
    media.disconnect();
  });

  test("my own mute and unmute a moment apart leave my microphone on: the mute's answer is no owner's mute", async () => {
    const { server, seen, media } = await join([]);
    server.stateMutes = true;
    await media.setMic(false);
    await media.setMic(true);
    await settle();
    expect(seen.micOff).toBe(0);
    expect(made.find((t) => t.id === "my-mic")?.enabled).toBe(true);
    expect(server.requests.at(-1)).toMatchObject({ op: "state", mic: true });
    expect(byId(seen.members)[ME]?.micOn).toBe(true);
    media.disconnect();
  });

  test("an owner's mute that lands while my raised hand is on its way still turns my microphone off", async () => {
    const { server, seen, media, event } = await join([]);
    server.stateMutes = true;
    const mine = server.tracks.find((t) => t.identity === ME && t.name === "mic");
    if (!mine) throw new Error("no mic in the room");
    await media.setHand(true);
    mine.muted = true;
    server.version++;
    event({ type: "call.media", list: server.list() });
    await settle();
    expect(seen.micOff).toBe(1);
    expect(made.find((t) => t.id === "my-mic")?.enabled).toBe(false);
    expect(server.requests.at(-1)).toMatchObject({ op: "state", mic: false });
    expect(mine.muted).toBe(true);
    media.disconnect();
  });

  test("a shared screen is captured at 1080p and 15 frames a second at most", async () => {
    const { media } = await join([]);
    await media.setScreen(true);
    expect(screenAsked).toEqual([
      { video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { max: 15 } }, audio: false },
    ]);
    media.disconnect();
  });

  test("a screen the browser stops sharing is unpublished, and the call hears it stopped", async () => {
    const { server, seen, media } = await join([]);
    await media.setScreen(true);
    expect(made.find((t) => t.id === "my-screen")?.contentHint).toBe("detail");
    made.find((t) => t.id === "my-screen")?.end();
    await settle();
    expect(server.requests.at(-1)).toMatchObject({ op: "unpublish" });
    expect(seen.videoEnded).toEqual(["screen"]);
    expect(byId(seen.members)[ME]?.screenOn).toBe(false);
    // Stopped from the call's own button: no "stopped by itself".
    await media.setScreen(true);
    await media.setScreen(false);
    expect(seen.videoEnded).toEqual(["screen"]);
    media.disconnect();
  });

  test("a blocked mic still joins, and asking for it again says it is blocked", async () => {
    micDenied = true;
    const { server, media } = await join([]);
    expect(server.requests[0]).toEqual({ op: "open" });
    await expect(media.setMic(true)).rejects.toEqual(new CallMediaError("mic_blocked"));
    micDenied = false;
    await media.setMic(true);
    expect(server.requests.at(-2)).toMatchObject({ op: "publish", tracks: [{ name: "mic" }] });
    media.disconnect();
  });

  test("a join the server refuses is a connect problem, and leaves no mic on", async () => {
    const server = fakeSfuServer();
    server.failNext = { op: "open", code: "call.media_gone" };
    const on = {
      members() {},
      face() {},
      caption() {},
      status() {},
      speaking() {},
      micOff() {},
      backgroundFailed() {},
      mutedSpeech() {},
      noiseFellBack() {},
      videoEnded() {},
      link() {},
      micTrouble() {},
    };
    await expect(
      connectSfu(
        { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" },
        { on, callId: "call-1", identity: ME, media: server.media, events: () => () => {} },
      ),
    ).rejects.toEqual(new CallMediaError("connect"));
    expect(made.find((t) => t.id === "my-mic")?.stopped).toBe(true);
  });

  test("a join the server never answers fails with the limit instead of connecting for good, and leaves no mic on", async () => {
    const wait = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) =>
      realTimeout(run, ms === OPEN_LIMIT_MS ? 0 : ms)) as typeof setTimeout);
    try {
      const joining = connectSfu(
        { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" },
        {
          on: {} as CallMediaHandlers,
          callId: "call-1",
          identity: ME,
          media: () => new Promise(() => {}),
          events: () => () => {},
        },
      );
      const forGood = new Promise((resolve) => realTimeout(resolve, 1000, "still connecting"));
      await expect(Promise.race([joining, forGood])).rejects.toEqual(new CallMediaError("connect"));
      expect(made.find((t) => t.id === "my-mic")?.stopped).toBe(true);
    } finally {
      wait.mockRestore();
    }
  });

  test("left while the server hasn't answered the join, or while the browser opens it: the microphone closes at once", async () => {
    const leaveWhile = async (openMic: Promise<void>) => {
      made = [];
      mics = 0;
      const left = new AbortController();
      const real = navigator.mediaDevices.getUserMedia;
      navigator.mediaDevices.getUserMedia = async (c) => {
        await openMic;
        return real(c);
      };
      const joining = connectSfu(
        { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" },
        {
          on: {} as CallMediaHandlers,
          callId: "call-1",
          identity: ME,
          signal: left.signal,
          media: () => new Promise(() => {}),
          events: () => () => {},
        },
      );
      const failed = joining.then(
        () => null,
        (error) => error,
      );
      await settle();
      navigator.mediaDevices.getUserMedia = real;
      left.abort();
      return { failed };
    };
    const mine = () => made.find((t) => t.id === "my-mic");
    const connecting = await leaveWhile(Promise.resolve());
    expect(mine()?.stopped).toBe(true);
    expect(await connecting.failed).toEqual(new CallMediaError("connect"));
    let allowed = () => {};
    const prompt = await leaveWhile(
      new Promise((resolve) => {
        allowed = resolve;
      }),
    );
    expect(mine()).toBeUndefined();
    allowed();
    expect(await prompt.failed).toEqual(new CallMediaError("connect"));
    expect(mine()?.stopped).toBe(true);
  });
});

/** Someone's tile as the media builds it, from the marks the service keeps. */
async function memberOf(s: (typeof MARK_SCENARIOS)[number]): Promise<CallMember | undefined> {
  const { server, seen, media, event } = await join([mic(s.identity)]);
  server.marks[s.identity] = s.sfu;
  server.version++;
  event({ type: "call.media", list: server.list() });
  media.disconnect();
  return byId(seen.members)[s.identity];
}

describe("my microphone brings nothing", () => {
  /** What every meter reads: the raw level my microphone gives now, and how long (ms) each reading counts as. */
  let heard = 0;
  let clock = 0;
  let step = 1000;
  /** The raw level of each reading in turn, where one level for all isn't enough. */
  let next: (() => number) | null = null;
  const g = globalThis as Record<string, unknown>;
  const RealDate = Date.now;
  afterEach(() => {
    g.AudioContext = undefined;
    Date.now = RealDate;
  });
  const meters = (state: "running" | "suspended") => {
    heard = 0;
    clock = 1_000_000;
    // Each reading counts as a second, so ten of silence pass in half of one.
    step = 1000;
    next = null;
    Date.now = () => clock;
    g.AudioContext = class {
      state = state;
      resume = async () => {};
      close = async () => {};
      createMediaStreamSource = () => ({ connect: () => {} });
      createAnalyser = () => ({
        fftSize: 0,
        getByteTimeDomainData: (b: Uint8Array) => {
          clock += step;
          if (next) heard = next();
          for (let i = 0; i < b.length; i++) b[i] = Math.floor(128 * (1 + (i % 2 ? heard : -heard)));
        },
        getFloatTimeDomainData: (f: Float32Array) => {
          for (let i = 0; i < f.length; i++) f[i] = i % 2 ? heard : -heard;
        },
      });
    };
  };

  test("a live microphone in silence is told, its sound takes that back, and muted it says nothing", async () => {
    meters("running");
    const { seen, media } = await join([mic(ME)]);
    await media.setMic(false);
    await new Promise((r) => setTimeout(r, 1000));
    expect(seen.micTrouble).toEqual([]);
    await media.setMic(true);
    await until(() => seen.micTrouble.length > 0);
    expect(seen.micTrouble).toEqual(["silent"]);
    heard = 0.001;
    await until(() => seen.micTrouble.length > 1);
    expect(seen.micTrouble).toEqual(["silent", null]);
    heard = 0;
    await media.setMic(false);
    await new Promise((r) => setTimeout(r, 1000));
    expect(seen.micTrouble).toEqual(["silent", null]);
    media.disconnect();
  });

  test("speech too faint for the browser's 8-bit samples to tell from the room's noise is still told as faint", async () => {
    meters("running");
    step = 200;
    // A second of the room, then words of five readings with three of the room between them.
    let readings = 0;
    next = () => (++readings > 20 && readings % 8 < 5 ? 0.004 : 0.0002);
    const { seen, media } = await join([mic(ME)]);
    for (let waited = 0; !seen.micTrouble.length && waited < 8000; waited += 50)
      await new Promise((r) => setTimeout(r, 50));
    expect(seen.micTrouble).toEqual(["faint"]);
    media.disconnect();
  }, 10_000);

  test("no warning while the browser hasn't let the page's audio run: that silence is the meter's", async () => {
    meters("suspended");
    const { seen, media } = await join([mic(ME)]);
    await new Promise((r) => setTimeout(r, 1000));
    expect(seen.micTrouble).toEqual([]);
    media.disconnect();
  });
});

describe("a call's marks (web)", () => {
  test.each(MARK_SCENARIOS)("$name", async (s) => {
    const agent = s.identity.startsWith("a:");
    expect(await memberOf(s)).toMatchObject({
      hand: s.shows.hand,
      weak: !agent && s.shows.weak,
      quiet: agent && s.shows.quiet,
      screenOn: agent && s.shows.screen,
      cameraOn: agent && s.shows.camera,
      scene: agent ? s.shows.scene : null,
    });
  });
});

test("my raised hand goes out with my state, for every other device to show, and comes down the same way", async () => {
  const { server, seen, media } = await join([mic(ME)]);
  await media.setHand(true);
  await settle();
  const sent = server.requests.filter((r) => r.op === "state").at(-1);
  const at = sent?.op === "state" ? sent.hand : undefined;
  expect(typeof at).toBe("number");
  expect(byId(seen.members)[ME]?.hand).toBe(at as number);
  expect(server.list().marks?.[ME]).toEqual({ hand: at });
  await media.setHand(false);
  await settle();
  expect(server.requests.filter((r) => r.op === "state").at(-1)).toMatchObject({ hand: null });
  expect(byId(seen.members)[ME]?.hand).toBeNull();
  expect(server.list().marks?.[ME]).toEqual({ hand: null });
  media.disconnect();
});

test("a weak connection: mine goes out beside my hand and never marks my own tile, someone's broken voice marks theirs here", async () => {
  // The connection is read every couple of seconds: here at once.
  const every = globalThis.setInterval;
  globalThis.setInterval = ((run: () => void, ms: number) =>
    every(run, ms === LINK_EVERY_MS ? 10 : ms)) as typeof setInterval;
  try {
    const { server, seen, media } = await join([mic(ME), mic("u:bo"), mic("a:ada")]);
    const [bo, ada] = [...document.querySelectorAll("audio")].map(
      (el) => (el.srcObject as unknown as FakeStream).tracks[0]?.id,
    );
    let rtt = 0.05;
    let lost = 20;
    const voices = [bo, ada].map((trackIdentifier) => ({ trackIdentifier, packetsReceived: 0, packetsLost: 0 }));
    const peer = peers[0];
    if (!peer) throw new Error("no peer");
    Object.defineProperty(peer, "stats", {
      get: () => {
        for (const v of voices) {
          v.packetsReceived += 100 - lost;
          v.packetsLost += lost;
        }
        return [
          ...voices.map((v) => ({ type: "inbound-rtp", id: v.trackIdentifier, kind: "audio", ...v })),
          { type: "candidate-pair", id: "cp", nominated: true, state: "succeeded", currentRoundTripTime: rtt },
        ];
      },
    });
    const weak = () => seen.members.filter((m) => m.weak).map((m) => m.identity);
    // Every voice losing alike is my own link: nobody else is marked, and the others are told of mine.
    await media.setHand(true);
    await until(() => seen.link.at(-1)?.poor === true);
    await settle();
    expect(weak()).toEqual([]);
    const at = byId(seen.members)[ME]?.hand;
    expect(server.list().marks?.[ME]).toEqual({ hand: at, weak: true });
    // Mine fine again, and his alone broken.
    lost = 0;
    await until(() => seen.link.at(-1)?.poor === false);
    await settle();
    expect(server.list().marks?.[ME]).toEqual({ hand: at });
    Object.defineProperty(voices[0], "packetsLost", {
      get: () => (voices[0]?.packetsReceived ?? 0) / 4,
      set: () => {},
    });
    await until(() => weak().length > 0);
    expect(weak()).toEqual(["u:bo"]);
    rtt = 0.7;
    await until(() => weak().length === 0);
    expect(server.list().marks?.[ME]).toEqual({ hand: at, weak: true });
    media.disconnect();
  } finally {
    globalThis.setInterval = every;
  }
});

test("turning an agent's camera off or on is a media step of its own", async () => {
  const { server, media } = await join([mic("a:ada")]);
  await media.setAgentCamera("ada-id", false);
  expect(server.requests.at(-1)).toEqual({ op: "agent_camera", sessionId: "s1", agentId: "ada-id", on: false });
  media.disconnect();
});

describe("camera backgrounds on the forwarding unit's media (web)", () => {
  /** What my camera's sender sends now, and what my own tile shows. */
  const sending = () => peers[0]?.transceivers.find((t) => !t.stopped && t.sent?.kind === "video")?.sent?.id;
  const myTile = (media: CallMedia) => {
    const el = document.createElement("video");
    media.attachVideo(ME, "camera", el);
    return (el.srcObject as unknown as FakeStream | null)?.tracks[0]?.id;
  };

  test("a background picked with the camera off goes out with the camera when it turns on, never plain first", async () => {
    localStorage.setItem(CALL_BACKGROUND_KEY, "blur-strong");
    const { server, media } = await join([]);
    await media.setCamera(true);
    expect(server.requests.filter((r) => r.op === "publish")).toHaveLength(1);
    expect(sending()).toBe("blur-strong-on-my-camera-0");
    expect(myTile(media)).toBe("blur-strong-on-my-camera-0");
    media.disconnect();
    expect(cutouts[0]?.stopped).toBe(true);
  });

  test("my plain camera shows on its own: the preview's while it is off, the call's once on, under any background, and nothing without one", async () => {
    localStorage.setItem(CALL_BACKGROUND_KEY, "blur-strong");
    const { server, media } = await join([]);
    const el = document.createElement("video");
    const detach = media.attachVideo(ME, "plain", el);
    const shown = () => (el.srcObject as unknown as FakeStream | null)?.tracks[0]?.id;
    expect(shown()).toBeUndefined();
    const stop = await media.previewCamera(document.createElement("video"));
    expect(shown()).toBe("preview-camera");
    await media.setCameraDevice("desk");
    expect(shown()).toBe("preview-desk");
    stop();
    expect(shown()).toBeUndefined();
    await media.setCamera(true);
    expect(shown()).toBe("my-camera");
    expect(myTile(media)).toBe("blur-strong-on-my-camera-0");
    detach();
    expect(shown()).toBeUndefined();
    expect(server.requests.some((r) => r.op === "subscribe")).toBe(false);
    media.disconnect();
  });

  test("a camera turned off while its cut-out still loads never goes out", async () => {
    localStorage.setItem(CALL_BACKGROUND_KEY, "blur-strong");
    let draw = () => {};
    cutoutReady = new Promise((resolve) => {
      draw = resolve;
    });
    const { server, media } = await join([]);
    const on = media.setCamera(true);
    await settle();
    await media.setCamera(false);
    draw();
    await on;
    expect(server.requests.filter((r) => r.op === "publish")).toHaveLength(0);
    expect(made.find((t) => t.id === "my-camera")?.stopped).toBe(true);
    expect(cutouts[0]?.stopped).toBe(true);
    media.disconnect();
  });

  test("a cut-out that can't start turns the camera on plain and says so", async () => {
    localStorage.setItem(CALL_BACKGROUND_KEY, "sky");
    cutoutFails = true;
    const { seen, media } = await join([]);
    await media.setCamera(true);
    expect(sending()).toBe("my-camera");
    expect(seen.backgroundFailed).toBe(1);
    media.disconnect();
  });

  test("a pick on a live camera swaps the sent track once the cut-out draws, and stays across off and on", async () => {
    const { server, media } = await join([]);
    await media.setCamera(true);
    expect(sending()).toBe("my-camera");
    let draw = () => {};
    cutoutReady = new Promise((resolve) => {
      draw = resolve;
    });
    const picked = media.setBackground({ id: "blur-light", kind: "blur", radius: 5 });
    await settle();
    // Still loading: the plain camera keeps going out, never a frozen or black frame.
    expect(sending()).toBe("my-camera");
    draw();
    await picked;
    expect(sending()).toBe("blur-light-on-my-camera-0");
    expect(myTile(media)).toBe("blur-light-on-my-camera-0");
    // Swapped in place: one publish for the camera, no new offer.
    expect(server.requests.filter((r) => r.op === "publish")).toHaveLength(1);

    // Another background: blur keeps going out until the new cut-out draws, then the sent track swaps (switching a
    // running cut-out in place froze the camera for everyone).
    cutoutReady = new Promise((resolve) => {
      draw = resolve;
    });
    const sky = media.setBackground({ id: "sky", kind: "art" });
    await settle();
    expect(sending()).toBe("blur-light-on-my-camera-0");
    expect(cutouts[0]?.stopped).toBe(false);
    draw();
    await sky;
    expect(sending()).toBe("sky-on-my-camera-1");
    expect(myTile(media)).toBe("sky-on-my-camera-1");
    expect(cutouts.map((c) => [c.switched, c.stopped])).toEqual([
      [[], true],
      [[], false],
    ]);
    expect(server.requests.filter((r) => r.op === "publish")).toHaveLength(1);

    await media.setCamera(false);
    expect(cutouts[1]?.stopped).toBe(true);
    await media.setCamera(true);
    expect(sending()).toBe("sky-on-my-camera-2");

    // Another strength of the blur is the running cut-out's own number: no new one, which stops the page as it starts.
    await media.setBackground({ id: "blur-light", kind: "blur", radius: 5 });
    await media.setBackground({ id: "blur-strong", kind: "blur", radius: 16 });
    expect(sending()).toBe("blur-light-on-my-camera-3");
    expect(cutouts[3]).toMatchObject({ switched: ["blur-strong"], stopped: false });

    await media.setBackground({ id: "off", kind: "off" });
    expect(sending()).toBe("my-camera");
    expect(myTile(media)).toBe("my-camera");
    expect(cutouts[3]?.stopped).toBe(true);
    media.disconnect();
  });
});
