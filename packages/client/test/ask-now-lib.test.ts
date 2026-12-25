import { afterEach, expect, test } from "bun:test";
import { InfiniteQueryObserver, QueryObserver } from "@tanstack/react-query";
import { askNow } from "../src/lib/ask-now";
import { LiveQueryClient } from "../src/lib/live-query-client";

const KEY = ["lists"];
const soon = () => new Promise((r) => setTimeout(r, 5));
let leave = () => {};
afterEach(() => leave());

/** A list on screen whose server is out: each request waits to be answered, and a failed one is tried again much later. */
async function silentServer() {
  const client = new LiveQueryClient();
  const requests: { yes: (data: string) => void; no: () => void }[] = [];
  const observer = new QueryObserver<string>(client, {
    queryKey: KEY,
    queryFn: () => new Promise((yes, no) => requests.push({ yes, no: () => no(new Error("no answer")) })),
    retry: 5,
    retryDelay: 60_000,
  });
  leave = observer.subscribe(() => {});
  requests[0]?.no();
  await soon();
  return { client, requests, observer };
}

test("a read waiting for its next try is asked for now, and that it didn't come is known at the first answer", async () => {
  const { client, requests, observer } = await silentServer();
  void observer.refetch();
  expect(requests).toHaveLength(1);
  const came = askNow(client, KEY);
  expect(requests).toHaveLength(2);
  requests[1]?.no();
  expect(await came).toBe(false);
  // Its own tries go on.
  expect(observer.getCurrentResult()).toMatchObject({ isFetching: true, isError: false });
  const again = askNow(client, KEY);
  requests[2]?.yes("rows");
  expect(await again).toBe(true);
  expect(observer.getCurrentResult().data).toBe("rows");
});

test("a list's next page on its way is asked for as that page, not as the whole list", async () => {
  const client = new LiveQueryClient();
  const asked: number[] = [];
  const list = new InfiniteQueryObserver(client, {
    queryKey: KEY,
    queryFn: async ({ pageParam }) => {
      asked.push(pageParam);
      if (asked.length === 2) throw new Error("no answer");
      return pageParam;
    },
    initialPageParam: 0,
    getNextPageParam: (last) => last + 1,
    retry: 5,
    retryDelay: 60_000,
  });
  leave = list.subscribe(() => {});
  await soon();
  void list.fetchNextPage();
  await soon();
  expect(await askNow(client, KEY)).toBe(true);
  expect(asked).toEqual([0, 1, 1]);
  expect(list.getCurrentResult().data?.pages).toEqual([0, 1]);
});

test("a live event's rows are no answer, and a list taken away gives none", async () => {
  const { client, requests } = await silentServer();
  const came = askNow(client, KEY);
  client.setQueryData(KEY, "one row");
  expect(await Promise.race([came, soon().then(() => "waiting")])).toBe("waiting");
  client.removeQueries({ queryKey: KEY });
  expect(await came).toBe(false);
  expect(requests).toHaveLength(2);
  expect(await askNow(client, KEY)).toBe(false);
});
