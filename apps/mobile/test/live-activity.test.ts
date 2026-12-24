import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import config from "../app.config";
import { liveActivityLinkHref } from "../src/features/links/app-links";
import { liveActivityTargetOf, takesBroadcast } from "../src/features/live-activity/props";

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
