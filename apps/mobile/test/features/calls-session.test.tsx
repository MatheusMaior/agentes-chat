import { afterEach, expect, mock, test } from "bun:test";
import type { ApiClient, DesktopStatus, DesktopViewState } from "@agenteschat/client";
import { NO_MARKS } from "@agenteschat/client/lib/call-room";
import { useSeat } from "@agenteschat/client/lib/seat-context";
import { environmentManager } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { LODI_ID, withRightHand } from "../../../web/test/fake-api";
import type { RoomMember } from "../../src/features/calls/logic";
import type { RoomHandlers } from "../../src/features/calls/room-sfu";
import type { CallsApi } from "../../src/features/calls/routes";
import type { MediaRequest } from "../../src/features/calls/types";
import { goTo } from "../native";
import { ADA_ID, controls, on, phone, press, seedState, settle, show, until, words } from "../render";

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
mock.module("../../src/features/calls/call-service", () => ({
  startCallService: () => void order.push("service"),
  stopCallService: () => undefined,
}));
mock.module("expo-audio", () => ({
  setAudioModeAsync: async () => undefined,
  requestRecordingPermissionsAsync: async () => ({ granted: true }),
  createAudioPlayer: () => ({ volume: 1, play: () => undefined, seekTo: async () => undefined }),
}));
mock.module("expo-network", () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
mock.module("../../src/features/calls/api", () => ({ callsApiOf: () => screenCalls }));
/** A raised hand's own motion, which has no phone here. */
mock.module("../../src/features/calls/hand", () => ({
  HandFace: ({ children }: { children: ReactNode }) => children,
  HandChip: () => null,
}));
const { callLeft, callNow, forgetCall, joinCall, leaveCall, setMic } = await import("../../src/features/calls/session");
const { CallScreen } = await import("../../src/features/calls/CallScreen");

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
const join = (calls: CallsApi, kind?: string) =>
  joinCall({
    calls,
    ...(kind ? { kind } : {}),
    orgId: "org",
    callId: "call",
    channelId: "channel",
    meId: "me",
    join: { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" },
  });

afterEach(async () => {
  void leaveCall();
  forgetCall();
});

test("leaving while it connects stops the join, and leaves my other device in the call", async () => {
  connects = () => new Promise((_, no) => signal?.addEventListener("abort", () => no(new Error("left"))));
  const s = server("in");
  const joining = join(s.calls);
  await Bun.sleep(5);
  await show(<CallScreen callId="call" />);
  expect(controls()).toEqual(expect.arrayContaining(["Mute (off)", "Camera (off)", "Speaker (off)", "Leave"]));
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
  expect(controls()).toEqual(["Try again", "Close"]);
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

/** In the call, connected, its screen drawn, the room heard from by `room`. */
async function inCall(answers?: (api: ApiClient) => void) {
  connects = async () => ({
    disconnect: async () => undefined,
    setFacing: async () => undefined,
    setMic: async () => undefined,
    videoOf: (who: string, name?: string) => (sends.has(`${who}/${name}`) ? { streamURL: `${who}/${name}` } : null),
    watch: () => () => undefined,
  });
  const s = server("in");
  Object.assign(s.calls, { token: async () => ({ kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" }) });
  screenCalls = { get: async () => new Promise<never>(() => undefined) };
  await join(s.calls);
  room?.onStatus("connected");
  await show(<CallScreen callId="call" />, { ...(answers ? { server: answers } : {}) });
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
  // Under the picture, and on their tile in the strip.
  expect(on().getAllByText("Sharing their screen")).toHaveLength(2);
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

test("an agent's screen this person can't watch gives the stage back to the tiles until it is shared again", async () => {
  await inCall();
  const sharing = there(`a:${ADA_ID}`, { marks: { ...NO_MARKS, screen: true } });
  room?.onMembers([there("u:me"), sharing]);
  await settle();
  expect(on().getByText(`the screen of ${ADA_ID}`)).toBeTruthy();
  watching.get(ADA_ID)?.("live");
  await settle();
  expect(on().getByText(`the screen of ${ADA_ID}`)).toBeTruthy();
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
  environmentManager.setIsServer(() => server);
}, 15_000);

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

/** The call's screen with Lodi showing its computer; `control`: what the server says of who is in control. */
async function lodiShowing(control: { controlledBy?: string | null }) {
  connects = async () => ({ disconnect: async () => undefined });
  const s = server("in");
  screenCalls = {
    get: async () =>
      ({
        id: "call",
        channelId: "channel",
        kind: "channel",
        state: "live",
        participants: [
          { kind: "person", id: "me", state: "in", voice: null },
          { kind: "agent", id: LODI_ID, state: "in", voice: "on", ...control },
        ],
      }) as never,
  };
  await join(s.calls);
  room?.onMembers([there("u:me"), there(`a:${LODI_ID}`, { marks: { ...NO_MARKS, screen: true } })]);
  await show(<CallScreen callId="call" />, { state: withRightHand(seedState()) });
  await settle(4);
}

test("an agent's shown computer in someone's control says who; a tap opens the place this call shows, for this call", async () => {
  await lodiShowing({ controlledBy: "u-joao" });
  expect(words()).toContain("João is in control");
  await press(/^Lodi, João is in control/);
  expect(phone.opened).toEqual([
    { pathname: "/computer/[agentId]", params: { agentId: LODI_ID, seat: "shared", call: "call" } },
  ]);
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
