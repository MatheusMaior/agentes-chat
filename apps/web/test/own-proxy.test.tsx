import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type AgentProxies, type AgentProxyTest, ApiError } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { createFakeApi, fakeDevicesOf, fakeMachinesOf, ORG_ID } from "./fake-api";
import { acmeDevices, acmeState, MAC } from "./fixtures/devices";
import { renderApp, screen, settle, showIn } from "./render";

afterEach(() => cleanup());

const CLOUD = "m-workspace";
const DOWN: AgentProxyTest = { ok: false, reason: "unreachable" };
const proxy = (host: string, hasAuth = false) => ({
  label: `socks5://${host}:1080`,
  scheme: "socks5" as const,
  host,
  port: 1080,
  hasAuth,
  updatedAt: "2026-11-20T12:00:00.000Z",
});

async function open(
  path: string,
  saved: AgentProxies,
  o: { canManage?: boolean; answer?: () => Promise<AgentProxyTest> } = {},
) {
  const state = acmeState();
  const canManage = o.canManage ?? true;
  if (!canManage && state.me?.organizations[0]) state.me.organizations[0].role = "member";
  const api = createFakeApi(state);
  fakeDevicesOf.get(api)?.set(acmeDevices());
  fakeMachinesOf.get(api)?.pair({ id: CLOUD, name: "Workspace computer", kind: "managed", pairedBy: null, canManage });
  const removed: (string | null)[] = [];
  const tested: (string | null)[] = [];
  api.agentProxies = {
    list: async () => saved,
    set: async () => proxy("new.example.com"),
    remove: async (_, machineId) => {
      removed.push(machineId);
      if (machineId) saved = { ...saved, computers: {} };
    },
    test: async (_, { machineId }) => {
      tested.push(machineId);
      return (o.answer ?? (async () => DOWN))();
    },
    fromCard: async () => {
      throw new Error("not here");
    },
  };
  const { services, router } = await renderApp(`/org/${ORG_ID}/settings/${path}`, { api });
  await settle(8);
  await showIn(services, "en");
  await settle(4);
  const go = async (to: string) => {
    await act(async () => router.history.push(`/org/${ORG_ID}/settings/${to}`));
    await settle(8);
  };
  return { removed, tested, services, go };
}

const card = () => within(screen().getByRole("region", { name: "Proxy for agents" }));
const click = async (el: Element) => {
  await act(async () => fireEvent.click(el));
  await settle(4);
};

test("the workspace computer's own proxy: its page says it fails, testing it once, and removes it", async () => {
  const { removed, tested, services } = await open(`devices/${CLOUD}`, {
    workspace: null,
    computers: { [CLOUD]: proxy("proxy.example.com", true) },
  });
  card().getByText("Agents go out through socks5://proxy.example.com:1080 · with a user and password");
  card().getByText("The proxy couldn't be reached. Check its host and port.");
  // The devices change often: none of that spends another of the person's tests.
  await act(async () => services.queryClient.invalidateQueries({ queryKey: ["org"] }));
  await settle(4);
  expect(tested).toEqual([CLOUD]);

  await click(card().getByRole("button", { name: "Remove" }));
  await click(within(screen().getByRole("dialog")).getByRole("button", { name: "Remove" }));
  expect(removed).toEqual([CLOUD]);
  expect(document.body.textContent).not.toContain("couldn't be reached");
  expect(tested).toEqual([CLOUD]);
});

test("a saved proxy whose host is gone says so; one that works, or a test that couldn't run, says nothing", async () => {
  const saved = { workspace: null, computers: { [CLOUD]: proxy("proxy.example.com") } };
  const failures = () =>
    card()
      .queryAllByText(/reached|refused|answered/)
      .map((e) => e.textContent);
  await open(`devices/${CLOUD}`, saved, {
    answer: async () => {
      throw new ApiError(400, "url.not_found", "Couldn't find proxy.example.com", { host: "proxy.example.com" });
    },
  });
  expect(failures()).toEqual(["The proxy couldn't be reached. Check its host and port."]);
  cleanup();
  await open(`devices/${CLOUD}`, saved, { answer: async () => ({ ok: true, ip: "203.0.113.7", country: "DE" }) });
  expect(failures()).toEqual([]);
  cleanup();
  await open(`devices/${CLOUD}`, saved, {
    answer: async () => {
      throw new ApiError(429, "rate_limited", "Too many tests");
    },
  });
  expect(failures()).toEqual([]);
});

test("a proxy that answers again is no longer said to fail when its page opens again", async () => {
  let answer = DOWN as AgentProxyTest;
  const { tested, go } = await open(
    `devices/${CLOUD}`,
    { workspace: null, computers: { [CLOUD]: proxy("proxy.example.com") } },
    { answer: async () => answer },
  );
  card().getByText("The proxy couldn't be reached. Check its host and port.");
  answer = { ok: true, ip: "203.0.113.7", country: null };
  await click(card().getByRole("button", { name: "Test" }));
  card().getByText(/203\.0\.113\.7/);
  await go("devices");
  await go(`devices/${CLOUD}`);
  card().getByText("Agents go out through socks5://proxy.example.com:1080");
  expect(document.body.textContent).not.toContain("couldn't be reached");
  expect(tested).toEqual([CLOUD, CLOUD, CLOUD]);
});

test("a member who may not change the workspace computer reads its proxy, with no test and no Remove", async () => {
  const { tested } = await open(
    `devices/${CLOUD}`,
    { workspace: null, computers: { [CLOUD]: proxy("proxy.example.com") } },
    { canManage: false },
  );
  card().getByText("Agents go out through socks5://proxy.example.com:1080");
  expect(card().queryByRole("button")).toBeNull();
  expect(tested).toEqual([]);
});

test("Devices names each computer with a proxy of its own, linked to its page, with or without one for all", async () => {
  const computers = {
    [CLOUD]: proxy("proxy.example.com"),
    [MAC]: proxy("mac.example.com", true),
    gone: proxy("x.example.com"),
  };
  for (const workspace of [null, proxy("all.example.com")]) {
    await open("devices", { workspace, computers });
    const links = card().getAllByRole("link");
    expect(links.map((a) => [a.textContent, a.getAttribute("href")])).toEqual([
      ["Workspace computer", `/org/${ORG_ID}/settings/devices/${CLOUD}`],
      ["Sam's MacBook Pro", `/org/${ORG_ID}/settings/devices/${MAC}`],
    ]);
    // In sight with the workspace's own settings folded.
    for (const a of links) expect(a.closest("details")).toBeNull();
    expect(links[1]?.parentElement?.textContent).toBe(
      "Sam's MacBook ProAgents go out through socks5://mac.example.com:1080 · with a user and password",
    );
    cleanup();
  }
});
