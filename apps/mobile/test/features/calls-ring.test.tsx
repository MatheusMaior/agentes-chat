import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import {
  type ApiClient,
  ApiError,
  type CallRing,
  type CallRingOverReason,
  type CallsRinging,
} from "@agenteschat/client";
import { forgetCallSeats } from "@agenteschat/client/lib/call-seat";
import { type SoundName, setSoundPlayer } from "@agenteschat/client/lib/sounds";
import { act } from "react";
import type { CallsApi } from "../../src/features/calls/routes";
import type { CallView } from "../../src/features/calls/types";
import { moveTo, pass, push, sockets, toMe } from "../chat";
import { tell } from "../native";
import { controls, ORG_ID, phone, press, pressable, Stacked, seedState, show, words } from "../render";

/**
 * A call that rings in the open app, whichever workspace it is in and however the phone hears of it: over the real
 * socket, its screen on the stack. The server and the call's media are stand-ins.
 */

let api: Partial<CallsApi> = {};
mock.module("../../src/features/calls/api", () => ({ callsApiOf: () => api }));
mock.module("../../src/features/calls/room-sfu", () => ({
  connectSfuRoom: async () => ({ disconnect: async () => undefined }),
}));
mock.module("../../src/features/calls/call-service", () => ({
  startCallService: () => undefined,
  stopCallService: () => undefined,
}));
mock.module("expo-audio", () => ({
  setAudioModeAsync: async () => undefined,
  requestRecordingPermissionsAsync: async () => ({ granted: true }),
  createAudioPlayer: () => ({ volume: 1, play: () => undefined, seekTo: async () => undefined }),
}));
mock.module("expo-network", () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
const { CallScreen } = await import("../../src/features/calls/CallScreen");
const { useCallRings } = await import("../../src/features/calls/entry");
const { forgetRings, isRinging, pushRings } = await import("../../src/features/calls/rings");
const { callNow, forgetCall, leaveCall } = await import("../../src/features/calls/session");
const { markShown } = await import("../../src/features/launch/launched");
const { useHoldScreen } = await import("../../src/features/shared/hold-screen");
const { PushProvider } = await import("../../src/providers/push");
const { RealtimeProvider } = await import("../../src/providers/realtime");
const { orgValueName, placeKey } = await import("../../src/lib/server");
const { writeValue } = await import("../../src/lib/storage");
const { router } = await import("../../src/ui/navigation");
const { useLocalSearchParams } = await import("expo-router");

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

function CallRoute() {
  const { callId, answer } = useLocalSearchParams<{ callId: string; answer?: string }>();
  return <CallScreen callId={callId ?? ""} answer={answer === "1"} />;
}
function Home() {
  useCallRings();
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
  await pressNotice(r, "answer", { line });
  expect(opened()).toHaveLength(2);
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
  expect(opened()).toEqual([`/call/${r.callId}`]);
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

test("two rings up, one answered: the other's screen under the call makes no sound", async () => {
  await open();
  await says(ring({ orgId: ORG_ID, channelId: "dm-1", callId: "0192f1a0-7c3e-7a11-9b2c-3d4e5f600003" }));
  await says(ring({ orgId: ORG_ID, channelId: "dm-1" }));
  await press("Answer");
  await pass();
  expect(callNow()?.callId).toBe(CALL);
  sounds = [];
  await act(async () => router.back());
  await pass(620);
  expect(sounds).not.toContain("ring");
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
