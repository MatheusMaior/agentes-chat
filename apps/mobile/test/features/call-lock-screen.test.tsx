import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { callsWithoutMySeat } from "@agenteschat/client";
import { useState } from "react";
import type { CallEnd, RoomMember } from "../../src/features/calls/logic";
import type { CallJoin, CallView } from "../../src/features/calls/types";
import { moveTo } from "../chat";
import { pressBack } from "../native";
import { controls, leave, ORG_ID, press, show, tell, until, words } from "../render";

/**
 * A call declined or answered with the phone locked (Android), where none of the app's screens run: what reaches which
 * server, as whom, and what shows over the lock screen.
 */

const left: string[] = [];
/** The locked page as Android says it is: in front, and the phone unlocked under it. */
let tellPage: (page: { front: boolean; unlocked: boolean }) => void = () => undefined;
mock.module("../../src/features/calls/system-ring", () => ({
  ringIsOver: () => undefined,
  useLockedPage: () => {
    const [page, setPage] = useState({ front: true, unlocked: false });
    tellPage = setPage;
    return page;
  },
  leaveLocked: () => void left.push("leave"),
  hideLocked: () => void left.push("hide"),
  // Android starts the task that does this.
  declineLocked: (push: string) => void declineRing(push, wait),
  openUnlocked: () => void left.push("unlock"),
}));
type RoomHandlers = import("../../src/features/calls/room-sfu").RoomHandlers;
/** The call's media, as the last join opened it. */
let media: { me: string; realtime: unknown } | null = null;
let room: RoomHandlers | null = null;
/** The next join's media waits for the test to say it connected. */
let slow = false;
mock.module("../../src/features/calls/room-sfu", () => ({
  connectSfuRoom: async (o: { me: string; realtime: unknown }, handlers: RoomHandlers) => {
    media = o;
    room = handlers;
    if (!slow) queueMicrotask(() => handlers.onStatus("connected"));
    const done = async () => undefined;
    return { disconnect: done, setMic: done, setFacing: done };
  },
}));
/** The phone's own call comes, or goes. */
let phoneCall: (on: boolean) => void = () => undefined;
mock.module("../../src/lib/call-audio", () => ({
  phoneSound: () => null,
  watchPhoneSound: () => () => undefined,
  watchOtherCall: (hear: typeof phoneCall) => {
    phoneCall = hear;
    return () => undefined;
  },
  setNearEar: () => undefined,
  playInCall: () => false,
}));
const service: { place: string }[] = [];
mock.module("../../src/features/calls/call-service", () => ({
  onCallHangUp: () => undefined,
  onCallMute: () => undefined,
  startCallService: (c: { place: string }) => void service.push(c),
  stopCallService: () => undefined,
}));
mock.module("expo-audio", () => ({
  setAudioModeAsync: async () => undefined,
  // Asking needs the app itself on screen: behind the lock it would never be answered.
  requestRecordingPermissionsAsync: () => new Promise(() => undefined),
  createAudioPlayer: () => ({ volume: 1, play: () => undefined, seekTo: async () => undefined }),
}));
mock.module("expo-notifications", () => ({
  scheduleNotificationAsync: async () => undefined,
  dismissNotificationAsync: async () => undefined,
}));
mock.module("expo-network", () => ({ addNetworkStateListener: () => ({ remove: () => undefined }) }));
const sockets: { url: string; closed: boolean }[] = [];
class Socket {
  closed = false;
  constructor(readonly url: string) {
    sockets.push(this);
  }
  send() {}
  close() {
    this.closed = true;
  }
}
Object.assign(globalThis, { WebSocket: Socket });

// Each place's own sign-in, told apart by where the phone keeps it.
const { createAuthClient } = await import("better-auth/react");
mock.module("@better-auth/expo/client", () => ({ expoClient: (o: { storagePrefix: string }) => o }));
mock.module("better-auth/react", () => ({
  createAuthClient: (o: { plugins: { storagePrefix: string }[] }) =>
    new Proxy(createAuthClient(o as never) as object, {
      get: (client, key) =>
        key === "getCookie" ? () => `session=${o.plugins[0]?.storagePrefix}` : Reflect.get(client, key),
    }),
}));

