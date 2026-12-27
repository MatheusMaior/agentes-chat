import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { moveTo, openChat, toMe } from "../chat";
import { asked, ORG_ID, seedState } from "../render";

/** What the system asks of a push that comes with the app open. */
let handler: { handleNotification: (n: unknown) => Promise<Record<string, boolean>> } | undefined;
/** What the phone's tray shows, as the system lists it. */
let tray: { request: { identifier: string; content: { data: Record<string, string> } } }[] = [];
const notifications = await import("expo-notifications");
mock.module("expo-notifications", () => ({
  ...notifications,
  setNotificationCategoryAsync: async () => null,
  setNotificationHandler: (h: typeof handler) => {
    handler = h;
  },
  getPresentedNotificationsAsync: async () => tray,
  dismissNotificationAsync: async (id: string) => {
    tray = tray.filter((n) => n.request.identifier !== id);
  },
}));
const { PushProvider } = await import("../../src/providers/push");
const { endRing, forgetRings, setInCallOn, startRing } = await import("../../src/features/calls/rings");
const { configureForegroundPush, setIslandOrg } = await import("../../src/lib/push");
const { signOutOf } = await import("../../src/features/account");
const { markShown } = await import("../../src/features/launch/launched");
const { noteLaunched } = await import("../../src/lib/after-launch");
const { useUserEvents } = await import("../../src/features/shared/userEvents");
const { forgetAccount, markSignedIn, markSignedOut, placeKey, rememberAccount, serverUrl } = await import(
  "../../src/lib/server"
);

// The app is open, its screens drawn.
markShown();

function News() {
  useUserEvents();
  return null;
}
const over = (
  <PushProvider>
    <News />
  </PushProvider>
);

const ME = "u-walter";
const RING = "0192f1a0-7c3e-7a11-9b2c-3d4e5f607182";
const OPEN = "0192f1a0-7c3e-7a11-9b2c-3d4e5f607183";
const shown = (identifier: string, data: Record<string, string>) => ({
  request: { identifier, content: { data: { server: serverUrl(), user: ME, orgId: ORG_ID, ...data } } },
});
const others = ["https://work.example.com", `${serverUrl()}#second`];
const left = () => tray.map((n) => n.request.identifier);

beforeEach(() => rememberAccount(placeKey(), { id: ME, name: "Walter", email: "walter@example.com" }));
afterEach(() => {
  tray = [];
  setIslandOrg(null);
  forgetRings();
  forgetAccount(placeKey());
  for (const place of others) markSignedOut(place);
});

test("back in front, the phone takes down what was settled elsewhere, and only of this server and account", async () => {
  // The second on this server is one whose account the phone hasn't read yet.
  for (const place of others) markSignedIn(place);
  const state = { ...seedState(), stalePushIds: [RING] };
  noteLaunched();
  await openChat({ state, over });
  tray = [
    shown("ring", { kind: "call_incoming", notificationId: RING }),
    shown("open", { kind: "mention", notificationId: OPEN }),
    shown("work", { server: "https://work.example.com", notificationId: RING }),
    shown("theirs", { user: "u-other", notificationId: RING }),
    // From a server too old to say which it is, or whose.
    { request: { identifier: "older", content: { data: { notificationId: RING } } } },
    { request: { identifier: "local", content: { data: {} } } },
  ];
  await moveTo({ app: "background" });
  expect(asked(state, "push.stale")).toEqual([]);
  await moveTo({ app: "active" });
  expect(left()).toEqual(["open", "work", "theirs", "older", "local"]);
  expect(asked(state, "push.stale")).toHaveLength(1);
});

test("a call answered on another device leaves the tray at once while the app is in front", async () => {
  const state = seedState();
  await openChat({ state, over });
  tray = [shown("ring", { kind: "call_incoming", notificationId: RING }), shown("open", { notificationId: OPEN })];
  await toMe({ type: "notification.removed", id: RING });
  expect(left()).toEqual(["open"]);
});

