import { afterEach, describe, expect, mock, setSystemTime, test } from "bun:test";
import { ApiError } from "@agenteschat/client";
import { FakePeer, fakeSfuServer } from "@agenteschat/client/calls/testing";
import { FakeSocket } from "../../../web/test/fake-socket";
import type { CallsApi } from "../../src/features/calls/routes";
import { ORG_ID, settle, show, until, words } from "../render";

/**
 * What a person taken out of a call reads, through the phone's own room (`room-sfu.ts` and the client's `sfu.ts`) with
 * core refusing its next step: only the phone's WebRTC and the server are stand-ins.
 */

mock.module("../../src/features/calls/call-service", () => ({
  startCallService: () => undefined,
  stopCallService: () => undefined,
  onCallHangUp: () => undefined,
  onCallMute: () => undefined,
}));
mock.module("expo-audio", () => ({
  setAudioModeAsync: async () => undefined,
  requestRecordingPermissionsAsync: async () => ({ granted: true }),
  createAudioPlayer: () => ({ volume: 1, play: () => undefined, seekTo: async () => undefined }),
}));
mock.module("expo-network", () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
mock.module("@livekit/react-native-webrtc", () => ({
  registerGlobals: () => undefined,
  RTCView: () => null,
  RTCPeerConnection: class extends FakePeer {
    constructor() {
      super();
      queueMicrotask(() => this.setConnection("connected"));
    }
  },
  MediaStream: class {},
  mediaDevices: {
    getUserMedia: async () => ({ getAudioTracks: () => [{ id: "my-mic", kind: "audio", enabled: true, stop() {} }] }),
  },
}));
mock.module(require.resolve("@livekit/react-native"), () => ({
  AndroidAudioTypePresets: { communication: {} },
  setupIOSAudioManagement: () => undefined,
  AudioSession: {
    configureAudio: async () => undefined,
    setAppleAudioConfiguration: async () => undefined,
    startAudioSession: async () => undefined,
    stopAudioSession: async () => undefined,
  },
}));
let api: CallsApi;
mock.module("../../src/features/calls/api", () => ({ callsApiOf: () => api }));
const { callNow, forgetCall, joinCall, leaveCall, setMic } = await import("../../src/features/calls/session");
const { CallScreen } = await import("../../src/features/calls/CallScreen");
const { placeKey } = await import("../../src/lib/server");
/** The call's own live connection. */
let line: FakeSocket | null = null;
globalThis.WebSocket = class extends FakeSocket {
  constructor(url: string) {
    super(url);
    line = this;
  }
} as unknown as typeof WebSocket;

afterEach(async () => {
  await leaveCall();
  forgetCall();
});

/** In a call with someone else, as a member of its conversation or a guest. */
async function inCall(guest: boolean) {
  const sfu = fakeSfuServer();
  let refusal: string | null = null;
  let mine: "in" | "left" | "none" = "in";
  let joins = 0;
  let left = 0;
  const refused = (code: string) => new ApiError(code === "call.not_found" ? 404 : 403, code, "Refused");
  api = {
    media: async (_org: string, _call: string, request: Parameters<typeof sfu.media>[0]) => {
      if (refusal) throw refused(refusal);
      return sfu.media(request);
    },
    get: async () => {
      if (mine === "none") throw refused("call.not_found");
      const me = { kind: "person", id: "me", state: mine, voice: null };
      return {
        id: "call",
        channelId: "channel",
        kind: "dm",
        state: "live",
        ...(guest ? { guest: true } : {}),
        participants: [
          { kind: "person", id: "u-joao", state: "in", voice: null },
          // A guest isn't shown who left, themselves included.
          ...(guest && mine === "left" ? [] : [me]),
        ],
      };
    },
    token: async () => {
      joins++;
      refusal = null;
      mine = "in";
      return { kind: "sfu", iceServers: [], expiresAt: new Date(Date.now() + 3_600_000).toISOString() };
    },
    marks: async () => undefined,
    activity: async () => undefined,
    leave: async () => void left++,
    available: async () => ({ available: true }),
  } as unknown as CallsApi;
  await joinCall({
    place: placeKey(),
    calls: api,
    orgId: ORG_ID,
    callId: "call",
    channelId: "channel",
    meId: "me",
    guest,
    join: { kind: "sfu", iceServers: [], expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
  });
  expect(callNow()?.status).toBe("connected");
  return {
    /** Core as it is with my seat left, its media session about to go: what I ask is refused, and the call says why. */
    seatLeft: (code = "call.not_in") => {
      refusal = code;
      mine = "left";
    },
    /** The seat is my other device's. */
    seatBack: () => {
      mine = "in";
    },
    joins: () => joins,
    left: () => left,
    /** Core as it is when my other device came back in after this one was let go. */
    seatElsewhere: () => {
      refusal = "call.not_in";
    },
    /** Core as it answers a guest with no seat, and anyone once the call is over. */
    noCall: () => {
      refusal = "call.not_found";
      mine = "none";
    },
    told: (reason: string) => {
      const event = { type: "call.ring_ended", callId: "call", channelId: "channel", reason };
      line?.open();
      line?.push({ type: "event", scope: "user", event });
    },
    /** The next step this phone takes: its microphone's state. */
    step: async () => {
      setMic(false);
      await until(() => expect(callNow()?.status).toBe("ended"));
    },
  };
}

describe.each([
  ["a member", false],
  ["a guest", true],
] as const)("%s taken out of a call", (_, guest) => {
  test("reads so when core refuses the next step before saying it", async () => {
    const at = await inCall(guest);
    at.seatLeft();
    await at.step();
    expect(callNow()?.end).toBe("removed");
    await show(<CallScreen callId="call" />);
    await settle(4);
    expect(words()).toContain("You were removed from the call");
    expect(words()).not.toContain("Call ended");
  });

  test("reads so at once when core says it, whatever it answers from then on", async () => {
    const at = await inCall(guest);
    at.noCall();
    at.told("removed");
    expect(callNow()?.end).toBe("removed");
  });

  test("a call that simply ended is never a removal", async () => {
    const at = await inCall(guest);
    at.noCall();
    // What everyone it still rang is told, on every device of theirs.
    at.told("ended");
    await at.step();
    expect(callNow()?.end).toBe("ended");
  });
});

test("out of the call here with my seat held by my other device is no removal", async () => {
  const at = await inCall(false);
  at.seatElsewhere();
  await at.step();
  expect(callNow()?.end).toBe("moved");
});

test("let go while the phone paused the app, it comes back by itself with the microphone as it was; long after, only if asked", async () => {
  const at = await inCall(false);
  const paused = (ms: number, on: boolean) => {
    at.seatLeft("call.media_gone");
    setSystemTime(Date.now() + ms);
    setMic(on);
  };
  try {
    paused(45_000, false);
    await until(() => expect(at.joins()).toBe(1));
    await until(() => expect(callNow()).toMatchObject({ status: "connected", mic: false, end: null }));
    paused(130_000, true);
    await until(() => expect(callNow()?.status).toBe("lost"));
    expect(callNow()).toMatchObject({ mic: true, end: null });
    // Joined on my computer meanwhile: closing it here leaves that seat alone.
    at.seatBack();
    await leaveCall();
    expect(at.left()).toBe(0);
  } finally {
    setSystemTime();
  }
});
