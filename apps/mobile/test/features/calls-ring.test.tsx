import { afterEach, beforeEach, expect, mock, setSystemTime, test } from "bun:test";
import {
  type ApiClient,
  ApiError,
  type CallRing,
  type CallRingOverReason,
  type CallsRinging,
} from "@agenteschat/client";
import { forgetCallSeats } from "@agenteschat/client/lib/call-seat";
import { type SoundName, setSoundPlayer } from "@agenteschat/client/lib/sounds";
import { act, useEffect } from "react";
import type { RoomHandlers } from "../../src/features/calls/room-sfu";
import type { CallsApi } from "../../src/features/calls/routes";
import type { CallView } from "../../src/features/calls/types";
import { moveTo, pass, push, sockets } from "../chat";
import { tell } from "../native";
import { ADA_ID, controls, ORG_ID, phone, press, pressable, Stacked, seedState, show, words } from "../render";

/**
 * A call that rings in the open app, whichever workspace it is in and however the phone hears of it: over the real
 * socket, its screen on the stack. The server and the call's media are stand-ins.
 */

let api: Partial<CallsApi> = {};
mock.module("../../src/features/calls/api", () => ({ callsApiOf: () => api }));
/** What the call's media last says of itself. */
let media: RoomHandlers | undefined;
/** Whether the last call started on the loudspeaker. */
let loud: boolean | undefined;
mock.module("../../src/features/calls/room-sfu", () => ({
  connectSfuRoom: async (o: { speaker?: boolean }, h: RoomHandlers) => {
    media = h;
    loud = o.speaker;
    return { disconnect: async () => undefined };
  },
}));
mock.module("../../src/features/calls/call-service", () => ({
  startCallService: () => undefined,
  stopCallService: () => undefined,
  onCallHangUp: () => undefined,
  onCallMute: () => undefined,
}));
/** What the app told the system's own ring (Android), and how that one tells the app a ring ended. */
let told: string[] = [];
let ringEnded: (ring: { ringId: string; callId: string; orgId: string }) => void = () => undefined;
mock.module("../../src/features/calls/system-ring", () => ({
  ringIsHere: (id: string) => void told.push(`here ${id}`),
  ringIsOver: (id: string) => void told.push(`over ${id}`),
  onRingOver: (hear: typeof ringEnded) => {
    ringEnded = hear;
    return () => undefined;
  },
}));
mock.module("expo-audio", () => ({
  setAudioModeAsync: async () => undefined,
  requestRecordingPermissionsAsync: async () => ({ granted: true }),
  createAudioPlayer: () => ({ volume: 1, play: () => undefined, seekTo: async () => undefined }),
}));
mock.module("expo-network", () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
/** The looks of the agents' faces drawn, the latest last. */
const faces: unknown[] = [];
const avatar = await import("../../src/agent/AgentAvatar");
mock.module("../../src/agent/AgentAvatar", () => ({
  ...avatar,
  AgentAvatar: ({ agent }: { agent: unknown }) => void faces.push(agent),
}));
/** How many times the sky behind a call's pages was drawn anew. */
let skies = 0;
const sky = await import("../../src/sky/Sky");
mock.module("../../src/sky/Sky", () => ({
  ...sky,
  CallerSky: () => {
    useEffect(() => void skies++, []);
    return null;
  },
}));
const { default: CallRoute } = await import("../../app/(app)/call/[callId]");
const { CallTop } = await import("../../src/features/calls/CallBar");
const { callPageCloses } = await import("../../src/features/calls/page");
const { CallAskedEarly, useCallRings } = await import("../../src/features/calls/entry");
const { redirectSystemPath } = await import("../../app/+native-intent");
const { forgetRings, isRinging, pushRings } = await import("../../src/features/calls/rings");
const { callNow, forgetCall, isCallInFront, leaveCall, noteOngoing } = await import("../../src/features/calls/session");
const { markShown } = await import("../../src/features/launch/launched");
const { useHoldScreen } = await import("../../src/features/shared/hold-screen");
const { PushProvider } = await import("../../src/providers/push");
const { RealtimeProvider } = await import("../../src/providers/realtime");
const { markSignedIn, markSignedOut, orgValueName, placeKey, setServer } = await import("../../src/lib/server");
const { readValueSync, writeValue } = await import("../../src/lib/storage");
const { useOrg } = await import("../../src/providers/org");
const { router } = await import("../../src/ui/navigation");

// The app is open, its screens drawn.
markShown();

const ME = seedState().me?.user.id ?? "";
const NORTH = "0192f1a0-7c3e-7a11-9b2c-3d4e5f600001";
const CALL = "0192f1a0-7c3e-7a11-9b2c-3d4e5f600002";

let rung = 0;
const ring = (more: Partial<CallRing> = {}): CallRing => ({
  ringId: `0192f1a0-7c3e-7a11-9b2c-3d4e5f61${String(++rung).padStart(4, "0")}`,
  callId: CALL,
  orgId: NORTH,
  orgName: "Northwind",
  channelId: "dm-north",
  kind: "dm",
  from: { kind: "person", id: "u-rita", name: "Rita Alves", image: null },
  endsAt: new Date(Date.now() + 45_000).toISOString(),
  ...more,
});
/** The server tells each live connection of mine, a call's own among them. */
async function toMe(event: unknown) {
  await act(async () => {
    for (const socket of sockets) if (!socket.closed) socket.push({ type: "event", scope: "user", event });
  });
  await pass();
}
const says = (r: CallRing) => toMe({ type: "call.ring", ...r } as never);
const saysOver = (r: CallRing, reason: CallRingOverReason) =>
  toMe({ type: "call.ring_over", ringId: r.ringId, callId: r.callId, orgId: r.orgId, reason } as never);
/** An older server's two, in the call's own workspace. */
const oldRing = () =>
  toMe({
    type: "call.ringing",
    callId: CALL,
    channelId: "dm-1",
    kind: "dm",
    from: { kind: "person", id: "u-joao" },
  } as never);
const oldOver = () => toMe({ type: "call.ring_ended", callId: CALL, channelId: "dm-1", reason: "answered" } as never);

/** What the server was asked, and what it says rings me now. */
let asked: unknown[][] = [];
/** The workspaces a call was read from. */
let read: string[] = [];
let now: CallsRinging | null = null;
let myState: "ringing" | "in" | "left" = "ringing";
let token: () => Promise<unknown> = async () => ({ kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" });
let sounds: SoundName[] = [];
const view = (): CallView =>
  ({
    id: CALL,
    channelId: "dm-1",
    kind: "dm",
    state: "live",
    startedAt: new Date().toISOString(),
    participants: [
      { kind: "person", id: "u-joao", state: "in", voice: null },
      { kind: "person", id: ME, state: myState, voice: null },
    ],
  }) as CallView;

/** Another workspace picked in the app's list of them. */
let goToOrg: (orgId: string) => void = () => undefined;
function Home() {
  useCallRings();
  goToOrg = useOrg().setOrgId;
  return <p>Home</p>;
}
/** A form not saved: what would take it away asks first, and goes on once it is let go. */
let letGo: () => void = () => undefined;
function Form() {
  useHoldScreen(true, ({ repeat }) => (letGo = repeat));
  return <p>Form</p>;
}

beforeEach(() => {
  asked = [];
  told = [];
  now = { rings: [], over: null };
  myState = "ringing";
  sounds = [];
  setSoundPlayer((name) => void sounds.push(name));
  token = async () => ({ kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" });
  api = {
    ringing: async (id?: string) => {
      asked.push(["ringing", id]);
      if (!now) throw new ApiError(404, "not_found", "No such route");
      return now;
    },
    get: async (org: string) => {
      read.push(org);
      if (org !== ORG_ID) return { ...view(), channelId: "dm-north" };
      return view();
    },
    token: (async (org: string, call: string) => {
      asked.push(["token", org, call]);
      return token();
    }) as CallsApi["token"],
    decline: async (org: string, call: string) => void asked.push(["decline", org, call]),
    leave: async () => undefined,
    marks: async () => undefined,
    activity: async () => undefined,
    live: async () => [],
    available: async () => ({ available: true }),
  };
});
afterEach(async () => {
  await leaveCall();
  forgetCall();
  forgetCallSeats();
  act(forgetRings);
});

const ready = () => push({ type: "ready", orgId: ORG_ID, userId: ME });
/** The app open on its home, in "Acme", its live connection up; I am in "Northwind" too, or only once `join` is called. */
async function open({ joined = true } = {}) {
  sockets.length = 0;
  await writeValue(orgValueName(placeKey()), ORG_ID);
  const state = seedState();
  const [acme] = state.me?.organizations ?? [];
  const join = () => void (acme && state.me?.organizations.push({ ...acme, id: NORTH, name: "Northwind" }));
  if (joined) join();
  let server: ApiClient | undefined;
  await show(
    <PushProvider>
      <RealtimeProvider>
        <Stacked first={<Home />} screens={{ "/call/[callId]": CallRoute, "/form": Form }} />
      </RealtimeProvider>
    </PushProvider>,
    { state, server: (api) => (server = api) },
  );
  await pass();
  await act(async () => sockets.at(-1)?.open());
  await ready();
  phone.opened = [];
  asked = [];
  return { join, server };
}
let presses = 0;
/** The ring's own notification pressed: its body, or a button on it. */
async function pressNotice(r: CallRing, actionIdentifier = "open", more: Record<string, string> = {}) {
  const data = { kind: "call_incoming", orgId: r.orgId, callId: r.callId, notificationId: r.ringId, ...more };
  const request = { identifier: more.line ?? `ring-${presses++}`, content: { data } };
  await act(async () => tell("notification tapped", { actionIdentifier, notification: { request } }));
  await pass();
}
const opened = () => phone.opened.filter((to) => String(to).startsWith("/call/"));
const RINGING = ["Decline", "Answer"];

test("a call in another workspace rings by the names its event carries, and Decline is told to that workspace", async () => {
  await open();
  await says(ring());
  expect(opened()).toEqual([`/call/${CALL}`]);
  expect(words()).toContain("Rita Alves");
  expect(words()).toContain("A call in Northwind");
  expect(controls()).toEqual(RINGING);
  expect(sounds).toContain("ring");
  await press("Decline");
  await pass();
  expect(asked).toEqual([["decline", NORTH, CALL]]);
  expect(words()).toBe("Home");
});

test("an agent rings: why it calls in place of the ring's own words, its own face and workspace from another", async () => {
  await open();
  const reason = "Urgent: payments have been failing since 14:10";
  const ada = { kind: "agent" as const, id: ADA_ID, name: "Ada", image: null };
  await says(ring({ orgId: ORG_ID, orgName: "Acme", channelId: "dm-1", from: ada, reason }));
  expect(words()).toContain(`Ada${reason}`);
  expect(words()).not.toContain("Calling you");
  await press("Decline");
  await pass(620);
  act(forgetRings);
  const look = { color: "rose", eyes: "happy", accessory: "crown" };
  await says(ring({ from: { kind: "agent", id: "a-rei", name: "Rei", image: null, appearance: look }, reason }));
  expect(words()).toContain(`Rei${reason}A call in Northwind`);
  expect(faces.at(-1)).toEqual(look);
});

test("Answer moves to the call's workspace first, then joins that very call on that workspace's connection", async () => {
  await open();
  await says(ring());
  await press("Answer");
  await pass();
  expect(opened().at(-1)).toBe(`/call/${CALL}?answer=1`);
  expect(asked).toEqual([["token", NORTH, CALL]]);
  expect(sockets.at(-1)?.url).toContain(NORTH);
  expect(callNow()).toMatchObject({ orgId: NORTH, callId: CALL, channelId: "dm-north" });
});

test("a ring answered as its time runs out starts at the ear; put away and joined after, on the loudspeaker", async () => {
  const mine = { orgId: ORG_ID, orgName: "Acme", channelId: "dm-1" };
  const answer = await token();
  await open();
  await says(ring({ ...mine, endsAt: new Date(Date.now() + 400).toISOString() }));
  token = async () => {
    await Bun.sleep(500);
    return answer;
  };
  await press("Answer");
  await pass(800);
  expect(callNow()?.callId).toBe(CALL);
  expect(loud).toBe(false);
  await act(async () => leaveCall());
  await act(async () => router.back());
  await pass(620);

  token = async () => answer;
  await says(ring(mine));
  expect(controls()).toEqual(RINGING);
  await act(async () => router.back());
  await pass(620);
  await act(async () => router.push(`/call/${CALL}`));
  await pass();
  expect(words()).toMatch(/A call is on here with \d/);
  expect(controls()).toEqual(["Close", "Join the call"]);
  await press("Join the call");
  await pass();
  expect(callNow()?.callId).toBe(CALL);
  expect(loud).toBe(true);
});

test("a ring answered and put away while the call is on its way starts at the ear", async () => {
  const answer = await token();
  await open();
  await says(ring({ orgId: ORG_ID, orgName: "Acme", channelId: "dm-1" }));
  token = async () => {
    await Bun.sleep(900);
    return answer;
  };
  await press("Answer");
  await act(async () => router.back());
  await pass(620);
  expect(words()).toBe("Home");
  expect(callNow()?.callId).not.toBe(CALL);
  await pass(600);
  expect(callNow()?.callId).toBe(CALL);
  expect(loud).toBe(false);
});

test("one ring told twice opens one screen; its end closes it, and it never starts again", async () => {
  await open();
  const r = ring({ orgId: ORG_ID, orgName: "Acme", channelId: "dm-1", from: { ...ring().from, id: "u-joao" } });
  await says(r);
  await oldRing();
  await says(r);
  expect(opened()).toHaveLength(1);
  expect(words()).toContain("Calling you");
  // Answered on the computer: closed, never "Join".
  myState = "in";
  await saysOver(r, "answered");
  await oldOver();
  expect(words()).toBe("Home");
  await says(r);
  await oldRing();
  expect(opened()).toHaveLength(1);
});

test("a second ring of the same call opens the ring again, from an older server too", async () => {
  await open();
  const first = ring();
  await says(first);
  await press("Decline");
  await pass(620);
  await says(ring());
  expect(opened()).toHaveLength(2);
  // The first one's end come late ends nothing of the second.
  await saysOver(first, "declined");
  expect(controls()).toEqual(RINGING);
  await press("Decline");
  await pass(620);
  act(forgetRings);

  phone.opened = [];
  await oldRing();
  expect(controls()).toEqual(RINGING);
  myState = "in";
  await oldOver();
  expect(words()).toBe("Home");
  myState = "ringing";
  await pass(620);
  await oldRing();
  expect(opened()).toHaveLength(2);
  expect(controls()).toEqual(RINGING);
});

test("pulled down, a ring is put away on this phone; the same call rings again when someone calls again", async () => {
  await open();
  const r = ring();
  await says(r);
  await act(async () => router.back());
  await pass();
  await says(r);
  expect(words()).toBe("Home");
  await pass(620);
  await says(ring());
  expect(controls()).toEqual(RINGING);
});

test("put away before its id was known, a ring read again after stays away", async () => {
  await open();
  const r = ring();
  await act(async () => router.push(`/call/${CALL}`));
  await pass();
  expect(controls()).toEqual(RINGING);
  await act(async () => router.back());
  await pass();
  await says({ ...r, orgId: ORG_ID });
  expect(words()).toBe("Home");
});

test("a ring nobody ends stops by itself when its time is up", async () => {
  await open();
  await says(ring({ endsAt: new Date(Date.now() + 400).toISOString() }));
  expect(controls()).toEqual(RINGING);
  await pass(500);
  expect(words()).toBe("Home");
});

test("away, the app finds what rings as it comes back, and that what rang is over", async () => {
  await open();
  const r = ring();
  await moveTo({ app: "background" });
  now = { rings: [r], over: null };
  await moveTo({ app: "active" });
  await act(async () => sockets.at(-1)?.open());
  await ready();
  expect(opened()).toHaveLength(1);
  expect(words()).toContain("Rita Alves");

  await moveTo({ app: "background" });
  now = { rings: [], over: "answered" };
  asked = [];
  await moveTo({ app: "active" });
  await act(async () => sockets.at(-1)?.open());
  await ready();
  expect(asked).toEqual([["ringing", r.ringId]]);
  expect(words()).toBe("Home");
});

test("a ring whose end reads as past here is asked about: a wrong clock rings, one come late doesn't", async () => {
  await open();
  const late = ring({ endsAt: new Date(Date.now() - 60_000).toISOString() });
  await says(late);
  expect(asked).toEqual([["ringing", undefined]]);
  expect(opened()).toEqual([]);
  now = { rings: [late], over: null };
  await says(late);
  expect(controls()).toEqual(RINGING);
});

test("an answer the server refuses says why, and the ring stays until it is over", async () => {
  await open();
  const r = ring({ orgId: ORG_ID, channelId: "dm-1" });
  await says(r);
  token = async () => {
    throw new ApiError(500, "internal", "Down");
  };
  await press("Answer");
  expect(controls()).toEqual(RINGING);
  let refuse: (error: Error) => void = () => undefined;
  token = () => new Promise((_, no) => (refuse = no));
  await press("Answer");
  expect(pressable("Decline")).toBeNull();
  // Over while the answer is on its way: it may be my own answer, so the screen waits for it.
  await saysOver(r, "ended");
  expect(words()).not.toBe("Home");
  await act(async () => refuse(new ApiError(409, "call.ended", "Over")));
  await pass();
  expect(words()).toStartWith("Home");
});

test("a call opened by its push goes by what the call says, and closes when it is answered elsewhere", async () => {
  now = null;
  await open();
  await act(async () => router.push(`/call/${CALL}`));
  await pass();
  expect(controls()).toEqual(RINGING);
  myState = "in";
  await oldOver();
  await pass();
  expect(words()).toBe("Home");
});

test("a guest's ring names no conversation: the call says which one it is, and who is a guest in it", async () => {
  await open();
  const { channelId: _, ...r } = ring({ orgId: ORG_ID });
  api.get = async () => ({ ...view(), guest: true });
  await says(r);
  expect(words()).toContain("Direct call");
  await press("Answer");
  await pass();
  expect(callNow()).toMatchObject({ callId: CALL, channelId: "dm-1", guest: true });
});

test("Answer on a notification answers that ring, never the call's next one", async () => {
  await open();
  await act(async () => router.push(`/call/${CALL}?answer=1`));
  await pass();
  expect(asked).toEqual([["token", ORG_ID, CALL]]);
  await act(async () => leaveCall("ended"));
  await pass();
  myState = "ringing";
  await says(ring({ orgId: ORG_ID, channelId: "dm-1" }));
  expect(controls()).toEqual(RINGING);
  expect(asked.filter(([what]) => what === "token")).toHaveLength(1);
});

test("Answer pressed on the notification again, after one that failed, answers again in the page that is up", async () => {
  await open();
  const r = ring({ orgId: ORG_ID, channelId: "dm-1" });
  await says(r);
  const works = token;
  token = async () => {
    throw new ApiError(500, "internal", "Down");
  };
  await pressNotice(r, "answer");
  expect(controls()).toEqual(RINGING);
  token = works;
  // Longer than a double tap.
  await pass(1_200);
  await pressNotice(r, "answer");
  expect(asked.filter(([what]) => what === "token")).toHaveLength(2);
  expect(callNow()?.callId).toBe(CALL);
  expect(opened()).toEqual([`/call/${CALL}`]);
});

test("a ring opens nothing over the call this phone is in", async () => {
  await open();
  await says(ring({ orgId: ORG_ID, channelId: "dm-1" }));
  await press("Answer");
  await pass();
  phone.opened = [];
  await says(ring({ callId: "0192f1a0-7c3e-7a11-9b2c-3d4e5f600003" }));
  expect(opened()).toEqual([]);
});

test("the ring's own notification pressed with its screen up: a tap keeps it ringing in its workspace, Answer joins", async () => {
  await open();
  const r = ring();
  await says(r);
  await pressNotice(r);
  expect(sockets.at(-1)?.url).toContain(NORTH);
  expect(controls()).toEqual(RINGING);
  await press("Decline");
  await pass(620);

  await open();
  const next = ring();
  await says(next);
  await pressNotice(next, "answer");
  expect(asked).toContainEqual(["token", NORTH, CALL]);
  expect(callNow()).toMatchObject({ orgId: NORTH, callId: CALL });
  expect(words()).not.toBe("Home");
});

test("under one identifier, the ring, Answer on it pushed again and its missed call each open, once", async () => {
  await open();
  const r = ring({ orgId: ORG_ID, channelId: "dm-1" });
  const line = r.ringId;
  const missed = { line, kind: "call_missed", notificationId: "n-missed", channelId: "dm-1" };
  await pressNotice(r, "open", { line });
  await pressNotice(r, "open", { line });
  expect(opened()).toHaveLength(1);
  // In the page that is up, never a second one.
  await pressNotice(r, "answer", { line });
  expect(opened()).toHaveLength(1);
  expect(asked).toContainEqual(["token", ORG_ID, CALL]);
  phone.opened = [];
  await pressNotice(r, "open", missed);
  expect(phone.opened).toHaveLength(1);
  expect(opened()).toEqual([]);
});

test("put away here, the ring is still answered by the button on its notification", async () => {
  await open();
  const r = ring({ orgId: ORG_ID, channelId: "dm-1" });
  await says(r);
  await act(async () => router.back());
  await pass(620);
  token = async () => {
    throw new ApiError(500, "internal", "Down");
  };
  await pressNotice(r, "answer");
  expect(asked).toEqual([["token", ORG_ID, CALL]]);
  // Refused, it says why and goes: put away here, it doesn't ring again.
  expect(words()).toStartWith("Home");
  expect(controls()).not.toContain("Answer");
});

test("Decline on the ring's notification ends it here at once, and it doesn't come back", async () => {
  await open();
  api.decline = () => new Promise(() => undefined);
  const r = ring();
  await says(r);
  await pressNotice(r, "decline");
  expect(words()).toBe("Home");
  await moveTo({ app: "background" });
  now = { rings: [r], over: null };
  await moveTo({ app: "active" });
  await act(async () => sockets.at(-1)?.open());
  await ready();
  expect(opened()).toHaveLength(1);
});

test("over by the time what isn't saved is let go, an Answer moves nothing", async () => {
  await open();
  await act(async () => router.push("/form" as never));
  const r = ring();
  await says(r);
  await press("Answer");
  await saysOver(r, "missed");
  await act(async () => letGo());
  await pass();
  expect(opened()).toEqual([`/call/${CALL}`]);
  expect(sockets.at(-1)?.url).toContain(ORG_ID);
  expect(words()).toContain("Form");
});

test("in a call, another workspace's ring is left to its push, with no sound, and rings here as that call ends", async () => {
  await open();
  await says(ring({ orgId: ORG_ID, channelId: "dm-1" }));
  await press("Answer");
  await pass();
  phone.opened = [];
  const r = ring({ callId: "0192f1a0-7c3e-7a11-9b2c-3d4e5f600003" });
  const pushed = { kind: "call_incoming", callId: r.callId, notificationId: r.ringId };
  await says(r);
  expect(pushRings({ ...pushed, orgId: NORTH })).toBe("quietly");
  // The island tells of those of the workspace on screen.
  expect(pushRings({ ...pushed, orgId: ORG_ID })).toBeNull();
  now = { rings: [r], over: null };
  await act(async () => leaveCall());
  await pass();
  // In the ended call's own page.
  expect(opened()).toEqual([]);
  expect(controls()).toEqual(RINGING);
  expect(pushRings({ ...pushed, orgId: NORTH })).toBeNull();
});

test("Answer finds a workspace this phone doesn't know yet, or says why it can't and rings on", async () => {
  const { join } = await open({ joined: false });
  await says(ring());
  await press("Answer");
  await pass();
  expect(controls()).toEqual(expect.arrayContaining(RINGING));
  expect(pressable("Answer")).not.toBeNull();
  expect(words()).toContain("Rita Alves");
  expect(asked).toEqual([]);
  join();
  await press("Answer");
  await pass();
  expect(asked).toEqual([["token", NORTH, CALL]]);
  expect(callNow()).toMatchObject({ orgId: NORTH, callId: CALL });
});

test("Decline while Answer still looks for the workspace is the last word", async () => {
  const { join, server } = await open({ joined: false });
  await says(ring());
  await pass();
  const me = server?.account.me ?? (async () => null);
  const looked = Promise.withResolvers<void>();
  if (server) server.account.me = () => looked.promise.then(me);
  api.decline = () => new Promise(() => undefined);
  await press("Answer");
  await press("Decline");
  join();
  await act(async () => looked.resolve());
  await pass();
  expect(opened()).toEqual([`/call/${CALL}`]);
  expect(asked).toEqual([]);
});

test("its notification answered in a workspace that can't be found, the ring gives both buttons back", async () => {
  await open({ joined: false });
  const r = ring();
  await says(r);
  await pressNotice(r, "answer");
  expect(pressable("Answer")).not.toBeNull();
  await press("Decline");
  await pass();
  expect(asked).toEqual([["decline", NORTH, CALL]]);
});

test("two rings up: the page has the first, then the other once that one is declined, and none in a call", async () => {
  await open();
  const other = "0192f1a0-7c3e-7a11-9b2c-3d4e5f600003";
  const rita = { kind: "person" as const, id: "u-rita", name: "Rita Alves", image: null };
  await says(ring());
  await says(ring({ callId: other, from: { ...rita, name: "Bia Lemos" } }));
  expect(opened()).toEqual([`/call/${CALL}`]);
  expect(words()).toContain("Rita Alves");
  await press("Decline");
  await pass();
  expect(opened()).toEqual([`/call/${CALL}`, `/call/${other}`]);
  expect(words()).toContain("Bia Lemos");

  await press("Decline");
  await pass(620);
  act(forgetRings);
  await says(ring({ orgId: ORG_ID, channelId: "dm-1" }));
  await says(ring({ orgId: ORG_ID, channelId: "dm-1", callId: other }));
  await press("Answer");
  await pass();
  expect(callNow()?.callId).toBe(CALL);
  sounds = [];
  phone.opened = [];
  await act(async () => router.back());
  await pass(620);
  expect(opened()).toEqual([]);
  expect(sounds).not.toContain("ring");
});

test("whatever asks for a call finds one page: the one up, or the one on its way", async () => {
  await open();
  await act(async () => {
    router.push(`/call/${CALL}`);
    router.push(`/call/${CALL}?answer=1`);
  });
  await pass();
  expect(opened()).toEqual([`/call/${CALL}`]);
  expect(callNow()?.callId).toBe(CALL);
  expect(redirectSystemPath({ path: `agenteschat://call/${CALL}`, initial: false })).toBe("");
  await act(async () => router.push(`/call/${CALL}`));
  await act(async () => router.back());
  expect(words()).toBe("Home");
  // Put away, the next one opens.
  expect(redirectSystemPath({ path: `agenteschat://call/${CALL}`, initial: false })).toContain(`/call/${CALL}`);
});

test("a call's link followed as the call page goes away opens one of its own, once", async () => {
  await open();
  await act(async () => router.push(`/call/${CALL}`));
  await pass(620);
  await act(async () => tell("sheetWillDismiss 1"));
  const link = { path: `agenteschat://call/${CALL}?answer=1`, initial: false };
  await act(async () => {
    expect(redirectSystemPath(link)).toBe("");
    expect(redirectSystemPath(link)).toBe("");
  });
  await pass();
  expect(opened()).toEqual([`/call/${CALL}`, `/call/${CALL}?answer=1`]);
  expect(callNow()?.callId).toBe(CALL);
});

test("a call page told late that it goes doesn't take the next one with it", async () => {
  await open();
  await act(async () => router.push(`/call/${CALL}`));
  await pass(620);
  await act(async () => {
    callPageCloses();
    router.push(`/call/${CALL}?answer=1`);
  });
  await pass();
  await act(async () => tell("sheetWillDismiss 1"));
  await act(async () => leaveCall("failed"));
  phone.opened = [];
  await says(ring({ orgId: ORG_ID, channelId: "dm-1", callId: "0192f1a0-7c3e-7a11-9b2c-3d4e5f600003" }));
  expect(opened()).toEqual([]);
  expect(controls()).toEqual(RINGING);
});

test("Answer on the notification is kept as its ring is heard before the call is read, in any workspace", async () => {
  for (const orgId of [ORG_ID, NORTH]) {
    await open();
    const get = api.get as CallsApi["get"];
    let read: () => void = () => undefined;
    const slow = new Promise<void>((done) => (read = done));
    api.get = async (...args) => slow.then(() => get(...args));
    const r = ring({ orgId, channelId: orgId === ORG_ID ? "dm-1" : "dm-north" });
    await pressNotice(r, "answer");
    expect(asked.filter(([what]) => what === "token")).toEqual([]);
    await says(r);
    read();
    await pass();
    expect(asked).toContainEqual(["token", orgId, CALL]);
    expect(callNow()).toMatchObject({ orgId, callId: CALL });
    await act(async () => leaveCall());
    await act(async () => router.back());
    forgetCall();
    act(forgetRings);
    await pass(620);
  }
});

test("Answer pressed, the page says Connecting before the server has said anything", async () => {
  await open();
  token = () => new Promise(() => undefined);
  await says(ring({ orgId: ORG_ID, channelId: "dm-1" }));
  expect(words()).not.toContain("Connecting");
  await press("Answer");
  expect(words()).toContain("Connecting");
  expect(words()).not.toContain("Calling you");
});

test("the ring, the call and its end stand in one sky, which is never drawn anew", async () => {
  await open();
  skies = 0;
  await says(ring({ orgId: ORG_ID, channelId: "dm-1" }));
  expect(skies).toBe(1);
  await press("Answer");
  await pass();
  expect(controls()).toContain("Leave");
  await act(async () => leaveCall("failed"));
  await pass();
  expect(controls()).toEqual(["Close", "Try again"]);
  expect(skies).toBe(1);
});

test("the end of an older ring, heard after the call's next one began, leaves that one ringing", async () => {
  await open();
  await says(ring());
  await saysOver(ring(), "missed");
  expect(pressable("Answer")).not.toBeNull();
});

test("back with two rings up, each is asked about: neither rings on after its end", async () => {
  await open();
  const under = ring();
  const front = ring({ callId: "0192f1a0-7c3e-7a11-9b2c-3d4e5f600003" });
  await says(under);
  await says(front);
  await moveTo({ app: "background" });
  now = { rings: [], over: "missed" };
  await moveTo({ app: "active" });
  await act(async () => sockets.at(-1)?.open());
  await ready();
  expect([isRinging(under), isRinging(front)]).toEqual([false, false]);
  await pass(620);
  expect(words()).toBe("Home");
});

test("the system's ring gives way as the screen sounds, and ends for good at the first press of Decline or Answer", async () => {
  await open();
  const declined = ring();
  await says(declined);
  // Its screen sounds: the notification goes, the ring doesn't.
  expect(told).toEqual([`here ${declined.ringId}`]);
  let done: () => void = () => undefined;
  api.decline = () => new Promise<void>((r) => (done = r));
  await press("Decline");
  // Not once the server knows: the app may go behind meanwhile, and would ring again.
  expect(told.at(-1)).toBe(`over ${declined.ringId}`);
  await act(async () => done());
  await pass(620);

  told = [];
  const answered = ring({ orgId: ORG_ID, channelId: "dm-1" });
  await says(answered);
  token = () => new Promise(() => undefined);
  await press("Answer");
  expect(told).toEqual([`here ${answered.ringId}`, `over ${answered.ringId}`]);
});

test("away, the ring isn't the screen's; back in front it is again", async () => {
  await open();
  const r = ring();
  await says(r);
  told = [];
  await moveTo({ app: "background" });
  expect(told).toEqual([]);
  await moveTo({ app: "active" });
  expect(told).toEqual([`here ${r.ringId}`]);
});

test("a ring whose end came as a push, or that was answered over the lock screen, closes here", async () => {
  await open();
  const r = ring();
  await says(r);
  expect(controls()).toEqual(RINGING);
  await act(async () => ringEnded({ ringId: r.ringId, callId: r.callId, orgId: r.orgId }));
  await pass();
  expect(words()).toBe("Home");
  await says(r);
  expect(opened()).toHaveLength(1);
});

/** In the call in Northwind, answered there, and back on Acme's home. */
async function awayFromCall() {
  await open();
  await says(ring());
  await press("Answer");
  await pass();
  await act(async () => {
    router.dismissTo("/");
    goToOrg(ORG_ID);
  });
  await pass();
  expect(words()).toBe("Home");
  expect(callNow()).toMatchObject({ orgId: NORTH, status: "connecting" });
  phone.opened = [];
  read = [];
}
/** The app starts, on `starts` where a link opened it. */
async function start(starts: string[] = []) {
  const state = seedState();
  const [acme] = state.me?.organizations ?? [];
  if (acme) state.me?.organizations.push({ ...acme, id: NORTH, name: "Northwind" });
  const first = (
    <>
      <Home />
      <CallAskedEarly />
    </>
  );
  await show(
    <PushProvider>
      <RealtimeProvider>
        <Stacked first={first} starts={starts} screens={{ "/call/[callId]": CallRoute }} />
      </RealtimeProvider>
    </PushProvider>,
    { state },
  );
  await pass();
}
const follows = (path: string, initial = false) => redirectSystemPath({ path, initial });

test("the call's link starts the app on another workspace: its page goes there, and there is one", async () => {
  await awayFromCall();
  markSignedIn(placeKey());
  const link = `agenteschat://call/${CALL}`;
  expect(follows(link, true)).toBe(link);
  await start([`/call/${CALL}`]);
  expect(readValueSync(orgValueName(placeKey()))).toBe(NORTH);
  expect(opened()).toEqual([]);
  expect(controls()).toEqual(expect.arrayContaining(["Microphone", "Leave"]));
  await act(async () => router.back());
  expect(words()).toBe("Home");
});

test("asked for again while the app starts, a call opens once, in the page that comes or as the app's screens are up", async () => {
  await awayFromCall();
  markSignedIn(placeKey());
  // By its link, and by its Answer meanwhile.
  follows(`agenteschat://call/${CALL}`, true);
  await Bun.sleep(5);
  const usual = Date.now();
  setSystemTime(usual + 10_000);
  expect(follows(`agenteschat://call/${CALL}?answer=1`)).toBe("");
  setSystemTime();
  await start([`/call/${CALL}`]);
  expect(opened()).toEqual([]);
  await act(async () => router.back());
  await act(async () => leaveCall());

  // By its icon, and by a call's link meanwhile.
  follows("agenteschat:///", true);
  expect(follows(`agenteschat://call/${CALL}`)).toBe("");
  await start();
  expect(opened()).toEqual([`/call/${CALL}`]);
  await act(async () => router.back());
  await pass(620);
  await act(async () => router.push(`/call/${CALL}`));
  expect(opened()).toHaveLength(2);
});

test("signed out, a call's link is the sign-in's: nothing waits for it", async () => {
  await open();
  markSignedOut(placeKey());
  expect(follows(`agenteschat://call/${CALL}`)).toContain(CALL);
  await pass(2_050);
  await start();
  expect(opened()).toEqual([]);
});

/** What Android's chip, the ongoing notification and the bar all open. */
const openCall = async () => {
  await act(async () => router.push(`/call/${CALL}`));
  await pass();
};

test("the call opened from another workspace opens in its own, which alone is asked about it", async () => {
  await awayFromCall();
  await openCall();
  expect(readValueSync(orgValueName(placeKey()))).toBe(NORTH);
  expect(opened()).toEqual([`/call/${CALL}`, `/call/${CALL}?moved=1`]);
  expect(controls()).toEqual(expect.arrayContaining(["Microphone", "Leave"]));
  expect(new Set(read)).toEqual(new Set([NORTH]));
});

test("the call's page left up as the app goes to another workspace doesn't take it back", async () => {
  await open();
  await says(ring());
  await press("Answer");
  await pass();
  phone.opened = [];
  await act(async () => goToOrg(ORG_ID));
  await pass();
  expect(opened()).toEqual([]);
  expect(readValueSync(orgValueName(placeKey()))).toBe(ORG_ID);
});

test("opened over something not saved, the call shows what it knows and its controls until that is let go", async () => {
  await awayFromCall();
  await act(async () => noteOngoing("Rita Alves", 0));
  await act(async () => router.push("/form" as never));
  await openCall();
  expect(words()).toMatch(/Rita Alves\s*Connecting/);
  expect(controls()).toEqual(expect.arrayContaining(["Microphone", "Speaker (off)", "Leave"]));
  expect(read).toEqual([]);
  expect(readValueSync(orgValueName(placeKey()))).toBe(ORG_ID);
  await act(async () => letGo());
  await pass();
  expect(readValueSync(orgValueName(placeKey()))).toBe(NORTH);
});

test("the call's own live connection stays as another workspace comes on screen, and closes as the call ends", async () => {
  await awayFromCall();
  const up = () => sockets.filter((s) => !s.closed).map((s) => (s.url.includes(NORTH) ? "north" : "acme"));
  expect(up().sort()).toEqual(["acme", "north"]);
  await act(async () => leaveCall());
  await pass();
  expect(up()).toEqual(["acme"]);
});

test("the call opened as another account goes to its own first, and opens there once the app is", async () => {
  await awayFromCall();
  const mine = placeKey();
  const other = `${mine}#other`;
  markSignedIn(mine);
  markSignedIn(other);
  await writeValue(orgValueName(other), ORG_ID);
  await act(async () => setServer(other));
  await openCall();
  expect(read).toEqual([]);
  await pass(500);
  expect(placeKey()).toBe(mine);
  // The app is drawn anew there.
  await show(
    <PushProvider>
      <RealtimeProvider>
        <Stacked first={<Home />} screens={{ "/call/[callId]": CallRoute }} />
      </RealtimeProvider>
    </PushProvider>,
  );
  await pass();
  expect(opened()).toEqual([`/call/${CALL}`]);
});

let asks = 0;
/** "Still here?", as the call asked it, pressed. Whether that counted as being here. */
async function pressStillHere() {
  const before = callNow()?.lastActiveAt ?? 0;
  const data = { kind: "call_still_here", orgId: NORTH, callId: CALL };
  const request = { identifier: `still-${asks++}`, content: { data } };
  await Bun.sleep(2);
  await act(async () => tell("notification tapped", { actionIdentifier: "open", notification: { request } }));
  const here = (callNow()?.lastActiveAt ?? 0) > before;
  await pass();
  return here;
}

test('"Still here?" pressed is being here, each time it asks; with the call\'s page up, no second one comes over it', async () => {
  await awayFromCall();
  expect(await pressStillHere()).toBe(true);
  expect(opened()).toEqual([`/call/${CALL}?still=1`]);
  expect(isCallInFront(CALL)).toBe(true);
  expect(await pressStillHere()).toBe(true);
  expect(opened()).toHaveLength(1);
  await act(async () => router.dismissTo("/"));
  await pass(620);
  expect(isCallInFront(CALL)).toBe(false);
  expect(await pressStillHere()).toBe(true);
  expect(opened()).toHaveLength(2);
});

test('"Still here?" pressed over something not saved in another workspace counts, whatever is done with that', async () => {
  await awayFromCall();
  await act(async () => router.push("/form" as never));
  expect(await pressStillHere()).toBe(true);
  expect(readValueSync(orgValueName(placeKey()))).toBe(ORG_ID);
});

/** The call opened over a form not saved in another workspace: its small page. */
async function heldElsewhere() {
  await awayFromCall();
  await act(async () => router.push("/form" as never));
  await openCall();
  expect(controls()).toEqual(expect.arrayContaining(["Microphone", "Leave"]));
  asked = [];
}

test("the small page of a call elsewhere doesn't ask \"Still here?\" itself, and has Try again once it couldn't reconnect", async () => {
  await heldElsewhere();
  expect(isCallInFront(CALL)).toBe(false);
  expect(pressable("Try again")).toBeNull();
  api.token = async () => {
    throw new Error("offline");
  };
  await act(async () => media?.onStatus("lost"));
  const usual = Date.now();
  setSystemTime(usual + 130_000);
  await pass(1_600);
  setSystemTime();
  expect(callNow()?.status).toBe("lost");
  await press("Try again");
  expect(callNow()?.status).toBe("reconnecting");
});

test("a call that ends on its small page offers nothing the workspace on screen would have to do", async () => {
  await heldElsewhere();
  await act(async () => leaveCall("moved"));
  await pass();
  expect(words()).toContain("Close");
  expect(controls()).toEqual(["Close"]);
});

test("with nobody signed in on screen the call has its bar, with Leave and the way back to its account", async () => {
  await awayFromCall();
  await act(async () => noteOngoing("Rita Alves", 0));
  const mine = placeKey();
  markSignedIn(mine);
  await act(async () => setServer(`${mine}#new`));
  await show(<CallTop>The sign-in</CallTop>, { state: { ...seedState(), me: null } });
  expect(words()).toMatch(/^Rita AlvesConnecting/);
  await press("Back to the call in Rita Alves");
  await pass();
  expect([placeKey(), readValueSync(orgValueName(mine))]).toEqual([mine, NORTH]);
  // On its own account's sign-in, as when the server ended that session: nowhere to go, and still a way to leave.
  expect(pressable("Back to the call in Rita Alves")).toBeNull();
  await press("Leave");
  expect(callNow()?.status).toBe("ended");
  expect(words()).toBe("The sign-in");
});