test("with the app open, a ring's push is quiet once the app rings it itself, and rings when nothing here does", async () => {
  configureForegroundPush();
  setIslandOrg(ORG_ID);
  const shows = async (data: Record<string, string>) => {
    const said = await handler?.handleNotification(shown("push", data));
    return [said?.shouldShowBanner, said?.shouldPlaySound];
  };
  const CALL = "0192f1a0-7c3e-7a11-9b2c-3d4e5f607184";
  const push = { kind: "call_incoming", notificationId: RING, callId: CALL };
  expect(await shows({ kind: "mention", notificationId: OPEN })).toEqual([false, false]);
  expect(await shows(push)).toEqual([true, true]);
  startRing({ ringId: RING, callId: CALL, orgId: ORG_ID, orgName: "Acme", kind: "dm", from: null });
  expect(await shows(push)).toEqual([false, false]);
  // Its repeats after it ended here ring nothing again; the call's next ring does.
  endRing({ ringId: RING, callId: CALL, orgId: ORG_ID });
  expect(await shows(push)).toEqual([false, false]);
  const next = { ...push, notificationId: OPEN };
  expect(await shows(next)).toEqual([true, true]);
  // In a call, the island tells of a ring of the workspace on screen; another's shows, with no sound over the call.
  setInCallOn(ORG_ID);
  expect(await shows(next)).toEqual([false, false]);
  setInCallOn("org-other");
  expect(await shows(next)).toEqual([true, false]);
  setInCallOn(null);
});

test("with the app open on a workspace, another one's push shows: the island tells only of this one's", async () => {
  configureForegroundPush();
  setIslandOrg(ORG_ID);
  const shows = async (data: Record<string, string>) => {
    const said = await handler?.handleNotification(shown("push", data));
    return [said?.shouldShowBanner, said?.shouldShowList, said?.shouldPlaySound];
  };
  const push = { kind: "mention", notificationId: OPEN };
  expect(await shows(push)).toEqual([false, false, false]);
  expect(await shows({ ...push, orgId: "org-other" })).toEqual([true, true, false]);
  // From a server too old to say which workspace it is.
  expect(await shows({ ...push, orgId: "" })).toEqual([false, false, false]);
  // A ring this app draws itself, in any workspace.
  const CALL = "0192f1a0-7c3e-7a11-9b2c-3d4e5f607184";
  startRing({ ringId: RING, callId: CALL, orgId: "org-other", orgName: "Northwind", kind: "dm", from: null });
  const ring = { kind: "call_incoming", notificationId: RING, callId: CALL, orgId: "org-other" };
  expect(await shows(ring)).toEqual([false, false, false]);
});

test("signing out takes that account's notifications down, and leaves the other accounts' and servers' up", async () => {
  const [work, second] = others as [string, string];
  markSignedIn(placeKey());
  for (const place of others) markSignedIn(place);
  rememberAccount(second, { id: "u-other", name: "Ada", email: "ada@example.com" });
  rememberAccount(work, { id: "u-work", name: "Walter", email: "walter@work.example.com" });
  const up = () => [
    shown("mine", { kind: "mention", notificationId: OPEN }),
    shown("ring", { kind: "call_incoming", notificationId: RING }),
    shown("theirs", { user: "u-other", notificationId: OPEN }),
    shown("work", { server: work, user: "u-work", notificationId: OPEN }),
    // Of an account signed out before, with no network to take its token back.
    shown("left", { server: "https://left.example.com", user: "u-left", notificationId: OPEN }),
    // The app's own, such as a call it is in.
    { request: { identifier: "local", content: { data: {} } } },
  ];
  tray = up();
  await signOutOf(second);
  expect(left()).toEqual(["mine", "ring", "work", "local"]);
  tray = up().filter((n) => n.request.identifier !== "theirs");
  await signOutOf(placeKey());
  expect(left()).toEqual(["work", "local"]);
  await signOutOf(work, true);
  expect(left()).toEqual(["local"]);
});
