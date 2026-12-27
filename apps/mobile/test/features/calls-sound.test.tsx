import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import { NetworkError } from "@agenteschat/client";
import { setSoundPlayer } from "@agenteschat/client/lib/sounds";
import { act } from "react";
import { FakeSocket } from "../../../web/test/fake-socket";
import type { RoomHandlers, SfuRoomInput } from "../../src/features/calls/room-sfu";
import type { CallsApi } from "../../src/features/calls/routes";
import type { Sound, SoundKind } from "../../src/lib/call-audio";
import { goTo } from "../native";
import { ORG_ID, settle, show, until } from "../render";

/** A call and the phone's sound together: the session and `audio-route.ts` as they are, the phone and the media not. */

const OWN: SoundKind[] = ["earpiece", "speaker"];
const at = (now: SoundKind, kinds = OWN): Sound => ({ now, outputs: kinds.map((kind) => ({ kind })) });
/** The phone, as modules/call-audio says it. */
let phone: Sound;
let onSound: ((sound: Sound) => void) | null = null;
let onOtherCall: ((on: boolean) => void) | null = null;
/** The calls that listen for a phone call now. */
let watches = 0;
/** What the call asked of the phone, in order. */
const asked: string[] = [];
mock.module("../../src/lib/call-audio", () => ({
  phoneSound: () => phone,
  watchPhoneSound: (hear: typeof onSound) => {
    onSound = hear;
    return () => {
      onSound = null;
    };
  },
  watchOtherCall: (hear: typeof onOtherCall) => {
    onOtherCall = hear;
    watches++;
    return () => {
      onOtherCall = null;
      watches--;
    };
  },
  setNearEar: (on: boolean) => void asked.push(on ? "dark at the ear" : "never dark"),
  playInCall: () => false,
  pickSystemOutput: () => undefined,
}));
mock.module(require.resolve("@livekit/react-native"), () => ({
  AndroidAudioTypePresets: { communication: {} },
  setupIOSAudioManagement: () => undefined,
  AudioSession: {
    configureAudio: async (c: { android: { preferredOutputList: SoundKind[] } }) =>
      void asked.push(`prefers ${c.android.preferredOutputList.find((kind) => OWN.includes(kind))}`),
    setAppleAudioConfiguration: async () => undefined,
    startAudioSession: async () => void asked.push("start"),
    stopAudioSession: async () => void asked.push("stop"),
    selectAudioOutput: async (to: string) => void asked.push(to),
  },
}));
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
mock.module("expo-camera", () => ({
  Camera: { requestCameraPermissionsAsync: async () => ({ granted: true }) },
}));
mock.module("expo-network", () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
const notices: string[] = [];
mock.module("expo-notifications", () => ({
  scheduleNotificationAsync: async (n: { content: { title: string } }) => void notices.push(n.content.title),
  dismissNotificationAsync: async () => undefined,
}));
const { Platform } = await import("react-native");
const { startCallAudioSession, stopCallAudioSession } = await import("../../src/features/calls/audio-route");
let room: RoomHandlers | undefined;
/** What the last room asks the server. */
let steps: Pick<SfuRoomInput, "media" | "refresh"> | undefined;
/** The next rooms never connect. */
let broken = false;
/** Each microphone the media was told, and each voice's volume. */
const mics: boolean[] = [];
const volumes = new Map<string, number>();
mock.module("../../src/features/calls/room-sfu", () => ({
  connectSfuRoom: async (o: SfuRoomInput, h: RoomHandlers) => {
    steps = o;
    await startCallAudioSession(o);
    if (broken) throw new Error("The call's media didn't connect in time");
    room = h;
    mics.push(!o.muted);
    return {
      disconnect: async (coming = false) => void (coming || (await stopCallAudioSession())),
      setMic: async (on: boolean) => void mics.push(on),
      setCamera: async () => undefined,
      setFacing: async () => undefined,
      setVolume: (who: string, volume: number) => void volumes.set(who, volume),
    };
  },
}));
const s = await import("../../src/features/calls/session");
const { forgetRings, holdRing } = await import("../../src/features/calls/rings");
const { placeKey } = await import("../../src/lib/server");
globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket;

const server = {
  get: async () => ({ participants: [] }),
  token: async () => ({ kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" }),
  activity: async () => undefined,
  marks: async () => undefined,
  leave: async () => undefined,
};
const join = async (more: Partial<Parameters<typeof s.joinCall>[0]> = {}) => {
  await s.joinCall({
    place: placeKey(),
    calls: server as unknown as CallsApi,
    orgId: ORG_ID,
    callId: "call",
    channelId: "channel",
    meId: "me",
    join: { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" },
    ...more,
  });
  room?.onStatus("connected");
};
const says = async (sound: Sound) => {
  phone = sound;
  onSound?.(sound);
  await Bun.sleep(0);
};
const voice = (identity: string) => ({
  identity,
  speaking: false,
  mic: true,
  camera: false,
  attributes: {},
  marks: {},
});

beforeEach(() => {
  Platform.OS = "android";
  phone = at("speaker");
  broken = false;
  forgetRings();
  volumes.clear();
  for (const list of [asked, mics, notices]) list.length = 0;
});
afterEach(async () => {
  await s.leaveCall();
  s.forgetCall();
  setSoundPlayer(null);
  setSystemTime();
});

test("a ring answered and a direct call placed start at the ear, a channel's call on the loudspeaker", async () => {
  const starts = async (more?: Parameters<typeof join>[0]) => {
    asked.length = 0;
    await join(more);
    await s.leaveCall();
    return asked[0];
  };
  expect(await starts()).toBe("prefers speaker");
  expect(await starts({ kind: "channel" })).toBe("prefers speaker");
  expect(await starts({ kind: "dm" })).toBe("prefers earpiece");
  expect(await starts({ from: "ring" })).toBe("prefers earpiece");
  const ring = {
    orgId: ORG_ID,
    orgName: "",
    callId: "call",
    channelId: "channel",
    kind: "channel",
    from: null,
  } as const;
  // Its page is up until the call is on, however long the join takes.
  const close = holdRing(() => ({ ...ring, ringId: "r1" }));
  expect(await starts()).toBe("prefers earpiece");
  close();
  expect(await starts()).toBe("prefers speaker");
  // Nothing to hold to the ear.
  phone = at("speaker", ["speaker"]);
  expect(await starts({ kind: "dm" })).toBe("prefers speaker");
});

test("today's loudspeaker button shows where the sound is, not what was pressed", async () => {
  await join({ kind: "dm" });
  await says(at("earpiece"));
  expect(s.callNow()?.speaker).toBe(false);
  await s.setSpeaker(true);
  expect(asked.at(-1)).toBe("speaker");
  expect(s.callNow()?.speaker).toBe(false);
  await says(at("speaker"));
  expect(s.callNow()?.speaker).toBe(true);
});

test("the screen goes dark at the ear for as long as the call runs with nothing to look at", async () => {
  await join({ kind: "dm" });
  await says(at("earpiece"));
  expect(asked.at(-1)).toBe("dark at the ear");
  const close = s.holdFullSize();
  await Bun.sleep(0);
  expect(asked.slice(-2)).toEqual(["never dark", "speaker"]);
  // The phone kept it at the ear: closed, it is held there again.
  close();
  expect(asked.at(-1)).toBe("dark at the ear");
  await s.setCamera(true);
  expect(asked.slice(-2)).toEqual(["never dark", "speaker"]);
  await s.setCamera(false);
  await s.leaveCall();
  expect(asked.slice(-3)).toEqual(["dark at the ear", "never dark", "stop"]);
});

test("slides shown, then the call's page over them: the screen may go dark at the ear again", async () => {
  await join({ kind: "dm" });
  await says(at("earpiece"));
  const { ShowScreen } = await import("../../src/features/live-files/slides/ShowScreen");
  await show(<ShowScreen id="deck" at={null} follow={null} />);
  expect(asked.slice(-2)).toEqual(["never dark", "speaker"]);
  await act(async () => goTo({ focused: false }));
  await settle();
  expect(asked.at(-1)).toBe("dark at the ear");
  await act(async () => goTo({ focused: true }));
  await settle();
  expect(asked.slice(-2)).toEqual(["never dark", "speaker"]);
});

test("a call that drops at the ear comes back there: never the loudspeaker, never a phone with no call between", async () => {
  await join({ kind: "dm" });
  await says(at("earpiece"));
  asked.length = 0;
  room?.onStatus("lost");
  expect(s.callNow()?.status).toBe("reconnecting");
  await until(() => expect(mics).toHaveLength(2));
  room?.onStatus("connected");
  await until(() => expect(s.callNow()?.status).toBe("connected"));
  expect(asked).toEqual(["prefers earpiece"]);
  await s.leaveCall();
  expect(asked.filter((what) => what === "stop")).toEqual(["stop"]);
});

test("a call that couldn't reconnect gives the phone back, and takes it again with Try again", async () => {
  await join({ kind: "dm" });
  await says(at("earpiece"));
  asked.length = 0;
  broken = true;
  room?.onStatus("lost");
  await until(() => expect(asked).toHaveLength(1));
  setSystemTime(Date.now() + 121_000);
  await until(() => expect(s.callNow()?.status).toBe("lost"));
  expect(asked.slice(-2)).toEqual(["never dark", "stop"]);
  setSystemTime();
  broken = false;
  asked.length = 0;
  s.reconnectCall();
  await until(() => expect(asked).toEqual(["prefers earpiece", "start", "dark at the ear"]));
  await s.leaveCall();
  expect(asked.at(-1)).toBe("stop");
}, 10_000);

/** Runs with the wait for an answer from the server, 30 s, cut to nothing. */
async function unanswered(run: () => Promise<void>) {
  const later = globalThis.setTimeout;
  globalThis.setTimeout = ((then: () => void, ms?: number) => later(then, ms === 30_000 ? 5 : ms)) as typeof setTimeout;
  try {
    await run();
  } finally {
    globalThis.setTimeout = later;
  }
}
const never = () => new Promise<never>(() => undefined);

test("a rejoin the server never answers gives up in time too, and the phone back", async () => {
  let tokens = 0;
  const token = () => {
    tokens++;
    return never();
  };
  await join({ kind: "dm", calls: { ...server, token } as unknown as CallsApi });
  await says(at("earpiece"));
  asked.length = 0;
  await unanswered(async () => {
    room?.onStatus("lost");
    await until(() => expect(tokens).toBe(1));
    expect(s.callNow()?.status).toBe("reconnecting");
    setSystemTime(Date.now() + 121_000);
    await until(() => expect(s.callNow()?.status).toBe("lost"));
  });
  expect(asked).toEqual(["never dark", "stop"]);
}, 10_000);

test("whatever else of a call the server never answers fails in time, and the call goes on from there", async () => {
  const calls = { ...server, get: never, media: never, token: never } as unknown as CallsApi;
  await join({ calls });
  await unanswered(async () => {
    for (const req of [
      { op: "close", sessionId: "s" },
      { op: "open", sessionId: "s" },
    ] as const)
      await expect(steps?.media(req)).rejects.toBeInstanceOf(NetworkError);
    await expect(steps?.refresh?.()).rejects.toBeInstanceOf(NetworkError);
    // Let go by the media server, and nobody says why.
    room?.onStatus("removed");
    await until(() => expect(s.callNow()?.end).toBe("ended"));
    // The room is gone, and nobody says whether the call is over: it is rejoined.
    await join({ calls });
    room?.onStatus("gone");
    await until(() => expect(s.callNow()?.status).toBe("reconnecting"));
  });
});

test("two joins pressed during a call: the last one is the call, and nothing is left of the other", async () => {
  await join();
  await Promise.all([join({ callId: "second" }), join({ callId: "third" }), join({ callId: "third" })]);
  expect(s.callNow()).toMatchObject({ callId: "third", status: "connected" });
  expect(watches).toBe(1);
  await s.leaveCall();
  expect(watches).toBe(0);
});

test("Try again on a microphone nobody hears opens the audio session anew, and the call sounds where it did", async () => {
  await join({ kind: "dm" });
  await says(at("earpiece"));
  asked.length = 0;
  room?.onMicTrouble("silent");
  s.reconnectCall();
  await until(() => expect(asked).toEqual(["never dark", "stop", "prefers earpiece", "start", "dark at the ear"]));
});

test("my camera turned on while the call was lost: it comes back on the loudspeaker", async () => {
  await join({ kind: "dm" });
  await says(at("earpiece"));
  broken = true;
  room?.onStatus("lost");
  await until(() => expect(asked.at(-1)).toBe("prefers earpiece"));
  setSystemTime(Date.now() + 121_000);
  await until(() => expect(s.callNow()?.status).toBe("lost"));
  setSystemTime();
  broken = false;
  await s.setCamera(true);
  asked.length = 0;
  s.reconnectCall();
  await until(() => expect(asked).toEqual(["prefers earpiece", "start", "speaker"]));
}, 10_000);

test("a phone call puts this one on hold: no voice out or in, no sound of ours, and all as it was after it", async () => {
  await join({ kind: "dm" });
  await says(at("earpiece"));
  room?.onMembers([voice("u:me"), voice("u:ana"), voice("u:bo")] as never);
  s.silence("u:bo", true);
  const played: string[] = [];
  setSoundPlayer((name) => void played.push(name));
  mics.length = 0;
  onOtherCall?.(true);
  expect(s.callNow()).toMatchObject({ onHold: true, mic: true });
  expect(mics).toEqual([false]);
  expect(asked.at(-1)).toBe("never dark");
  // Who comes meanwhile is not heard either.
  room?.onMembers([voice("u:me"), voice("u:ana"), voice("u:bo"), voice("a:ada")] as never);
  expect([...volumes.entries()]).toEqual([
    ["u:bo", 0],
    ["u:ana", 0],
    ["a:ada", 0],
  ]);
  expect(played).toEqual([]);
  onOtherCall?.(false);
  expect(s.callNow()).toMatchObject({ onHold: false, mic: true });
  expect(mics).toEqual([false, true]);
  expect(Object.fromEntries(volumes)).toEqual({ "u:bo": 0, "u:ana": 1, "a:ada": 1 });
  expect(asked.at(-1)).toBe("dark at the ear");
});

test("muted before or during a phone call, the microphone stays off after it", async () => {
  await join();
  onOtherCall?.(true);
  const played: string[] = [];
  setSoundPlayer((name) => void played.push(name));
  await s.setMic(false);
  expect(played).toEqual([]);
  onOtherCall?.(false);
  await s.setMic(true);
  expect(mics).toEqual([true, false, false, false, true]);
  // One that drops meanwhile comes back as quiet both ways, and whole once the phone call is over.
  room?.onMembers([voice("u:me"), voice("u:ana")] as never);
  onOtherCall?.(true);
  mics.length = 0;
  volumes.clear();
  room?.onStatus("lost");
  await until(() => expect(mics).toEqual([false]));
  room?.onStatus("connected");
  await until(() => expect(s.callNow()?.status).toBe("connected"));
  expect(volumes.get("u:ana")).toBe(0);
  onOtherCall?.(false);
  expect(mics).toEqual([false, true]);
  expect(volumes.get("u:ana")).toBe(1);
});

test("a page of the call over the lock screen asks Still here? itself, though the app counts as away", async () => {
  const every = globalThis.setInterval;
  globalThis.setInterval = ((run: () => void, ms: number) => every(run, ms === 5_000 ? 5 : ms)) as typeof setInterval;
  try {
    await join();
    room?.onMembers([voice("u:me")] as never);
    goTo({ app: "background" });
    const quiet = async () => {
      s.markActive();
      setSystemTime(Date.now() + 4 * 60_000);
      await until(() => expect(s.callNow()?.idle).toBe("prompt"));
    };
    const letGo = s.holdCallInFront("call", { overLock: true });
    await quiet();
    expect(notices).toEqual([]);
    letGo();
    // The app's own page, left up as the app went away, is in front of nobody.
    s.holdCallInFront("call");
    await quiet();
    expect(notices).toEqual(["Still here?"]);
  } finally {
    globalThis.setInterval = every;
    goTo({ app: "active" });
  }
});
