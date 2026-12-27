import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appLinkFromUrl, ownLinkHref } from "../src/features/links/app-links";
import {
  isStill,
  landsOnRoot,
  overTabs,
  STILL_PARAM,
  stillHref,
  withConversationUnder,
  withScreenUnder,
} from "../src/features/links/landing";
import { MAIN, mainLayout, ownOptionsOf } from "./main-stack";

const ROOT = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? files(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );

describe("the app's stack: every screen pushed with its bar and a way back, unless it is listed", () => {
  test("what the layout lists is a screen that exists, with options of its own", () => {
    const layout = mainLayout();
    const own = layout.slice(layout.indexOf("const own:"), layout.indexOf("return ({ route }"));
    const names = [...own.matchAll(/^ {6}"?([^"\s:]+)"?: /gm)].map((m) => m[1] ?? "");
    expect(names).toContain("(tabs)");
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) {
      const file = name === "(tabs)" ? join(MAIN, "(tabs)", "_layout.tsx") : join(MAIN, `${name}.tsx`);
      expect({ name, exists: existsSync(file) }).toEqual({ name, exists: true });
    }
    // Conversations set their own bar before the first layout. The tabs keep none of their own.
    expect(ownOptionsOf("chat/[channelId]")).toBe("chat,");
    expect(ownOptionsOf("(tabs)")).toBe("base,");
  });
});

describe("leaving for a tab never stacks a second copy of the tabs", () => {
  test("a tab's root or the sign-in is gone back down to; any other screen takes this one's place", () => {
    for (const href of [
      "/",
      "/drive",
      "/agents",
      "/activity",
      "/search",
      "/sign-in",
      "/activity?x=1",
      "/drive?artifact=a1",
      { pathname: "/" },
    ])
      expect({ href, root: landsOnRoot(href) }).toEqual({ href, root: true });
    // Threads is a list pushed over the tabs since the Drive took its tab; a folder is pushed too.
    for (const href of [
      "/chat/c1",
      "/conversations/threads",
      "/threads",
      "/folder/f1",
      "/link?org=o",
      "/agent/a1",
      { pathname: "/sign-up" },
    ])
      expect({ href, root: landsOnRoot(href) }).toEqual({ href, root: false });
    const nav = read("src/ui/navigation.tsx");
    expect(nav).toContain("if (landsOnRoot(href)) router.dismissTo(href);");
    expect(nav).toContain("else landOn(fallback);");
  });

  test("the screens that leave for a tab go through it", () => {
    for (const file of [
      "app/(app)/(main)/link.tsx",
      "app/(app)/(main)/handoff/[id].tsx",
      "app/+not-found.tsx",
      "app/connect.tsx",
    ])
      expect({ file, lands: read(file).includes("landOn(") }).toEqual({ file, lands: true });
    for (const file of [
      "app/(app)/(main)/conversations/[kind].tsx",
      "app/(app)/(main)/channel-sector.tsx",
      "app/(app)/(main)/folder/[id].tsx",
      "app/(app)/file-share.tsx",
      "app/signup.tsx",
    ])
      expect({ file, lands: read(file).includes("<LandOn href=") }).toEqual({ file, lands: true });
    // The Drive is a tab: a live file that can't open goes back down to it.
    expect(read("src/features/live-files/shared/LiveBar.tsx")).toContain('onPress={() => landOn("/drive")}');
    const stacking = files(join(ROOT, "app")).filter((f) =>
      /router\.replace\("\/(drive|agents|activity|search|sign-in)?"\)|<Redirect href="\/(drive|agents|activity|search|sign-in)?"/.test(
        readFileSync(f, "utf8"),
      ),
    );
    expect(stacking).toEqual([]);
  });
});

describe("the start screen at launch", () => {
  test("opens in place, without the push's slide, and slides back as any pushed screen once it is up", () => {
    expect(stillHref("/chat/c1")).toBe(`/chat/c1?${STILL_PARAM}=1`);
    expect(stillHref("/chat/c1?thread=t1")).toBe("/chat/c1?thread=t1&still=1");
    expect(isStill({ still: "1" })).toBe(true);
    expect(isStill({ still: undefined })).toBe(false);
    expect(isStill(undefined)).toBe(false);
    expect(mainLayout()).toContain('if (isStill(route.params)) return { ...options, animation: "none" };');
    expect(read("src/features/me/useStart.ts")).toContain("router.push(stillHref(href) as never)");
    expect(read("app/(app)/(main)/chat/[channelId].tsx")).toContain("useSettleStill(params);");
    expect(read("src/ui/navigation.tsx")).toContain("router.setParams({ [STILL_PARAM]: undefined })");
  });
});

