import { expect, jest, mock, test } from "bun:test";
import { ApiError, NetworkError } from "@agenteschat/client";
import { focusManager, MutationObserver, QueryObserver } from "@tanstack/react-query";
import "./native";

type Network = { isConnected?: boolean };
let tell = (_: Network) => {};
const left = jest.fn();
let now: Network = { isConnected: false };
mock.module("expo-network", () => ({
  addNetworkStateListener: (listener: typeof tell) => {
    tell = listener;
    return { remove: left };
  },
  getNetworkStateAsync: async () => now,
}));
const { askOnNetwork, createQueryClient } = await import("../src/providers/query");

const soon = () => new Promise((r) => setTimeout(r, 30));

test("with no network a read or a change says at once that it failed; back on one, only what failed is read again", async () => {
  const client = createQueryClient();
  client.mount();
  await soon();
  // Read before, and stale: the socket's catch-up is what decides whether it is read now.
  const stale = jest.fn(async () => "read");
  const unwatchStale = new QueryObserver(client, { queryKey: ["stale"], queryFn: stale, staleTime: 0 }).subscribe(
    () => {},
  );
  const read = jest.fn(async () => {
    if (now.isConnected === false) throw new Error("no network");
    return "read";
  });
  const query = new QueryObserver(client, { queryKey: ["list"], queryFn: read, retryDelay: 0, staleTime: 0 });
  const unwatch = query.subscribe(() => {});
  await soon();
  expect(query.getCurrentResult()).toMatchObject({ status: "error", fetchStatus: "idle" });
  const send = jest.fn(async () => {
    throw new Error("no network");
  });
  const change = new MutationObserver(client, { mutationFn: send });
  void change.mutate().catch(() => {});
  await soon();
  expect(change.getCurrentResult().status).toBe("error");
  expect(send).toHaveBeenCalledTimes(1);

  const before = read.mock.calls.length;
  now = {};
  tell(now);
  await soon();
  expect(read.mock.calls.length).toBe(before + 1);
  expect(query.getCurrentResult().data).toBe("read");
  expect(stale).toHaveBeenCalledTimes(1);
  // Coming back to the app reads nothing by itself.
  focusManager.setFocused(false);
  focusManager.setFocused(true);
  await soon();
  expect(read.mock.calls.length).toBe(before + 1);
  unwatch();
  unwatchStale();
  client.unmount();
  expect(left).toHaveBeenCalledTimes(1);
});

test("back on a network, a read waiting for its next try is asked at once, but not one a busy server said when to ask again", async () => {
  now = { isConnected: false };
  const client = createQueryClient();
  client.mount();
  const off = askOnNetwork(client);
  await soon();
  const read = jest.fn(async () => {
    if (now.isConnected === false) throw new NetworkError(new Error("no network"));
    return "read";
  });
  const list = new QueryObserver(client, { queryKey: ["unread"], queryFn: read });
  const turned = jest.fn(async () => {
    throw new ApiError(503, "server_busy", "busy", undefined, 60_000);
  });
  const watched = [
    list.subscribe(() => {}),
    new QueryObserver(client, { queryKey: ["busy"], queryFn: turned }).subscribe(() => {}),
  ];
  await soon();
  expect(list.getCurrentResult()).toMatchObject({ status: "pending", failureCount: 1 });
  now = { isConnected: true };
  tell(now);
  await soon();
  expect(list.getCurrentResult().data).toBe("read");
  expect(turned).toHaveBeenCalledTimes(1);
  off();
  for (const unwatch of watched) unwatch();
  client.clear();
  client.unmount();
});