const { declineRing, readRing } = await import("../../src/features/calls/decline");
const { answerLocked, watchRecording } = await import("../../src/features/calls/locked");
const { LockedCall } = await import("../../src/features/calls/LockedCall");
const { forgetRings, isRinging, startRing } = await import("../../src/features/calls/rings");
const { callNow, forgetCall, isCallInFront, joinCall, leaveCall, markActive } = await import(
  "../../src/features/calls/session"
);
const { markSignedIn, markSignedOut, placeKey, rememberAccount, forgetAccount, prefixOf, setServer } = await import(
  "../../src/lib/server"
);
const { callsApiOf } = await import("../../src/features/calls/api");
const { deleteAccount, signOutOf } = await import("../../src/features/account");
const { facesForgotten } = await import("../../src/features/push-faces/native");

const WORK = "https://work.example.com";
/** Two accounts on one more server, beside the one the app is on. */
const FIRST = WORK;
const SECOND = `${WORK}#second`;
const CALL = "0192f1a0-7c3e-7a11-9b2c-3d4e5f600002";
const RING = "0192f1a0-7c3e-7a11-9b2c-3d4e5f600003";
const push = (more: Record<string, unknown> = {}) =>
  JSON.stringify({
    kind: "call_incoming",
    server: WORK,
    user: "u-second",
    orgId: ORG_ID,
    callId: CALL,
    notificationId: RING,
    channelId: "dm-1",
    endsAt: new Date(Date.now() + 45_000).toISOString(),
    ...more,
  });

let asked: { to: string; cookie: string | null }[] = [];
let answers: ((path: string) => Response | Error)[] = [];
const ok = () => new Response(null, { status: 204 });
const refused = (status: number, code: string) => () => Response.json({ error: { code, message: code } }, { status });
const offline = () => new TypeError("Network request failed");
/** The waits between tries, none of them slept. */
let waits = 0;
const wait = async () => void waits++;

beforeEach(() => {
  asked = [];
  answers = [];
  waits = 0;
  left.length = 0;
  sockets.length = 0;
  service.length = 0;
  media = null;
  slow = false;
  for (const [place, id] of [
    [FIRST, "u-first"],
    [SECOND, "u-second"],
  ] as const) {
    markSignedIn(place);
    rememberAccount(place, { id, name: id, email: `${id}@example.com` });
  }
  const inner = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: string, init?: RequestInit) => {
      const url = new URL(String(input));
      if (url.origin !== WORK) return inner(input, init);
      const path = url.pathname + url.search;
      asked.push({ to: `${init?.method ?? "GET"} ${path}`, cookie: new Headers(init?.headers).get("cookie") });
      const said = (answers.shift() ?? ok)(path);
      if (said instanceof Error) throw said;
      return said;
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});
afterEach(async () => {
  await leaveCall();
  forgetCall();
  forgetRings();
  for (const place of [FIRST, SECOND]) {
    markSignedOut(place);
    forgetAccount(place);
  }
});

const DECLINE = `POST /api/app/organizations/${ORG_ID}/calls/${CALL}/decline`;
const ASK = `GET /api/app/calls/ringing?ring=${RING}`;
const to = () => asked.map((a) => a.to);

test("Decline goes to the push's server as the account it was for, once, and the open app stops ringing", async () => {
  startRing({ ringId: RING, callId: CALL, orgId: ORG_ID, orgName: "Acme", kind: "dm", from: null });
  await declineRing(push(), wait);
  expect(asked).toEqual([{ to: DECLINE, cookie: `session=${prefixOf(SECOND)}` }]);
  expect(isRinging({ ringId: RING, callId: CALL })).toBe(false);
  expect(placeKey()).not.toBe(SECOND);
});

test("a Decline that finds no network or a server failing is tried again while the ring lasts", async () => {
  const going = () => Response.json({ rings: [], over: null });
  answers = [offline, going, refused(500, "internal"), offline, going, ok];
  await declineRing(push(), wait);
  expect(to()).toEqual([DECLINE, ASK, DECLINE, ASK, ASK, DECLINE]);
  expect(waits).toBe(3);
});

