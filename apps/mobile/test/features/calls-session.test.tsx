import { afterEach, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { type Agent, type ApiClient, ApiError, type DesktopStatus, type DesktopViewState } from "@agenteschat/client";
import { NO_MARKS } from "@agenteschat/client/lib/call-room";
import { forgetCallSeats } from "@agenteschat/client/lib/call-seat";
import { useSeat } from "@agenteschat/client/lib/seat-context";
import { type SoundName, setSoundPlayer } from "@agenteschat/client/lib/sounds";
import { environmentManager, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { act, type ReactNode, useState } from "react";
import { fakeBrowserOf, LODI_ID, withRightHand } from "../../../web/test/fake-api";
import { FakeSocket } from "../../../web/test/fake-socket";
import type { OngoingCall } from "../../src/features/calls/call-service";
import type { RoomMember } from "../../src/features/calls/logic";
import type { RoomHandlers } from "../../src/features/calls/room-sfu";
import type { CallsApi } from "../../src/features/calls/routes";
import type { CallParticipant, CallView, MediaRequest } from "../../src/features/calls/types";
import { given, goTo, styleOf } from "../native";
import {
  ADA_ID,
  ATLAS_ID,
  controls,
  ORG_ID,
  on,
  phone,
  press,
  pressable,
  seedState,
  settle,
  show,
  until,
  words,
} from "../render";

/** The server as the screen asks it. */
let screenCalls: Partial<CallsApi> = {};
let connects: () => Promise<unknown> = async () => ({ disconnect: async () => undefined });
let signal: AbortSignal | undefined;
let media: (req: MediaRequest) => Promise<unknown> = async () => undefined;
let room: RoomHandlers | undefined;
/** How the last room was asked for my microphone. */
let mine: { mic: boolean; muted?: boolean } | undefined;
const order: string[] = [];
mock.module("../../src/features/calls/room-sfu", () => ({
  connectSfuRoom: (o: { signal: AbortSignal; media: typeof media; mic: boolean; muted?: boolean }, h: RoomHandlers) => {
    order.push("connect");
    room = h;
    mine = { mic: o.mic, muted: o.muted };
    signal = o.signal;
    media = o.media;
    return connects();
  },
}));
/** The phone takes another call, or is back from it. */
let otherCall: (on: boolean) => void = () => undefined;
const phoneAudio = await import("../../src/lib/call-audio");
mock.module("../../src/lib/call-audio", () => ({
  ...phoneAudio,
  watchOtherCall: (hear: typeof otherCall) => {
    otherCall = hear;
    return () => undefined;
  },
}));
/** What each agent's screen says of itself, by agent. */
const watching = new Map<string, (state: DesktopViewState) => void>();
mock.module("../../src/features/computer/ScreenWatch", () => ({
  ScreenWatch: (o: { agentId: string; onState: (state: DesktopViewState) => void }) => {
    watching.set(o.agentId, o.onState);
    return <p>{`the screen of ${o.agentId}${useSeat(o.agentId) ? ", its shared place" : ""}`}</p>;
  },
}));
mock.module("@livekit/react-native-webrtc", () => ({
  RTCView: (o: { streamURL: string }) => <p>video {o.streamURL}</p>,
}));
/** Android's ongoing notification: each time it was posted, and its buttons. */
const posted: OngoingCall[] = [];
let hangUp: (callId: string) => void = () => undefined;
let mute: (callId: string) => void = () => undefined;
mock.module("../../src/features/calls/call-service", () => ({
  startCallService: (call: OngoingCall) => {
    order.push("service");
    posted.push(call);
  },
  stopCallService: () => void order.push("service gone"),
  onCallHangUp: (hear: typeof hangUp) => {
    hangUp = hear;
  },
  onCallMute: (hear: typeof mute) => {
    mute = hear;
  },
}));
mock.module("expo-audio", () => ({
  setAudioModeAsync: async () => undefined,
  requestRecordingPermissionsAsync: async () => ({ granted: true }),
  createAudioPlayer: () => ({ volume: 1, play: () => undefined, seekTo: async () => undefined }),
}));
mock.module("expo-camera", () => ({
  Camera: { requestCameraPermissionsAsync: async () => ({ granted: true }) },
  CameraView: () => null,
}));
mock.module("expo-network", () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
/** The notifications this phone shows of itself, by name. */
const notices = new Map<string, { title: string; sound?: boolean; data?: Record<string, unknown> }>();
mock.module("expo-notifications", () => ({
  scheduleNotificationAsync: async (n: { identifier?: string; content: { title: string; body: string } }) =>
    void notices.set(n.identifier ?? n.content.body, n.content),
  dismissNotificationAsync: async (name: string) => void notices.delete(name),
}));
mock.module("../../src/features/calls/api", () => ({ callsApiOf: () => screenCalls }));
/** A raised hand's own motion, which has no phone here. */
mock.module("../../src/features/calls/hand", () => ({
  HandFace: ({ children }: { children: ReactNode }) => children,
  HandChip: () => null,
}));
const { callLeft, callNow, forgetCall, joinCall, leaveCall, markActive, noteOngoing, setCamera, setMic } = await import(
  "../../src/features/calls/session"
);
const { CallScreen } = await import("../../src/features/calls/CallScreen");
const { forgetRings } = await import("../../src/features/calls/rings");
const { VoiceSection } = await import("../../src/features/calls/VoiceSection");
const { CallerRing, ControlTakenOver, LiveCallNotices, OngoingCallNotice, useCallStrip } = await import(
  "../../src/features/calls/entry"
);
const { CallTop } = await import("../../src/features/calls/CallBar");
const { callKeys, useCallPresence, useMySeat } = await import("../../src/features/calls/queries");
const { onTheFloor } = await import("../../src/features/calls/logic");
const { hrefForPush } = await import("../../src/features/links/logic");
const { placeKey } = await import("../../src/lib/server");
const { readPushData } = await import("../../src/lib/push-payload");
/** The live connections the calls opened. */
const lines: FakeSocket[] = [];
globalThis.WebSocket = class extends FakeSocket {
  constructor(url: string) {
    super(url);
    lines.push(this);
  }
} as unknown as typeof WebSocket;
/** The person signed in. */
const ME = seedState().me?.user.id ?? "";

/** The server, where I am in the call from another device (`in`) or only on my way (`joining`). */
function server(state: "in" | "joining") {
  const asked: string[] = [];
  let answered: () => void = () => undefined;
  const calls = {
    media: async (_: string, __: string, req: MediaRequest) => ({ op: req.op }),
    get: async () => ({ participants: [{ kind: "person", id: "me", state }] }),
    activity: async () => undefined,
    leave: () => {
      asked.push("leave");
      return new Promise<void>((r) => {
        answered = r;
      });
    },
  } as unknown as CallsApi;
  return { asked, calls, answer: () => answered() };
}
const join = (calls: CallsApi, kind?: string, guest?: true) =>
  joinCall({
    place: placeKey(),
    calls,
    ...(kind ? { kind } : {}),
    ...(guest ? { guest } : {}),
    orgId: ORG_ID,
    callId: "call",
    channelId: "channel",
    meId: "me",
    join: { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" },
  });

afterEach(async () => {
  void leaveCall();
  forgetCall();
  forgetCallSeats();
  forgetRings();
});

test("leaving while it connects stops the join, and leaves my other device in the call", async () => {
  connects = () => new Promise((_, no) => signal?.addEventListener("abort", () => no(new Error("left"))));
  const s = server("in");
  const joining = join(s.calls);
  await Bun.sleep(5);
  await show(<CallScreen callId="call" />);
  expect(controls()).toEqual(expect.arrayContaining(["Microphone", "Camera (off)", "Speaker (off)", "Leave"]));
  await press("Leave");
  await joining;
  expect(signal?.aborted).toBe(true);
  expect(callNow()?.end).toBe("left");
  expect(s.asked).toEqual([]);
});

test("a join that fails says so with Try again, which waits for the leave before asking for a seat", async () => {
  connects = async () => {
    throw new Error("The call's media didn't connect in time");
  };
  const s = server("joining");
  const joining = join(s.calls);
  await Bun.sleep(20);
  expect(callNow()?.end).toBe("failed");
  expect(s.asked).toEqual(["leave"]);
  let gone = false;
  void callLeft().then(() => {
    gone = true;
  });
  await Bun.sleep(5);
  expect(gone).toBe(false);
  s.answer();
  await joining;
  await callLeft();
  await show(<CallScreen callId="call" />);
  expect(controls()).toEqual(["Close", "Try again"]);
});

test("left once this phone has the seat, though its media never came: the server is told at once", async () => {
  connects = async () => {
    await media({ op: "open" });
    return new Promise((_, no) => signal?.addEventListener("abort", () => no(new Error("left"))));
  };
  const s = server("in");
  const joining = join(s.calls);
  await Bun.sleep(5);
  void leaveCall("left");
  await joining;
  await Bun.sleep(5);
  expect(s.asked).toEqual(["leave"]);
  s.answer();
});

test("Android's call service starts before the media connects, while the app is still in view", async () => {
  order.length = 0;
  connects = async () => ({ disconnect: async () => undefined });
  const s = server("joining");
  await join(s.calls);
  expect(order).toEqual(["service", "connect"]);
  void leaveCall("left");
  await Bun.sleep(5);
  s.answer();
});

test("Hang up on Android's ongoing notification leaves the call it names, once", async () => {
  order.length = 0;
  connects = async () => ({ disconnect: async () => void order.push("disconnect") });
  const s = server("in");
  await join(s.calls);
  room?.onStatus("connected");
  hangUp("another call");
  expect(callNow()?.status).toBe("connected");
  hangUp("call");
  hangUp("call");
  await Bun.sleep(5);
  expect(callNow()).toMatchObject({ status: "ended", end: "left" });
  // Posted again as it connects, with its clock.
  expect(order).toEqual(["service", "connect", "service", "disconnect", "service gone"]);
  expect(s.asked).toEqual(["leave"]);
  s.answer();
});

test("Android's ongoing notification names the call and keeps its clock, and a camera answered after the call ended doesn't bring it back", async () => {
  posted.length = 0;
  let cameraOn: () => void = () => undefined;
  connects = async () => ({
    disconnect: async () => undefined,
    setCamera: () =>
      new Promise<void>((r) => {
        cameraOn = r;
      }),
  });
  const s = server("in");
  await join(s.calls, "dm", true);
  expect(posted.at(-1)).toMatchObject({ place: "In a call", since: 0 });
  room?.onStatus("connected");
  await show(<OngoingCallNotice />);
  const since = callNow()?.startedAt;
  expect(posted.at(-1)).toEqual({
    callId: "call",
    text: "In a call",
    place: "Direct call",
    face: "",
    since: since ?? 0,
    mic: "on",
    mute: "Mute",
    camera: false,
  });
  const times = posted.length;
  const turned = setCamera(true);
  await Bun.sleep(5);
  cameraOn();
  await turned;
  expect(posted.at(-1)).toMatchObject({ since, camera: true });
  expect(posted.length).toBe(times + 1);
  const again = setCamera(true);
  await Bun.sleep(5);
  void leaveCall("left");
  cameraOn();
  await again;
  expect(posted.length).toBe(times + 1);
  await Bun.sleep(5);
  s.answer();
  await callLeft();
  // Joined again from the ended call's screen: named again.
  await act(async () => join(s.calls, "dm", true));
  expect(posted.at(-1)?.place).toBe("Direct call");
});

test("Try again on a call I started starts it again: leaving it alone ended it", async () => {
  connects = async () => {
    throw new Error("The call's media didn't connect in time");
  };
  const s = server("joining");
  const joining = join(s.calls, "dm");
  await Bun.sleep(20);
  s.answer();
  await joining;
  const asked: string[] = [];
  screenCalls = {
    get: async () => new Promise<never>(() => undefined),
    start: async (_, channelId) => {
      asked.push(`start ${channelId}`);
      throw new Error("no server");
    },
    token: async () => {
      asked.push("token");
      throw new Error("ended");
    },
  };
  await show(<CallScreen callId="call" />);
  await press("Try again");
  expect(asked).toEqual(["start channel"]);
});

/** What has arrived of the others' videos, as `identity/name`. */
const sends = new Set<string>();

/** How many rooms were let go of. */
let closed = 0;
/** In the call, connected, its screen drawn, the room heard from by `room`. */
async function inCall(answers?: (api: ApiClient) => void, more: ReactNode = null) {
  connects = async () => ({
    disconnect: async () => void closed++,
    setFacing: async () => undefined,
    setMic: async () => undefined,
    setVolume: () => undefined,
    videoOf: (who: string, name?: string) => (sends.has(`${who}/${name}`) ? { streamURL: `${who}/${name}` } : null),
    watch: () => () => undefined,
  });
  const s = server("in");
  Object.assign(s.calls, { token: async () => ({ kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" }) });
  screenCalls = { get: async () => new Promise<never>(() => undefined) };
  await join(s.calls);
  room?.onStatus("connected");
  await show(
    <>
      <CallScreen callId="call" />
      {more}
    </>,
    { ...(answers ? { server: answers } : {}) },
  );
}
const there = (identity: string, more: Partial<RoomMember> = {}): RoomMember => ({
  identity,
  speaking: false,
  mic: true,
  camera: false,
  attributes: {},
  marks: NO_MARKS,
  ...more,
});

test("one other fills the page, with their name and what they do; from two others on, everybody has a tile", async () => {
  await inCall();
  const [me, ada, joao] = [there(`u:${ME}`), there(`a:${ADA_ID}`), there("u:u-joao")];
  const drawn = async (...members: RoomMember[]) => {
    room?.onMembers(members);
    await settle();
    return words();
  };
  // Nobody else yet: me.
  expect(await drawn(me)).toMatch(/^WYou0:0\d/);
  expect(await drawn(me, ada)).toMatch(/^Ada0:0\d/);
  expect(await drawn(me, { ...ada, attributes: { state: "thinking" } })).toMatch(/^AdaAda is thinking/);
  expect(await drawn(me, { ...ada, speaking: true })).toMatch(/^AdaAda is speaking/);
  // Mine shows small, with my camera on alone.
  expect(on().queryByLabelText("You")).toBeNull();
  await drawn({ ...me, camera: true }, ada);
  expect(on().getByLabelText("You")).toBeTruthy();

  expect(await drawn(me, ada, joao)).toMatch(/0:0\d · 3 in the call.*You.*Ada.*João/);
  const more = ["a", "b", "c", "d"].map((id) => there(`u:u-${id}`));
  expect(await drawn(me, ada, joao, ...more)).toMatch(/0:0\d · 7 in the call/);
  expect(on().getByLabelText(/^2 more/)).toBeTruthy();
});

test("who it is with keeps room for their name under two notices in the largest text", async () => {
  await inCall();
  room?.onMembers([there(`u:${ME}`), there(`a:${ADA_ID}`)]);
  await settle();
  const scroll = around("Ada", "contentContainerStyle");
  const main = scroll.parentElement as Element;
  await lay(main.parentElement as Element, 0, 600);
  // Too little for the face: the words alone.
  await lay(scroll, 0, 50);
  await lay(around("Ada", "onLayout"), 0, 90);
  expect(styleOf(main).minHeight).toBe(90);
  // A long name never takes the page from Leave.
  await lay(around("Ada", "onLayout"), 0, 500);
  expect(styleOf(main).minHeight).toBe(200);
});

test("somebody's camera on, it is the page, and the screen stays on for as long as there is something to watch", async () => {
  await inCall();
  room?.onMembers([there(`u:${ME}`), there("u:u-joao")]);
  await settle();
  expect(phone.awake).toBe(0);
  sends.add("u:u-joao/camera");
  room?.onMembers([there(`u:${ME}`), there("u:u-joao", { camera: true })]);
  await settle();
  expect(on().getByText("video u:u-joao/camera")).toBeTruthy();
  // Their name, and no clock under a face over the picture.
  expect(words().match(/0:0\d/g)).toHaveLength(1);
  expect(phone.awake).toBe(1);
  room?.onMembers([there(`u:${ME}`), there("u:u-joao")]);
  await settle();
  expect(phone.awake).toBe(0);
});

test("what the call does is said aloud as it changes, never its clock", async () => {
  await inCall();
  room?.onMembers([there(`u:${ME}`), there("u:u-joao")]);
  await settle();
  await Bun.sleep(1100);
  await settle();
  room?.onStatus("reconnecting");
  await settle();
  expect(phone.said.filter((said) => /call|onnect/.test(said)).slice(-2)).toEqual(["2 in the call", "Reconnecting"]);
});

test("on a phone call, the page and the bar say so in place of the clock", async () => {
  await inCall(undefined, <CallTop inside>{null}</CallTop>);
  room?.onMembers([there(`u:${ME}`), there("u:u-joao")]);
  await settle();
  expect(words()).not.toContain("another call");
  await act(async () => otherCall(true));
  await settle();
  expect(words().match(/You're on another call/g)).toHaveLength(2);
  // The bar's own name doesn't have it: a screen reader hears it after that.
  expect(document.querySelector("[aria-label^='Back to the call']")?.getAttribute("aria-valuetext")).toBe(
    "You're on another call",
  );
  await act(async () => otherCall(false));
  await settle();
  expect(words()).not.toContain("another call");
});

test("an ordinary end closes its page by itself, one the person has to know of stays", async () => {
  const ENDED_MS = 3_000;
  for (const [end, goes] of [
    ["ended", true],
    ["left", true],
    ["failed", false],
    ["moved", false],
    ["idle", false],
    ["removed", false],
    ["lost", false],
  ] as const) {
    await inCall();
    const waits: (() => void)[] = [];
    const real = globalThis.setTimeout;
    const clock = spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) =>
      ms === ENDED_MS ? waits.push(run) : real(run, ms)) as never);
    try {
      await act(async () => void leaveCall(end));
      await settle();
    } finally {
      clock.mockRestore();
    }
    expect([end, waits.length > 0]).toEqual([end, goes]);
    if (end === "lost") expect(words()).toContain("Couldn't reconnect");
    const before = phone.back;
    act(() => {
      for (const run of waits) run();
    });
    expect(phone.back - before).toBe(waits.length);
    forgetCall();
  }
});

test("the bar is over the pages while the call is on, which are laid out as under a taller status bar", async () => {
  const { SafeAreaInsetsContext, useSafeAreaInsets } = await import("react-native-safe-area-context");
  const Page = () => <p>top {useSafeAreaInsets().top}</p>;
  const { useNoCallBar } = await import("../../src/features/calls/bar");
  const Whole = () => {
    useNoCallBar(true);
    return null;
  };
  let whole: (on: boolean) => void = () => undefined;
  let outside: (on: boolean) => void = () => undefined;
  function App() {
    const [on, set] = useState(false);
    const [out, setOut] = useState(false);
    whole = set;
    outside = setOut;
    return (
      <SafeAreaInsetsContext.Provider value={{ top: 59, bottom: 34, left: 0, right: 0 }}>
        <CallTop on={out}>
          <CallTop inside>
            <Page />
            {on ? <Whole /> : null}
          </CallTop>
        </CallTop>
      </SafeAreaInsetsContext.Provider>
    );
  }
  await show(<App />);
  expect(words()).toBe("top 59");
  await inCall(undefined, <App />);
  noteOngoing("#launch", 0);
  await settle();
  const bar = () => [...document.querySelectorAll("[aria-label='Back to the call in #launch']")].length;
  expect([bar(), words().includes("top 0")]).toEqual([1, true]);
  // Slides shown whole, a computer lying down.
  await act(async () => whole(true));
  expect([bar(), words().includes("top 59")]).toEqual([0, true]);
  await act(async () => whole(false));
  expect(bar()).toBe(1);
  // A page opened from them isn't: the microphone is never open with no bar.
  await act(async () => whole(true));
  await act(async () => goTo({ focused: false }));
  expect(bar()).toBe(1);
  await act(async () => goTo({ focused: true }));
  expect(bar()).toBe(0);
  await act(async () => whole(false));
  // A page of no workspace over the app's own, then gone again: one bar all the way.
  for (const out of [true, false, null]) {
    await act(async () => (out === null ? Bun.sleep(550) : outside(out)));
    expect([out, bar(), words().includes("top 0")]).toEqual([out, 1, true]);
  }
  await act(async () => void leaveCall());
  await settle();
  expect([bar(), words().includes("top 59")]).toEqual([0, true]);
});

test("a microphone nobody hears says so with Try again, which opens it anew in the same call", async () => {
  await inCall();
  room?.onMicTrouble("silent");
  await settle();
  expect(on().getByRole("alert").textContent).toContain("We can't hear your microphone.");
  order.length = 0;
  await press("Try again");
  await until(() => expect(order).toEqual(["connect"]));
  room?.onStatus("connected");
  await settle();
  expect(on().queryByRole("alert")).toBeNull();
  expect(callNow()?.status).toBe("connected");
});

test("a person whose connection dropped shows as Reconnecting on their tile", async () => {
  await inCall();
  room?.onMembers([there("u:me"), there("u:u-joao", { reconnecting: true })]);
  await settle();
  expect(on().getByText("Reconnecting")).toBeTruthy();
});

test("a person's shared screen takes the main place, opening until its picture comes, with their name out of it", async () => {
  await inCall();
  const people = [there("u:me"), there("u:u-joao", { screen: true })];
  room?.onMembers(people);
  await settle();
  expect(on().getByText("Opening the screen…")).toBeTruthy();
  // Under the picture; their small tile in the strip has its mark alone, and says it to a screen reader.
  expect(on().getAllByText("Sharing their screen")).toHaveLength(1);
  expect(on().getAllByLabelText(/^João.*Sharing their screen$/)).toHaveLength(2);
  sends.add("u:u-joao/screen");
  room?.onMembers([...people]);
  await settle();
  expect(on().queryByText("Opening the screen…")).toBeNull();
  expect(on().getByText("video u:u-joao/screen")).toBeTruthy();
  room?.onMembers([there("u:me"), there("u:u-joao")]);
  await settle();
  expect(on().queryByText("video u:u-joao/screen")).toBeNull();
  expect(on().queryByText("Sharing their screen")).toBeNull();
});

/** The agent's screen in the main place: true; opening out of sight and out of reach: false; not drawn: null. */
const onStage = (agentId: string) => {
  const picture = on().queryByText(new RegExp(`^the screen of ${agentId}`));
  return picture && picture.closest("[data-untouchable][aria-hidden]") === null;
};
const showing = (agentId: string) => there(`a:${agentId}`, { marks: { ...NO_MARKS, screen: true } });

test("an agent's screen takes the main place once its picture is up; the one there keeps it until then", async () => {
  await inCall();
  room?.onMembers([there("u:me"), showing(ADA_ID)]);
  await settle();
  // The tiles have the stage: no strip of people yet.
  expect(onStage(ADA_ID)).toBe(false);
  expect(on().queryByLabelText("People in the call")).toBeNull();
  watching.get(ADA_ID)?.("live");
  await settle();
  expect(onStage(ADA_ID)).toBe(true);
  expect(on().getByLabelText("People in the call")).toBeTruthy();
  room?.onMembers([there("u:me"), showing(ADA_ID), showing(ATLAS_ID)]);
  await settle();
  expect([onStage(ADA_ID), onStage(ATLAS_ID)]).toEqual([true, false]);
  watching.get(ATLAS_ID)?.("live");
  await settle();
  expect([onStage(ADA_ID), onStage(ATLAS_ID)]).toEqual([null, true]);
  // Back to the first: it opens anew, never on the stage from the time before.
  room?.onMembers([there("u:me"), showing(ADA_ID), there(`a:${ATLAS_ID}`)]);
  await settle();
  expect([onStage(ADA_ID), onStage(ATLAS_ID)]).toEqual([false, null]);
});

test("an agent's screen this person can't watch gives the stage back to the tiles until it is shared again", async () => {
  await inCall();
  const sharing = there(`a:${ADA_ID}`, { marks: { ...NO_MARKS, screen: true } });
  room?.onMembers([there("u:me"), sharing]);
  await settle();
  expect(onStage(ADA_ID)).toBe(false);
  watching.get(ADA_ID)?.("live");
  await settle();
  expect(onStage(ADA_ID)).toBe(true);
  // One that drops keeps its place while it comes back.
  watching.get(ADA_ID)?.("connecting");
  await settle();
  expect(onStage(ADA_ID)).toBe(true);
  watching.get(ADA_ID)?.("offline");
  await settle();
  expect(on().queryByText(`the screen of ${ADA_ID}`)).toBeNull();
  room?.onMembers([there("u:me"), there(`a:${ADA_ID}`)]);
  await settle();
  room?.onMembers([there("u:me"), sharing]);
  await settle();
  expect(on().getByText(`the screen of ${ADA_ID}`)).toBeTruthy();
});

test("a computer that couldn't show its agent's screen is woken, and the screen is back on the stage once it can", async () => {
  // The browser's globals come after React Query loads, which then takes this for a server and never polls.
  const server = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
  let up = false;
  const asked: (boolean | undefined)[] = [];
  await inCall((api) => {
    api.desktop.status = async (_org, _agent, _seat, peek) => {
      asked.push(peek);
      return { available: up, reason: up ? null : "offline", running: up, controllerUserId: null } as DesktopStatus;
    };
  });
  room?.onMembers([there("u:me"), there(`a:${ADA_ID}`, { marks: { ...NO_MARKS, screen: true } })]);
  await settle();
  watching.get(ADA_ID)?.("offline");
  await settle();
  expect(on().queryByText(`the screen of ${ADA_ID}`)).toBeNull();
  // Not a peek: this one wakes it.
  expect(asked.at(-1)).toBe(false);
  up = true;
  await until(() => expect(on().getByText(`the screen of ${ADA_ID}`)).toBeTruthy());
  watching.get(ADA_ID)?.("live");
  await settle();
  expect(onStage(ADA_ID)).toBe(true);
  environmentManager.setIsServer(() => server);
}, 15_000);

test("hidden for the agent's other work, the screen it shares later is on the stage as any other", async () => {
  const server = environmentManager.isServer();
  environmentManager.setIsServer(() => false);
  const seen: Partial<DesktopStatus> = { running: true, controllerUserId: null, viaCall: true };
  let now: Partial<DesktopStatus> | null = { ...seen, available: true, reason: null };
  let queries: QueryClient | undefined;
  const Probe = () => {
    queries = useQueryClient();
    return null;
  };
  await inCall(
    (api) => {
      api.desktop.status = async () => {
        if (!now) throw new ApiError(403, "forbidden", "No");
        return now as DesktopStatus;
      };
    },
    <Probe />,
  );
  const ask = async (next: typeof now) => {
    now = next;
    await act(async () => void queries?.invalidateQueries());
    await settle(4);
  };
  const sharing = there(`a:${ADA_ID}`, { marks: { ...NO_MARKS, screen: true } });
  room?.onMembers([there("u:me"), sharing]);
  await settle(4);
  watching.get(ADA_ID)?.("live");
  await settle();
  expect(onStage(ADA_ID)).toBe(true);
  await ask({ ...seen, available: false, running: false, reason: "busy_elsewhere" });
  expect(onStage(ADA_ID)).toBeNull();
  await ask(null);
  room?.onMembers([there("u:me"), there(`a:${ADA_ID}`)]);
  await settle(4);
  now = { ...seen, available: true, reason: null };
  room?.onMembers([there("u:me"), sharing]);
  await settle(4);
  expect(onStage(ADA_ID)).not.toBeNull();
  environmentManager.setIsServer(() => server);
});

test("a screen that was full when this person came is tried again out of sight, until there is a place", async () => {
  const wait = globalThis.setTimeout;
  // Its ten seconds, short.
  globalThis.setTimeout = ((run: () => void, ms?: number) =>
    wait(run, ms === 10_000 ? 50 : ms)) as typeof globalThis.setTimeout;
  try {
    await inCall((api) => {
      api.desktop.status = async () =>
        ({ available: true, reason: null, running: true, controllerUserId: null, viaCall: true }) as DesktopStatus;
    });
    room?.onMembers([there("u:me"), there(`a:${ADA_ID}`, { marks: { ...NO_MARKS, screen: true } })]);
    await settle();
    watching.get(ADA_ID)?.("busy");
    await settle(1);
    expect(onStage(ADA_ID)).toBeNull();
    await act(async () => void (await Bun.sleep(150)));
    expect(onStage(ADA_ID)).toBe(false);
    watching.get(ADA_ID)?.("live");
    await settle();
    expect(onStage(ADA_ID)).toBe(true);
  } finally {
    globalThis.setTimeout = wait;
  }
});

test("a call that drops while I'm muted comes back muted, with a microphone to turn on", async () => {
  await inCall();
  await setMic(false);
  mine = undefined;
  room?.onStatus("lost");
  await until(() => expect(mine).toEqual({ mic: true, muted: true }));
  room?.onStatus("connected");
  await settle();
  expect(callNow()?.mic).toBe(false);
});

/** What the call's screen asked of its server, by route. */
const sent: unknown[][] = [];
/** The call's screen with Lodi showing its computer; `control`: what the server says of who is in control, of its AI. */
async function lodiShowing(
  control: Partial<Pick<CallParticipant, "controlledBy" | "ai" | "voice">>,
  others: object[] = [],
  more: ReactNode = null,
  seed: Partial<ReturnType<typeof seedState>> = {},
  desktop: Partial<DesktopStatus> = {},
) {
  sent.length = 0;
  connects = async () => ({ disconnect: async () => undefined });
  const s = server("in");
  screenCalls = {
    available: async () => ({ available: true, ownAi: true }),
    get: async () =>
      ({
        id: "call",
        channelId: "channel",
        kind: "channel",
        state: "live",
        participants: [
          { kind: "person", id: "me", state: "in", voice: null },
          { kind: "agent", id: LODI_ID, state: "in", voice: "on", ...control },
          ...others,
        ],
      }) as never,
    stopAgentScreen: async (...args) => void sent.push(["stopAgentScreen", ...args.slice(1)]),
  };
  await join(s.calls);
  room?.onMembers([there("u:me"), there(`a:${LODI_ID}`, { marks: { ...NO_MARKS, screen: true } })]);
  await show(
    <>
      <CallScreen callId="call" />
      <ControlTakenOver />
      {more}
    </>,
    {
      state: { ...withRightHand(seedState()), ...seed },
      server: (api) => void fakeBrowserOf.get(api)?.desktops.set(LODI_ID, desktop),
    },
  );
  await settle(4);
}

test("an agent's shown computer in someone's control says who; a tap opens the place this call shows, for this call", async () => {
  await lodiShowing({ controlledBy: "u-joao" });
  expect(words()).toContain("João is in control");
  // On its tile, beside that person's own face.
  expect(on().getByRole("img", { name: "João" }).parentElement?.textContent).toContain("João is in control");
  await press(/^Lodi, João is in control/);
  expect(phone.opened).toEqual([
    { pathname: "/computer/[agentId]", params: { agentId: LODI_ID, seat: "shared", call: "call" } },
  ]);
});

test("a computer this person sees only through the call has no page to open from its tile", async () => {
  await lodiShowing({ controlledBy: "u-joao" }, [], null, {}, { available: true, running: true, viaCall: true });
  expect(words()).toContain("João is in control");
  expect(words()).toContain(`the screen of ${LODI_ID}`);
  expect(pressable(/^Lodi, João is in control/)).toBeNull();
});

test("the right hand's screen on a channel call's stage is its shared place, never the viewer's own", async () => {
  await lodiShowing({});
  expect(words()).toContain(`the screen of ${LODI_ID}, its shared place`);
});

test("on a server whose calls share no control, a tap opens the computer for no call", async () => {
  await lodiShowing({});
  phone.opened.length = 0;
  await press(/^Lodi/);
  expect(phone.opened).toEqual([{ pathname: "/computer/[agentId]", params: { agentId: LODI_ID, seat: "shared" } }]);
});

test("anyone in the call takes an agent's screen off it from its tile's menu; no such choice with none shown", async () => {
  await lodiShowing({});
  await press(/^Lodi/, { hold: 1 });
  await press("Stop sharing Lodi's screen");
  expect(sent).toEqual([["stopAgentScreen", "call", LODI_ID]]);
  room?.onMembers([there("u:me"), there(`a:${LODI_ID}`)]);
  await settle(4);
  await press(on().getByLabelText(/^Lodi/), { hold: 1 });
  expect(pressable("Mute for me")).not.toBeNull();
  expect(pressable("Stop sharing Lodi's screen")).toBeNull();
});

test("Invite ends with who is in the call or on their way, off and with why", async () => {
  // Ada is in the call's media before its row says so.
  await lodiShowing({}, [{ kind: "person", id: "u-joao", state: "ringing", voice: null }]);
  room?.onStatus("connected");
  room?.onMembers([there("u:me"), there(`a:${LODI_ID}`), there(`a:${ADA_ID}`)]);
  await settle(4);
  await press("More");
  await press("Invite");
  await settle(4);
  const rows = controls();
  const off = rows.filter((row) => row.endsWith("(off)"));
  expect(off).toHaveLength(3);
  expect(rows.slice(-3)).toEqual(off);
  expect(off.find((row) => row.startsWith("João"))).toContain("Ringing");
  expect(off.find((row) => row.startsWith("Ada"))).toContain("Already in the call");
  expect(off.find((row) => row.startsWith("Lodi"))).toContain("Already in the call");
});

test("control someone in the call took over from me: I read who has it now; handed back by me, nothing", async () => {
  let queries: QueryClient | undefined;
  const Probe = () => {
    queries = useQueryClient();
    return null;
  };
  await lodiShowing({ controlledBy: ME }, [], <Probe />);
  const control = async (controlledBy: string | null) => {
    queries?.setQueryData<CallView>(callKeys.call(ORG_ID, "call"), (call) =>
      call
        ? { ...call, participants: call.participants.map((p) => (p.kind === "agent" ? { ...p, controlledBy } : p)) }
        : call,
    );
    await settle(4);
  };
  const said = "João is now in control of Lodi's computer";
  await control(null);
  await control("u-joao");
  expect(words()).not.toContain(said);
  await control(ME);
  await control("u-joao");
  expect(words()).toContain(said);
});

/** The ring screen of a call that rings me, and the server's answer to Decline. */
async function ringing(decline: CallsApi["decline"]) {
  const state = seedState();
  screenCalls = {
    get: async () =>
      ({
        id: "call",
        channelId: "channel",
        kind: "dm",
        state: "live",
        participants: [
          { kind: "person", id: "u-joao", state: "in", voice: null },
          { kind: "person", id: state.me?.user.id, state: "ringing", voice: null },
        ],
      }) as never,
    decline,
  };
  await show(<CallScreen callId="call" />, { state });
  await until(() => expect(controls()).toEqual(["Decline", "Answer"]));
}

test("a call that rings vibrates over and over until it is declined, again if that fails, and never past its screen", async () => {
  let refuse: (why: Error) => void = () => undefined;
  await ringing(
    () =>
      new Promise((_, no) => {
        refuse = no;
      }),
  );
  expect(phone.vibrating).toBe(true);
  await press("Decline");
  expect(phone.vibrating).toBe(false);
  refuse(new Error("away"));
  await until(() => expect(phone.vibrating).toBe(true));
  await show(<p>Elsewhere</p>);
  expect(phone.vibrating).toBe(false);
});

test("a ring's vibration stops as the app leaves the front, where the call's end can't reach it, and starts again back in it", async () => {
  await ringing(async () => undefined);
  await act(async () => goTo({ app: "background" }));
  expect(phone.vibrating).toBe(false);
  await act(async () => goTo({ app: "active" }));
  expect(phone.vibrating).toBe(true);
  await show(<p>Elsewhere</p>);
  expect(phone.vibrating).toBe(false);
});

test("an agent whose AI can't answer says why on its tile and in the people list; a tap has the way out, over the call", async () => {
  await lodiShowing({ ai: { code: "no_ai" } });
  room?.onMembers([there("u:me"), there(`a:${LODI_ID}`, { attributes: { state: "thinking" } })]);
  await settle(4);
  expect(words()).toContain("No AI");
  expect(words()).not.toContain("Thinking");
  phone.opened.length = 0;
  await press(/^Lodi, Microphone off, Camera on, No AI/);
  expect(words()).toContain("Lodi won't reply because");
  await press("Connect an AI");
  expect(phone.opened).toEqual([`/connect-ai?agentId=${LODI_ID}`]);
  expect(words()).not.toContain("Lodi won't reply because");
  expect(callNow()?.status).not.toBe("ended");
  await press("People");
  await settle(4);
  expect(words().split("In the call").at(-1)).toMatch(/Lodi\s*No AI/);
});

test("out of voice time and with no AI: each mark opens its own explanation", async () => {
  await lodiShowing({ ai: { code: "no_ai" }, voice: "capped" });
  room?.onMembers([there("u:me"), there(`a:${LODI_ID}`)]);
  await settle(4);
  await press("Lodi's voice is off for this month");
  expect(words()).toContain("Open the chat");
  expect(words()).not.toContain("Lodi won't reply because");
});

test("Invite says which agent has no AI, in place of its role, and still offers it", async () => {
  await lodiShowing({}, [], null, {
    aiStatus: { any: true, agents: [{ agentId: ATLAS_ID, state: "no_ai" }] },
  });
  room?.onStatus("connected");
  await settle(4);
  await press("More");
  await press("Invite");
  await settle(4);
  const atlas = controls().find((row) => row.startsWith("Atlas"));
  expect(atlas).toContain("No AI");
  expect(atlas).not.toContain("(off)");
});

/** In a direct call as `people` say, me a guest in it or not. */
async function direct(o: { guest?: true; people?: CallParticipant[]; guests?: boolean; role?: "member" }) {
  connects = async () => ({ disconnect: async () => undefined });
  const s = server("in");
  screenCalls = {
    available: async () => ({ available: true, recording: true, ...(o.guests ? { guests: true } : {}) }),
    get: async () =>
      ({
        id: "call",
        channelId: "channel",
        kind: "dm",
        state: "live",
        ...(o.guest ? { guest: true } : {}),
        participants: [
          { kind: "person", id: "me", state: "in", voice: null },
          { kind: "agent", id: ADA_ID, state: "in", voice: "on" },
          ...(o.people ?? []),
        ],
      }) as never,
  };
  await join(s.calls, undefined, o.guest);
  room?.onStatus("connected");
  room?.onMembers([there("u:me"), there(`a:${ADA_ID}`), ...(o.people ?? []).map((p) => there(`u:${p.id}`))]);
  const state = seedState();
  const org = state.me?.organizations[0];
  if (org && o.role) org.role = o.role;
  await show(<CallScreen callId="call" />, { state });
  await settle(4);
}

test("a guest's call says Direct call, has nothing to invite, record or take out, and one line for its chat", async () => {
  await direct({ guest: true });
  expect(words()).toContain("Direct call");
  await press("More");
  await settle(4);
  const more = controls();
  expect(more.some((c) => c.startsWith("Invite"))).toBe(false);
  expect(more.some((c) => c.startsWith("Record"))).toBe(false);
  phone.opened.length = 0;
  await press(/^Chat|chat$/i);
  await settle(4);
  expect(words()).toContain("This chat, the transcript and any recording stay in the direct conversation.");
  expect(phone.opened).toEqual([]);
  await press("Close");
  expect(words()).not.toContain("stay in the direct conversation");
  await press("People");
  await settle(4);
  await press(/^Ada/);
  await settle(4);
  expect(pressable("Mute for me") === null).toBe(false);
  expect(pressable("Remove from the call") === null).toBe(true);
});

test("a ring for a guest stops, and its screen closes, once the call is no longer theirs to see", async () => {
  let gone = false;
  screenCalls = {
    available: async () => ({ available: true }),
    get: async () => {
      if (gone) throw new ApiError(404, "call.not_found", "Not found");
      return {
        id: "call",
        channelId: "channel",
        kind: "dm",
        state: "live",
        guest: true,
        participants: [
          { kind: "person", id: "u-joao", state: "in", voice: null },
          { kind: "person", id: seedState().me?.user.id, state: "ringing", voice: null, guest: true },
        ],
      } as never;
    },
  };
  let qc: QueryClient | undefined;
  const Client = () => {
    qc = useQueryClient();
    return null;
  };
  await show(
    <>
      <CallScreen callId="call" />
      <Client />
    </>,
  );
  await settle(4);
  expect(controls()).toContain("Answer");
  gone = true;
  await qc?.invalidateQueries({ queryKey: callKeys.call(ORG_ID, "call") });
  await settle(4);
  expect(controls()).not.toContain("Answer");
  expect(phone.back).toBe(1);
});

test("a guest is marked in the people list, and anyone of the conversation takes them out", async () => {
  await direct({
    people: [{ kind: "person", id: "u-joao", state: "in", voice: null, guest: true }],
    role: "member",
  });
  await press("People");
  await settle(4);
  expect(words()).toMatch(/João\s*Not in this conversation/);
  await press(/^João/);
  await settle(4);
  expect(pressable("Mute for everyone") === null).toBe(true);
  expect(pressable("Remove from the call") === null).toBe(false);
});

test("Invite in a direct call offers everyone else for the call alone, from a server that takes guests", async () => {
  await direct({ guests: true });
  await press("More");
  await press("Invite");
  await settle(4);
  expect(controls().find((row) => row.startsWith("João"))).toContain("Not in this conversation, joins the call only");
  await direct({});
  await press("More");
  await press("Invite");
  await settle(4);
  expect(controls().find((row) => row.startsWith("João"))).toBeUndefined();
});

test("an agent's speaking pace shows and changes beside its voice", async () => {
  const saved: unknown[] = [];
  screenCalls = {
    available: async () => ({ available: true }),
    voices: async () => [],
    setAgentVoice: async (_, __, patch) => void saved.push(patch),
  };
  const ada = { ...seedState().agents.find((a) => a.id === ADA_ID), canManage: true } as Agent;
  await show(<VoiceSection agent={ada} />);
  await settle(4);
  await press(/^Speaking pace/);
  await settle(4);
  await press("Slower");
  await settle(4);
  expect(saved).toEqual([{ callPace: "slower" }]);
});

/** A call I placed on this phone, on every screen that shows it. `says`: the server's next word, `there` the room's. */
async function placed(
  kind: CallView["kind"],
  seats: CallParticipant[],
  more: Partial<CallView> = {},
  answers: Partial<CallsApi> = {},
) {
  const played: SoundName[] = [];
  setSoundPlayer((name) => played.push(name));
  connects = async () => ({ disconnect: async () => undefined });
  let queries: QueryClient | undefined;
  const view = (participants: CallParticipant[], patch: Partial<CallView> = {}): CallView => ({
    id: "call",
    channelId: "channel",
    kind,
    state: "live",
    startedAt: new Date(Date.now() - 65_000).toISOString(),
    startedBy: { kind: "person", id: ME },
    endedAt: null,
    endReason: null,
    participants: [{ kind: "person", id: ME, state: "in", voice: null }, ...participants],
    ...more,
    ...patch,
  });
  const started: string[] = [];
  screenCalls = {
    get: async () => view(seats),
    start: async (_, channelId) => {
      started.push(channelId);
      throw new Error("no server");
    },
    ...answers,
  };
  await joinCall({
    place: placeKey(),
    calls: server("in").calls,
    kind,
    orgId: ORG_ID,
    callId: "call",
    channelId: "channel",
    meId: ME,
    join: { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" },
  });
  const Screens = () => {
    queries = useQueryClient();
    return <CallTop inside>{null}</CallTop>;
  };
  room?.onStatus("connected");
  room?.onMembers([there(`u:${ME}`)]);
  await show(
    <>
      <CallScreen callId="call" />
      <CallerRing />
      <OngoingCallNotice />
      <aside>
        <Screens />
      </aside>
    </>,
  );
  await settle(4);
  const says = async (participants: CallParticipant[], others?: RoomMember[], patch: Partial<CallView> = {}) => {
    queries?.setQueryData(callKeys.call(ORG_ID, "call"), view(participants, patch));
    if (others) room?.onMembers([there(`u:${ME}`), ...others]);
    await settle(4);
  };
  return { says, started, rang: () => played.filter((name) => name === "ringBack").length };
}
const ada = (state: CallParticipant["state"], joinedAt?: string | null): CallParticipant => ({
  kind: "agent",
  id: ADA_ID,
  state,
  voice: "on",
  ...(joinedAt === undefined ? {} : { joinedAt }),
});
const joao = (state: CallParticipant["state"]): CallParticipant => ({
  kind: "person",
  id: "u-joao",
  state,
  voice: null,
  guest: true,
  joinedAt: null,
});
/** The bar, after the call's name, which its workspace doesn't say here. */
const line = () => document.querySelector("aside")?.textContent?.replace("In a call", "");
const ringTime = () => Bun.sleep(800);

test("a direct call I placed rings, on the call's page and the bar, until its agent is in; then the clock from 0:00", async () => {
  const { says, rang } = await placed("dm", [ada("joining", null)]);
  // Under its name, and on the bar in place of the clock.
  expect(on().getAllByText("Ringing")).toHaveLength(2);
  expect(words()).not.toContain("in the call");
  expect(words()).not.toContain("in a moment");
  expect(line()).toBe("Ringing");
  await ringTime();
  expect(rang()).toBe(1);
  // In the room, not hearing yet.
  await says([ada("joining", null)], [there(`a:${ADA_ID}`)]);
  expect(on().getAllByText("Ringing")).toHaveLength(2);

  const now = new Date().toISOString();
  await says([ada("in", now)], [there(`a:${ADA_ID}`)]);
  expect(on().queryByText("Ringing")).toBeNull();
  expect(words()).toMatch(/^Ada0:0\d/);
  expect(line()).toMatch(/^0:0\d$/);
  // Its voice starts again: it reconnects, the clock goes on, nothing rings.
  await says([ada("joining", now)], []);
  expect(on().getByText("Reconnecting")).toBeTruthy();
  expect(on().queryByText("Ringing")).toBeNull();
  expect(line()).toMatch(/^0:\d\d$/);
  await ringTime();
  expect(rang()).toBe(1);
});

test("Android's ongoing notification has no clock while the call rings, then counts from the pick-up as the app does", async () => {
  posted.length = 0;
  const { says } = await placed("dm", [ada("joining", null)]);
  expect(posted.length).toBeGreaterThan(0);
  expect(posted.at(-1)?.since).toBe(0);
  const pickedUp = new Date().toISOString();
  expect(Date.parse(pickedUp)).toBeGreaterThan(callNow()?.startedAt ?? 0);
  await says([ada("in", pickedUp)], [there(`a:${ADA_ID}`)]);
  expect(line()).toBe("0:00");
  expect(posted.at(-1)?.since).toBe(Date.parse(pickedUp));
  // It reconnects: nothing is posted again.
  const times = posted.length;
  await says([ada("joining", pickedUp)], []);
  expect(posted.length).toBe(times);
});

test("an agent added to a channel's call rings on its tile alone: the clock runs, it isn't counted, no tone", async () => {
  const joao: CallParticipant = { kind: "person", id: "u-joao", state: "in", voice: null };
  const { rang, says } = await placed("channel", [joao, ada("joining", null)]);
  await says([joao, ada("joining", null)], [there("u:u-joao")]);
  expect(on().getAllByText("Ringing")).toHaveLength(1);
  expect(words()).toMatch(/0:0\d · 2 in the call/);
  await ringTime();
  expect(rang()).toBe(0);
});

test("an agent that placed the call says Connecting, never Ringing", async () => {
  const { rang } = await placed("dm", [ada("joining", null)], { startedBy: { kind: "agent", id: ADA_ID } });
  expect(on().getByText("Connecting")).toBeTruthy();
  expect(words()).not.toContain("Ringing");
  await ringTime();
  expect(rang()).toBe(0);
});

test("nobody picked up: who it was, with Call again", async () => {
  const { says, started } = await placed("dm", [ada("joining", null)]);
  await says([ada("missed", null)], undefined, { state: "ended" });
  room?.onStatus("ended");
  await settle(4);
  expect(words()).toContain("Ada didn't pick up");
  await press("Call again");
  expect(started).toEqual(["channel"]);
});

test("a guest being called rings on their tile alone, marked and uncounted", async () => {
  await placed("dm", [joao("ringing"), ada("in", new Date().toISOString())]);
  room?.onMembers([there(`u:${ME}`), there(`a:${ADA_ID}`)]);
  await settle(4);
  expect(on().getAllByText("Ringing")).toHaveLength(1);
  expect(words()).toMatch(/0:0\d · 2 in the call/);
  await press("People");
  await settle(4);
  expect(words()).toMatch(/João\s*Not in this conversation, Ringing/);
});

test("a guest whose silence ended the call is named, and Call again rings them into the next one", async () => {
  const since = new Date().toISOString();
  const over = { state: "ended", endReason: "empty" } as const;
  const asked: string[] = [];
  const unanswered = async (guests: boolean) => {
    const { says } = await placed(
      "dm",
      [joao("ringing"), ada("in", since)],
      {},
      {
        available: async () => ({ available: true, ...(guests ? { guests } : {}) }),
        start: async (_, channelId) => {
          asked.push(`start ${channelId}`);
          return { call: { id: "next", channelId, kind: "dm", participants: [] }, join: { kind: "sfu" } } as never;
        },
        invitePerson: async (_, callId, userId) => {
          asked.push(`ring ${userId} into ${callId}`);
          return {} as never;
        },
      },
    );
    await says([ada("left", since), joao("missed")], undefined, over);
    room?.onStatus("ended");
    await settle(4);
  };
  // A server that takes no guests (any more) has nobody to ring again.
  await unanswered(false);
  expect(words()).toContain("Call ended");
  expect(words()).not.toContain("didn't pick up");
  await unanswered(true);
  expect(words()).toContain("João didn't pick up");
  await press("Call again");
  expect(asked).toEqual(["start channel", "ring u-joao into next"]);
});

test("taken out while someone still rang: that is what it says, never who didn't pick up", async () => {
  const { says } = await placed("dm", [ada("joining", null)]);
  await act(async () => void leaveCall("removed"));
  await says([ada("missed", null)], undefined, { state: "ended" });
  expect(words()).toContain("You were removed from the call");
  expect(words()).not.toContain("didn't pick up");
  expect(words()).not.toContain("Call ended");
});

test("hung up while it still rang: the call has no length", async () => {
  const { says } = await placed("dm", [ada("joining", null)]);
  await act(async () => void leaveCall("left"));
  await says([ada("missed", null)], undefined, { state: "ended" });
  expect(words()).toContain("Call ended");
  expect(words()).not.toContain("It lasted");
  expect(words()).not.toContain("didn't pick up");
});

/** The nearest view around `text` that has `prop`. */
const around = (text: string, prop: string) => {
  let view: Element | null = on().getByText(text);
  while (view && !given.get(view)?.[prop]) view = view.parentElement;
  return view as Element;
};
const lay = (view: Element, y: number, height: number) =>
  act(async () => given.get(view)?.onLayout({ nativeEvent: { layout: { x: 0, y, width: 390, height } } }));
/** How far down the page's words begin. */
const wordsFrom = (text: string) =>
  Object.assign({}, ...[given.get(around(text, "contentContainerStyle"))?.contentContainerStyle].flat()).paddingTop;

test("a call that ends keeps its page: who it was with where their face was, why under their name, and what can be done", async () => {
  for (const [end, why, buttons] of [
    ["failed", "The call didn't connect", ["Close", "Try again"]],
    ["moved", "You joined this call on another device.", ["Close", "Join here"]],
    ["removed", "You were removed from the call.", ["Close"]],
    ["idle", "The call ended after a quiet while.", ["Close"]],
    ["left", "Call ended", ["Close"]],
  ] as const) {
    const { says } = await placed("dm", [ada("in", new Date().toISOString())]);
    await says([ada("in", new Date().toISOString())], [there(`a:${ADA_ID}`)]);
    const main = around("Ada", "contentContainerStyle").parentElement as Element;
    // The line under the name is as big here as where the call ended.
    const clock = on()
      .getAllByText(/^0:0\d$/)
      .find((said) => main.contains(said));
    expect(given.get(clock as Element)?.maxFontSizeMultiplier).toBe(2);
    await lay(main, 60, 560);
    await lay(around("Ada", "onLayout"), 150, 230);
    await act(async () => void leaveCall(end));
    await settle(4);
    expect([end, words().startsWith(`Ada${why}`)]).toEqual([end, true]);
    expect(controls().slice(0, buttons.length)).toEqual([...buttons]);
    // 60 to the page's main part and 150 to the column whose first part is the face, 16 under its top.
    expect(wordsFrom("Ada")).toBe(60 + 150);
    expect([end, given.get(on().getByText(why))?.maxFontSizeMultiplier]).toEqual([end, 2]);
    // In the largest text they are too tall for the room under it: they go up as much as shows them whole.
    const told = around("Ada", "onLayout");
    await lay(around("Ada", "contentContainerStyle"), 0, 520);
    await lay(told, 210, 400);
    expect(wordsFrom("Ada")).toBe(520 - 400 - 24);
    forgetCall();
  }
});

test("where a call rings and where it ended, the buttons clear the system's own bar as the call's do", async () => {
  const { SafeAreaInsetsContext } = await import("react-native-safe-area-context");
  const { RingPage } = await import("../../src/features/calls/RingPage");
  const { Text } = await import("../../src/ui");
  await show(
    <SafeAreaInsetsContext.Provider value={{ top: 0, left: 0, right: 0, bottom: 34 }}>
      <RingPage agent={false} face={null} actions={<p>Answer</p>}>
        <Text variant="callout">Calling you</Text>
      </RingPage>
    </SafeAreaInsetsContext.Provider>,
  );
  expect(given.get(on().getByText("Calling you"))?.maxFontSizeMultiplier).toBe(2);
  expect(styleOf(on().getByText("Answer").parentElement as Element).paddingBottom).toBe(34 + 32);
});

test("a call of several that ends is told by its own name, in the middle of its page", async () => {
  const joao: CallParticipant = { kind: "person", id: "u-joao", state: "in", voice: null };
  const both = [joao, ada("in", new Date().toISOString())];
  const { says } = await placed("channel", both);
  await says(both, [there("u:u-joao"), there(`a:${ADA_ID}`)]);
  noteOngoing("#launch", 0);
  await act(async () => void leaveCall("removed"));
  await settle(4);
  expect(words()).toMatch(/^#launchYou were removed from the call\./);
  expect(wordsFrom("#launch")).toBeUndefined();
});

test("a server from before joinedAt: the agent rings, its clock is this phone's own", async () => {
  const { says } = await placed("dm", [ada("joining")], { startedBy: undefined });
  expect(on().getAllByText("Ringing")).toHaveLength(1);
  expect(line()).toMatch(/^0:0\d$/);
  await says([ada("in")], [there(`a:${ADA_ID}`)]);
  expect(on().queryByText("Ringing")).toBeNull();
});

test("a call has a live connection of its own, of its server and workspace, until it ends", async () => {
  lines.length = 0;
  connects = async () => ({ disconnect: async () => undefined });
  const s = server("in");
  await join(s.calls);
  expect(lines.map((l) => l.url)).toEqual([expect.stringContaining(`/api/ws?orgId=${ORG_ID}`)]);
  act(() => lines[0]?.open());
  lines[0]?.push({
    type: "event",
    scope: "user",
    event: { type: "call.ring_ended", callId: "call", reason: "removed" },
  });
  expect(callNow()?.end).toBe("removed");
  await callLeft();
  expect(lines[0]?.closed).toBe(true);
});

test("the notification's Mute turns the microphone off and on, and says which it does next", async () => {
  await inCall();
  mute("another call");
  expect(callNow()?.mic).toBe(true);
  mute("call");
  await settle();
  expect(callNow()?.mic).toBe(false);
  expect(posted.at(-1)).toMatchObject({ mic: "off", mute: "Unmute" });
  mute("call");
  await settle();
  expect(posted.at(-1)).toMatchObject({ mic: "on", mute: "Mute" });
});

test("muted before it connects, the call connects muted; muted as it connects, it is muted then", async () => {
  const turned: boolean[] = [];
  let connected: () => void = () => undefined;
  const opened = { disconnect: async () => undefined, setMic: async (on: boolean) => void turned.push(on) };
  connects = () => new Promise((r) => (connected = () => r(opened)));
  const joining = join(server("in").calls);
  void setMic(false);
  await Bun.sleep(5);
  expect(mine).toEqual({ mic: true, muted: true });
  void setMic(true);
  connected();
  await joining;
  expect(turned).toEqual([true]);
});

test("the clock counts from the connection, not from the press", async () => {
  connects = async () => ({ disconnect: async () => undefined });
  await join(server("in").calls);
  const pressed = callNow()?.startedAt ?? 0;
  setSystemTime(pressed + 9_000);
  room?.onStatus("connected");
  expect(callNow()?.startedAt).toBe(pressed + 9_000);
  // A drop that heals leaves it alone.
  setSystemTime(pressed + 20_000);
  room?.onStatus("reconnecting");
  room?.onStatus("connected");
  expect(callNow()?.startedAt).toBe(pressed + 9_000);
  setSystemTime();
});

/** The call looked at every few ms in place of every 5 s, from the next one joined on. */
function looksOften() {
  const every = globalThis.setInterval;
  globalThis.setInterval = ((run: () => void, ms: number) => every(run, ms === 5_000 ? 5 : ms)) as typeof setInterval;
  return () => {
    globalThis.setInterval = every;
    setSystemTime();
  };
}
const later = async (ms: number) => {
  setSystemTime(Date.now() + ms);
  await act(() => Bun.sleep(30));
};

test("alone and quiet with the app away, a notification with a sound asks; its tap opens the call, which is being here", async () => {
  notices.clear();
  const usual = looksOften();
  try {
    await inCall();
    room?.onMembers([there("u:me")]);
    // Its own page asks by itself while it is in front.
    await later(4 * 60_000);
    expect(callNow()?.idle).toBe("prompt");
    expect([...notices.keys()]).toEqual([]);
    act(() => markActive());
    act(() => goTo({ app: "background" }));
    await later(4 * 60_000);
    const [first] = notices.keys();
    const [asked] = notices.values();
    expect(asked).toMatchObject({ title: "Still here?", sound: true });
    expect(hrefForPush(readPushData(asked?.data))).toBe("/call/call");
    expect(readPushData(asked?.data)).toMatchObject({ orgId: ORG_ID });
    act(() => goTo({ app: "active" }));
    await show(<CallScreen callId="call" />);
    expect(callNow()?.idle).toBe("awake");
    expect(notices.size).toBe(0);
    // The next one is another to the system, and to what tells a tap taken already.
    act(() => goTo({ app: "background" }));
    await later(4 * 60_000);
    expect(notices.size).toBe(1);
    expect([...notices.keys()]).not.toContain(first);
  } finally {
    act(() => goTo({ app: "active" }));
    usual();
  }
});

test("a call that couldn't reconnect ends by itself a minute later with the app away, and says so", async () => {
  notices.clear();
  const usual = looksOften();
  try {
    await inCall();
    // The media tries for ever by itself; two minutes in, its microphone is let go of.
    const before = closed;
    room?.onStatus("reconnecting");
    await later(110_000);
    expect(callNow()?.status).toBe("reconnecting");
    await later(11_000);
    expect(callNow()?.status).toBe("lost");
    expect(closed).toBe(before + 1);
    // Someone looks at it, with Try again under their thumb.
    await later(120_000);
    expect(callNow()?.status).toBe("lost");
    act(() => goTo({ app: "background" }));
    await later(0);
    expect(callNow()).toMatchObject({ status: "ended", end: "lost" });
    await later(0);
    expect([...notices.keys()]).toEqual(["Couldn't reconnect"]);
  } finally {
    act(() => goTo({ app: "active" }));
    usual();
  }
});

test("with another workspace on screen the call keeps its name and clock, on the bar and for its notification", async () => {
  connects = async () => ({ disconnect: async () => undefined });
  let read = 0;
  screenCalls = { get: async () => new Promise<never>(() => void read++) };
  await joinCall({
    place: placeKey(),
    calls: server("in").calls,
    orgId: "northwind",
    callId: "call",
    channelId: "channel",
    meId: "me",
    join: { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" },
  });
  const pickedUp = (callNow()?.startedAt ?? 0) - 65_000;
  setSystemTime(pickedUp);
  room?.onStatus("connected");
  setSystemTime();
  noteOngoing("#launch", pickedUp);
  room?.onMembers([there("a:elsewhere", { speaking: true })]);
  await show(
    <>
      <OngoingCallNotice />
      <CallTop inside>{null}</CallTop>
    </>,
  );
  expect(words()).toMatch(/^#launch1:0\d/);
  expect(controls()).toEqual(expect.arrayContaining(["Back to the call in #launch"]));
  expect(posted.at(-1)).toMatchObject({ place: "#launch", since: pickedUp });
  expect(read).toBe(0);
});

/**
 * The home and the conversation of a call João is in, on a server where my seat is `mine`. `ask` reads the lists again,
 * as an event or the next half minute does; a `leave` waits for `answer`: `lost` is one the server never heard.
 */
async function besideCall(mine: CallParticipant["state"] | null) {
  connects = async () => ({ disconnect: async () => undefined });
  const at = { mine, ada: false, reads: 0, held: null as (() => void)[] | null };
  type Leave = "taken" | "refused" | "lost";
  let left: (how: Leave) => void = () => undefined;
  /** How long before each leave the person had left, as it told the server. */
  const leaves: (number | undefined)[] = [];
  const view = (): CallView => ({
    id: "call",
    channelId: "channel",
    kind: "channel",
    state: "live",
    startedAt: new Date(Date.now() - 65_000).toISOString(),
    endedAt: null,
    endReason: null,
    participants: [
      { kind: "person", id: "u-joao", state: "in", voice: null },
      ...(at.ada ? [{ kind: "agent" as const, id: ADA_ID, state: "in" as const, voice: "on" as const }] : []),
      ...(at.mine ? [{ kind: "person" as const, id: ME, state: at.mine, voice: null }] : []),
    ],
  });
  /** As it is when asked, answered once the test lets it (`held`). */
  const answer = async <T,>(value: T) => {
    at.reads++;
    if (at.held) await new Promise<void>((go) => at.held?.push(go));
    return value;
  };
  const seat: CallView["participants"][number]["state"][] = ["in", "joining"];
  const calls = {
    ...server("in").calls,
    get: async () => view(),
    available: async () => ({ available: true }),
    live: () => answer([view()]),
    presence: () =>
      answer(
        view()
          .participants.filter((p) => seat.includes(p.state))
          .map(({ kind, id }) => ({ kind, id, channelId: "channel" })),
      ),
    marks: async () => undefined,
    leave: (_: string, __: string, ago?: number) => {
      leaves.push(ago);
      return new Promise<void>((yes, no) => {
        left = (how) => {
          if (how === "lost") return no(new TypeError("Network request failed"));
          if (how === "refused") return no(new ApiError(409, "call.unavailable", "No calls here"));
          at.mine = null;
          yes();
        };
      });
    },
  } as unknown as CallsApi;
  screenCalls = calls;
  let queries: QueryClient | undefined;
  const Around = () => {
    useMySeat();
    queries = useQueryClient();
    const there = [...useCallPresence().keys()].join(" ");
    return (
      <>
        <LiveCallNotices />
        {useCallStrip("channel", true)}
        <p>{`there: ${there}`}</p>
      </>
    );
  };
  const enter = () =>
    act(async () => {
      await joinCall({
        place: placeKey(),
        calls,
        orgId: ORG_ID,
        callId: "call",
        channelId: "channel",
        meId: ME,
        join: { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" },
      });
      await media({ op: "open" });
      room?.onStatus("connected");
    });
  const ask = async () => {
    void act(() => void queries?.invalidateQueries({ queryKey: callKeys.live(ORG_ID) }));
    await settle(4);
  };
  const leave = async () => {
    act(() => void leaveCall("left"));
    // As it is drawn in that very moment, then once the media is let go of.
    const first = words();
    await settle(4);
    return first;
  };
  return {
    at,
    calls,
    leaves,
    enter,
    ask,
    leave,
    show: async () => {
      await show(<Around />);
      await settle(4);
    },
    answer: async (how: Leave = "taken") => {
      await act(async () => left(how));
      await settle(4);
    },
  };
}
const ELSEWHERE = /another device/;
const ALONE_THERE = /A call is on with 1 person.*A call is on here with 1 person.*there: person:u-joao$/;

test("hung up here, nothing says I am in the call on another device: not at once, nor by a list asked for before", async () => {
  const s = await besideCall("in");
  await s.enter();
  await s.show();
  expect(words()).toMatch(/^there: person:u-joao person:/);
  // One read is on its way as I hang up, and answers late.
  s.at.held = [];
  await s.ask();
  expect(await s.leave()).toMatch(ALONE_THERE);
  const late = s.at.held;
  s.at.held = null;
  for (const go of late) await act(async () => go());
  await settle(4);
  expect(words()).toMatch(ALONE_THERE);
  // Read again with the server not told yet.
  await s.ask();
  expect(words()).toMatch(ALONE_THERE);
  const { reads } = s.at;
  await s.answer();
  expect(words()).toMatch(ALONE_THERE);
  expect(s.at.reads).toBeGreaterThan(reads);

  // The same call joined again right away, and left once more.
  s.at.mine = "in";
  await s.enter();
  await s.ask();
  expect(words()).toMatch(/^there: person:u-joao person:/);
  expect(await s.leave()).toMatch(ALONE_THERE);
  await s.answer();
  expect(words()).toMatch(ALONE_THERE);
  // Then joined on a computer: that one is told.
  s.at.mine = "in";
  await s.ask();
  expect(words()).toMatch(/^You're in a call on another device.*You're in this call on another device/);
});

test("a leave the server refuses ends in what it says; a seat my other device took is said at once", async () => {
  const s = await besideCall("in");
  await s.enter();
  await s.show();
  expect(await s.leave()).toMatch(ALONE_THERE);
  await s.answer("refused");
  expect(words()).toMatch(ELSEWHERE);
  s.at.mine = null;
  await s.ask();
  expect(words()).toMatch(ALONE_THERE);

  s.at.mine = "in";
  await s.enter();
  await s.ask();
  expect(words()).not.toMatch(ELSEWHERE);
  await act(async () => leaveCall("moved"));
  await settle(4);
  expect(words()).toMatch(ELSEWHERE);
});

test("a leave that got no answer never reads as another device's: it is told again until the server hears it", async () => {
  const s = await besideCall("in");
  await s.enter();
  await s.show();
  await s.leave();
  await s.answer("lost");
  expect(words()).toMatch(ALONE_THERE);
  await s.ask();
  expect(s.at.mine).toBe("in");
  expect(words()).toMatch(ALONE_THERE);
  await act(() => Bun.sleep(1_100));
  expect(s.leaves).toEqual([undefined, expect.any(Number)]);
  expect(s.leaves[1]).toBeGreaterThanOrEqual(1_000);
  await s.answer();
  expect(words()).toMatch(ALONE_THERE);
  // Joined on a computer since: said.
  s.at.mine = "in";
  await s.ask();
  expect(words()).toMatch(ELSEWHERE);

  // Joined again here before it was heard: never told again, or it would take this phone out.
  await s.enter();
  await s.leave();
  await s.answer("lost");
  await s.enter();
  const { length } = s.leaves;
  await act(() => Bun.sleep(1_100));
  expect(s.leaves).toHaveLength(length);
  await s.leave();
  await s.answer();
});

test("a call asked for with the answer lost: the seat the server kept for it goes back, never read as another device's", async () => {
  // Under the toast that says it didn't work.
  const SAID_ALONE =
    /A call is on with 1 person.*A call is on here with 1 person.*there: person:u-joaoSomething went wrong/;
  const s = await besideCall(null);
  s.calls.start = async () => {
    s.at.mine = "joining";
    throw new TypeError("Network request failed");
  };
  await s.show();
  await press(on().getAllByRole("button", { name: "Join the call" })[1] as HTMLElement);
  await s.ask();
  expect(s.at.mine).toBe("joining");
  expect(words()).toMatch(SAID_ALONE);
  expect(s.leaves).toHaveLength(1);
  await s.answer();
  expect(s.at.mine).toBeNull();
  expect(words()).toMatch(SAID_ALONE);

  // The seat is another device's by then: it keeps it, and that is said.
  s.calls.start = async () => {
    s.at.mine = "in";
    throw new TypeError("Network request failed");
  };
  await press(on().getAllByRole("button", { name: "Join the call" })[1] as HTMLElement);
  await settle(4);
  expect(s.leaves).toHaveLength(1);
  expect(words()).toMatch(ELSEWHERE);
});

test("joined from the call's own page, my tile is there as it connects: the page's own call keeps my seat", async () => {
  const s = await besideCall(null);
  s.at.ada = true;
  let seated: () => void = () => undefined;
  s.calls.token = async () => {
    s.at.mine = "joining";
    await new Promise<void>((go) => (seated = go));
    return { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" };
  };
  let queries: QueryClient | undefined;
  const Page = () => {
    useMySeat();
    queries = useQueryClient();
    return <CallScreen callId="call" />;
  };
  await show(<Page />);
  await settle(4);
  await press("Join the call");
  const key = callKeys.call(ORG_ID, "call");
  await act(async () => queries?.invalidateQueries({ queryKey: key }));
  await settle(4);
  // Whatever is asked from here on has no answer yet.
  s.calls.get = () => new Promise<never>(() => undefined);
  connects = () => new Promise((_, no) => signal?.addEventListener("abort", () => no(new Error("left"))));
  await act(async () => seated());
  await settle(4);
  expect(callNow()?.status).toBe("connecting");
  const mine = queries?.getQueryData<CallView>(key)?.participants.find((p) => p.id === ME);
  expect(mine?.state).toBe("joining");
  expect(words()).toMatch(/You/);
  await s.leave();
  await s.answer();
});

test("taken out, or over for everyone: a list from before says neither that I am there nor that it goes on", async () => {
  const s = await besideCall("in");
  await s.enter();
  await s.show();
  s.at.held = [];
  act(() => void leaveCall("removed"));
  expect(words()).toMatch(ALONE_THERE);
  await settle(4);
  s.at.held = null;
  s.at.mine = "in";
  await s.enter();
  await s.ask();
  s.at.held = [];
  act(() => void leaveCall("ended"));
  expect(words()).toBe("there: person:u-joao");
  await settle(4);
});

test("on my way in from the conversation, no list says I am there on another device before this phone is in", async () => {
  const s = await besideCall(null);
  let seated: () => void = () => undefined;
  s.calls.start = async () => {
    s.at.mine = "joining";
    await new Promise<void>((go) => (seated = go));
    return { call: await s.calls.get(ORG_ID, "call"), join: await s.calls.token(ORG_ID, "call") };
  };
  s.calls.token = async () => ({ kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" });
  await s.show();
  expect(words()).toMatch(ALONE_THERE);
  await press(on().getAllByRole("button", { name: "Join the call" })[1] as HTMLElement);
  await s.ask();
  expect(s.at.mine).toBe("joining");
  expect(words()).toMatch(ALONE_THERE);
  await act(async () => seated());
  await settle(4);
  expect(callNow()?.status).toBe("connecting");
  expect(words()).toMatch(/^there: person:u-joao person:/);
  await s.leave();
  await s.answer();
});

test("a call's one line is about who speaks, else about an agent that thinks, never about me", () => {
  const thinks = there("a:ada", { attributes: { state: "thinking" } });
  const me = there("u:me", { speaking: true });
  expect(onTheFloor([me], "u:me")).toBeNull();
  expect(onTheFloor([me, thinks], "u:me")).toEqual({ kind: "agent", id: "ada", does: "thinking" });
  expect(onTheFloor([me, thinks, there("u:rita", { speaking: true })], "u:me")).toEqual({
    kind: "person",
    id: "rita",
    does: "speaking",
  });
  expect(onTheFloor([there("a:ada", { attributes: { state: "working" } })], "u:me")).toBeNull();
});