describe("a web link", () => {
  const server = "https://app.agentes.chat";

  test("to the workspace on screen opens its screen straight away; another's, or one to look up, goes through /link", () => {
    const channel = `${server}/org/org-1/c/c-1`;
    expect(appLinkFromUrl(channel, "org-1")).toEqual({ href: "/chat/c-1" });
    expect(appLinkFromUrl(`${server}/org/org-1/agents/a-1`, "org-1")).toEqual({ href: "/agent/a-1" });
    for (const current of ["org-2", null]) {
      const link = appLinkFromUrl(channel, current);
      expect(link && "href" in link ? link.href : "").toStartWith("/link?org=org-1");
    }
    // A thread's conversation is asked of the server first, even in the workspace on screen.
    const thread = appLinkFromUrl(`${server}/org/org-1/threads/t-1`, "org-1");
    expect(thread && "href" in thread ? thread.href : "").toStartWith("/link?");
    expect(ownLinkHref(channel, server, "org-1")).toBe("/chat/c-1");
    expect(read("app/+native-intent.tsx")).toContain("appLinkFromUrl(path, workspaceOnScreen())");
    expect(read("app/(app)/_layout.tsx")).toContain("noteWorkspaceOnScreen(orgId);");
  });
});

describe("a thread opened from anywhere else has its conversation under it", () => {
  const CHAT = "chat/[channelId]";
  const tabs = { key: "tabs", name: "(tabs)" };
  const thread = { key: "t", name: CHAT, params: { channelId: "c1", thread: "r1" } };

  test("from the Threads tab or a notification: the conversation goes right under it, at the thread's root", () => {
    expect(withConversationUnder([tabs, thread], "t", "c1", "r1")).toEqual([
      tabs,
      { name: CHAT, params: { channelId: "c1", m: "r1" } },
      thread,
    ]);
    // From another conversation's thread: this one's conversation goes between them.
    const other = { key: "o", name: CHAT, params: { channelId: "c2", thread: "r2" } };
    expect(withConversationUnder([tabs, other, thread], "t", "c1", "r1")?.map((r) => r.params)).toEqual([
      undefined,
      { channelId: "c2", thread: "r2" },
      { channelId: "c1", m: "r1" },
      { channelId: "c1", thread: "r1" },
    ]);
  });

  test("opened from its conversation, or a screen not in the stack: nothing changes", () => {
    const channel = { key: "c", name: CHAT, params: { channelId: "c1", m: "x" } };
    expect(withConversationUnder([tabs, channel, thread], "t", "c1", "r1")).toBeNull();
    expect(withConversationUnder([tabs, thread], "gone", "c1", "r1")).toBeNull();
  });

  test("an email conversation opened by a link has its agent's email under it, in the folder it belongs to", () => {
    const LIST = "agent-email/[id]";
    const mail = { key: "m", name: "agent-email-thread/[id]", params: { id: "a1", thread: "th1" } };
    const list = { name: LIST, params: { id: "a1", folder: "spam" } };
    const same = (below?: Record<string, unknown>) => below?.id === "a1";
    expect(withScreenUnder([tabs, mail], "m", list, same)).toEqual([tabs, list, mail]);
    expect(withScreenUnder([tabs, { key: "l", ...list, params: { id: "a1" } }, mail], "m", list, same)).toBeNull();
    const others = { key: "o", name: LIST, params: { id: "a2" } };
    expect(withScreenUnder([tabs, others, mail], "m", list, same)).toEqual([tabs, others, list, mail]);
  });

  test("only a conversation right over the tabs goes back to a list", () => {
    const channel = { key: "c", name: CHAT, params: { channelId: "c1" } };
    expect(overTabs({ routes: [tabs, channel] }, "c")).toBe(true);
    // Its thread goes back to it, and one opened from a profile goes back there.
    expect(overTabs({ routes: [tabs, channel, thread] }, "t")).toBe(false);
    expect(overTabs({ routes: [tabs, { key: "p", name: "agent/[id]" }, channel] }, "c")).toBe(false);
    // Nothing under it (a link opened cold).
    expect(overTabs({ routes: [channel] }, "c")).toBe(false);
  });

  test("a conversation being pushed isn't in the stack its first draw reads: what is on top will be under it", () => {
    const channel = { key: "c", name: CHAT, params: { channelId: "c1" } };
    expect(overTabs({ routes: [tabs] }, "new")).toBe(true);
    expect(overTabs({ routes: [tabs, channel] }, "new")).toBe(false);
    expect(overTabs(undefined, "new")).toBe(false);
    // One made ready for an iPhone's preview waits after the tabs, on no screen: they are still what is on top.
    expect(overTabs({ index: 0, routes: [tabs, channel] }, "new")).toBe(true);
  });
});