test("a try whose answer was lost isn't followed by another: the call may ring anew by then", async () => {
  answers = [offline, () => Response.json({ rings: [], over: "declined" })];
  await declineRing(push(), wait);
  expect(to()).toEqual([DECLINE, ASK]);
});

test("a server that refuses isn't asked again, nor any once the ring's time is up", async () => {
  answers = [refused(404, "call.not_found")];
  await declineRing(push(), wait);
  expect(to()).toEqual([DECLINE]);

  asked = [];
  answers = Array.from({ length: 9 }, () => offline);
  const now = Date.now;
  await declineRing(push(), async () => {
    Date.now = () => now() + 46_000;
  });
  Date.now = now;
  expect(to()).toEqual([DECLINE]);
});

test("a Decline that comes once the ring's time is up asks first whether it still rings", async () => {
  const late = push({ endsAt: new Date(Date.now() - 30_000).toISOString() });
  answers = [() => Response.json({ rings: [], over: "missed" })];
  await declineRing(late, wait);
  expect(to()).toEqual([ASK]);

  // The phone's clock is off: the ring goes on there.
  asked = [];
  answers = [() => Response.json({ rings: [], over: null })];
  await declineRing(late, wait);
  expect(to()).toEqual([ASK, DECLINE]);
});

test("a ring of a server this phone left, or that can't be read, asks nobody", async () => {
  await declineRing(push({ server: "https://gone.example.com" }), wait);
  await declineRing(push({ user: "u-nobody" }), wait);
  await declineRing("not a push", wait);
  expect(asked).toEqual([]);
});

const call = { id: CALL, channelId: "dm-1", kind: "dm", state: "live", participants: [] } as unknown as CallView;
const join = { kind: "sfu", iceServers: [], expiresAt: "2030-01-01T00:00:00Z" } as CallJoin;
const settle = () => new Promise((done) => setTimeout(done, 30));

const JOIN = [
  `GET /api/app/organizations/${ORG_ID}/calls/${CALL}`,
  `POST /api/app/organizations/${ORG_ID}/calls/${CALL}/token`,
];
const LEAVE = `POST /api/app/organizations/${ORG_ID}/calls/${CALL}/leave`;
const stays = () => false;

test("an Answer that finds no network or a server failing is tried again while the ring lasts", async () => {
  answers = [
    offline,
    () => Response.json(call),
    refused(503, "internal"),
    () => Response.json(call),
    () => Response.json(join),
  ];
  await answerLocked(readRing(push()), stays, wait);
  expect(to().slice(0, 5)).toEqual([JOIN[0], ...JOIN, ...JOIN] as string[]);
  expect(waits).toBe(2);
  expect(callNow()?.callId).toBe(CALL);
});

test("an Answer isn't tried again once refused or left, nor does a call left join", async () => {
  answers = [refused(409, "call.ended")];
  await expect(answerLocked(readRing(push()), stays, wait)).rejects.toThrow();
  expect(to()).toEqual([JOIN[0]]);

  asked = [];
  let left = false;
  answers = [offline];
  await answerLocked(
    readRing(push()),
    () => left,
    async () => {
      left = true;
    },
  );
  expect(to()).toEqual([JOIN[0]]);

  asked = [];
  left = false;
  answers = [
    () => {
      left = true;
      return Response.json(call);
    },
  ];
  await answerLocked(readRing(push()), () => left, wait);
  expect(to()).toEqual([JOIN[0]]);
  expect(callNow()).toBeNull();
});

