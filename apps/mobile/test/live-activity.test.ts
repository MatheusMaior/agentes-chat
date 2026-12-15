import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import config from "../app.config";
import { liveActivityLinkHref } from "../src/features/links/app-links";
import { facePath, liveActivityTargetOf, takesBroadcast } from "../src/features/live-activity/props";

const src = (file: string) => readFileSync(join(import.meta.dir, "..", file), "utf8");

describe("the agents' Live Activity (ADR 0210)", () => {
  test("a tap opens the conversation it shows, straight away in the workspace on screen, else through /link", () => {
    const url = "agenteschat://island?org=o1&channel=c1&thread=t1&message=m1";
    expect(liveActivityTargetOf(url)).toEqual({ orgId: "o1", channelId: "c1", threadId: "t1", messageId: "m1" });
    expect(liveActivityTargetOf("island?org=o1&channel=c1")).toEqual({
      orgId: "o1",
      channelId: "c1",
      threadId: null,
      messageId: null,
    });
    // Anything else, or one without its workspace or conversation, is not the island's.
    expect(liveActivityTargetOf("agenteschat://dataUrl=x")).toBeNull();
    expect(liveActivityTargetOf("agenteschat://island?org=o1")).toBeNull();
    const here = liveActivityLinkHref(url, "o1");
    expect(here?.startsWith("/link?")).toBe(false);
    expect(liveActivityLinkHref(url, "o2")).toStartWith("/link?org=o1&to=");
    expect(liveActivityLinkHref("https://example.com", "o1")).toBeNull();
    expect(src("app/+native-intent.tsx")).toContain("const island = liveActivityLinkHref(path, workspaceOnScreen());");
  });

  test("the faces are where the server points: <widgets directory>/faces/<agent id>.png", () => {
    expect(facePath("file:///group/widgets/", "a1")).toBe("file:///group/widgets/faces/a1.png");
    expect(facePath("file:///group/widgets", "a1")).toBe("file:///group/widgets/faces/a1.png");
  });

  test("iOS only: Android never loads expo-widgets, and the switch has nothing native", () => {
    expect(src("src/features/live-activity/useLiveActivity.ts")).not.toContain('from "expo-widgets"');
    expect(src("src/features/live-activity/switch.ts")).not.toContain('from "expo-widgets"');
    expect(src("src/features/me/PreferencePages.tsx")).toContain(
      'import { setLiveActivityOn, useLiveActivityOn } from "@/features/live-activity/switch";',
    );
    expect(src("src/features/live-activity/useLiveActivity.ios.ts")).toContain("addPushToStartTokenListener");
  });

  test("the Home Screen shares the extension with the Live Activity and its pushes", () => {
    const plugins = config({ config: {} } as never).plugins ?? [];
    const extension = plugins.findIndex((p) => Array.isArray(p) && p[0] === "expo-widgets");
    expect(plugins[extension]).toEqual([
      "expo-widgets",
      expect.objectContaining({
        enablePushNotifications: true,
        frequentUpdates: true,
        widgets: [expect.objectContaining({ name: "DashboardWidget", android: null })],
      }),
    ]);
    // Expo applies project mods in reverse order. Register the Swift source after the target exists.
    const native = plugins.indexOf("./plugins/with-home-widgets");
    expect(native).toBeGreaterThanOrEqual(0);
    expect(native).toBeLessThan(extension);
    const layout = src("src/features/live-activity/AgentsActivity.tsx");
    expect(layout).toContain('"widget";');
    expect(layout).toContain('export const AGENTS_ACTIVITY = "AgentsActivity";');
    for (const region of [
      "banner:",
      "compactLeading:",
      "compactTrailing:",
      "minimal:",
      "expandedLeading:",
      "expandedBottom:",
    ])
      expect([region, layout.includes(region)]).toEqual([region, true]);
  });

  test("a timer's box is as wide as what it shows, on one line; a paused agent shows when it runs again, no timer", () => {
    const layout = src("src/features/live-activity/AgentsActivity.tsx");
    // "59:59" under an hour, "9:59:59" under ten, "99:59:59" past that: a box for "59:59" broke a timer past an hour
    // in two on the Lock Screen and cut it in the closed island.
    expect(layout).toContain("const ems = elapsed < HOUR_MS ? 3.2 : elapsed < 10 * HOUR_MS ? 4.3 : 5;");
    expect(layout).toContain('frame({ width: Math.ceil(size * ems), alignment: "trailing" })');
    expect(layout).toContain("minimumScaleFactor(0.75)");
    // Paused: the server's word, then the time the system draws in the phone's own zone and format; an hourglass in
    // the closed island.
    expect(layout).toContain('{props?.resumeWord ?? ""}');
    expect(layout).toContain('dateStyle="time"');
    expect(layout).toContain('systemName="hourglass"');
  });

  test("the app registers its push-to-start token and every running activity's token, and stops when off", () => {
    const hook = src("src/features/live-activity/useLiveActivity.ios.ts");
    expect(hook).toContain("void api.push.liveActivityOff(id).catch(() => undefined);");
    expect(hook).toContain('activity.end("immediate")');
    expect(hook).toContain("activity.addPushTokenListener(");
    expect(hook).toContain("const token = await activity.getPushToken().catch(() => null);");
    expect(src("app/(app)/_layout.tsx")).toContain("<LiveActivityWork />");
  });

  test("iOS 18 and later take a start on a broadcast channel; an activity a push started hands its token over in the background", () => {
    expect(takesBroadcast("18.0")).toBe(true);
    expect(takesBroadcast("26.1")).toBe(true);
    expect(takesBroadcast(18)).toBe(true);
    expect(takesBroadcast("17.6")).toBe(false);
    expect(takesBroadcast("")).toBe(false);
    const hook = src("src/features/live-activity/useLiveActivity.ios.ts");
    expect(hook).toContain("const broadcast = takesBroadcast(Platform.Version);");
    expect(hook).toContain("addActivityPushTokenListener((event) => {");
    // The listener comes from the expo-widgets patch, which observes the activities iOS starts from a push.
    const patch = src("../../patches/expo-widgets@58.0.29.patch");
    expect(patch).toContain("for await activity in Activity<LiveActivityAttributes>.activityUpdates {");
    expect(patch).toContain("export function addActivityPushTokenListener(listener) {");
    expect(JSON.parse(src("../../package.json")).patchedDependencies["expo-widgets@58.0.29"]).toBe(
      "patches/expo-widgets@58.0.29.patch",
    );
  });
});
