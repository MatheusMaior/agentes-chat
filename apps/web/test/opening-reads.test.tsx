import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ApiClient, WorkspaceBoot } from "@agenteschat/client";
import { act, cleanup } from "@testing-library/react";
import { STALE_MS } from "@/app/query-client";
import { ATLAS_ID, createFakeApi, GENERAL_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, settle } from "./render";

/*
 * What opening a page asks the server for, and in what order: the conversation's messages before anything a person
 * doesn't wait for, and each of the workspace's lists once.
 */

afterEach(cleanup);

/** The fake API with every read noted by name as it is asked, the messages and the first-screen read held until let go. */
function watched(state = seedState()) {
  const asked: string[] = [];
  const holds: Record<string, { open: () => void; wait: Promise<void> }> = {};
  for (const name of ["chat.messages", "orgs.boot"]) {
    let open = () => {};
    holds[name] = { wait: new Promise<void>((r) => (open = r)), open: () => open() };
  }
  const fake = createFakeApi(state);
  const ok = (body: unknown) => ({ status: 200, body });
  const listed = async (name: string, list: Promise<unknown> | undefined) => ok({ [name]: await list });
  const boot = async (orgId: string): Promise<WorkspaceBoot> => ({
    parts: {
      channels: await listed("channels", fake.chat.channels(orgId)),
      dms: await listed("dms", fake.dms.list(orgId)),
      agents: await listed("agents", fake.agents.list(orgId)),
      formerAgents: await listed("agents", fake.agents.former(orgId)),
      members: await listed("members", fake.orgs.members(orgId)),
      roles: ok(await fake.roles.list(orgId)),
      agentStatus: await listed("agents", fake.agents.statuses(orgId)),
      working: await listed("runs", fake.working?.list(orgId)),
      approvals: await listed("approvals", fake.approvals.list(orgId)),
      notificationCount: ok(await fake.notifications.count(orgId)),
      unreadThreads: ok({ count: 0, waiting: 0 }),
      machineOutages: ok(await fake.machines.outages(orgId)),
      sidebarView: await listed("view", fake.orgs.sidebarView(orgId)),
    },
  });
  const areas = { ...fake, orgs: { ...fake.orgs, boot } } as unknown as Record<string, Record<string, unknown>>;
  const api = new Proxy(areas, {
    get(target, area: string) {
      const part = target[area];
      if (!part || typeof part !== "object") return part;
      return new Proxy(part, {
        get(from, name: string) {
          const read = from[name];
          if (typeof read !== "function") return read;
          return (...args: unknown[]) => {
            const call = `${area}.${name}`;
            asked.push(call);
            const hold = holds[call];
            return hold ? hold.wait.then(() => read.apply(from, args)) : read.apply(from, args);
          };
        },
      });
    },
  }) as unknown as ApiClient;
  return { api, asked, answer: (name: string) => holds[name]?.open() };
}

/** What shows beside a conversation, never what a person opened it to read. */
const BESIDE = ["threads.inChannel", "agents.consultations", "chat.followUps", "artifacts.page"];
/** The reads of a workspace as it opens, `me` and what the server is aside. */
const ofWorkspace = (asked: string[]) => asked.filter((c) => !/^(account|system|auth)\./.test(c));

test("a channel opened by its address asks for its messages first, and for what shows beside them once they answer", async () => {
  const { api, asked, answer } = watched();
  await renderApp(`/org/${ORG_ID}/c/${GENERAL_ID}`, { api });
  expect(ofWorkspace(asked)[0]).toBe("chat.messages");
  expect(asked).toContain("orgs.boot");
  // The page is up and its own hooks have mounted: still nothing goes ahead of the messages.
  answer("orgs.boot");
  await settle(6);
  expect(asked.filter((c) => BESIDE.includes(c))).toEqual([]);
  answer("chat.messages");
  await settle(6);
  expect(BESIDE.filter((c) => !asked.includes(c))).toEqual([]);
});

test("a conversation kept from before shows at once, and what is beside it isn't held for the new read", async () => {
  const { api, asked, answer } = watched();
  answer("orgs.boot");
  const { services, router } = await renderApp(`/org/${ORG_ID}/home`, { api });
  services.queryClient.setQueryData(["org", ORG_ID, "channel", GENERAL_ID, "messages"], [], { updatedAt: 1 });
  const from = asked.length;
  await act(() =>
    router.navigate({ to: "/org/$orgId/c/$channelId", params: { orgId: ORG_ID, channelId: GENERAL_ID } }),
  );
  await settle(6);
  const opening = asked.slice(from);
  expect(opening).toContain("chat.messages");
  expect(BESIDE.filter((c) => !opening.includes(c))).toEqual([]);
});

test("a DM opened by its address asks for its messages as soon as it is known, before the names it waits to draw", async () => {
  const { api, asked, answer } = watched();
  await renderApp(`/org/${ORG_ID}/dm/agent/${ATLAS_ID}`, { api });
  await settle(6);
  expect(asked).toContain("dms.open");
  expect(asked).toContain("chat.messages");
  expect(asked.filter((c) => BESIDE.includes(c))).toEqual([]);
  answer("chat.messages");
  answer("orgs.boot");
  await settle(6);
  expect(BESIDE.filter((c) => !asked.includes(c))).toEqual([]);
});

/** The reads of the lists the first-screen read brings. */
const LISTS = [
  "chat.channels",
  "dms.list",
  "agents.list",
  "agents.former",
  "orgs.members",
  "roles.list",
  "agents.statuses",
  "working.list",
  "approvals.list",
  "notifications.count",
  "reads.unreadThreads",
  "machines.outages",
  "orgs.sidebarView",
];

test("the workspace's lists come in the first-screen read alone, on a channel, Home and a thread's link", async () => {
  for (const place of [`c/${GENERAL_ID}`, "home", "threads/t-1"]) {
    const { api, asked, answer } = watched();
    const { services } = await renderApp(`/org/${ORG_ID}/${place}`, { api });
    // The app's own (`createQueryClient`), which the tests' defaults leave out.
    services.queryClient.setDefaultOptions({ queries: { retry: false, staleTime: STALE_MS } });
    answer("chat.messages");
    await settle(4);
    answer("orgs.boot");
    await settle(8);
    const lists = asked.filter((c) => c === "orgs.boot" || LISTS.includes(c));
    expect({ place, lists }).toEqual({ place, lists: ["orgs.boot"] });
    cleanup();
  }
});
