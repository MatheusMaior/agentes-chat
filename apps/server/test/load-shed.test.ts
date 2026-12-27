import { afterEach, expect, test } from "bun:test";
import { busyResponse, MAX_SOCKETS_PER_PERSON, readsInLine, retryAfterSeconds, watchLoad } from "../src/load-shed";
import { browser, createTestServer, listen, ORIGIN, seedOrg, signUp, type TestServer, upgradeStatus } from "./harness";

const quiet = { warn: () => {} };
const off = { eventLoopMs: 0, dbWaitMs: 0, sockets: 0 };
/** Polls `read` until it gives `want`, for up to `ms`; returns what it read last. */
async function settles<T>(read: () => T, want: T, ms = 2_000) {
  const end = performance.now() + ms;
  while (read() !== want && performance.now() < end) await Bun.sleep(10);
  return read();
}

test("watchLoad: a blocked event loop makes the process overloaded until a calm reading, and says so", async () => {
  const warned: string[] = [];
  const log = { warn: (message: string) => void warned.push(message) };
  const lag = watchLoad({ ping: async () => {}, sockets: () => 0, limits: { ...off, eventLoopMs: 100 }, log }, 200);
  try {
    expect(lag.overloaded()).toBeNull();
    await Bun.sleep(20);
    const until = performance.now() + 250;
    while (performance.now() < until) {}
    expect(await settles(lag.overloaded, "event_loop")).toBe("event_loop");
    expect(warned).toEqual(["overloaded: turning new sockets and reads away"]);
    expect(await settles(lag.overloaded, null)).toBeNull();
    expect(warned.at(-1)).toBe("no longer overloaded");
  } finally {
    lag.stop();
  }
});

test("watchLoad: a slow database (an unanswered select 1 counts as it waits) and too many sockets", async () => {
  let pingMs = 300;
  let sockets = 0;
  const db = watchLoad(
    { ping: () => Bun.sleep(pingMs), sockets: () => 0, limits: { ...off, dbWaitMs: 100 }, log: quiet },
    50,
  );
  const full = watchLoad({ ping: async () => {}, sockets: () => sockets, limits: { ...off, sockets: 3 }, log: quiet });
  try {
    expect(db.overloaded()).toBeNull();
    expect(await settles(db.overloaded, "database")).toBe("database");
    pingMs = 0;
    expect(await settles(db.overloaded, null)).toBeNull();
    expect(full.overloaded()).toBeNull();
    sockets = 3;
    expect(full.overloaded()).toBe("sockets");
  } finally {
    db.stop();
    full.stop();
  }
});

test("busyResponse: a 503 with a Retry-After of 5 to 15 seconds", async () => {
  expect(retryAfterSeconds(() => 0)).toBe(5);
  expect(retryAfterSeconds(() => 0.9999)).toBe(15);
  const res = busyResponse();
  expect(res.status).toBe(503);
  const wait = Number(res.headers.get("retry-after"));
  expect(wait).toBeGreaterThanOrEqual(5);
  expect(wait).toBeLessThanOrEqual(15);
  expect(((await res.json()) as { error: { code: string } }).error.code).toBe("server_busy");
});

/** Reads of a line that end when told to, and the order in which they started. */
function lineOf(...args: Parameters<typeof readsInLine>) {
  const inLine = readsInLine(...args);
  const started: string[] = [];
  const read = (name: string, queries?: () => number) => {
    const end = Promise.withResolvers<string>();
    const work = () => {
      started.push(name);
      return end.promise;
    };
    const answer = inLine(name.charAt(0), work, queries);
    return { answer, end: () => end.resolve(name), fail: () => end.reject(new Error("no")) };
  };
  return { started, read };
}

test("readsInLine: past the limit one read of each person in turn, of one person the newest and the oldest by turns", async () => {
  const { started, read } = lineOf(1);
  const first = read("a0");
  const waiting = ["a1", "a2", "a3", "a4", "b1", "b2", "c1"].map((name) => read(name));
  await Bun.sleep(0);
  expect(started).toEqual(["a0"]);
  first.end();
  for (const r of waiting) r.end();
  expect(await Promise.all(waiting.map((r) => r.answer))).toEqual(["a1", "a2", "a3", "a4", "b1", "b2", "c1"]);
  expect(started).toEqual(["a0", "a4", "b2", "c1", "a1", "b1", "a3", "a2"]);
});

test("readsInLine: a read that fails or takes long gives its place up, once", async () => {
  const { started, read } = lineOf(2, { placeMs: 40 });
  const [fails, slow, third, fourth] = ["a", "b", "c", "d"].map((name) => read(name));
  fails?.fail();
  await expect(fails?.answer).rejects.toThrow("no");
  expect(started).toEqual(["a", "b", "c"]);
  await Bun.sleep(80);
  expect(started).toEqual(["a", "b", "c", "d"]);
  for (const r of [slow, third, fourth]) r?.end();
  await Promise.all([slow, third, fourth].map((r) => r?.answer));
  const again = ["e", "f", "g"].map((name) => read(name));
  await Bun.sleep(0);
  expect(started.slice(4)).toEqual(["e", "f"]);
  for (const r of again) r.end();
  await Promise.all(again.map((r) => r.answer));
});

test("readsInLine: a read keeps its place for as long as it starts queries", async () => {
  const { started, read } = lineOf(1, { placeMs: 20 });
  let queries = 0;
  const busy = read("a", () => (queries < 6 ? ++queries : queries));
  const waits = read("b");
  await Bun.sleep(60);
  expect(started).toEqual(["a"]);
  await Bun.sleep(140);
  expect(started).toEqual(["a", "b"]);
  busy.end();
  waits.end();
  await Promise.all([busy.answer, waits.answer]);
});