test("an Answer over the lock screen, or given up there, never reads as my other device's until the server knows", async () => {
  const seat = { kind: "person" as const, id: "u-second", state: "joining" as const, voice: null };
  const other = { kind: "person" as const, id: "u-joao", state: "in" as const, voice: null };
  /** The seat I have in the app's lists as they are read now. */
  const mine = (): CallView["participants"][number]["state"] | undefined =>
    callsWithoutMySeat([{ ...call, participants: [other, seat] }])[0]?.participants.find((p) => p.id === seat.id)
      ?.state;
  const said: unknown[] = [];
  /** An answer, noting what the lists say of my seat as the server is asked. */
  const noted = (answer: () => Response) => () => {
    said.push(mine());
    return answer();
  };
  const asks = (token: () => Response) => [() => Response.json(call), noted(token)];
  answers = asks(refused(409, "call.ended"));
  await expect(answerLocked(readRing(push()), stays, wait)).rejects.toThrow();
  expect([...said, mine()]).toEqual(["left", "joining"]);

  let left = false;
  answers = asks(() => {
    left = true;
    return Response.json(join);
  });
  await answerLocked(readRing(push()), () => left, wait);
  expect(mine()).toBe("left");
  answers = [() => Response.json({ ...call, participants: [seat] }), noted(ok)];
  await declineRing(push(), wait);
  expect(to().at(-1)).toBe(LEAVE);
  expect([...said, mine()]).toEqual(["left", "left", "left", "joining"]);

  // My computer has the seat already: that stays said.
  answers = [
    () => Response.json({ ...call, participants: [{ ...seat, state: "in" }] }),
    noted(() => Response.json(join)),
  ];
  await answerLocked(readRing(push()), stays, wait);
  expect(said.at(-1)).toBe("joining");
});

test("an Answer whose answer never came gives back the seat the server may have kept, held out of the lists till then", async () => {
  const seat = { kind: "person" as const, id: "u-second", state: "joining" as const, voice: null };
  const seated = { ...call, participants: [seat] };
  let lists: CallView[] = [];
  answers = [
    () => Response.json(call),
    offline,
    () => Response.json([seated]),
    () => {
      lists = callsWithoutMySeat([seated]);
      return ok();
    },
  ];
  const now = Date.now;
  const answer = answerLocked(readRing(push()), stays, async () => {
    Date.now = () => now() + 46_000;
  });
  await expect(answer).rejects.toThrow();
  Date.now = now;
  await settle();
  expect(to()).toEqual([...JOIN, `GET /api/app/organizations/${ORG_ID}/calls/live`, LEAVE]);
  expect(lists).toEqual([]);
  expect(callsWithoutMySeat([seated])).toEqual([seated]);
  // The person puts the failed Answer away.
  await declineRing(push(), wait);
});

/** The locked page of an Answer whose requests wait for the test: each call of the array answers the next one asked. */
async function answering() {
  const waiting: ((response: Response) => void)[] = [];
  const held = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: string, init?: RequestInit) => {
      const answer = await held(input, init);
      return new URL(String(input)).origin === WORK
        ? new Promise<Response>((done) => waiting.push((said) => done(said ?? answer)))
        : answer;
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
  await show(<LockedCall push={push()} name="Ada" caller="ada" agent />);
  await settle();
  const answer = async (said: Response) => {
    await tell(() => waiting.shift()?.(said));
    await settle();
  };
  return answer;
}

test("Leave before the call's seat was asked for declines the ring, once, and nothing is asked after it", async () => {
  const answer = await answering();
  expect(to()).toEqual([JOIN[0]]);
  await press("Leave");
  expect(left).toEqual(["leave"]);
  await settle();
  expect(to()).toEqual([JOIN[0], DECLINE]);
  await answer(Response.json(call));
  leave();
  await answer(ok());
  expect(to()).toEqual([JOIN[0], DECLINE]);
  expect(callNow()).toBeNull();
});

test("Leave while the seat is on its way gives it back once it came: the others never wait for who hung up", async () => {
  const answer = await answering();
  await answer(Response.json(call));
  expect(to()).toEqual(JOIN);
  await press("Leave");
  await settle();
  // Told now, it could overtake the seat, which would then be taken for nobody.
  expect(to()).toEqual(JOIN);
  await answer(Response.json(join));
  await answer(Response.json(call));
  await answer(ok());
  leave();
  await settle();
  expect(to()).toEqual([...JOIN, JOIN[0], LEAVE] as string[]);
  expect(callNow()).toBeNull();
});

