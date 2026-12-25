import { afterEach, describe, expect, mock, test } from "bun:test";
import { ApiError } from "@agenteschat/client";
import { FakePeer, fakeSfuServer } from "@agenteschat/client/calls/testing";
import type { CallsApi } from "../../src/features/calls/routes";
import { settle, show, until, words } from "../render";

/**
 * What a person taken out of a call reads, through the phone's own room (`room-sfu.ts` and the client's `sfu.ts`) with
 * core refusing its next step: only the phone's WebRTC and the server are stand-ins.
 */

mock.module("../../src/features/calls/audio-route", () => ({
  startCallAudioSession: async () => undefined,
  stopCallAudioSession: async () => undefined,
  routeToSpeaker: async () => undefined,
}));
mock.module("../../src/features/calls/call-service", () => ({
  startCallService: () => undefined,
  stopCallService: () => undefined,
  onCallHangUp: () => undefined,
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
let api: CallsApi;
mock.module("../../src/features/calls/api", () => ({ callsApiOf: () => api }));
const { callNow, forgetCall, joinCall, leaveCall, setMic } = await import("../../src/features/calls/session");
const { CallScreen } = await import("../../src/features/calls/CallScreen");

afterEach(async () => {
  await leaveCall();
  forgetCall();
});

/** In a call with someone else, as a member of its conversation or a guest. */
async function inCall(guest: boolean) {
  const sfu = fakeSfuServer();
  let refusal: string | null = null;
  let mine: "in" | "left" | "none" = "in";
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
    marks: async () => undefined,
    activity: async () => undefined,
    leave: async () => undefined,
    available: async () => ({ available: true }),
  } as unknown as CallsApi;
  const heard = new Set<(event: { type: string }) => void>();
  await joinCall({
    calls: api,
    orgId: "org",
    callId: "call",
    channelId: "channel",
    meId: "me",
    guest,
    join: { kind: "sfu", iceServers: [], expiresAt: new Date(Date.now() + 3_600_000).toISOString() },
    realtime: {
      onUserEvent: (listener) => {
        heard.add(listener);
        return () => void heard.delete(listener);
      },
      subscribe: () => () => undefined,
    },
  });
  expect(callNow()?.status).toBe("connected");
  return {
    /** Core as it is with my seat left, its media session about to go: what I ask is refused, and the call says why. */
    seatLeft: () => {
      refusal = "call.not_in";
      mine = "left";
    },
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
      for (const listener of heard)
        listener({ type: "call.ring_ended", callId: "call", channelId: "channel", reason } as { type: string });
    },
    /** The next step this phone takes: its microphone's state. */
    step: async () => {
      setMic(false);
      await until(() => callNow()?.status === "ended");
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