test("readsInLine: a read that waited too long is not worked out, and keeps no place", async () => {
  const { started, read } = lineOf(1, { waitMs: 30 });
  const first = read("a");
  expect(await read("b").answer).toBeNull();
  first.end();
  await first.answer;
  const next = read("c");
  next.end();
  expect(await next.answer).toBe("c");
  expect(started).toEqual(["a", "c"]);
});

let t: TestServer | null = null;
let server: ReturnType<typeof listen> | null = null;
afterEach(async () => {
  if (server) await Promise.race([server.stop(true), Bun.sleep(500)]);
  await t?.close();
  t = server = null;
});

test("with one read at a time every read, page link and write is answered, whoever hung up in line for nothing", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, readsAtOnce: 1 });
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const channels = `/api/app/organizations/${orgId}/channels`;
  const gone = new AbortController();
  const link = { headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" } };
  const answers = [
    ...[1, 2, 3].map(() => owner(channels)),
    // Worked out though it hung up: a link a person opened never comes to the line.
    t.app.request(
      new Request(`${ORIGIN}${channels}`, {
        signal: gone.signal,
        headers: { ...link.headers, cookie: owner.cookie() },
      }),
    ),
    owner(`${channels}/${channelId}/messages`, { json: { body: "hi" } }),
    t.app.request(new Request(`${ORIGIN}${channels}`, { signal: gone.signal, headers: { cookie: owner.cookie() } })),
  ];
  gone.abort();
  expect((await Promise.all(answers)).map((res) => res.status)).toEqual([200, 200, 200, 200, 201, 499]);
});

test("overloaded: reads, new sockets and the health check answer 503, writes and open sockets carry on; a full count sheds sockets only", async () => {
  let overloaded: string | null = null;
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" }, overloaded: () => overloaded });
  server = listen(t);
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId, channelId } = await seedOrg(owner);
  const wsUrl = `ws://127.0.0.1:${server.port}/api/ws?orgId=${orgId}`;
  const open = new WebSocket(wsUrl, { headers: { origin: ORIGIN, cookie: owner.cookie() } } as unknown as string[]);
  await new Promise((resolve) => {
    open.onopen = resolve;
  });

  overloaded = "event_loop";
  const read = await owner(`/api/app/organizations/${orgId}/channels`);
  expect(read.status).toBe(503);
  expect(Number(read.headers.get("retry-after"))).toBeGreaterThanOrEqual(5);
  // A container's check, a deploy's wait and an uptime monitor see it up; only a proxy's `?load=1` sees it busy.
  const health = await t.app.request("/api/health");
  expect([health.status, ((await health.json()) as { status: string }).status]).toEqual([200, "overloaded"]);
  const proxied = await t.app.request("/api/health?load=1");
  expect([proxied.status, ((await proxied.json()) as { status: string }).status]).toEqual([503, "overloaded"]);
  // A link a person opened (a provider's OAuth return, a download) is never turned away.
  const opened = await owner(`/api/app/organizations/${orgId}/channels`, {
    headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
  });
  expect(opened.status).toBe(200);
  expect(await upgradeStatus(wsUrl, { origin: ORIGIN, cookie: owner.cookie() })).toBe(503);
  const write = await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, {
    json: { body: "still goes" },
  });
  expect(write.status).toBeLessThan(300);
  expect(open.readyState).toBe(WebSocket.OPEN);

  // A full socket count turns new sockets away, and the proxy elsewhere; people already here keep reading.
  overloaded = "sockets";
  expect((await owner(`/api/app/organizations/${orgId}/channels`)).status).toBe(200);
  expect((await t.app.request("/api/health?load=1")).status).toBe(503);
  expect(await upgradeStatus(wsUrl, { origin: ORIGIN, cookie: owner.cookie() })).toBe(503);

  overloaded = null;
  expect((await owner(`/api/app/organizations/${orgId}/channels`)).status).toBe(200);
  expect((await t.app.request("/api/health?load=1")).status).toBe(200);
  open.close();
});

test("an app's new socket replaces the one it left behind; a person has at most MAX_SOCKETS_PER_PERSON", async () => {
  t = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  server = listen(t);
  const owner = browser(t);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const headers = { origin: ORIGIN, cookie: owner.cookie() };
  const url = (tab?: string) => `ws://127.0.0.1:${server?.port}/api/ws?orgId=${orgId}${tab ? `&tab=${tab}` : ""}`;
  const openSocket = async (tab?: string) => {
    const ws = new WebSocket(url(tab), { headers } as unknown as string[]);
    const closed = new Promise<string>((resolve) => ws.addEventListener("close", (e) => resolve(e.reason)));
    await new Promise((resolve, reject) => {
      ws.onopen = resolve;
      ws.onerror = reject;
    });
    return { ws, closed };
  };

  const first = await openSocket("tab1");
  const second = await openSocket("tab1");
  expect(await first.closed).toBe("replaced");
  expect(second.ws.readyState).toBe(WebSocket.OPEN);
  await Bun.sleep(50);
  expect(t.realtime.sockets()).toBe(1);

  const rest = await Promise.all(Array.from({ length: MAX_SOCKETS_PER_PERSON - 1 }, () => openSocket()));
  expect(t.realtime.sockets()).toBe(MAX_SOCKETS_PER_PERSON);
  expect(await upgradeStatus(url(), headers)).toBe(429);
  // The same app coming back replaces its own socket, so it is never the one shut out.
  const again = await openSocket("tab1");
  expect(await second.closed).toBe("replaced");
  for (const s of [again, ...rest]) s.ws.close();
});
