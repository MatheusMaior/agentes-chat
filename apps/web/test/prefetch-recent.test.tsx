import { afterEach, beforeAll, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  AHEAD_GATHER_MS,
  type ApiClient,
  ApiProvider,
  type Channel,
  keys,
  type Message,
  usePrefetchRecent,
} from "@agenteschat/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { whenSeen } from "@/lib/unseen";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";

let hidden = false;
beforeAll(() => {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  });
});
afterEach(() => {
  cleanup();
  hidden = false;
});

const show = (seen: boolean) =>
  act(async () => {
    hidden = !seen;
    document.dispatchEvent(new Event("visibilitychange"));
  });
const wait = (ms: number) => act(() => new Promise<void>((r) => setTimeout(r, ms)));

/** A workspace opened with ten conversations that have news, and none of their pages kept. Its reads wait to be let go. */
function open() {
  const asked: string[] = [];
  const going: (() => void)[] = [];
  const fake = createFakeApi(seedState());
  const api = {
    ...fake,
    chat: {
      ...fake.chat,
      messages: (_org: string, id: string) => {
        asked.push(id);
        return new Promise<Message[]>((done) => going.push(() => done([])));
      },
    },
  } as unknown as ApiClient;
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } } });
  const channels = Array.from({ length: 10 }, (_, i) => ({
    id: `c${i}`,
    isMember: true,
    unreadCount: 1,
    lastMessage: { id: `m${i}`, createdAt: new Date(Date.UTC(2026, 0, 20 - i)).toISOString() },
  })) as unknown as Channel[];
  qc.setQueryData(keys.channels(ORG_ID), channels);
  qc.setQueryData(keys.dms(ORG_ID), []);
  renderHook(() => usePrefetchRecent(ORG_ID, whenSeen, 8), {
    wrapper: ({ children }) => (
      <ApiProvider client={api}>
        <QueryClientProvider client={qc}>{children}</QueryClientProvider>
      </ApiProvider>
    ),
  });
  return { asked, going, qc, channels };
}

test("a tab in front reads the latest conversations two at a time, each once", async () => {
  const { asked, going } = open();
  await waitFor(() => expect(asked).toEqual(["c0", "c1"]));
  await wait(100);
  expect(asked).toHaveLength(2);
  for (let done = 1; done <= 8; done++) {
    await waitFor(() => expect(going.length).toBeGreaterThan(0));
    await act(async () => going.shift()?.());
    await wait(30);
    expect(asked).toHaveLength(Math.min(8, done + 2));
  }
  expect(asked).toEqual(["c0", "c1", "c2", "c3", "c4", "c5", "c6", "c7"]);
});

test("a tab nobody looks at reads none of them until it is seen, and stops once it is out of sight again", async () => {
  hidden = true;
  const { asked, going } = open();
  await wait(AHEAD_GATHER_MS + 100);
  expect(asked).toHaveLength(0);
  await show(true);
  await waitFor(() => expect(asked).toEqual(["c0", "c1"]));
  await show(false);
  await act(async () => going.shift()?.());
  await wait(100);
  expect(asked).toHaveLength(2);
  await show(true);
  await waitFor(() => expect(asked).toEqual(["c0", "c1", "c2"]));
});

test("a tab seen long after it opened reads the conversations that are the latest by then", async () => {
  hidden = true;
  const { asked, qc, channels } = open();
  await wait(AHEAD_GATHER_MS + 100);
  const said = { id: "news", createdAt: new Date(Date.UTC(2026, 1, 1)).toISOString() };
  qc.setQueryData(
    keys.channels(ORG_ID),
    channels.map((c) => (c.id === "c9" ? { ...c, lastMessage: said } : c)),
  );
  await show(true);
  await waitFor(() => expect(asked).toEqual(["c9", "c0"]));
});
