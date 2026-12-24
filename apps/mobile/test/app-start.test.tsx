import { expect, mock, test } from "bun:test";
import type { ReactNode } from "react";
import { ENG_ID, ORG_ID, on, press, settle, show, words } from "./render";

const nothing = () => null;
/** What the start of the app has set going so far. */
const started = new Set<string>();
const starts = (name: string) => () => {
  started.add(name);
  return null;
};
mock.module("../src/features/lightbox/Lightbox", () => ({ Lightbox: starts("the lightbox") }));
mock.module("../src/features/live-activity/useLiveActivity", () => ({ useLiveActivity: starts("the Live Activity") }));
const client = await import("@agenteschat/client");
const { useAuthConfig } = client;
mock.module("@agenteschat/client", () => ({
  ...client,
  useAuthConfig: () => {
    started.add("where errors are reported");
    return useAuthConfig();
  },
  usePrefetchRecent: (_orgId: string, _count: number, { whole }: { whole?: boolean } = {}) =>
    void started.add(whole ? "the latest conversations" : "the latest conversations, in part"),
}));
const push = await import("../src/lib/push");
mock.module("../src/lib/push", () => ({
  ...push,
  pushPermission: async () => "granted",
  registerForPush: starts("push"),
}));

/** The notification whose tap opened the app: the system keeps it until it is taken. */
let tapped: object | null = null;
const notifications = await import("expo-notifications");
mock.module("expo-notifications", () => ({
  ...notifications,
  DEFAULT_ACTION_IDENTIFIER: "open",
  setNotificationCategoryAsync: async () => null,
  getLastNotificationResponse: () => tapped,
  clearLastNotificationResponse: () => {
    tapped = null;
  },
}));

/** The app's root breaks as it draws. */
let broken = false;
mock.module("../src/lib/analytics", () => ({
  useAnalytics: () => {
    if (broken) throw new Error("broke while drawing");
  },
}));

// The providers are the test's own (what they draw is told apart), and the phone's parts the start touches do nothing.
mock.module("../src/providers/AppProviders", () => ({
  AppProviders: ({ children }: { children: ReactNode }) => <section aria-label="providers">{children}</section>,
}));
mock.module("@lodev09/react-native-true-sheet/navigation/expo-router", () => ({
  Sheet: Object.assign(nothing, { Screen: nothing }),
}));
mock.module("expo-splash-screen", () => ({ preventAutoHideAsync: async () => {}, hideAsync: async () => {} }));
mock.module("expo-status-bar", () => ({ StatusBar: nothing }));
mock.module("../src/features/launch/LaunchSplash", () => ({ LaunchSplash: nothing }));
mock.module("../src/features/share/ShareInbox", () => ({ ShareInbox: nothing }));
mock.module("../src/lib/last-crash", () => ({ keepLastCrash: nothing }));
const orientation = await import("../src/lib/orientation");
mock.module("../src/lib/orientation", () => ({ ...orientation, followScreens: nothing }));
const sounds = await import("../src/lib/sounds");
mock.module("../src/lib/sounds", () => ({ ...sounds, useSounds: nothing }));
const reports = await import("../src/lib/error-reports");
mock.module("../src/lib/error-reports", () => ({ ...reports, catchGlobalErrors: nothing }));

const navigation = await import("expo-router");
const { router } = navigation;
mock.module("expo-router", () => ({
  ...navigation,
  Stack: Object.assign(nothing, { Screen: nothing, Protected: nothing }),
}));
const { default: RootLayout } = await import("../app/_layout");
const { default: AppLayout } = await import("../app/(app)/_layout");
const { PushProvider } = await import("../src/providers/push");
const { noteLaunched } = await import("../src/lib/after-launch");

/** Starts the app with the tap on a notification: the screens it opened, each as the router was asked. */
async function startsWith(data: object) {
  const opened: unknown[][] = [];
  router.push = (...to: unknown[]) => void opened.push(to);
  const request = { identifier: JSON.stringify(data), content: { data } };
  tapped = { actionIdentifier: "open", notification: { request } };
  await show(
    <PushProvider>
      <RootLayout />
      <AppLayout />
    </PushProvider>,
  );
  await settle(8);
  // The first is `show`'s own, which starts each drawing from the home screen.
  return opened.slice(1);
}

test("the notification that opened the app opens at once, the tabs under it; what can wait does until the app is in view", async () => {
  expect(await startsWith({ orgId: ORG_ID, kind: "mention", channelId: ENG_ID })).toEqual([
    [`/chat/${ENG_ID}?end=1`, { withAnchor: true }],
  ]);
  // The lightbox is there from the start: mounted later than a sheet's own, it would open pictures behind that sheet.
  expect([...started]).toEqual(["the lightbox"]);
  await settle(8);
  noteLaunched();
  await settle(8);
  expect([...started].sort()).toEqual([
    "push",
    "the Live Activity",
    "the latest conversations",
    "the lightbox",
    "where errors are reported",
  ]);

  // One about nothing in particular opens the Inbox, a tab: nothing goes under it.
  expect(await startsWith({ orgId: ORG_ID, kind: "other" })).toEqual([["/activity", undefined]]);
});

test("what breaks outside the signed-in screens says so and draws again, instead of closing the app", async () => {
  broken = true;
  await show(<RootLayout />);
  // Inside the providers: its theme, its words and its language are theirs.
  expect(on().getByRole("region", { name: "providers" }).textContent).toContain("Something went wrong");
  broken = false;
  await press("Try again");
  expect(words()).not.toContain("Something went wrong");
});