test("a seat my other device is in is left to it", async () => {
  const answer = await answering();
  await answer(Response.json(call));
  await press("Leave");
  await answer(Response.json(join));
  await answer(Response.json({ ...call, participants: [{ kind: "person", id: "u-second", state: "in" }] }));
  expect(to()).toEqual([...JOIN, JOIN[0]] as string[]);
});

test("the page closed by anything else while it connects tells the server as Leave does; a later ring is a Decline again", async () => {
  const answer = await answering();
  await answer(Response.json(call));
  leave();
  await answer(Response.json(join));
  await answer(Response.json(call));
  await answer(ok());
  expect(to().at(-1)).toBe(LEAVE);
  asked = [];
  void declineRing(push(), wait);
  await settle();
  expect(to()).toEqual([DECLINE]);
});

test("Back closes what is open over the page first, then sends the page behind; in the app it is the app's", async () => {
  await answered();
  expect(pressBack()).toBe(true);
  expect(left).toEqual(["hide"]);
  await tell(() => tellPage({ front: false, unlocked: false }));
  expect(pressBack()).toBe(false);
  expect(left).toEqual(["hide"]);
});

test("answered on the lock screen, that very call is joined on its server as its account, and nothing else shows", async () => {
  answers = [() => Response.json(call), () => Response.json(join)];
  await show(<LockedCall push={push()} name="Rita Alves" />);
  await settle();
  expect(to().slice(0, 2)).toEqual(JOIN);
  expect(asked.every((a) => a.cookie === `session=${prefixOf(SECOND)}`)).toBe(true);
  expect(callNow()).toMatchObject({ callId: CALL, orgId: ORG_ID, me: "u:u-second", status: "connected" });
  expect(media?.realtime).toBeTruthy();
  expect(sockets.map((s) => new URL(s.url).host)).toEqual(["work.example.com"]);
  expect(service.at(-1)?.place).toBe("Rita Alves");
  // The call's clock and the buttons: her face and her name are the ring's own, which Android goes on drawing over them.
  expect(words().replace(/\d+:\d\d/, "0:00")).toBe("0:00MicrophoneSpeakerLeave");

  await press("Leave");
  expect(left).toEqual(["leave"]);
  await settle();
  expect(callNow()?.status).toBe("ended");
  expect(sockets[0]?.closed).toBe(true);
});

const member = (identity: string, more: Partial<RoomMember> = {}): RoomMember => ({
  identity,
  speaking: false,
  mic: true,
  camera: false,
  attributes: {},
  marks: { hand: null, quiet: false, screen: null } as unknown as RoomMember["marks"],
  ...more,
});
const ME = "u:u-second";
const thinks = { attributes: { state: "thinking" } };
/** Ada, an agent of Northwind, answered on the locked phone; `connects: false`: the media is still on its way. */
async function answered({ connects = true, recording = null as unknown, workspace = "Northwind", height = 844 } = {}) {
  slow = !connects;
  const server = (path: string) => Response.json(path.endsWith("/token") ? join : { ...call, recording });
  answers = Array.from({ length: 9 }, () => server);
  await show(<LockedCall push={push()} name="Ada" caller="ada" agent workspace={workspace} />, { height });
  await settle();
}
/** What it says over the buttons, its clock as 0:00. */
const said = () =>
  words()
    .replace(/MicrophoneSpeakerLeave$/, "")
    .replace(/\d+:\d\d/g, "0:00");

test("under the caller's name: where the call is, and how many are in it once it isn't just the two, never who", async () => {
  await answered();
  await tell(() => room?.onMembers([member(ME), member("a:ada")]));
  expect(said()).toBe("0:00Northwind");
  await tell(() => room?.onMembers([member(ME), member("a:ada"), member("u:u-joao")]));
  expect(said()).toBe("0:00Northwind, 3 in the call");
  // The caller left, and somebody else is there under her name.
  await tell(() => room?.onMembers([member(ME), member("u:u-joao")]));
  expect(said()).toBe("0:00Northwind, 2 in the call");
});

