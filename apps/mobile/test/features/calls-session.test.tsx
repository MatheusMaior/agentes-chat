import { afterEach, expect, mock, test } from "bun:test";
import { type Agent, type ApiClient, ApiError, type DesktopStatus, type DesktopViewState } from "@agenteschat/client";
import { NO_MARKS } from "@agenteschat/client/lib/call-room";
import { forgetCallSeats } from "@agenteschat/client/lib/call-seat";
import { useSeat } from "@agenteschat/client/lib/seat-context";
import { type SoundName, setSoundPlayer } from "@agenteschat/client/lib/sounds";
import { environmentManager, type QueryClient, useQueryClient } from "@tanstack/react-query";
import { act, type ReactNode } from "react";
import { fakeBrowserOf, LODI_ID, withRightHand } from "../../../web/test/fake-api";
import type { OngoingCall } from "../../src/features/calls/call-service";
import type { RoomMember } from "../../src/features/calls/logic";
import type { RoomHandlers } from "../../src/features/calls/room-sfu";
import type { CallsApi } from "../../src/features/calls/routes";
import type { CallParticipant, CallView, MediaRequest } from "../../src/features/calls/types";
import { goTo } from "../native";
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
/** Android's ongoing notification: each time it was posted, and its Hang up. */
const posted: OngoingCall[] = [];
let hangUp: (callId: string) => void = () => undefined;
mock.module("../../src/features/calls/call-service", () => ({
  startCallService: (call: OngoingCall) => {
    order.push("service");
    posted.push(call);
  },
  stopCallService: () => void order.push("service gone"),
  onCallHangUp: (hear: typeof hangUp) => {
    hangUp = hear;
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
mock.module("../../src/features/calls/api", () => ({ callsApiOf: () => screenCalls }));
/** A raised hand's own motion, which has no phone here. */
mock.module("../../src/features/calls/hand", () => ({
  HandFace: ({ children }: { children: ReactNode }) => children,
  HandChip: () => null,
}));
const { callLeft, callNow, forgetCall, joinCall, leaveCall, setCamera, setMic } = await import(
  "../../src/features/calls/session"
);
const { CallScreen } = await import("../../src/features/calls/CallScreen");
const { forgetRings } = await import("../../src/features/calls/rings");
const { VoiceSection } = await import("../../src/features/calls/VoiceSection");
const { CallerRing, ControlTakenOver, OngoingCallNotice } = await import("../../src/features/calls/entry");
const { CallLine, useCallOn } = await import("../../src/features/calls/CallLine");
const { callKeys } = await import("../../src/features/calls/queries");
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
    calls,
    ...(kind ? { kind } : {}),
    ...(guest ? { guest } : {}),
    orgId: "org",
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
  expect(order).toEqual(["service", "connect", "disconnect", "service gone"]);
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
  await show(<OngoingCallNotice />);
  const since = callNow()?.startedAt;
  expect(posted.at(-1)).toEqual({
    callId: "call",
    text: "In a call",
    place: "Direct call",
    since: since ?? 0,
    mic: true,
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

/** In the call, connected, its screen drawn, the room heard from by `room`. */
async function inCall(answers?: (api: ApiClient) => void, more: ReactNode = null) {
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
    const session = useCallOn();
    return session && <CallLine session={session} inline />;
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
const line = () => document.querySelector("aside")?.textContent;
const ringTime = () => Bun.sleep(800);

test("a direct call I placed rings, on the call's screen and the line over the tabs, until its agent is in; then the clock from 0:00", async () => {
  const { says, rang } = await placed("dm", [ada("joining", null)]);
  // Its tile, and the bar in place of the clock and the count.
  expect(on().getAllByText("Ringing")).toHaveLength(3);
  expect(words()).not.toContain("in the call");
  expect(words()).not.toContain("in a moment");
  expect(line()).toBe("Ringing");
  await ringTime();
  expect(rang()).toBe(1);
  // In the room, not hearing yet.
  await says([ada("joining", null)], [there(`a:${ADA_ID}`)]);
  expect(on().getAllByText("Ringing")).toHaveLength(3);

  const now = new Date().toISOString();
  await says([ada("in", now)], [there(`a:${ADA_ID}`)]);
  expect(on().queryByText("Ringing")).toBeNull();
  expect(words()).toMatch(/0:0\d · 2 in the call/);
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
  const pickedUp = new Date(Date.now() - 20_000).toISOString();
  await says([ada("in", pickedUp)], [there(`a:${ADA_ID}`)]);
  expect(line()).toMatch(/^0:2\d$/);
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

test("a server from before joinedAt: the agent rings, its clock is this phone's own", async () => {
  const { says } = await placed("dm", [ada("joining")], { startedBy: undefined });
  expect(on().getAllByText("Ringing")).toHaveLength(1);
  expect(line()).toMatch(/^0:0\d$/);
  await says([ada("in")], [there(`a:${ADA_ID}`)]);
  expect(on().queryByText("Ringing")).toBeNull();
});
