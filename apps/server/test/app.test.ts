import { expect, test } from "bun:test";
import { MachineRequestError } from "@agenteschat/engine";
import type { ModuleContext } from "@agenteschat/modules";
import { createApp } from "../src/app";
import { PING_WAIT_MS } from "../src/pool-watch";
import { workerHealth } from "../src/routes/health";
import { createTestServer } from "./harness";

test("health reports database state", async () => {
  const ok = createApp({
    edition: "selfhost",
    version: "1.2.3",
    modules: [{ name: "x" }],
    pingDatabase: async () => {},
  });
  const res = await ok.request("/api/health");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    status: "ok",
    version: "1.2.3",
    edition: "selfhost",
    database: "ok",
    modules: ["x"],
  });
  const down = createApp({
    edition: "selfhost",
    version: "1",
    modules: [],
    pingDatabase: async () => Promise.reject(new Error("x")),
  });
  expect((await down.request("/api/health")).status).toBe(503);
});

test("health answers 503 within seconds while the database's pool has no connection to give", async () => {
  const app = createApp({
    edition: "selfhost",
    version: "1",
    modules: [],
    // Queued behind a pool whose connections never come back.
    pingDatabase: () => new Promise<void>(() => {}),
  });
  const started = performance.now();
  const res = await app.request("/api/health");
  expect(res.status).toBe(503);
  expect(await res.json()).toMatchObject({ status: "degraded", database: "unreachable" });
  expect(performance.now() - started).toBeLessThan(PING_WAIT_MS + 1_000);
});

test("health answers 503 once the server is shutting down, so a proxy stops sending requests first", async () => {
  let draining = false;
  const app = createApp({
    edition: "selfhost",
    version: "1",
    modules: [],
    pingDatabase: async () => {},
    draining: () => draining,
  });
  expect((await app.request("/api/health")).status).toBe(200);
  draining = true;
  const res = await app.request("/api/health");
  expect(res.status).toBe(503);
  expect(await res.json()).toMatchObject({ status: "draining", database: "ok" });
});

test("liveness answers 200 without the database, draining included; readiness says whether to send requests", async () => {
  let draining = false;
  const deps = {
    edition: "selfhost" as const,
    version: "1",
    modules: [],
    pingDatabase: () => Promise.reject(new Error("x")),
    draining: () => draining,
  };
  const app = createApp(deps);
  const worker = workerHealth(deps);
  for (const live of [
    () => app.request("/api/health/live"),
    () => worker(new Request("http://localhost:3000/api/health/live")),
  ]) {
    draining = false;
    const res = await live();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
    draining = true;
    expect((await live()).status).toBe(200);
  }
  expect((await app.request("/api/health")).status).toBe(503);
});

test("a worker process answers its health check alone, as the app does, so its container turns healthy", async () => {
  let up = true;
  let draining = false;
  const fetch = workerHealth({
    version: "1.2.3",
    edition: "selfhost",
    modules: [],
    pingDatabase: async () => (up ? undefined : Promise.reject(new Error("x"))),
    draining: () => draining,
  });
  const health = () => fetch(new Request("http://localhost:3000/api/health"));
  const res = await health();
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({
    status: "ok",
    version: "1.2.3",
    edition: "selfhost",
    database: "ok",
    modules: [],
  });
  expect((await fetch(new Request("http://localhost:3000/api/app/me"))).status).toBe(404);
  expect((await fetch(new Request("http://localhost:3000/"))).status).toBe(404);
  up = false;
  expect((await health()).status).toBe(503);
  up = true;
  draining = true;
  expect((await health()).status).toBe(503);
});

test("a computer's error is a 503 with its code: behind Cloudflare an origin's 502 never reaches the app", async () => {
  const app = createApp({
    edition: "selfhost",
    version: "1",
    pingDatabase: async () => {},
    moduleContext: {} as ModuleContext,
    modules: [
      {
        name: "computer",
        registerRoutes: (api) =>
          api.get("/computer/run", () => {
            throw new MachineRequestError("timeout", "The computer didn't answer in time");
          }),
      },
    ],
  });
  const res = await app.request("/api/computer/run");
  expect(res.status).toBe(503);
  expect(await res.json()).toEqual({
    error: { code: "machine.timeout", message: "The computer didn't answer in time" },
  });
});

test("unknown API routes return the JSON error shape", async () => {
  const app = createApp({ edition: "selfhost", version: "1", modules: [], pingDatabase: async () => {} });
  const res = await app.request("/api/nope");
  expect(res.status).toBe(404);
  expect(await res.json()).toEqual({ error: { code: "not_found", message: "Route not found" } });
});

test("modules can register routes", async () => {
  const t = await createTestServer();
  const app = createApp({
    edition: "cloud",
    version: "1",
    pingDatabase: async () => {},
    modules: [
      { name: "cloud-billing", registerRoutes: (api) => api.get("/billing/ping", (c) => c.json({ pong: true })) },
    ],
    moduleContext: { config: t.config, db: t.db, edition: "cloud", version: "1", adapters: t.adapters },
  });
  expect(await (await app.request("/api/billing/ping")).json()).toEqual({ pong: true });
  await t.close();
});

test("the OpenAPI document lists the app API", async () => {
  const t = await createTestServer();
  const doc = (await (await t.app.request("/api/openapi.json")).json()) as { paths: Record<string, unknown> };
  for (const path of [
    "/app/me",
    "/app/organizations/{orgId}/agents",
    "/app/organizations/{orgId}/channels/{channelId}/messages",
    "/app/organizations/{orgId}/devices",
    "/app/organizations/{orgId}/devices/requests/{requestId}/approve",
  ]) {
    expect(Object.keys(doc.paths)).toContain(path);
  }
  await t.close();
});

test("the OpenAPI document is served; no interactive explorer page", async () => {
  const t = await createTestServer();
  expect((await t.app.request("/api/openapi.json")).status).toBe(200);
  expect((await t.app.request("/api/reference")).status).toBe(404);
  await t.close();
});