test("the caller thinking or speaking takes the clock's place; anyone else keeps the clock", async () => {
  await answered({ workspace: "" });
  const says = async (...members: RoomMember[]) => {
    await tell(() => room?.onMembers([member(ME), ...members]));
    return said().replace(", 3 in the call", "").replace("3 in the call", "");
  };
  expect(await says(member("a:ada", thinks))).toBe("Ada is thinking");
  expect(await says(member("a:ada", { speaking: true }))).toBe("Ada is speaking");
  expect(await says(member("a:ada"), member("u:u-joao", { speaking: true }))).toBe("0:00");
  expect(await says(member("a:ada"), member("a:atlas", thinks))).toBe("0:00");
  // Somebody with the same id of the other kind is not her.
  expect(await says(member("a:ada"), member("u:ada", { speaking: true }))).toBe("0:00");
});

test("while it connects it says so, the microphone can be turned off and Leave leaves", async () => {
  await answered({ connects: false });
  expect(said()).toBe("ConnectingNorthwind");
  await press("Microphone");
  expect(callNow()).toMatchObject({ status: "connecting", mic: false });
  await press("Leave");
  expect(left).toEqual(["leave"]);
  await settle();
  expect(callNow()?.end).toBe("left");
});

const OTHER = "0192f1a0-7c3e-7a11-9b2c-3d4e5f6000bb";
for (const pageGoes of [true, false])
  test(`Leave while the call this phone was in is still being left: the answered one never begins (page gone: ${pageGoes})`, async () => {
    let letGo = () => {};
    const other = { ...callsApiOf({} as never), leave: () => new Promise<void>((done) => (letGo = done)) };
    await joinCall({
      place: SECOND,
      calls: other,
      orgId: ORG_ID,
      callId: OTHER,
      channelId: "dm-2",
      meId: "u-second",
      join,
      from: "ring",
      micAllowed: true,
    });
    await settle();
    expect(callNow()).toMatchObject({ callId: OTHER, status: "connected" });
    answers = Array.from({ length: 9 }, () => (path: string) => Response.json(path.endsWith("/token") ? join : call));
    await show(<LockedCall push={push()} name="Ada" caller="ada" agent />);
    await settle();
    expect(to()).toEqual(JOIN);
    await press("Leave");
    await settle();
    if (pageGoes) leave();
    letGo();
    await settle();
    expect(callNow()?.callId === CALL && callNow()?.status !== "ended").toBe(false);
    expect(to()).toEqual([...JOIN, JOIN[0], LEAVE] as string[]);
  }, 15_000);

test("whether a call records is asked once at a time: a server that stopped answering gathers no asks", async () => {
  const realEvery = globalThis.setInterval;
  let again = () => {};
  globalThis.setInterval = ((run: () => void) => {
    again = run;
    return 0;
  }) as unknown as typeof setInterval;
  try {
    let answer = (_: Response) => {};
    answers = [() => new Promise<Response>((done) => (answer = done)) as unknown as Response];
    const heard: (string | null)[] = [];
    const stop = watchRecording(readRing(push()), (since) => heard.push(since));
    await settle();
    again();
    again();
    await settle();
    expect(asked).toHaveLength(1);
    answer(Response.json({ ...call, recording: null }));
    await settle();
    expect(heard).toEqual([null]);
    again();
    await settle();
    expect(asked).toHaveLength(2);
    stop();
  } finally {
    globalThis.setInterval = realEvery;
  }
});

test("a dropped call says so, and Couldn't reconnect has Try again", async () => {
  await answered();
  await tell(() => room?.onStatus("reconnecting"));
  expect(said()).toBe("ReconnectingNorthwind");
  answers = Array.from({ length: 9 }, () => offline);
  const now = Date.now;
  Date.now = () => now() + 150_000;
  try {
    await tell(() => room?.onStatus("lost"));
    await until(() => expect(said()).toBe("Couldn't reconnectNorthwindTry again"));
  } finally {
    Date.now = now;
  }
  answers = Array.from({ length: 9 }, () => () => Response.json(join));
  await press("Try again");
  await until(() => expect(callNow()?.status).toBe("connected"));
}, 15_000);

