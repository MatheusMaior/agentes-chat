import { afterEach, beforeAll, describe, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CallTrack } from "@agenteschat/client";
import { FakePeer, fakeSfuServer, MARK_SCENARIOS } from "@agenteschat/client/calls/testing";
import { CALL_BACKGROUND_KEY, type CallBackground } from "@agenteschat/client/lib/call-backgrounds";
import type { FaceEvent } from "@agenteschat/client/lib/call-faces";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { type CallMedia, CallMediaError, type CallMediaHandlers } from "../src/calls/media";
import { connectSfu } from "../src/calls/media-sfu";

class FakeMediaTrack {
  enabled = true;
  stopped = false;
  contentHint = "";
  private ended = new Set<() => void>();
  constructor(
    readonly kind: string,
    readonly id: string,
  ) {}
  stop() {
    this.stopped = true;
  }
  addEventListener(_type: "ended", cb: () => void) {
    this.ended.add(cb);
  }
  end() {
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
      switchTo: async (next: CallBackground) => void c.switched.push(next.id),
      stop: async () => {
        c.stopped = true;
      },
    };
  },
}));

let peers: FakePeer<FakeMediaTrack>[] = [];
let micDenied = false;
let micAsked: unknown[] = [];
let made: FakeMediaTrack[] = [];
const newTrack = (kind: string, id: string) => {
  const t = new FakeMediaTrack(kind, id);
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
      getUserMedia: async (c: { audio?: unknown; video?: unknown }) => {
        if (c.audio) micAsked.push(c.audio);
        if (c.audio && micDenied) throw Object.assign(new Error("denied"), { name: "NotAllowedError" });
        return new FakeStream([c.audio ? newTrack("audio", "my-mic") : newTrack("video", "my-camera")]);
      },
      getDisplayMedia: async () => new FakeStream([newTrack("video", "my-screen")]),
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
  cutouts = [];
  cutoutReady = Promise.resolve();
  cutoutFails = false;
  localStorage.clear();
  document.body.innerHTML = "";
});

const settle = () => new Promise((r) => setTimeout(r, 30));
const ME = "u:me";
const mic = (identity: string, gen = 1): CallTrack => ({ identity, name: "mic", gen, muted: false, layers: [] });

async function join(tracks: CallTrack[]) {
  const server = fakeSfuServer(tracks);
  const seen = {
    members: [] as CallMember[],
    faces: [] as [string, FaceEvent][],
    captions: [] as string[],
    status: [] as string[],
    backgroundFailed: 0,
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
    micOff: () => {},
    backgroundFailed: () => {
      seen.backgroundFailed++;
    },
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
    expect(document.querySelectorAll("audio").length).toBe(2);
    media.disconnect();
    await settle();
    expect(document.querySelectorAll("audio").length).toBe(0);
    expect(made.find((t) => t.id === "my-mic")?.stopped).toBe(true);
    expect(server.requests.at(-1)).toEqual({ op: "close", sessionId: "s1" });
  });

  test("my mic asks for voice isolation, keeping the browser's echo and noise handling, on the kept device too", async () => {
    const { media } = await join([mic(ME)]);
    await media.setDevice?.("audioinput", "desk-mic");
    expect(micAsked).toEqual([{ voiceIsolation: true }, { voiceIsolation: true, deviceId: "desk-mic" }]);
    media.disconnect();
  });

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

  test("a screen the browser stops sharing is unpublished", async () => {
    const { server, media } = await join([]);
    await media.setScreen(true);
    expect(made.find((t) => t.id === "my-screen")?.contentHint).toBe("detail");
    made.find((t) => t.id === "my-screen")?.end();
    await settle();
    expect(server.requests.at(-1)).toMatchObject({ op: "unpublish" });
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
    };
    await expect(
      connectSfu(
        { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" },
        { on, callId: "call-1", identity: ME, media: server.media, events: () => () => {} },
      ),
    ).rejects.toEqual(new CallMediaError("connect"));
    expect(made.find((t) => t.id === "my-mic")?.stopped).toBe(true);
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

describe("a call's marks (web)", () => {
  test.each(MARK_SCENARIOS)("$name", async (s) => {
    const agent = s.identity.startsWith("a:");
    expect(await memberOf(s)).toMatchObject({
      hand: s.shows.hand,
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

    await media.setBackground({ id: "sky", kind: "art" });
    expect(cutouts.map((c) => c.switched)).toEqual([["sky"]]);

    await media.setCamera(false);
    expect(cutouts[0]?.stopped).toBe(true);
    await media.setCamera(true);
    expect(sending()).toBe("sky-on-my-camera-1");

    await media.setBackground({ id: "off", kind: "off" });
    expect(sending()).toBe("my-camera");
    expect(myTile(media)).toBe("my-camera");
    expect(cutouts[1]?.stopped).toBe(true);
    media.disconnect();
  });
});
