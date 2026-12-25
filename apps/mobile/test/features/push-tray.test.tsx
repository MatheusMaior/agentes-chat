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
const { configureForegroundPush, setIslandLive } = await import("../../src/lib/push");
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
  setIslandLive(false);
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
  setIslandLive(true);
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