test("a microphone nobody hears offers Try again", async () => {
  await answered();
  await tell(() => room?.onMicTrouble("silent"));
  expect(said()).toBe("0:00NorthwindWe can't hear your microphone.Try again");
});

test("the phone on another call: it says so while it lasts", async () => {
  await answered();
  await tell(() => phoneCall(true));
  expect(said()).toBe("You're on another callNorthwind");
  // Also as it reconnects meanwhile, as the app's own page and bar say it.
  await tell(() => room?.onStatus("reconnecting"));
  expect(said()).toBe("You're on another callNorthwind");
  await tell(() => room?.onStatus("connected"));
  await tell(() => phoneCall(false));
  expect(said()).toBe("0:00Northwind");
});

test("a call that records shows its mark", async () => {
  await answered({ recording: { id: "r1", state: "recording", startedAt: new Date().toISOString() } });
  await until(() => expect(said()).toBe("0:00NorthwindRecording0:00"));
});

/** Nobody said or touched anything for so long. */
async function quietFor(ms: number) {
  const now = Date.now;
  Date.now = () => now() - ms;
  await tell(markActive);
  Date.now = now;
}
/** What a screen reader is told as it comes or changes. */
const liveWords = () => [...document.querySelectorAll("[aria-live=polite]")].map((e) => e.textContent).join("|");

test("Still here? is asked on the page in front, with Stay", async () => {
  await answered();
  expect(isCallInFront(CALL)).toBe(true);
  await tell(() => tellPage({ front: false, unlocked: false }));
  expect(isCallInFront(CALL)).toBe(false);
  await tell(() => tellPage({ front: true, unlocked: false }));
  await tell(() => room?.onMembers([member(ME), member("a:ada")]));
  await quietFor(250_000);
  await until(() => expect(said()).toContain("Still here?The call ends in a minute if nothing happens.Stay"));
  // Heard too by who doesn't see it.
  expect(liveWords()).toContain("Still here?The call ends in a minute");
  await press("Stay");
  expect(callNow()?.idle).toBe("awake");
}, 15_000);

test("on a small phone Still here? keeps to one line, the rest heard, so who calls and what records stay in sight", async () => {
  await answered({ height: 284 });
  await tell(() => room?.onMembers([member(ME), member("a:ada")]));
  await quietFor(250_000);
  await until(() => expect(said()).toContain("Still here?Stay"));
  const title = [...document.querySelectorAll("[aria-label]")].map((e) => e.getAttribute("aria-label"));
  expect(title).toContain("Still here? The call ends in a minute if nothing happens.");
}, 15_000);

test("where a small phone has room for one line under the name, a call that asks keeps the recording's", async () => {
  await answered({
    height: 200,
    recording: { id: "r1", state: "recording", startedAt: new Date().toISOString() },
  });
  await until(() => expect(said()).toBe("0:00NorthwindRecording0:00"));
  await tell(() => room?.onMicTrouble("silent"));
  expect(said()).toBe("Recording0:00We can't hear your microphone.Try again");
  await tell(() => room?.onStatus("reconnecting"));
  expect(said()).toContain("Reconnecting");
});

test("the end says why, then the page goes", async () => {
  const why: [CallEnd, string][] = [
    ["ended", "Call ended"],
    ["idle", "The call ended after a quiet while."],
    ["moved", "You joined this call on another device."],
    ["removed", "You were removed from the call."],
    ["failed", "The call didn't connect"],
    ["lost", "Couldn't reconnect"],
  ];
  for (const [reason, words] of why) {
    await answered();
    await tell(() => void leaveCall(reason));
    expect(said()).toBe(words);
    expect(controls()).toEqual([]);
  }
  await until(() => expect(left).toContain("leave"));
});

test("the phone unlocked, the app takes the call over once it connected: joined once, never left", async () => {
  await answered({ connects: false });
  await tell(() => tellPage({ front: true, unlocked: true }));
  expect(left).toEqual([]);
  await tell(() => room?.onStatus("connected"));
  expect(left).toEqual(["unlock"]);
  leave();
  await settle();
  expect(callNow()?.status).toBe("connected");
  expect(to().filter((x) => x === JOIN[1])).toHaveLength(1);
  expect(to()).not.toContain(LEAVE);
});

