import { afterEach, describe, expect, test } from "bun:test";
import { ARTIFACT_LIMITS, IMPORT_LIMITS } from "@agenteschat/engine";
import { SKILL_ZIP_BASE64_CHARS } from "@agenteschat/tokens/skills";
import { type Context, Hono } from "hono";
import { API_BODY_BYTES, apiBodyMax, uploadRoom } from "../src/http/body-limit";
import { createTestServer, ORIGIN, type TestServer } from "./harness";

let t: TestServer | undefined;
afterEach(async () => {
  await t?.close();
  t = undefined;
});

const post = (path: string, type: string, body: string) =>
  (t as TestServer).app.request(path, {
    method: "POST",
    headers: { "content-type": type, "content-length": String(body.length), origin: ORIGIN },
    body,
  });
const FORM = "application/x-www-form-urlencoded";
const JSON_TYPE = "application/json";

describe("a request body past its path's limit is refused before any route reads it", () => {
  test("the token and revocation forms take 64 KiB", async () => {
    t = await createTestServer();
    const big = "x".repeat(2_000_000);
    expect((await post("/api/oauth/revoke", FORM, `token=${big}`)).status).toBe(413);
    expect((await post("/api/oauth/revoke", JSON_TYPE, JSON.stringify({ token: big }))).status).toBe(413);
    expect((await post("/api/oauth/token", FORM, `grant_type=authorization_code&code=${big}`)).status).toBe(413);
    // What a client really sends still gets its own answer.
    expect((await post("/api/oauth/revoke", FORM, "token=nothing")).status).toBe(200);
    expect((await post("/api/oauth/token", FORM, "grant_type=authorization_code&code=nothing")).status).not.toBe(413);
  });

  test("signing in takes 256 KiB", async () => {
    t = await createTestServer();
    const body = (password: string) => JSON.stringify({ email: "ana@example.com", password });
    const refused = await post("/api/auth/sign-in/email", JSON_TYPE, body("x".repeat(2_000_000)));
    expect(refused.status).toBe(413);
    expect(await refused.json()).toMatchObject({ error: { code: "too_large" } });
    expect((await post("/api/auth/sign-in/email", JSON_TYPE, body("not-her-password"))).status).not.toBe(413);
  });

  test("any other route takes 8 MiB, signed in or not", async () => {
    t = await createTestServer();
    const body = (size: number) => JSON.stringify({ email: "ana@example.com", pad: "x".repeat(size) });
    const refused = await post("/api/app/invitations/none/code", JSON_TYPE, body(API_BODY_BYTES));
    expect(refused.status).toBe(413);
    expect(await refused.json()).toMatchObject({ error: { code: "too_large" } });
    // A table as large as the Drive keeps is under it.
    const fits = await post("/api/app/invitations/none/code", JSON_TYPE, body(ARTIFACT_LIMITS.tableBytes));
    expect(fits.status).not.toBe(413);
  });

  test("large uploads keep the limits their own routes set", () => {
    const org = "/api/app/organizations/org_1";
    expect(apiBodyMax(`${org}/channels`)).toBe(API_BODY_BYTES);
    expect(apiBodyMax("/api/auth/sign-up/email")).toBe(256 * 1024);
    // Read as they arrive, each against its own size.
    for (const path of [
      `${org}/artifacts/files`,
      `${org}/artifacts/art_1/files`,
      `${org}/imports`,
      `${org}/imports/files`,
      `${org}/vault/import`,
      `${org}/channels/ch_1/voice`,
      "/api/app/feedback/files",
      "/api/machines/uploads/3f2b8c1e-0000-4000-8000-000000000000",
      "/api/webhooks/composio",
      "/api/webhooks/github/ep_1",
      "/api/hooks/token",
      "/api/github-app/webhook",
      "/api/git/org_1/conn_1/acme/site.git/git-receive-pack",
    ])
      expect(apiBodyMax(path)).toBeNull();
    // Raised for the JSON that carries a whole folder, past the zip its schema takes.
    expect(apiBodyMax(`${org}/skills/import`)).toBeGreaterThan(IMPORT_LIMITS.bodyBytes);
    expect(apiBodyMax(`${org}/skills/import`)).toBeGreaterThan(SKILL_ZIP_BASE64_CHARS);
    // The web app's batch is 8 Mi characters, each up to 3 bytes.
    expect(apiBodyMax(`${org}/wiki/import`)).toBeGreaterThanOrEqual(3 * 8 * 1024 * 1024);
    // Signing in keeps its limit whatever the path ends with.
    expect(apiBodyMax("/api/auth/x/feedback/files")).toBe(256 * 1024);
    expect(apiBodyMax("/api/auth/x/organizations/y/imports")).toBe(256 * 1024);
  });
});

test("uploads wait for room past the process's budget, then get 503 with a retry-after; one alone may be larger", async () => {
  /** A budget of 100 bytes whose requests stay in their route until released; an upload waits `waitMs` for room. */
  const room = (waitMs: number) => {
    const release: (() => void)[] = [];
    const app = new Hono().use("*", uploadRoom(100, waitMs)).post("*", async (c) => {
      await new Promise<void>((resolve) => release.push(resolve));
      return c.text("stored");
    });
    const send = (bytes: number, path = "/api/app/organizations/o1/artifacts/a1/files") =>
      app.request(path, { method: "POST", headers: { "content-length": String(bytes) } });
    /** Until `n` requests are in their route: a busy machine takes longer than any fixed pause. */
    const inRoute = async (n: number) => {
      for (let i = 0; i < 400 && release.length < n; i++) await Bun.sleep(5);
      expect(release).toHaveLength(n);
    };
    return { release, send, inRoute };
  };
  // Alone, an upload larger than the whole budget goes through.
  const brief = room(50);
  const big = brief.send(500);
  await brief.inRoute(1);
  // Another meanwhile waits for room, and past its wait is told to come back.
  const refused = await brief.send(10);
  expect(refused.status).toBe(503);
  expect(refused.headers.get("retry-after")).toBe("10");
  expect(await refused.json()).toMatchObject({ error: { code: "server_busy" } });
  brief.release.shift()?.();
  expect((await big).status).toBe(200);
  // A route outside `/api/*` says what it holds and answers in its own words.
  const own = uploadRoom(100, 50);
  const app = new Hono().post("*", async (c) => {
    await own(c, async () => {}, { bytes: 10, full: () => c.text("full", 503) });
    return c.res;
  });
  let release = () => {};
  const held = own({} as Context, () => new Promise<void>((resolve) => (release = resolve)), {
    bytes: 100,
    full: () => new Response(),
  });
  const full = await app.request("/mcp", { method: "POST" });
  expect([full.status, full.headers.get("retry-after"), await full.text()]).toEqual([503, "10", "full"]);
  release();
  await held;
  // One that finds room once the first ends goes on, with a wait no busy machine runs out; what isn't an upload
  // never waits, even with the room full.
  const patient = room(10_000);
  const first = patient.send(500);
  await patient.inRoute(1);
  const next = patient.send(10);
  const other = patient.send(999, "/api/app/organizations/o1/channels");
  await patient.inRoute(2);
  patient.release.pop()?.();
  expect((await other).status).toBe(200);
  expect(patient.release).toHaveLength(1);
  patient.release.shift()?.();
  expect((await first).status).toBe(200);
  await patient.inRoute(1);
  patient.release.shift()?.();
  expect((await next).status).toBe(200);
});
