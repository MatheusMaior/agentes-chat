import { afterAll, beforeAll, expect, test } from "bun:test";
import { clientVitals, createClientVitals, DAY_KEPT } from "../src/client-vitals";
import { browser, createTestServer, ORIGIN, signUp, type TestServer } from "./harness";

let t: TestServer;
beforeAll(async () => {
  t = await createTestServer();
});
afterAll(async () => {
  await t.close();
});

test("a minute's reports sum up per platform: how many, the median, the 95th percentile and the worst", () => {
  const vitals = createClientVitals();
  expect(vitals.take()).toBeNull();
  for (let i = 1; i <= 20; i++) vitals.add({ platform: "ios", coldStartMs: i * 100, getsPerReturn: i % 4 });
  vitals.add({ platform: "android", jsLagMaxMs: 950 });
  expect(vitals.take()).toEqual({
    ios: {
      reports: 20,
      coldStartMs: { n: 20, p50: 1100, p95: 2000, max: 2000 },
      getsPerReturn: { n: 20, p50: 2, p95: 3, max: 3 },
    },
    android: { reports: 1, jsLagMaxMs: { n: 1, p50: 950, p95: 950, max: 950 } },
  });
  // Taken: the next minute starts empty.
  expect(vitals.take()).toBeNull();
});

test("what an app times many times between two reports (conversations opened) counts each time, in the minute and the day", () => {
  const vitals = createClientVitals();
  vitals.add({ platform: "web", chatOpenMs: [80, 120, 2400], historyPageMs: [300] });
  vitals.add({ platform: "web", chatOpenMs: [100], chatOpenFetchMs: [2400] });
  expect(vitals.take()).toEqual({
    web: {
      reports: 2,
      chatOpenMs: { n: 4, p50: 120, p95: 2400, max: 2400 },
      chatOpenFetchMs: { n: 1, p50: 2400, p95: 2400, max: 2400 },
      historyPageMs: { n: 1, p50: 300, p95: 300, max: 300 },
    },
  });
  expect(vitals.dayToSave()?.web?.values.chatOpenMs).toEqual({ n: 4, sample: [80, 120, 2400, 100] });
});

test("the desktop app sums up per system, its web view's memory beside the rest, never one system with another", () => {
  const vitals = createClientVitals();
  vitals.add({ platform: "windows", coldStartMs: 6200, webviewBytes: 410_000_000 });
  vitals.add({ platform: "windows", coldStartMs: 5800, webviewBytes: 390_000_000 });
  vitals.add({ platform: "macos", coldStartMs: 2100, webviewBytes: 180_000_000, heapBytes: 60_000_000 });
  expect(vitals.take()).toEqual({
    windows: {
      reports: 2,
      coldStartMs: { n: 2, p50: 6200, p95: 6200, max: 6200 },
      webviewBytes: { n: 2, p50: 410_000_000, p95: 410_000_000, max: 410_000_000 },
    },
    macos: {
      reports: 1,
      coldStartMs: { n: 1, p50: 2100, p95: 2100, max: 2100 },
      heapBytes: { n: 1, p50: 60_000_000, p95: 60_000_000, max: 60_000_000 },
      webviewBytes: { n: 1, p50: 180_000_000, p95: 180_000_000, max: 180_000_000 },
    },
  });
});

test("the usage report's day keeps every report's count and a bounded, uniform sample of its values", () => {
  const vitals = createClientVitals(() => 0.5);
  expect(vitals.dayToSave()).toBeNull();
  for (let i = 1; i <= 1000; i++) vitals.add({ platform: "web", coldStartMs: i, jsLagMaxMs: i % 7 });
  vitals.take();
  const day = vitals.dayToSave();
  expect(day?.web?.reports).toBe(1000);
  expect(day?.web?.values.coldStartMs?.n).toBe(1000);
  expect(day?.web?.values.coldStartMs?.sample).toHaveLength(DAY_KEPT);
  // Past the first DAY_KEPT, the value of rank n takes a place with the chance DAY_KEPT / n: with every draw at half,
  // those of rank under twice DAY_KEPT do, and none after.
  expect(day?.web?.values.coldStartMs?.sample).toContain(2 * DAY_KEPT - 1);
  expect(day?.web?.values.coldStartMs?.sample).not.toContain(2 * DAY_KEPT);
  expect(day?.web?.values.coldStartMs?.sample).not.toContain(1000);
  // Taken: nothing new until another report.
  expect(vitals.dayToSave()).toBeNull();

  // A restart goes on with the row's day; a new day starts empty, to be saved as such.
  const restarted = createClientVitals();
  restarted.restoreDay({ ios: { reports: 4, values: { coldStartMs: { n: 4, sample: [1, 2, 3, 4] } } } });
  restarted.add({ platform: "ios", coldStartMs: 5 });
  expect(restarted.dayToSave()?.ios).toEqual({
    reports: 5,
    values: { coldStartMs: { n: 5, sample: [1, 2, 3, 4, 5] } },
  });
  restarted.newDay();
  expect(restarted.dayToSave()).toEqual({});
});