test("a screen reader hears what happens to the call, never its clock nor who speaks", async () => {
  const live = () => document.querySelector("[aria-live=polite]")?.textContent;
  await answered({ connects: false });
  expect(live()).toBe("Connecting");
  await tell(() => room?.onStatus("connected"));
  expect(live()).toBe("");
  await tell(() => room?.onMembers([member(ME), member("a:ada", { speaking: true })]));
  expect(live()).toBe("");
  await tell(() => room?.onStatus("reconnecting"));
  expect(live()).toBe("Reconnecting");
});

test("its clock goes on though to the app this phone is locked, and the app away", async () => {
  await moveTo({ app: "background" });
  answers = [() => Response.json(call), () => Response.json(join)];
  await show(<LockedCall push={push()} name="Rita Alves" />);
  await settle();
  const before = words();
  await until(() => expect(words()).not.toBe(before));
});

test("a call over by the time it is answered says so and offers nothing: no new call is ever started", async () => {
  answers = [() => Response.json(call), refused(409, "call.ended")];
  await show(<LockedCall push={push()} name="Rita Alves" />);
  await settle();
  expect(asked).toHaveLength(2);
  expect(callNow()).toBeNull();
  expect(words()).toBe("This call ended. Start a new one to talk again.");
  expect(controls()).toEqual([]);
});

test("a call's requests stay on its server as its account, wherever the app goes meanwhile", async () => {
  const before = placeKey();
  await setServer(FIRST);
  const calls = callsApiOf({} as never);
  for (const place of [SECOND, "https://home.example.com"]) {
    await setServer(place);
    await calls.media(ORG_ID, CALL, { op: "state", sessionId: "s", mic: true, camera: false, screen: false });
  }
  await setServer(before);
  const beat = {
    to: `POST /api/app/organizations/${ORG_ID}/calls/${CALL}/media/steps`,
    cookie: `session=${prefixOf(FIRST)}`,
  };
  expect(asked).toEqual([beat, beat]);
});

test("signing out leaves the call first, with the session it was joined as; another account's sign-out leaves it on", async () => {
  answers = [() => Response.json(call), () => Response.json(join)];
  await answerLocked(readRing(push()), stays, wait);
  await settle();
  const cookie = `session=${prefixOf(SECOND)}`;
  asked = [];
  await signOutOf(FIRST);
  expect(callNow()?.status).toBe("connected");
  expect(to()).not.toContain(LEAVE);
  asked = [];
  await signOutOf(SECOND);
  expect(callNow()).toMatchObject({ status: "ended", end: "left" });
  expect(asked[0]).toEqual({ to: LEAVE, cookie });
});

test("deleting the account forgets the faces its rings and pushes showed, as signing out does", async () => {
  const before = placeKey();
  await setServer(FIRST);
  answers = [() => Response.json({ purgeAt: new Date().toISOString() }), ok, ok];
  const was = facesForgotten();
  expect(await deleteAccount({ password: "made-up-password" })).toMatchObject({ ok: true });
  expect(facesForgotten()).toBe(was + 1);
  await setServer(before);
});

for (const when of ["call", "seat"])
  test(`the app joins this very call while the page waits for its ${when}: it is never left`, async () => {
    const answer = await answering();
    if (when === "seat") await answer(Response.json(call));
    const left: string[] = [];
    const calls = { ...callsApiOf({} as never), leave: async (_org: string, id: string) => void left.push(id) };
    await joinCall({
      place: SECOND,
      calls,
      orgId: ORG_ID,
      callId: CALL,
      channelId: "dm-1",
      meId: "u-second",
      join,
      from: "ring",
      micAllowed: true,
    });
    await settle();
    expect(callNow()).toMatchObject({ callId: CALL, status: "connected" });
    if (when === "call") await answer(Response.json(call));
    await answer(Response.json(join));
    await settle();
    await settle();
    expect(left).toEqual([]);
    expect(callNow()).toMatchObject({ callId: CALL, status: "connected" });
  }, 15_000);
