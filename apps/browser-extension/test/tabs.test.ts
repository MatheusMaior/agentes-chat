import { afterEach, expect, test } from "bun:test";
import type { BrowserCommand } from "@agenteschat/adapters/browser-device";
import type { TabIndicators } from "../src/tab-indicators";
import { Tabs } from "../src/tabs";

const server = "https://app.example.com";
const agent = { id: "agent-1", name: "Dev" };
const page = "https://shop.example.com/orders";
type FakeTab = { id: number; windowId: number; active: boolean; status: string; url: string; incognito: boolean };

/** Records every call that could take the front from the person: activating a tab or focusing a window. */
function fakeChrome(tab: FakeTab) {
  const tabs = new Map([[tab.id, tab]]);
  const fronted: unknown[] = [];
  const created: chrome.tabs.CreateProperties[] = [];
  const listeners = { addListener: () => {}, removeListener: () => {} };
  (globalThis as { chrome?: unknown }).chrome = {
    tabs: {
      get: async (id: number) => ({ ...tabs.get(id) }),
      create: async (props: chrome.tabs.CreateProperties) => {
        created.push(props);
        const opened = { ...tab, id: 2, active: !!props.active, url: props.url ?? "" };
        tabs.set(2, opened);
        return opened;
      },
      update: async (...args: unknown[]) => fronted.push(["tab", ...args]),
      captureVisibleTab: async () => "data:image/jpeg;base64,/9j/AAAA",
      onActivated: listeners,
      onUpdated: listeners,
    },
    windows: { update: async (...args: unknown[]) => fronted.push(["window", ...args]) },
    scripting: {
      executeScript: async ({ target }: { target: { tabId: number } }) => [
        { frameId: 0, documentId: `doc-${target.tabId}`, result: { ok: true, text: "Orders" } },
      ],
    },
    permissions: { contains: async () => true },
    i18n: { getMessage: () => "Take over" },
  };
  return { fronted, created, tabs };
}

(globalThis as { OffscreenCanvas?: unknown }).OffscreenCanvas ??= class {
  getContext() {
    return null;
  }
};
afterEach(() => {
  delete (globalThis as { chrome?: unknown }).chrome;
});

const indicators = { show: async () => {}, clear: async () => {} } as unknown as TabIndicators;
async function run(tabs: Tabs, command: BrowserCommand) {
  return tabs.run({
    offer: {
      id: "call-1",
      agentId: agent.id,
      agentName: agent.name,
      expiresAt: Date.now() + 60_000,
      command,
      domains: null,
    },
    agent,
    approve: async () => false,
    begin: async () => ({ domains: null }),
    active: () => true,
  });
}

test("a screenshot of a background tab is refused and never brings the tab or its window forward", async () => {
  const { fronted } = fakeChrome({
    id: 1,
    windowId: 9,
    active: false,
    status: "complete",
    url: page,
    incognito: false,
  });
  const tabs = new Tabs(server, indicators, () => {});
  const grant = await tabs.share(1, "https://shop.example.com", agent, () => true);
  const outcome = await run(tabs, { action: "screenshot", tab: grant.handle });
  expect(outcome.answer.ok).toBe(false);
  expect(outcome.answer.text).toContain("Use read");
  expect(fronted).toEqual([]);
});

test("a tab already in front in its window is captured without focusing that window", async () => {
  const { fronted } = fakeChrome({ id: 1, windowId: 9, active: true, status: "complete", url: page, incognito: false });
  const tabs = new Tabs(server, indicators, () => {});
  const grant = await tabs.share(1, "https://shop.example.com", agent, () => true);
  const outcome = await run(tabs, { action: "screenshot", tab: grant.handle });
  expect(outcome.answer).toMatchObject({ ok: true, image: "/9j/AAAA" });
  expect(fronted).toEqual([]);
});

test("the agent opens a site in a background tab", async () => {
  const { fronted, created } = fakeChrome({
    id: 1,
    windowId: 9,
    active: true,
    status: "complete",
    url: page,
    incognito: false,
  });
  const tabs = new Tabs(server, indicators, () => {});
  const outcome = await run(tabs, { action: "open", url: "https://shop.example.com/new" });
  expect(outcome.answer.ok).toBe(true);
  expect(created).toEqual([{ url: "https://shop.example.com/new", active: false }]);
  expect(fronted).toEqual([]);
});