test("an app sends its numbers with its session; nobody signed in, or a malformed report, is refused", async () => {
  const b = browser(t);
  await signUp(b, "vitals@example.com");
  clientVitals.take();
  const send = (json: unknown) => b("/api/app/client-vitals", { json });
  expect((await send({ platform: "android", coldStartMs: 1800, firstRowsMs: 2400, reconnects: 1 })).status).toBe(204);
  expect((await send({ platform: "linux", webviewBytes: 250_000_000 })).status).toBe(204);
  expect((await send({ platform: "fridge" })).status).toBe(400);
  expect((await send({ platform: "ios", coldStartMs: -5 })).status).toBe(400);
  expect((await send({ platform: "windows", webviewBytes: 1.5 })).status).toBe(400);
  const anonymous = await t.app.request("/api/app/client-vitals", {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ platform: "ios" }),
  });
  expect(anonymous.status).toBe(401);
  expect(clientVitals.take()).toEqual({
    android: {
      reports: 1,
      coldStartMs: { n: 1, p50: 1800, p95: 1800, max: 1800 },
      firstRowsMs: { n: 1, p50: 2400, p95: 2400, max: 2400 },
      reconnects: { n: 1, p50: 1, p95: 1, max: 1 },
    },
    linux: { reports: 1, webviewBytes: { n: 1, p50: 250_000_000, p95: 250_000_000, max: 250_000_000 } },
  });
});

test("an app's start, step by step, sums up per platform, build and cold or warm start; older reports still count", () => {
  const vitals = createClientVitals();
  expect(vitals.takeStartups()).toEqual([]);
  vitals.add({
    platform: "ios",
    coldStartMs: 900,
    startup: { build: "0.1.15 (172)", readyMs: 800, firstRowsMs: 950, snapshotHit: true, requestsFirst5s: 4 },
  });
  vitals.add({ platform: "ios", startup: { build: "0.1.15 (172)", readyMs: 1200, snapshotHit: false } });
  vitals.add({ platform: "ios", startup: { build: "0.1.15 (172)", warm: true, readyMs: 120 } });
  vitals.add({ platform: "ios", startup: { build: "0.1.14 (170)", readyMs: 2400, requestsFirst5s: 31 } });
  // A report from before `startup`: counted as before, no start.
  vitals.add({ platform: "android", coldStartMs: 1500 });
  expect(vitals.takeStartups()).toEqual([
    {
      platform: "ios",
      build: "0.1.15 (172)",
      warm: false,
      starts: 2,
      snapshotHits: 1,
      measures: {
        readyMs: { n: 2, p50: 1200, p95: 1200, max: 1200 },
        firstRowsMs: { n: 1, p50: 950, p95: 950, max: 950 },
        requestsFirst5s: { n: 1, p50: 4, p95: 4, max: 4 },
      },
    },
    {
      platform: "ios",
      build: "0.1.15 (172)",
      warm: true,
      starts: 1,
      snapshotHits: 0,
      measures: { readyMs: { n: 1, p50: 120, p95: 120, max: 120 } },
    },
    {
      platform: "ios",
      build: "0.1.14 (170)",
      warm: false,
      starts: 1,
      snapshotHits: 0,
      measures: {
        readyMs: { n: 1, p50: 2400, p95: 2400, max: 2400 },
        requestsFirst5s: { n: 1, p50: 31, p95: 31, max: 31 },
      },
    },
  ]);
  expect(vitals.take()).toEqual({
    ios: { reports: 4, coldStartMs: { n: 1, p50: 900, p95: 900, max: 900 } },
    android: { reports: 1, coldStartMs: { n: 1, p50: 1500, p95: 1500, max: 1500 } },
  });
  expect(vitals.takeStartups()).toEqual([]);
});

test("a start's report is checked like the rest: bounded numbers, a build named in plain characters", async () => {
  // The account the test above made: the server opens sign-up to its first person only.
  const b = browser(t);
  const signedIn = await b("/api/auth/sign-in/email", {
    json: { email: "vitals@example.com", password: "correct horse battery" },
  });
  expect(signedIn.status).toBe(200);
  clientVitals.takeStartups();
  const send = (json: unknown) => b("/api/app/client-vitals", { json });
  const startup = { build: "0.1.15 (172)", bundleStartMs: 210, readyMs: 640, snapshotHit: true, snapshotBytes: 52_000 };
  expect((await send({ platform: "android", startup })).status).toBe(204);
  expect((await send({ platform: "android", startup: { readyMs: -1 } })).status).toBe(400);
  expect((await send({ platform: "android", startup: { snapshotHit: "yes" } })).status).toBe(400);
  expect((await send({ platform: "android", startup: { build: "<script>" } })).status).toBe(400);
  // What a newer app adds that this server doesn't know is left out, not refused.
  expect((await send({ platform: "android", startup: { readyMs: 700, someday: 1 } })).status).toBe(204);
  const [line] = clientVitals.takeStartups();
  expect(line).toMatchObject({ platform: "android", build: "0.1.15 (172)", starts: 1, snapshotHits: 1 });
  expect(line?.measures.snapshotBytes).toEqual({ n: 1, p50: 52_000, p95: 52_000, max: 52_000 });
});
