import { beforeAll, expect, mock, test } from "bun:test";
import type { ApiClient } from "@agenteschat/client";
import { settle } from "./render";

/** The phone's push token as the system gives it, and the island's activities running on it. */
const system = { token: "tok-1", activities: [] as ReturnType<typeof activity>[] };
let started: ((event: { activityPushToStartToken: string }) => void) | null = null;
mock.module("expo-device", () => ({ isDevice: true }));
mock.module("expo-notifications", () => ({
  getPermissionsAsync: async () => ({ status: "granted", granted: true, canAskAgain: false }),
  getDevicePushTokenAsync: async () => ({ type: "ios", data: system.token }),
  setAutoServerRegistrationEnabledAsync: async () => {},
}));
type Renew = (event: { activityId: string; pushToken: string }) => void;
/** Hears an activity the server started, its token handed over by the system. */
let woken: Renew | null = null;
const activity = (id: string) => {
  const it = {
    ended: "",
    renew: null as Renew | null,
    getId: () => id,
    end: async (how: string): Promise<void> => {
      it.ended = how;
    },
    getPushToken: async () => `${id}-token`,
    addPushTokenListener: (tell: Renew) => {
      it.renew = tell;
      return {
        remove: () => {
          it.renew = null;
        },
      };
    },
  };
  return it;
};
mock.module("../src/features/live-activity/AgentsActivity", () => ({
  default: { getInstances: () => system.activities.filter((a) => !a.ended) },
}));
mock.module("../src/features/live-activity/faces", () => ({ writeFaces: () => {} }));
mock.module("expo-widgets", () => ({
  widgetsDirectory: "file:///widgets",
  addPushToStartTokenListener: (tell: typeof started) => {
    started = tell;
    return { remove: () => (started = null) };
  },
  addActivityPushTokenListener: (tell: Renew) => {
    woken = tell;
    return { remove: () => {} };
  },
}));

const { registerForPush, unregisterPush, unregisterPushOn } = await import("../src/lib/push");
const { markSignedIn } = await import("../src/lib/server");
const { setLiveActivityOn } = await import("../src/features/live-activity/switch");
const { useLiveActivity } = await import("../src/features/live-activity/useLiveActivity.ios");
const { act, render } = await import("../../../packages/ui/node_modules/@testing-library/react");

const HOME = "https://home.example.com";
const WORK = "https://work.example.com";
/** What each server was asked, and the ones that don't answer. */
let asked: string[] = [];
const down = new Set<string>();
beforeAll(() => {
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const { origin, pathname } = new URL(url);
    asked.push(`${init?.method} ${origin}${pathname.replace("/api/app/push", "")}`);
    return down.has(origin) ? new Response(null, { status: 503 }) : Response.json({});
  }) as never;
});
const after = async (what: Promise<unknown>) => {
  asked = [];
  await what;
  return asked.sort();
};
markSignedIn(HOME);
markSignedIn(WORK);
const everywhere = [`POST ${HOME}/devices`, `POST ${WORK}/devices`];
const quietly = () => registerForPush({ ask: false, locale: "en" });

test("the phone tells its servers its push token once, again when asked or when one missed it, and takes it back", async () => {
  expect(await after(quietly())).toEqual(everywhere);
  expect(await after(quietly())).toEqual([]);
  expect(await after(registerForPush({ ask: true, locale: "en" }))).toEqual(everywhere);
  // One that didn't take it is told at the next launch, with nothing changed.
  down.add(WORK);
  await registerForPush({ ask: true, locale: "en" });
  down.clear();
  expect(await after(quietly())).toEqual(everywhere);
  // A new token: the old one is taken back from every server.
  system.token = "tok-2";
  const forgotten = (token: string) => [`DELETE ${HOME}/devices/${token}`, `DELETE ${WORK}/devices/${token}`];
  expect(await after(quietly())).toEqual([...forgotten("tok-1"), ...everywhere]);
  // Signed out of one server: only that one forgets it, and the next registration goes whatever was kept.
  expect(await after(unregisterPushOn(WORK))).toEqual([`DELETE ${WORK}/devices/tok-2`]);
  expect(await after(quietly())).toEqual(everywhere);
  // Turned off: every server forgets it, and nothing goes on its own; asked for again, it goes.
  expect(await after(unregisterPush())).toEqual(forgotten("tok-2"));
  expect(await after(quietly())).toEqual([]);
  expect(await after(registerForPush({ ask: true, locale: "en" }))).toEqual(everywhere);
  await unregisterPush({ optOut: false });
  expect(await after(quietly())).toEqual(everywhere);
});

test("the island's switch: on, the server is told where to send; off, it is told to stop and what is up goes", async () => {
  const sent: [string, unknown][] = [];
  const push = {
    liveActivity: async (input: { installId: string }) => void sent.push(["on", input]),
    liveActivityOff: async (id: string) => void sent.push(["off", id]),
  };
  const api = { push } as unknown as ApiClient;
  const told = async () => {
    await settle();
    return sent.splice(0).map(([what, input]) => {
      if (what === "off") return "off";
      const { pushToStartToken, activity: running } = input as {
        pushToStartToken?: string;
        activity?: { id: string; token: string };
      };
      return pushToStartToken ?? running ?? "here";
    });
  };
  const older = activity("a0");
  const running = activity("a1");
  const silent = activity("a2");
  silent.getPushToken = () => Promise.reject(new Error("not yet"));
  system.activities = [older, running];
  const Work = () => {
    useLiveActivity(api, "en", undefined);
    return null;
  };
  render(<Work />);
  expect(await told()).toEqual(["here", { id: "a1", token: "a1-token" }]);
  expect([older.ended, running.ended]).toEqual(["immediate", ""]);
  started?.({ activityPushToStartToken: "start-1" });
  running.renew?.({ activityId: "a1", pushToken: "a1-next" });
  expect(await told()).toEqual(["start-1", { id: "a1", token: "a1-next" }]);
  woken?.({ activityId: "a9", pushToken: "a9-token" });
  expect(await told()).toEqual([{ id: "a9", token: "a9-token" }]);

  await act(async () => setLiveActivityOn(false));
  expect(await told()).toEqual(["off"]);
  expect(running.ended).toBe("immediate");
  expect([started, running.renew]).toEqual([null, null]);
  // One that has no token yet is said nothing about, and its token goes as it comes.
  system.activities = [silent];
  await act(async () => setLiveActivityOn(true));
  expect(await told()).toEqual(["here"]);
  silent.renew?.({ activityId: "a2", pushToken: "a2-token" });
  expect(await told()).toEqual([{ id: "a2", token: "a2-token" }]);
  // Turned off just as a token comes: the server isn't told to send again.
  silent.renew?.({ activityId: "a2", pushToken: "a2-late" });
  act(() => setLiveActivityOn(false));
  expect(await told()).toEqual(["off"]);
});
