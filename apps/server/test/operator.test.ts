import { afterAll, beforeAll, expect, test } from "bun:test";
import { orgTopic } from "@agenteschat/adapters";
import { testConfig } from "@agenteschat/config";
import { desc, eq, inArray, schema, sql } from "@agenteschat/db";
import {
  countComposio,
  countToolCall,
  createJevKey,
  enableOperatorEvents,
  purgeWorkspace,
  setRestrictionNotices,
  wantMachine,
} from "@agenteschat/engine";
import { createLogger } from "../src/logger";
import { createOperatorApp, type OperatorDeps, serveOperatorApi } from "../src/operator/app";
import { type Browser, browser, createTestServer, deletionCode, seedOrg, signUp, type TestServer } from "./harness";

const TOKEN = "operator-test-token-".padEnd(48, "x");
const BEARER = `Bearer ${TOKEN}`;

let t: TestServer;
let deps: OperatorDeps;
/** A request to the operator API with this `Authorization` header (null: none). */
let op: (path: string, authorization?: string | null) => Promise<Response>;
/** A PUT of JSON to the operator API. */
let put: (path: string, json: unknown) => Promise<Response>;
let acme: { orgId: string; ownerId: string; agentId: string; channelId: string };
let owner: Browser;

beforeAll(async () => {
  t = await createTestServer({ env: { OPERATOR_API_TOKEN: TOKEN, ALLOW_SIGNUP: "true" } });
  deps = {
    db: t.db,
    config: t.config,
    version: "test",
    log: createLogger("error"),
    pubsub: t.adapters.pubsub,
    blobs: t.adapters.platformBlobs,
    hub: t.engine.machineHub,
  };
  const app = createOperatorApp(deps, TOKEN);
  op = async (path, authorization = BEARER) =>
    app.request(`/api/operator/v1${path}`, { headers: authorization === null ? {} : { authorization } });
  put = async (path, json) =>
    app.request(`/api/operator/v1${path}`, {
      method: "PUT",
      headers: { authorization: BEARER, "content-type": "application/json" },
      body: JSON.stringify(json),
    });

  owner = browser(t);
  await signUp(owner, "owner@acme.test");
  const { orgId, agentId, channelId } = await seedOrg(owner);
  const [user] = await t.db.select({ id: schema.users.id }).from(schema.users);
  if (!user) throw new Error("no user");
  acme = { orgId, ownerId: user.id, agentId, channelId };

  // Same millisecond, different microseconds; and two at the same instant: paging must keep them all.
  await t.db.insert(schema.organizations).values([
    { name: "Paging A", createdAt: sql`'2026-01-01T00:00:00Z'::timestamptz` },
    { name: "Paging B", createdAt: sql`'2026-01-02T00:00:00.123456Z'::timestamptz` },
    { name: "Paging C", createdAt: sql`'2026-01-02T00:00:00.123789Z'::timestamptz` },
    { name: "Paging D", createdAt: sql`'2026-01-03T00:00:00Z'::timestamptz` },
    { name: "Paging E", createdAt: sql`'2026-01-03T00:00:00Z'::timestamptz` },
  ]);
});

afterAll(() => t.close());

async function body<T = Record<string, unknown>>(res: Response) {
  expect(res.status).toBe(200);
  return (await res.json()) as T;
}

type Page = {
  orgs: { id: string; name: string; createdAt: string; standing: string; members: number; agents: number }[];
  next: string | null;
};

test("without OPERATOR_API_TOKEN nothing listens; the public listener never serves the operator API", async () => {
  expect(serveOperatorApi({ ...deps, config: testConfig() })).toBeNull();

  const server = serveOperatorApi({ ...deps, config: testConfig({ OPERATOR_API_TOKEN: TOKEN, HOST: "127.0.0.1" }) }, 0);
  if (!server) throw new Error("no operator listener");
  try {
    const base = `http://127.0.0.1:${server.port}`;
    const health = await fetch(`${base}/api/operator/v1/health`, { headers: { authorization: BEARER } });
    expect(await health.json()).toMatchObject({ ok: true, version: "test", botCheck: { state: "off" } });
    // Only the operator API there, not the app.
    expect((await fetch(`${base}/api/health`, { headers: { authorization: BEARER } })).status).toBe(404);
  } finally {
    await server.stop(true);
  }

  // This server has the token set too.
  for (const path of ["/api/operator/v1/health", "/api/operator/v1/orgs", "/api/operator/health"]) {
    expect((await t.app.request(path, { headers: { authorization: BEARER } })).status).toBe(404);
  }
});

test("401 without the right bearer token, on every path under the prefix", async () => {
  for (const [path, authorization] of [
    ["/health", null],
    ["/health", "Bearer wrong"],
    ["/health", `Bearer ${TOKEN.slice(0, -1)}y`],
    ["/health", `Basic ${TOKEN}`],
    ["/health", TOKEN],
    ["/orgs", `${BEARER}x`],
    ["/storage", null],
    ["/storage", "Bearer wrong"],
    ["/openapi.json", null],
    ["/nope", null],
  ] as const) {
    const res = await op(path, authorization);
    expect({ path, authorization, status: res.status }).toEqual({ path, authorization, status: 401 });
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("unauthorized");
  }
  expect((await op("/nope")).status).toBe(404);
});

test("the read-only token: GET and HEAD outside /review; 403 for a write or a review block; the full token as ever", async () => {
  const READ = "operator-read-token-".padEnd(48, "x");
  const app = createOperatorApp(deps, TOKEN, READ);
  const as = (token: string, path: string, method = "GET", json?: unknown) =>
    app.request(`/api/operator/v1${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(json ? { "content-type": "application/json" } : {}) },
      body: json ? JSON.stringify(json) : undefined,
    });
  const refusal = async (res: Response) => [res.status, ((await res.json()) as { error: { code: string } }).error.code];
  const state = async () => [
    (await body<{ standing: unknown }>(await op(`/orgs/${acme.orgId}`))).standing,
    (await body<{ blockedAt: unknown }>(await op(`/users/${acme.ownerId}`))).blockedAt,
  ];
  const before = await state();

  for (const path of [
    "/health",
    "/orgs",
    `/orgs/${acme.orgId}`,
    `/users/${acme.ownerId}`,
    "/events",
    "/storage",
    "/openapi.json",
  ]) {
    expect({ path, status: (await as(READ, path)).status }).toEqual({ path, status: 200 });
  }
  const head = await as(READ, "/health", "HEAD");
  expect([head.status, await head.text()]).toEqual([200, ""]);
  // What isn't there is its own 404, as with the full token: only what it may not do is a 403.
  expect(await refusal(await as(READ, `/orgs/${crypto.randomUUID()}`))).toEqual([404, "not_found"]);

  const review = `/review/run/${crypto.randomUUID()}?reason=check&operator=someone`;
  const refused: [method: string, path: string, json?: unknown][] = [
    ["PUT", `/orgs/${acme.orgId}/standing`, { state: "suspended", reason: "review", notice: "shown" }],
    ["PUT", `/users/${acme.ownerId}/block`, { blocked: true }],
    ["PUT", `/orgs/${acme.orgId}/agents/${acme.agentId}/hold`, { held: true }],
    ["POST", `/orgs/${acme.orgId}/machines`, {}],
    ["DELETE", `/orgs/${acme.orgId}/machines/${crypto.randomUUID()}`],
    ["POST", "/nope"],
    ["GET", review],
    ["GET", "/review/nope"],
  ];
  for (const [method, path, json] of refused) {
    expect({ method, path, answer: await refusal(await as(READ, path, method, json)) }).toEqual({
      method,
      path,
      answer: [403, "forbidden"],
    });
  }
  expect((await as(READ, review, "HEAD")).status).toBe(403);
  expect(await state()).toEqual(before);

  // The full token beside it: the review door opens (no such run), and a write goes through.
  expect(await refusal(await as(TOKEN, review))).toEqual([404, "not_found"]);
  const released = await as(TOKEN, `/orgs/${acme.orgId}/deletion-hold`, "PUT", { held: false });
  expect(await body(released)).toEqual({ held: false, heldAt: null, reason: null });

  // Neither token: 401 still, and the read-only one opens nothing on a server that didn't set it.
  for (const token of ["", "wrong", `${READ}x`, READ.slice(0, -1)]) {
    expect({ token, answer: await refusal(await as(token, "/health")) }).toEqual({
      token,
      answer: [401, "unauthorized"],
    });
  }
  expect(await refusal(await op("/health", `Bearer ${READ}`))).toEqual([401, "unauthorized"]);

  // The listener takes it from the configuration.
  const config = testConfig({ OPERATOR_API_TOKEN: TOKEN, OPERATOR_API_READ_TOKEN: READ, HOST: "127.0.0.1" });
  const server = serveOperatorApi({ ...deps, config }, 0);
  if (!server) throw new Error("no operator listener");
  try {
    const url = `http://127.0.0.1:${server.port}/api/operator/v1/orgs/${acme.orgId}`;
    const headers = { authorization: `Bearer ${READ}`, "content-type": "application/json" };
    expect((await fetch(url, { headers })).status).toBe(200);
    const write = await fetch(`${url}/deletion-hold`, { method: "PUT", headers, body: '{"held":true}' });
    expect(await refusal(write)).toEqual([403, "forbidden"]);
  } finally {
    await server.stop(true);
  }
});

test("the reveal token: POST under /reveal and nothing else; the other two never open that door; unset, it is closed to all", async () => {
  const READ = "operator-read-token-".padEnd(48, "x");
  const REVEAL = "operator-reveal-token-".padEnd(48, "x");
  const as = (app: ReturnType<typeof createOperatorApp>, token: string, path: string, method = "GET") =>
    app.request(`/api/operator/v1${path}`, { method, headers: { authorization: `Bearer ${token}` } });
  const answer = async (res: Response) => [res.status, ((await res.json()) as { error: { code: string } }).error.code];
  const door = `/reveal/orgs/${acme.orgId}`;

  const open = createOperatorApp(deps, TOKEN, READ, REVEAL);
  // Past the door: an empty body is the route's own refusal, never the door's.
  expect(await answer(await as(open, REVEAL, door, "POST"))).toEqual([400, "invalid_request"]);
  for (const method of ["GET", "HEAD", "PUT", "DELETE"]) {
    expect({ method, status: (await as(open, REVEAL, door, method)).status }).toEqual({ method, status: 403 });
  }
  for (const [path, method] of [
    ["/health", "GET"],
    ["/orgs", "GET"],
    ["/openapi.json", "GET"],
    ["/events", "GET"],
    [`/orgs/${acme.orgId}/deletion-hold`, "PUT"],
    [`/review/run/${crypto.randomUUID()}?reason=check&operator=someone`, "GET"],
    ["/nope", "POST"],
  ] as const) {
    expect({ path, answer: await answer(await as(open, REVEAL, path, method)) }).toEqual({
      path,
      answer: [403, "forbidden"],
    });
  }
  for (const token of [TOKEN, READ]) {
    for (const [path, method] of [
      [door, "POST"],
      [door, "GET"],
      ["/reveal/nope", "POST"],
    ] as const) {
      expect({ path, method, answer: await answer(await as(open, token, path, method)) }).toEqual({
        path,
        method,
        answer: [403, "forbidden"],
      });
    }
    expect((await as(open, token, "/health")).status).toBe(200);
  }
  expect(await answer(await as(open, "wrong", door, "POST"))).toEqual([401, "unauthorized"]);

  // A server that didn't set it: the door is closed whoever knocks, and the token is nobody's.
  const closed = createOperatorApp(deps, TOKEN, READ);
  for (const token of [TOKEN, READ, REVEAL, "wrong", ""]) {
    expect({ token, answer: await answer(await as(closed, token, door, "POST")) }).toEqual({
      token,
      answer: [403, "forbidden"],
    });
  }
  expect(await answer(await as(closed, REVEAL, "/health"))).toEqual([401, "unauthorized"]);

  // The listener takes it from the configuration.
  const config = testConfig({
    OPERATOR_API_TOKEN: TOKEN,
    OPERATOR_API_READ_TOKEN: READ,
    OPERATOR_API_REVEAL_TOKEN: REVEAL,
    HOST: "127.0.0.1",
  });
  const server = serveOperatorApi({ ...deps, config }, 0);
  if (!server) throw new Error("no operator listener");
  try {
    const url = `http://127.0.0.1:${server.port}/api/operator/v1`;
    const headers = { authorization: `Bearer ${REVEAL}` };
    expect((await fetch(`${url}${door}`, { method: "POST", headers })).status).toBe(400);
    expect((await fetch(`${url}/health`, { headers })).status).toBe(403);
  } finally {
    await server.stop(true);
  }
});

test("health, with the bot check: off without its keys, else its state, since when, the networks it refused and the tokens it passed", async () => {
  const off = await body<{
    ok: boolean;
    version: string;
    botCheck: Record<string, unknown> & { since: string };
    eventLoopLag: unknown;
  }>(await op("/health"));
  expect(off).toEqual({
    ok: true,
    version: "test",
    botCheck: { state: "off", since: off.botCheck.since, blocked: 0, passed: 0, testing: false },
    eventLoopLag: null,
  });
  expect(off.botCheck.since).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);

  const since = new Date("2026-10-27T12:00:00.000Z");
  const humanCheck = {
    siteKey: "1x00000000000000000000AA",
    verify: async () => null,
    probe: async () => "unreachable" as const,
    status: () => ({ state: "unreachable" as const, since, blocked: 21, passed: 3, testing: false }),
  };
  const eventLoopLag = { p50Ms: 1.2, p99Ms: 48.5, maxMs: 310, at: "2026-10-27T12:01:00.000Z" };
  const app = createOperatorApp({ ...deps, humanCheck, eventLoopLag: () => eventLoopLag }, TOKEN);
  const res = await app.request("/api/operator/v1/health", { headers: { authorization: BEARER } });
  expect(await body(res)).toEqual({
    ok: true,
    version: "test",
    botCheck: { state: "unreachable", since: "2026-10-27T12:00:00.000Z", blocked: 21, passed: 3, testing: false },
    eventLoopLag,
  });
});

test("Jev check: off without a key; else a real call says out of credit or working again, and the key is used again", async () => {
  const check = (app: ReturnType<typeof createOperatorApp>, authorization = BEARER) =>
    app.request("/api/operator/v1/jev/check", { method: "POST", headers: { authorization } });
  expect(await body(await check(createOperatorApp(deps, TOKEN)))).toEqual({ state: "off", via: null });

  let status = 402;
  const jev = createJevKey({
    db: t.db,
    keyWrapper: t.adapters.keyWrapper,
    keyWrappers: [t.adapters.keyWrapper],
    envKey: "test-typesafe-key",
    fetch: (async () => Response.json(status === 200 ? { answers: {} } : {}, { status })) as unknown as typeof fetch,
  });
  const app = createOperatorApp({ ...deps, jev }, TOKEN);
  expect(await body(await check(app))).toEqual({ state: "no_credit", via: "typesafe" });
  expect(jev.usable()).toBe(false);
  status = 200;
  expect(await body(await check(app))).toEqual({ state: "ok", via: "typesafe" });
  expect(jev.usable()).toBe(true);
  // A limit says nothing about the key.
  status = 429;
  expect(await body(await check(app))).toEqual({ state: "ok", via: "typesafe" });
  expect((await check(app, "Bearer nope")).status).toBe(401);
});

test("org search: by id, part of the name or of a member's email, any case; no wildcards", async () => {
  const names = async (q: string) =>
    (await body<Page>(await op(`/orgs?q=${encodeURIComponent(q)}`))).orgs.map((o) => o.name).sort();
  expect(await names("ACME")).toEqual(["Acme"]);
  expect(await names("OWNER@")).toEqual(["Acme"]);
  expect(await names(acme.orgId)).toEqual(["Acme"]);
  expect(await names("paging")).toEqual(["Paging A", "Paging B", "Paging C", "Paging D", "Paging E"]);
  expect(await names("%")).toEqual([]);
  expect(await names("_")).toEqual([]);

  const { orgs } = await body<Page>(await op(`/orgs?q=${acme.orgId}`));
  expect(orgs).toEqual([
    { id: acme.orgId, name: "Acme", createdAt: expect.any(String), standing: "active", members: 1, agents: 1 },
  ]);

  const after = encodeURIComponent("2026-01-02T12:00:00Z");
  const recent = await body<Page>(await op(`/orgs?q=paging&createdAfter=${after}`));
  expect(recent.orgs.map((o) => o.name).sort()).toEqual(["Paging D", "Paging E"]);
});

test("org paging: newest first, every workspace exactly once, at any page size", async () => {
  const all = await body<Page>(await op("/orgs?limit=200"));
  expect(all.next).toBeNull();
  const times = all.orgs.map((o) => o.createdAt);
  expect(times).toEqual([...times].sort().reverse());
  const ids = (await t.db.select({ id: schema.organizations.id }).from(schema.organizations)).map((r) => r.id);
  expect(all.orgs.map((o) => o.id).sort()).toEqual(ids.sort());

  for (const limit of [1, 2, 4]) {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page = await body<Page>(await op(`/orgs?limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`));
      expect(page.orgs.length).toBeLessThanOrEqual(limit);
      seen.push(...page.orgs.map((o) => o.id));
      cursor = page.next;
    } while (cursor);
    expect(seen).toEqual(all.orgs.map((o) => o.id));
  }

  for (const query of ["limit=0", "limit=201", "cursor=nope", "createdAfter=yesterday"]) {
    expect({ query, status: (await op(`/orgs?${query}`)).status }).toEqual({ query, status: 400 });
  }
  const bad = (await (await op("/orgs?cursor=nope")).json()) as { error: { code: string } };
  expect(bad.error.code).toBe("invalid_cursor");
});

test("org detail: owners and admins, and counts of what is in it", async () => {
  const { orgId } = acme;
  await t.db.insert(schema.users).values({ id: "admin-user", name: "Ada", email: "ada@acme.test" });
  await t.db.insert(schema.organizationMembers).values({ orgId, userId: "admin-user", role: "member" });
  // An admin holds the role with `administrator` (ADR 0085), given the way the members screen gives it.
  const { roles } = (await (await owner(`/api/app/organizations/${orgId}/roles`)).json()) as {
    roles: { id: string; permissions: string[] }[];
  };
  const adminRole = roles.find((r) => r.permissions.includes("administrator"))?.id;
  const given = await owner(`/api/app/organizations/${orgId}/members/admin-user/roles`, {
    method: "PUT",
    json: { roleIds: [adminRole] },
  });
  expect(given.status).toBe(200);
  await t.db.insert(schema.agents).values({ orgId, name: "Old", handle: "old", model: "x", archivedAt: new Date() });
  await t.db.insert(schema.channels).values({ orgId, name: "dm-1", kind: "dm" });
  const day = 86_400_000;
  await t.db.insert(schema.organizationInvitations).values([
    { orgId, email: "new@acme.test", role: "member", tokenHash: "h1", expiresAt: new Date(Date.now() + day) },
    { orgId, email: "late@acme.test", role: "member", tokenHash: "h2", expiresAt: new Date(Date.now() - day) },
  ]);
  await t.db.insert(schema.machines).values([
    { orgId, name: "Mac", tokenHash: "machine-token-hash" },
    { orgId, name: "Gone", deletedAt: new Date() },
  ]);

  const org = await body(await op(`/orgs/${orgId}`));
  expect(org).toEqual({
    id: orgId,
    name: "Acme",
    createdAt: expect.any(String),
    standing: { state: "active", reason: null, note: null, notice: "shown", changedAt: null },
    admins: [
      {
        userId: acme.ownerId,
        email: "owner@acme.test",
        name: "owner",
        role: "owner",
        createdAt: expect.any(String),
        lastSeenAt: null,
      },
      {
        userId: "admin-user",
        email: "ada@acme.test",
        name: "Ada",
        role: "admin",
        createdAt: expect.any(String),
        lastSeenAt: null,
      },
    ],
    counts: { members: 2, agents: 1, channels: 1, machines: 1, invitations: 1 },
    agentMail: null,
    limits: {
      members: null,
      membersMax: null,
      payerUserId: null,
      storageBytes: null,
      uploadBytesPerDay: null,
      platformUsdPerMonth: null,
      connectorUsdPerMonth: null,
      biggerComputer: null,
      biggerDisk: null,
      mcpCallsPer10Min: null,
      updatedAt: null,
    },
    meters: {
      storageBytes: 0,
      uploadBytes24h: 0,
      ownStorage: false,
      platformUsdThisMonth: 0,
      connectorUsdThisMonth: 0,
    },
    deletion: null,
    deletionHold: null,
  });

  expect((await op("/orgs/0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b")).status).toBe(404);
  expect((await op("/orgs/not-a-uuid")).status).toBe(400);
});

test("user detail: workspaces and at most the 10 newest sessions", async () => {
  await t.db.insert(schema.sessions).values(
    Array.from({ length: 11 }, (_, i) => ({
      id: `s-${i}`,
      token: `session-token-${i}`,
      userId: acme.ownerId,
      ipAddress: `198.51.100.${i}`,
      userAgent: `Agent ${i}`,
      expiresAt: new Date(Date.now() + 86_400_000),
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, i)),
    })),
  );

  const user = await body<{ sessions: { ip: string | null; userAgent: string | null; createdAt: string }[] }>(
    await op(`/users/${acme.ownerId}`),
  );
  expect(user).toMatchObject({ id: acme.ownerId, email: "owner@acme.test", name: "owner", emailVerified: true });
  expect(user).toMatchObject({
    orgs: [{ orgId: acme.orgId, name: "Acme", role: "owner", joinedAt: expect.any(String), lastSeenAt: null }],
  });
  expect(user.sessions).toHaveLength(10);
  const times = user.sessions.map((s) => s.createdAt);
  expect(times).toEqual([...times].sort().reverse());
  // The sign-up's own session is the newest; the two oldest inserted ones fall off.
  expect(user.sessions[1]).toEqual({
    ip: "198.51.100.10",
    userAgent: "Agent 10",
    createdAt: "2026-01-01T00:10:00.000Z",
  });
  expect(user.sessions.at(-1)?.ip).toBe("198.51.100.2");
  // Its own area, said once during the onboarding (`PUT /api/app/me/work-area`): null until then.
  expect(user).toMatchObject({ workArea: null });
  await t.db.update(schema.users).set({ workArea: "sales" }).where(eq(schema.users.id, acme.ownerId));
  expect(await body(await op(`/users/${acme.ownerId}`))).toMatchObject({ workArea: "sales" });

  expect((await op("/users/nobody")).status).toBe(404);
});

test("standing: hold, suspend and restore a workspace; the app API enforces it", async () => {
  const { orgId } = acme;
  const app = (path: string, init?: Parameters<Browser>[1]) => owner(`/api/app/organizations/${orgId}${path}`, init);
  const invite = () => app("/invitations", { json: { email: "new-hire@acme.test", role: "member" } });
  const error = async (res: Response) => ((await res.json()) as { error: Record<string, unknown> }).error;
  // What its people are told (the banner, the suspended screen): never the note, the reason only when shown.
  const told = async () =>
    (
      await body<{ organizations: { id: string; standing?: unknown }[] }>(await owner("/api/app/me"))
    ).organizations.find((o) => o.id === orgId)?.standing;
  expect(await told()).toEqual({ state: "active", reason: null });

  for (const bad of [
    { state: "paused", reason: "x", notice: "shown" },
    { state: "hold", reason: "", notice: "shown" },
    { state: "hold", reason: "x".repeat(65), notice: "shown" },
    { state: "hold", reason: "x", notice: "loud" },
    { state: "hold", reason: "x" },
    { state: "hold", reason: "x", notice: "shown", note: "x".repeat(2001) },
  ]) {
    expect({ bad, status: (await put(`/orgs/${orgId}/standing`, bad)).status }).toEqual({ bad, status: 400 });
  }
  const unknown = await put("/orgs/0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b/standing", {
    state: "hold",
    reason: "x",
    notice: "shown",
  });
  expect(unknown.status).toBe(404);

  const held = await body(
    await put(`/orgs/${orgId}/standing`, { state: "hold", reason: "Unpaid invoice", note: "card", notice: "shown" }),
  );
  expect(held).toEqual({
    state: "hold",
    reason: "Unpaid invoice",
    note: "card",
    notice: "shown",
    changedAt: expect.any(String),
  });
  expect((await body<{ standing: unknown }>(await op(`/orgs/${orgId}`))).standing).toEqual(held);
  const onHold = await body<Page>(await op("/orgs?standing=hold"));
  expect(onHold.orgs.map((o) => [o.name, o.standing])).toEqual([["Acme", "hold"]]);
  expect(await told()).toEqual({ state: "hold", reason: "Unpaid invoice" });
  // People still use it; nothing new goes out.
  expect((await app("/members")).status).toBe(200);
  const refused = await invite();
  expect(refused.status).toBe(403);
  expect(await error(refused)).toEqual({
    code: "org.paused",
    message: "This workspace is on hold: Unpaid invoice",
    params: { reason: "Unpaid invoice" },
  });

  await body(await put(`/orgs/${orgId}/standing`, { state: "suspended", reason: "Phishing", notice: "silent" }));
  // Silent: its people learn it is closed, not why; `/me` still lists it, for its screen.
  expect(await told()).toEqual({ state: "suspended", reason: null });
  const locked = await app("/members");
  expect(locked.status).toBe(403);
  expect(await error(locked)).toEqual({ code: "org.suspended", message: "This workspace is unavailable for now." });

  const restored = await body(
    await put(`/orgs/${orgId}/standing`, { state: "active", reason: "Cleared", notice: "shown" }),
  );
  expect(restored).toMatchObject({ state: "active", reason: "Cleared", note: null });
  expect((await app("/members")).status).toBe(200);
  expect((await invite()).status).toBe(201);
});

test("agent hold: that agent stops, the workspace works; let go, it answers", async () => {
  const { orgId, agentId, channelId } = acme;
  const hold = (json: unknown, id = agentId, org = orgId) => put(`/orgs/${org}/agents/${id}/hold`, json);
  const ask = async (text: string) => {
    expect(
      (await owner(`/api/app/organizations/${orgId}/channels/${channelId}/messages`, { json: { body: text } })).status,
    ).toBe(201);
    await t.drain();
    const [run] = await t.db
      .select()
      .from(schema.agentRuns)
      .where(eq(schema.agentRuns.agentId, agentId))
      .orderBy(desc(schema.agentRuns.createdAt))
      .limit(1);
    return run;
  };

  for (const bad of [{}, { held: "yes" }, { held: true, reason: "" }, { held: true, reason: "x".repeat(65) }]) {
    expect({ bad, status: (await hold(bad)).status }).toEqual({ bad, status: 400 });
  }
  expect((await hold({ held: true }, "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b")).status).toBe(404);
  const [other] = await t.db
    .select({ id: schema.organizations.id })
    .from(schema.organizations)
    .where(eq(schema.organizations.name, "Paging A"));
  expect((await hold({ held: true }, agentId, other?.id)).status).toBe(404);

  expect(await body(await hold({ held: true, reason: "Spam" }))).toEqual({
    held: true,
    heldAt: expect.any(String),
    reason: "Spam",
  });
  const calls = t.provider.calls.length;
  expect(await ask("@dev status?")).toMatchObject({ status: "failed", error: "This agent is paused for now." });
  expect(t.provider.calls).toHaveLength(calls);
  // People still use the workspace.
  expect((await owner(`/api/app/organizations/${orgId}/members`)).status).toBe(200);

  expect(await body(await hold({ held: false }))).toEqual({ held: false, heldAt: null, reason: null });
  expect(await ask("@dev and now?")).toMatchObject({ status: "done" });
  expect(t.provider.calls).toHaveLength(calls + 1);
});

test("user block: signed out at once, refused everywhere, no sign-in; unblocked, back in", async () => {
  const bia = browser(t);
  await signUp(bia, "bia@acme.test");
  const [row] = await t.db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(eq(schema.users.email, "bia@acme.test"));
  if (!row) throw new Error("no user");
  const biaId = row.id;
  await t.db.insert(schema.organizationMembers).values({ orgId: acme.orgId, userId: biaId, role: "member" });
  const members = () => bia(`/api/app/organizations/${acme.orgId}/members`);
  const signIn = () =>
    bia("/api/auth/sign-in/email", { json: { email: "bia@acme.test", password: "correct horse battery" } });
  expect((await members()).status).toBe(200);
  const revoked: unknown[] = [];
  t.adapters.pubsub.subscribe(orgTopic(acme.orgId), (e) => {
    if (e.type === "membership.revoked") revoked.push(e);
  });

  for (const bad of [{}, { blocked: "yes" }, { blocked: true, reason: "x".repeat(65) }]) {
    expect({ bad, status: (await put(`/users/${biaId}/block`, bad)).status }).toEqual({ bad, status: 400 });
  }
  expect((await put("/users/nobody/block", { blocked: true })).status).toBe(404);

  const blocked = await body(await put(`/users/${biaId}/block`, { blocked: true, reason: "Phishing" }));
  expect(blocked).toEqual({ blocked: true, blockedAt: expect.any(String), reason: "Phishing", sessionsRevoked: 1 });
  expect(revoked).toEqual([{ type: "membership.revoked", orgId: acme.orgId, userId: biaId, quiet: true }]);
  // Its browser reads its session from the database on its next request: gone.
  expect((await members()).status).toBe(401);
  expect((await bia("/api/app/me")).status).toBe(401);
  const refused = await signIn();
  expect(refused.status).toBe(403);
  const said = await refused.json();
  expect(said).toMatchObject({ code: "ACCOUNT_BLOCKED" });
  // A self-hosted server says nothing more.
  expect(said).not.toHaveProperty("kind");
  expect(await body(await op(`/users/${biaId}`))).toMatchObject({
    blockedAt: blocked.blockedAt,
    blockedReason: "Phishing",
    sessions: [],
  });

  expect(await body(await put(`/users/${biaId}/block`, { blocked: false }))).toEqual({
    blocked: false,
    blockedAt: null,
    reason: null,
    sessionsRevoked: 0,
  });
  expect((await signIn()).status).toBe(200);
  expect((await members()).status).toBe(200);
  expect(await body(await op(`/users/${biaId}`))).toMatchObject({ blockedAt: null, blockedReason: null });
});

test("on agentes.chat Cloud a blocked sign-in says the block's kind, never its reason", async () => {
  setRestrictionNotices("https://agentes.chat");
  try {
    const cid = browser(t);
    await signUp(cid, "cid@acme.test");
    const [row] = await t.db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(eq(schema.users.email, "cid@acme.test"));
    if (!row) throw new Error("no user");
    await put(`/users/${row.id}/block`, { blocked: true, reason: "abuse.resignup" });
    const refused = await cid("/api/auth/sign-in/email", {
      json: { email: "cid@acme.test", password: "correct horse battery" },
    });
    expect(refused.status).toBe(403);
    const said = await refused.json();
    expect(said).toMatchObject({ code: "ACCOUNT_BLOCKED", kind: "abuse", cloud: true });
    expect(JSON.stringify(said)).not.toContain("resignup");
  } finally {
    setRestrictionNotices("http://localhost:3000");
  }
});

test("external provisioning: requests, progress, the workspace's computer and its single-use code", async () => {
  const { orgId } = acme;
  const call = (method: string, path: string, json?: unknown) =>
    createOperatorApp(deps, TOKEN).request(`/api/operator/v1${path}`, {
      method,
      headers: { authorization: BEARER, ...(json === undefined ? {} : { "content-type": "application/json" }) },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
  const external = createOperatorApp({ ...deps, config: { ...deps.config, MACHINE_PROVISIONING: "external" } }, TOKEN);
  type Requests = { requests: { orgId: string; [key: string]: unknown }[]; next: string | null };

  // This server provisions nothing; one that does lists every active workspace without a ready computer.
  expect(await body(await op("/machine-requests"))).toEqual({ requests: [], next: null });
  const listed = await body<Requests>(
    await external.request("/api/operator/v1/machine-requests?limit=200", { headers: { authorization: BEARER } }),
  );
  expect(listed.requests.find((r) => r.orgId === orgId)).toEqual({
    orgId,
    orgName: "Acme",
    createdAt: expect.any(String),
    owner: { userId: acme.ownerId, email: "owner@acme.test" },
    provisioning: null,
  });

  for (const bad of [
    { state: "ready" },
    { state: "preparing", step: "flying" },
    { state: "waiting", reason: "bored" },
    { state: "preparing", specs: { cpus: 0, memoryGb: 8, diskGb: 75 } },
    { state: "preparing", expectedReadyAt: "in ten minutes" },
    { state: "preparing", expectedReadyAt: new Date(Date.now() + 8 * 86_400_000).toISOString() },
    { state: "preparing", step: "installing", stage: "a".repeat(65) },
  ]) {
    expect({ bad, status: (await put(`/orgs/${orgId}/provisioning`, bad)).status }).toEqual({ bad, status: 400 });
  }
  // A stage of any shape is kept as said rather than the whole report refused: the apps read one they don't know as
  // its step.
  const odd = { state: "preparing", step: "installing", stage: "Re-wiping" };
  expect((await put(`/orgs/${orgId}/provisioning`, odd)).status).toBe(204);
  const oddly = await body<Requests>(
    await external.request("/api/operator/v1/machine-requests?limit=200", { headers: { authorization: BEARER } }),
  );
  expect(oddly.requests.find((r) => r.orgId === orgId)?.provisioning).toMatchObject({ stage: "Re-wiping" });
  expect((await put("/orgs/0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b/provisioning", { state: "problem" })).status).toBe(404);
  const specs = { cpus: 4, memoryGb: 8, diskGb: 75 };
  // A time already past is normal: any moment now.
  const readyAt = new Date(Date.now() - 5000).toISOString();
  expect(
    (
      await put(`/orgs/${orgId}/provisioning`, {
        state: "preparing",
        step: "connecting",
        stage: "connecting",
        specs,
        expectedReadyAt: readyAt,
      })
    ).status,
  ).toBe(204);
  const progress = await body<Requests>(
    await external.request("/api/operator/v1/machine-requests?limit=200", { headers: { authorization: BEARER } }),
  );
  expect(progress.requests.find((r) => r.orgId === orgId)?.provisioning).toEqual({
    state: "preparing",
    step: "connecting",
    stage: "connecting",
    reason: null,
    since: expect.any(String),
    requestedAt: listed.requests.find((r) => r.orgId === orgId)?.createdAt,
    expectedReadyAt: readyAt,
    specs,
  });
  expect((await put(`/orgs/${orgId}/provisioning`, { state: "preparing", step: "connecting", specs })).status).toBe(
    204,
  );
  expect(await body(await owner(`/api/app/organizations/${orgId}/computer-setup`))).toEqual({
    mode: "pair",
    state: null,
    step: null,
    stage: null,
    reason: null,
    since: null,
    requestedAt: null,
    expectedReadyAt: null,
    specs: null,
    secondsLeft: null,
    secondsWaited: null,
    notifyByEmail: false,
    machineId: null,
  });

  type Issued = { machineId: string; enrollCode: string; expiresAt: string };
  const issued = await body<Issued>(await call("POST", `/orgs/${orgId}/machines`, { name: "Computador da Acme" }));
  const again = await body<Issued>(await call("POST", `/orgs/${orgId}/machines`, {}));
  expect(again.machineId).toBe(issued.machineId);
  expect((await call("POST", "/orgs/0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b/machines", {})).status).toBe(404);
  // The computer redeems it on the public address like any confirmed code, once.
  const redeem = (deviceCode: string) =>
    t.app.request("/api/machines/device/token", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceCode }),
    });
  expect((await redeem(issued.enrollCode)).status).toBe(400);
  expect(await body(await redeem(again.enrollCode))).toMatchObject({
    machineId: issued.machineId,
    name: "Computador da Acme",
    org: { id: orgId, name: "Acme" },
  });
  expect((await redeem(again.enrollCode)).status).toBe(400);

  const machines = await call("GET", `/orgs/${orgId}/machines`);
  const text = await machines.text();
  // Its `busy` and `lastUsedAt` come from the workspace's runs (ADR 0161): the standby test reads them.
  expect(
    (JSON.parse(text) as { machines: { id: string }[] }).machines.find((m) => m.id === issued.machineId),
  ).toMatchObject({
    id: issued.machineId,
    kind: "managed",
    managed: true,
    name: "Computador da Acme",
    online: false,
    lastSeenAt: null,
    runnerVersion: "",
    protocol: 1,
    standby: false,
  });
  expect(text).not.toMatch(/token|hash/i);

  const refused = await owner(`/api/app/organizations/${orgId}/machines/${issued.machineId}`, { method: "DELETE" });
  expect(refused.status).toBe(403);
  expect(((await refused.json()) as { error: { code: string } }).error.code).toBe("machine.managed");

  expect((await call("DELETE", `/orgs/${orgId}/machines/${issued.machineId}`)).status).toBe(204);
  expect((await call("DELETE", `/orgs/${orgId}/machines/${issued.machineId}`)).status).toBe(404);
  const after = await body<{ machines: { id: string }[] }>(await call("GET", `/orgs/${orgId}/machines`));
  expect(after.machines.map((m) => m.id)).not.toContain(issued.machineId);
  expect((await call("GET", "/orgs/0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b/machines")).status).toBe(404);

  // Held (ended, say), it waits for no computer: a report for it is refused until it is active again.
  expect((await put(`/orgs/${orgId}/standing`, { state: "hold", reason: "ended", notice: "shown" })).status).toBe(200);
  const late = await put(`/orgs/${orgId}/provisioning`, { state: "waiting", reason: "capacity" });
  expect({ status: late.status, code: ((await late.json()) as { error: { code: string } }).error.code }).toEqual({
    status: 403,
    code: "org.paused",
  });
  expect((await put(`/orgs/${orgId}/standing`, { state: "active", reason: "back", notice: "shown" })).status).toBe(200);
  expect((await put(`/orgs/${orgId}/provisioning`, { state: "waiting", reason: "capacity" })).status).toBe(204);
});

test("the workspace's computer in standby: said and taken back, its wake in the feed, busy and last used (ADR 0161)", async () => {
  const { orgId } = acme;
  const NONE = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
  type Listed = {
    machines: { id: string; name: string; standby: boolean; busy: boolean; lastUsedAt: string | null }[];
  };
  const listed = async () => (await body<Listed>(await op(`/orgs/${orgId}/machines`))).machines;
  const issue = await createOperatorApp(deps, TOKEN).request(`/api/operator/v1/orgs/${orgId}/machines`, {
    method: "POST",
    headers: { authorization: BEARER, "content-type": "application/json" },
    body: "{}",
  });
  const { machineId } = await body<{ machineId: string }>(issue);
  const own = async () => (await listed()).find((m) => m.id === machineId);
  const standby = (id: string, json: unknown, org = orgId) => put(`/orgs/${org}/machines/${id}/standby`, json);
  enableOperatorEvents();
  try {
    expect(await own()).toMatchObject({ standby: false });

    // Someone opened its view: in use, and used just now.
    await wantMachine(t.db, machineId, "view");
    const wanted = await own();
    expect(wanted?.busy).toBe(true);
    expect(Date.now() - Date.parse(wanted?.lastUsedAt ?? "")).toBeLessThan(60_000);

    expect(await body(await standby(machineId, { standby: true }))).toEqual({ standby: true });
    expect((await own())?.standby).toBe(true);
    // A run wants it asleep: the feed says so, for the operator to wake it.
    await wantMachine(t.db, machineId, "run");
    const { events } = await body<{ events: { type: string; orgId: string | null; data: unknown }[] }>(
      await op("/events?limit=1000"),
    );
    expect(events.filter((e) => e.type === "machine.wake_wanted").map((e) => [e.orgId, e.data])).toEqual([
      [orgId, { machineId, why: "run" }],
    ]);
    expect(await body(await standby(machineId, { standby: false }))).toEqual({ standby: false });
    expect((await own())?.standby).toBe(false);

    // Only the workspace's own computer sleeps: a computer someone connected, none, another workspace's id.
    const mac = (await listed()).find((m) => m.name === "Mac");
    expect(mac).toMatchObject({ standby: false, busy: false, lastUsedAt: null });
    for (const [id, org] of [
      [mac?.id ?? NONE, orgId],
      [NONE, orgId],
      [machineId, NONE],
    ] as const) {
      expect((await standby(id, { standby: true }, org)).status).toBe(404);
    }
    expect((await standby(machineId, {})).status).toBe(400);
    expect((await standby(machineId, { standby: "yes" })).status).toBe(400);
  } finally {
    enableOperatorEvents(false);
  }
});

test("the workspace's computer's agents waiting for their way out: said, kept and taken back, only for it", async () => {
  const { orgId } = acme;
  const NONE = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
  const issue = await createOperatorApp(deps, TOKEN).request(`/api/operator/v1/orgs/${orgId}/machines`, {
    method: "POST",
    headers: { authorization: BEARER, "content-type": "application/json" },
    body: "{}",
  });
  const { machineId } = await body<{ machineId: string }>(issue);
  const waiting = (id: string, json: unknown, org = orgId) => put(`/orgs/${org}/machines/${id}/egress-waiting`, json);
  const row = async () => (await t.db.select().from(schema.machines).where(eq(schema.machines.id, machineId)))[0];

  expect(await body(await waiting(machineId, { waiting: true }))).toEqual({ waiting: true });
  expect((await row())?.egressWaitingAt).toBeInstanceOf(Date);
  expect(await body(await waiting(machineId, { waiting: false }))).toEqual({ waiting: false });
  expect((await row())?.egressWaitingAt).toBeNull();
  const listed = await body<{ machines: { id: string; name: string }[] }>(await op(`/orgs/${orgId}/machines`));
  const mac = listed.machines.find((m) => m.name === "Mac");
  for (const [id, org] of [
    [mac?.id ?? NONE, orgId],
    [NONE, orgId],
    [machineId, NONE],
  ] as const) {
    expect((await waiting(id, { waiting: true }, org)).status).toBe(404);
  }
  expect((await waiting(machineId, {})).status).toBe(400);
  expect((await waiting(machineId, { waiting: "yes" })).status).toBe(400);
});

test("the workspace's computer moving to another server: said, kept and taken back, only for it", async () => {
  const { orgId } = acme;
  const NONE = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";
  const issue = await createOperatorApp(deps, TOKEN).request(`/api/operator/v1/orgs/${orgId}/machines`, {
    method: "POST",
    headers: { authorization: BEARER, "content-type": "application/json" },
    body: "{}",
  });
  const { machineId } = await body<{ machineId: string }>(issue);
  const moving = (id: string, json: unknown, org = orgId) => put(`/orgs/${org}/machines/${id}/moving`, json);
  const row = async () => (await t.db.select().from(schema.machines).where(eq(schema.machines.id, machineId)))[0];

  expect(await body(await moving(machineId, { moving: true }))).toEqual({ moving: true });
  expect((await row())?.movingAt).toBeInstanceOf(Date);
  expect(await body(await moving(machineId, { moving: false }))).toEqual({ moving: false });
  expect((await row())?.movingAt).toBeNull();
  const listed = await body<{ machines: { id: string; name: string }[] }>(await op(`/orgs/${orgId}/machines`));
  const mac = listed.machines.find((m) => m.name === "Mac");
  for (const [id, org] of [
    [mac?.id ?? NONE, orgId],
    [NONE, orgId],
    [machineId, NONE],
  ] as const) {
    expect((await moving(id, { moving: true }, org)).status).toBe(404);
  }
  expect((await moving(machineId, {})).status).toBe(400);
});

test("what is done to the workspace's computer: said with its time and step, keeps its start, ended", async () => {
  const { orgId } = acme;
  const issue = await createOperatorApp(deps, TOKEN).request(`/api/operator/v1/orgs/${orgId}/machines`, {
    method: "POST",
    headers: { authorization: BEARER, "content-type": "application/json" },
    body: "{}",
  });
  const { machineId } = await body<{ machineId: string }>(issue);
  const say = (json: unknown) => put(`/orgs/${orgId}/machines/${machineId}/maintenance`, json);
  type Said = { maintenance: { kind: string; since: string; eta: string | null; detail: string | null } | null };
  const eta = new Date(Date.now() + 40 * 60_000).toISOString();

  const copying = await body<Said>(await say({ kind: "moving", eta, detail: "copying" }));
  expect(copying.maintenance).toEqual({ kind: "moving", since: expect.any(String), eta, detail: "copying" });
  const handover = await body<Said>(await say({ kind: "moving", detail: "handover" }));
  expect(handover.maintenance).toEqual({ ...copying.maintenance, eta: null, detail: "handover" } as never);
  // Another kind starts again.
  const restart = await body<Said>(await say({ kind: "restarting", detail: "unresponsive" }));
  expect(restart.maintenance?.kind).toBe("restarting");
  expect(Date.parse(restart.maintenance?.since ?? "")).toBeGreaterThanOrEqual(
    Date.parse(copying.maintenance?.since ?? ""),
  );
  expect(await body(await say({ kind: null }))).toEqual({ maintenance: null });
  const [row] = await t.db.select().from(schema.machines).where(eq(schema.machines.id, machineId));
  expect([row?.movingAt, row?.maintenance]).toEqual([null, null]);

  for (const bad of [
    {},
    { kind: "sleeping" },
    { kind: "restarting", detail: "sleep" },
    { kind: "moving", eta: "soon" },
  ]) {
    expect({ bad, status: (await say(bad)).status }).toEqual({ bad, status: 400 });
  }
  expect(
    (await put(`/orgs/${orgId}/machines/0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b/maintenance`, { kind: null })).status,
  ).toBe(404);
});

test("billing holds: put on, changed and lifted, never over a hold set through /standing", async () => {
  const [org] = await t.db.insert(schema.organizations).values({ name: "Billing Co" }).returning();
  if (!org) throw new Error("no org");
  type Result = { applied: boolean; standing: { state: string; reason: string | null; notice: string } };
  const hold = async (json: unknown) => body<Result>(await put(`/orgs/${org.id}/billing-hold`, json));

  for (const bad of [{}, { hold: "late" }, { hold: "Payment" }]) {
    expect({ bad, status: (await put(`/orgs/${org.id}/billing-hold`, bad)).status }).toEqual({ bad, status: 400 });
  }
  expect((await put("/orgs/0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b/billing-hold", { hold: null })).status).toBe(404);

  expect(await hold({ hold: "payment" })).toMatchObject({
    applied: true,
    standing: { state: "hold", reason: "payment", notice: "shown" },
  });
  expect((await hold({ hold: "payment" })).applied).toBe(false);
  expect(await hold({ hold: "unpaid" })).toMatchObject({ applied: true, standing: { reason: "unpaid" } });

  // A hold set through /standing wins: the billing service neither replaces nor lifts it.
  await body(await put(`/orgs/${org.id}/standing`, { state: "hold", reason: "Review", notice: "silent" }));
  for (const code of [null, "ended"]) {
    expect(await hold({ hold: code })).toMatchObject({ applied: false, standing: { state: "hold", reason: "Review" } });
  }
  await body(await put(`/orgs/${org.id}/standing`, { state: "active", reason: "Cleared", notice: "shown" }));
  expect(await hold({ hold: "ended" })).toMatchObject({ applied: true, standing: { state: "hold", reason: "ended" } });
  expect(await hold({ hold: null })).toMatchObject({ applied: true, standing: { state: "active", reason: null } });
  expect((await hold({ hold: null })).applied).toBe(false);
});

test("limits: set them all, read back with what the workspace uses; any standing; idempotent", async () => {
  const { orgId } = acme;
  type State = { updatedAt: string | null; [key: string]: unknown };
  const limits = {
    members: 10,
    membersMax: 15,
    payerUserId: "user_payer",
    storageBytes: 200 * 1024 ** 3,
    uploadBytesPerDay: 10 * 1024 ** 3,
    platformUsdPerMonth: 10,
    connectorUsdPerMonth: 4.35,
    biggerComputer: { cpus: 16, memoryGb: 32 },
    biggerDisk: { gb: 1000 },
    mcpCallsPer10Min: 1000,
  };
  for (const bad of [
    {},
    { ...limits, members: undefined },
    { ...limits, members: 0 },
    { ...limits, membersMax: 0 },
    { ...limits, payerUserId: "" },
    { ...limits, members: 1.5 },
    { ...limits, storageBytes: -1 },
    { ...limits, platformUsdPerMonth: 100_001 },
    { ...limits, platformUsdPerMonth: "10" },
    { ...limits, connectorUsdPerMonth: -1 },
    { ...limits, biggerComputer: { cpus: 0, memoryGb: 32 } },
    { ...limits, biggerDisk: { gb: 0 } },
    { ...limits, mcpCallsPer10Min: 0 },
  ]) {
    expect({ bad, status: (await put(`/orgs/${orgId}/limits`, bad)).status }).toEqual({ bad, status: 400 });
  }
  expect((await put("/orgs/0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b/limits", limits)).status).toBe(404);
  // Its apps hear of a change at once, and of nothing when the same limits are set again.
  const heard: unknown[] = [];
  t.adapters.pubsub.subscribe(orgTopic(orgId), (e) => {
    if (e.type === "org.broadcast") heard.push(e.event);
  });

  const set = await body<State>(await put(`/orgs/${orgId}/limits`, limits));
  expect(set).toEqual({ ...limits, updatedAt: expect.any(String) });
  expect(heard).toEqual([{ type: "org.limits", orgId }]);
  const again = await body<State>(await put(`/orgs/${orgId}/limits`, limits));
  expect(again.updatedAt).toBe(set.updatedAt);
  expect(heard).toHaveLength(1);
  const org = await body<{ limits: unknown; meters: unknown }>(await op(`/orgs/${orgId}`));
  expect(org.limits).toEqual(set);
  expect(org.meters).toEqual({
    storageBytes: 0,
    uploadBytes24h: 0,
    ownStorage: false,
    platformUsdThisMonth: 0,
    connectorUsdThisMonth: 0,
  });

  // Limits and standing are apart: a held workspace takes new limits too.
  await body(await put(`/orgs/${orgId}/billing-hold`, { hold: "unpaid" }));
  // Left out, the plan's top, who pays and the connectors' money are none.
  const none = { members: null, storageBytes: null, uploadBytesPerDay: null, platformUsdPerMonth: null };
  heard.length = 0;
  expect(await body(await put(`/orgs/${orgId}/limits`, none))).toEqual({
    ...none,
    membersMax: null,
    payerUserId: null,
    connectorUsdPerMonth: null,
    biggerComputer: null,
    biggerDisk: null,
    mcpCallsPer10Min: null,
    updatedAt: expect.any(String),
  });
  expect(heard).toEqual([{ type: "org.limits", orgId }]);
  await body(await put(`/orgs/${orgId}/billing-hold`, { hold: null }));
});

test("the instance's stored bytes: zeros while no workspace keeps a file", async () => {
  expect(await body(await op("/storage"))).toEqual({ storageBytes: 0, workspaces: 0, ownStorageWorkspaces: 0 });
});

test("the instance's stored bytes: the sum of the workspaces' meters, the trash and a workspace with its own bucket left out", async () => {
  const { organizations, artifacts, artifactVersions, storageConfigs } = schema;
  const made = await t.db
    .insert(organizations)
    .values(["Files A", "Files B", "Own bucket", "No files"].map((name) => ({ name })))
    .returning({ id: organizations.id });
  const ids = made.map((org) => org.id);
  const [a = "", b = "", own = ""] = ids;
  try {
    const by = { type: "person", id: acme.ownerId };
    /** A file of the Drive, one version of `size` bytes: on this server's storage unless written to `bucket`. */
    const file = async (orgId: string, size: number, at: { trashed?: boolean; bucket?: string } = {}) => {
      const [artifact] = await t.db
        .insert(artifacts)
        .values({
          orgId,
          kind: "file",
          title: "report.pdf",
          createdByType: by.type,
          createdById: by.id,
          updatedByType: by.type,
          updatedById: by.id,
          deletedAt: at.trashed ? new Date() : null,
        })
        .returning({ id: artifacts.id });
      await t.db.insert(artifactVersions).values({
        orgId,
        artifactId: artifact?.id ?? "",
        version: 1,
        storageConfigId: at.bucket ?? null,
        blobKey: `files/${artifact?.id}`,
        contentType: "application/pdf",
        size,
        sha256: "",
        authorType: by.type,
        authorId: by.id,
      });
    };
    await file(a, 3000);
    await file(a, 5000);
    await file(a, 7000, { trashed: true });
    await file(b, 11_000);
    // One file from before its bucket, still on this server, and one written to the bucket.
    await file(own, 2000);
    const [bucket] = await t.db
      .insert(storageConfigs)
      .values({ orgId: own, kind: "s3", options: {}, fingerprint: "test", status: "active" })
      .returning({ id: storageConfigs.id });
    await file(own, 6000, { bucket: bucket?.id });

    const meters = await Promise.all(
      ids.map(async (id) => {
        const org = await body<{ meters: { storageBytes: number; ownStorage: boolean } }>(await op(`/orgs/${id}`));
        return [org.meters.storageBytes, org.meters.ownStorage];
      }),
    );
    expect(meters).toEqual([
      [8000, false],
      [11_000, false],
      [2000, true],
      [0, false],
    ]);
    expect(await body(await op("/storage"))).toEqual({
      storageBytes: 8000 + 11_000,
      workspaces: 2,
      ownStorageWorkspaces: 1,
    });
  } finally {
    await t.db.delete(organizations).where(inArray(organizations.id, ids));
  }
});

test("outside collaborators (ADR 0191): asked for here, answered in the workspace, never counted, ended here", async () => {
  const READ = "operator-read-token-".padEnd(48, "x");
  const app = createOperatorApp(deps, TOKEN, READ);
  const call = (method: string, path: string, json?: unknown, authorization: string | null = BEARER) =>
    app.request(`/api/operator/v1${path}`, {
      method,
      headers: {
        ...(authorization === null ? {} : { authorization }),
        ...(json === undefined ? {} : { "content-type": "application/json" }),
      },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
  const refusal = async (res: Response) => [res.status, ((await res.json()) as { error: { code: string } }).error.code];
  const NONE = "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b";

  // A workspace of one, full at one person, and an account from outside it.
  const boss = browser(t);
  await signUp(boss, "boss@example.com");
  const { orgId } = await seedOrg(boss);
  const visitor = browser(t);
  await signUp(visitor, "consultant@example.com");
  const idOf = async (email: string) =>
    (await t.db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.email, email)))[0]?.id ?? "";
  const [bossId, visitorId] = [await idOf("boss@example.com"), await idOf("consultant@example.com")];
  const path = `/orgs/${orgId}/outside-access`;
  const ask = { userId: visitorId, outsideOf: "Example Consulting", note: "Sets up the agents" };
  const limits = { members: 1, storageBytes: null, uploadBytesPerDay: null, platformUsdPerMonth: null };
  await body(await put(`/orgs/${orgId}/limits`, limits));

  // Every route needs the token; the read-only one lists and changes nothing.
  const routes: [method: string, path: string, json?: unknown][] = [
    ["POST", path, ask],
    ["GET", path],
    ["DELETE", `${path}/${visitorId}`],
  ];
  for (const [method, to, json] of routes) {
    expect(await refusal(await call(method, to, json, null))).toEqual([401, "unauthorized"]);
    if (method === "GET") continue;
    expect(await refusal(await call(method, to, json, `Bearer ${READ}`))).toEqual([403, "forbidden"]);
  }
  expect(await body(await call("GET", path, undefined, `Bearer ${READ}`))).toEqual({ people: [] });

  for (const bad of [{}, { ...ask, outsideOf: "  " }, { ...ask, outsideOf: "x".repeat(81) }, { ...ask, userId: "" }]) {
    expect({ bad, status: (await call("POST", path, bad)).status }).toEqual({ bad, status: 400 });
  }
  expect(await refusal(await call("POST", `/orgs/${NONE}/outside-access`, ask))).toEqual([404, "not_found"]);
  expect(await refusal(await call("POST", path, { ...ask, userId: "nobody" }))).toEqual([404, "not_found"]);
  expect(await refusal(await call("GET", `/orgs/${NONE}/outside-access`))).toEqual([404, "not_found"]);
  expect(await refusal(await call("DELETE", `/orgs/${NONE}/outside-access/${visitorId}`))).toEqual([404, "not_found"]);
  // Someone already in is the workspace's own: neither let in again nor taken out from here.
  expect(await refusal(await call("POST", path, { ...ask, userId: bossId }))).toEqual([409, "join.member"]);
  expect(await refusal(await call("DELETE", `${path}/${bossId}`))).toEqual([409, "outside_access.member"]);

  enableOperatorEvents();
  try {
    // Asked, and asked again: one request, which the workspace reads with who they work for.
    expect(await body(await call("POST", path, ask))).toEqual({ state: "pending" });
    expect(await body(await call("POST", path, { ...ask, outsideOf: "Another Firm" }))).toEqual({ state: "pending" });
    expect(await body(await call("GET", path))).toEqual({
      people: [{ userId: visitorId, outsideOf: "Example Consulting", state: "pending", since: expect.any(String) }],
    });
    type Waiting = { requests: { id: string; name: string; outsideOf?: string | null }[] };
    const { requests } = await body<Waiting>(await boss(`/api/app/organizations/${orgId}/join-requests`));
    expect(requests.map((r) => [r.name, r.outsideOf])).toEqual([["consultant", "Example Consulting"]]);

    // The workspace is full, and approving lets them in all the same.
    const approved = await boss(`/api/app/organizations/${orgId}/join-requests/${requests[0]?.id}/approve`, {
      json: {},
    });
    expect(await body(approved)).toEqual({ outcome: "joined" });
    expect(await body(await call("GET", path))).toEqual({
      people: [{ userId: visitorId, outsideOf: "Example Consulting", state: "member", since: expect.any(String) }],
    });
    type People = { members: { userId: string; outsideOf?: string | null }[] };
    const { members } = await body<People>(await boss(`/api/app/organizations/${orgId}/members`));
    expect(members.map((m) => [m.userId, m.outsideOf])).toEqual([
      [bossId, null],
      [visitorId, "Example Consulting"],
    ]);
    const { people } = await body<{ people: People["members"] }>(await boss(`/api/app/organizations/${orgId}/people`));
    expect(people.find((p) => p.userId === visitorId)?.outsideOf).toBe("Example Consulting");

    // Two people are in; the plan's count is still one, and the workspace still exactly full for an ordinary person.
    expect((await body<{ counts: { members: number } }>(await op(`/orgs/${orgId}`))).counts.members).toBe(1);
    const listed = await body<Page>(await op(`/orgs?q=${orgId}`));
    expect(listed.orgs.map((o) => o.members)).toEqual([1]);
    const seats = await body<{ members: { used: number; limit: number } }>(
      await boss(`/api/app/organizations/${orgId}/limits`),
    );
    expect(seats.members).toMatchObject({ used: 1, limit: 1 });
    const invited = await boss(`/api/app/organizations/${orgId}/invitations`, {
      json: { email: "hire@example.com", roleIds: [] },
    });
    expect(await refusal(invited)).toEqual([409, "org.members_full"]);
    expect(await refusal(await call("POST", path, ask))).toEqual([409, "join.member"]);

    // Ended from here, twice over: they are out, and nothing is left to end.
    expect(await body(await call("DELETE", `${path}/${visitorId}`))).toEqual({ state: "none" });
    expect(await body(await call("DELETE", `${path}/${visitorId}`))).toEqual({ state: "none" });
    expect(await body(await call("GET", path))).toEqual({ people: [] });
    expect((await visitor(`/api/app/organizations/${orgId}/members`)).status).toBe(403);

    // A request the workspace denies, and one ended while it waits.
    await body(await call("POST", path, ask));
    const again = await body<Waiting>(await boss(`/api/app/organizations/${orgId}/join-requests`));
    const denied = await boss(`/api/app/organizations/${orgId}/join-requests/${again.requests[0]?.id}/deny`, {
      json: {},
    });
    expect(denied.status).toBe(204);
    await body(await call("POST", path, ask));
    expect(await body(await call("DELETE", `${path}/${visitorId}`))).toEqual({ state: "none" });

    const { events } = await body<{ events: { type: string; orgId: string | null; data: unknown }[] }>(
      await op("/events?limit=1000"),
    );
    expect(events.filter((e) => e.type.startsWith("outside_access.")).map((e) => [e.type, e.orgId, e.data])).toEqual([
      ["outside_access.granted", orgId, { userId: visitorId }],
      ["outside_access.ended", orgId, { userId: visitorId }],
      ["outside_access.denied", orgId, { userId: visitorId }],
      ["outside_access.ended", orgId, { userId: visitorId }],
    ]);
  } finally {
    enableOperatorEvents(false);
  }
});

test("early access: every route needs the token, answers in its shape, and refuses with its codes", async () => {
  const app = createOperatorApp({ ...deps, emails: true }, TOKEN);
  const call = (method: string, path: string, json?: unknown, authorization: string | null = BEARER) =>
    app.request(`/api/operator/v1${path}`, {
      method,
      headers: {
        ...(authorization ? { authorization } : {}),
        ...(json === undefined ? {} : { "content-type": "application/json" }),
      },
      body: json === undefined ? undefined : JSON.stringify(json),
    });
  const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;
  const unknown = crypto.randomUUID();
  for (const [method, path] of [
    ["GET", "/signup"],
    ["PUT", "/signup"],
    ["GET", "/waitlist"],
    ["GET", "/waitlist/next"],
    ["POST", "/waitlist/import"],
    ["POST", "/early-access/invitations"],
    ["GET", "/early-access/invitations"],
    ["POST", `/early-access/invitations/${unknown}/resend`],
    ["POST", `/early-access/invitations/${unknown}/revoke`],
  ] as const) {
    const res = await call(method, path, method === "GET" ? undefined : {}, null);
    expect({ method, path, status: res.status }).toEqual({ method, path, status: 401 });
  }

  // This server has ALLOW_SIGNUP=true.
  expect(await body(await call("GET", "/signup"))).toEqual({
    mode: "invite",
    forcedOpen: true,
    changedAt: null,
    emails: true,
  });
  expect(await code(await call("PUT", "/signup", { mode: "closed" }))).toBe("invalid_request");

  expect(
    await body(
      await call("POST", "/waitlist/import", {
        entries: [
          { email: "wl-one@acme.test", locale: "en", joinedAt: "2026-01-01T00:00:00Z" },
          { email: "not an address" },
          { email: "wl-two@acme.test" },
        ],
      }),
    ),
  ).toEqual({ added: 2, confirmed: 0, unchanged: 0, invalid: [1] });
  for (const entries of [[], Array.from({ length: 5001 }, (_, i) => ({ email: `p${i}@acme.test` }))]) {
    expect(await code(await call("POST", "/waitlist/import", { entries }))).toBe("invalid_request");
  }
  expect(await body(await call("GET", "/waitlist"))).toEqual({
    unconfirmed: 0,
    confirmed: 2,
    waiting: 2,
    invited: 0,
    signedUp: 0,
    workspaceCreated: 0,
  });
  expect(await body(await call("GET", "/waitlist/next?limit=1"))).toEqual({
    entries: [{ email: "wl-one@acme.test", locale: "en", joinedAt: "2026-01-01T00:00:00.000Z" }],
  });
  for (const limit of [0, 201]) {
    expect((await call("GET", `/waitlist/next?limit=${limit}`)).status).toBe(400);
  }

  const invited = await body<{ results: { email: string; outcome: string; invitationId?: string }[] }>(
    await call("POST", "/early-access/invitations", { emails: ["wl-one@acme.test", "x"] }),
  );
  expect(invited.results).toEqual([
    { email: "wl-one@acme.test", outcome: "invited", invitationId: expect.any(String) },
    { email: "x", outcome: "invalid_email" },
  ]);
  const id = invited.results[0]?.invitationId ?? "";
  for (const emails of [[], Array(201).fill("a@acme.test")]) {
    expect(await code(await call("POST", "/early-access/invitations", { emails }))).toBe("invalid_request");
  }

  const page = await body<{ invitations: Record<string, unknown>[]; counts: unknown; next: unknown }>(
    await call("GET", "/early-access/invitations?limit=1"),
  );
  expect(page).toEqual({
    invitations: [
      {
        id,
        email: "wl-one@acme.test",
        locale: "en",
        state: "sent",
        createdAt: expect.any(String),
        sentAt: expect.any(String),
        sends: 1,
        expiresAt: expect.any(String),
        revokedAt: null,
        usedAt: null,
        userId: null,
        workspaceCreatedAt: null,
        workspaceId: null,
      },
    ],
    counts: { sent: 1, expired: 0, signedUp: 0, workspaceCreated: 0, revoked: 0 },
    next: null,
  });
  for (const query of ["state=gone", "limit=0", "limit=201", "cursor=nope"]) {
    expect({ query, status: (await call("GET", `/early-access/invitations?${query}`)).status }).toEqual({
      query,
      status: 400,
    });
  }

  // Within 2 minutes nothing goes out again.
  expect(await body(await call("POST", `/early-access/invitations/${id}/resend`))).toMatchObject({
    sent: false,
    invitation: { id, sends: 1 },
  });
  for (const action of ["resend", "revoke"]) {
    expect(await code(await call("POST", `/early-access/invitations/${unknown}/${action}`))).toBe("not_found");
    expect((await call("POST", `/early-access/invitations/nope/${action}`)).status).toBe(400);
  }

  // Its link makes an account, whose first workspace is recorded on it even here, where sign-up is open.
  const [queued] = await t.db
    .select({ payload: schema.outbox.payload })
    .from(schema.outbox)
    .where(sql`${schema.outbox.payload}->>'key' like ${`early-access:${id}:%`}`);
  const link = (queued?.payload as { template?: { url?: string } } | undefined)?.template?.url ?? "";
  const access = new URL(link).searchParams.get("access");
  const ana = browser(t);
  const signedUp = await ana("/api/auth/sign-up/email", {
    json: { email: "wl-one@acme.test", password: "correct horse battery", name: "Ana" },
    headers: { "x-early-access": access ?? "" },
  });
  expect(signedUp.status).toBe(200);
  expect(await code(await call("POST", `/early-access/invitations/${id}/resend`))).toBe("early_access.used");
  expect((await ana("/api/app/organizations", { json: { name: "Ana" } })).status).toBe(201);
  expect(await body(await call("GET", "/waitlist"))).toMatchObject({ invited: 1, signedUp: 1, workspaceCreated: 1 });
  // Revoking works once its account made a workspace too.
  expect(await body(await call("POST", `/early-access/invitations/${id}/revoke`))).toMatchObject({
    invitation: { id, state: "revoked" },
  });

  const other = await body<{ results: { invitationId?: string }[] }>(
    await call("POST", "/early-access/invitations", { emails: ["wl-two@acme.test"], resend: false }),
  );
  const otherId = other.results[0]?.invitationId ?? "";
  await signUp(browser(t), "wl-two@acme.test");
  // The address has an account now: resending allows that account instead of sending a link.
  expect(await body(await call("POST", `/early-access/invitations/${otherId}/resend`))).toMatchObject({
    sent: false,
    invitation: { id: otherId, state: "signed_up", userId: expect.any(String) },
  });
  // So does inviting an address with an account; allowing it again answers signed_up.
  const allowed = await body<{ results: unknown[] }>(
    await call("POST", "/early-access/invitations", { emails: ["owner@acme.test", "wl-two@acme.test"] }),
  );
  expect(allowed.results).toEqual([
    { email: "owner@acme.test", outcome: "allowed", invitationId: expect.any(String) },
    { email: "wl-two@acme.test", outcome: "signed_up", invitationId: otherId },
  ]);
  const revoked = await body<{ invitation: { state: string; revokedAt: string } }>(
    await call("POST", `/early-access/invitations/${otherId}/revoke`),
  );
  expect(revoked.invitation.state).toBe("revoked");
  expect(await body(await call("POST", `/early-access/invitations/${otherId}/revoke`))).toEqual(revoked);

  const quiet = createOperatorApp({ ...deps, emails: false }, TOKEN);
  const refused = await quiet.request(`/api/operator/v1/early-access/invitations/${otherId}/resend`, {
    method: "POST",
    headers: { authorization: BEARER },
  });
  expect({ status: refused.status, code: await code(refused) }).toEqual({ status: 409, code: "early_access.no_email" });
});

test("no answer carries a secret or a field named like one", async () => {
  const secrets = [
    "sk-ant-api-secret-9876",
    TOKEN,
    t.config.AGENTES_SECRET,
    "machine-token-hash",
    ...(await t.db.select({ token: schema.sessions.token }).from(schema.sessions)).map((r) => r.token),
    ...(await t.db.select({ password: schema.accounts.password }).from(schema.accounts)).flatMap((r) =>
      r.password ? [r.password] : [],
    ),
  ];
  // Early-access links' tokens, in the emails queued above.
  for (const { payload } of await t.db.select({ payload: schema.outbox.payload }).from(schema.outbox)) {
    const email = (payload as { template?: { kind?: string; url?: string } }).template;
    const access = email?.kind === "early_access" && email.url ? new URL(email.url).searchParams.get("access") : null;
    if (access) secrets.push(access);
  }
  expect(secrets.length).toBeGreaterThan(10);
  const [run] = await t.db
    .select({ id: schema.agentRuns.id, messageId: schema.agentRuns.triggerMessageId })
    .from(schema.agentRuns)
    .where(eq(schema.agentRuns.orgId, acme.orgId))
    .limit(1);
  // Removed ones too: their rows keep what they held.
  const machines = await t.db.select({ id: schema.machines.id }).from(schema.machines);
  expect(machines.length).toBeGreaterThan(0);
  for (const path of [
    "/health",
    "/orgs?limit=200",
    `/orgs/${acme.orgId}`,
    `/users/${acme.ownerId}`,
    "/users?q=acme&limit=200",
    `/orgs/${acme.orgId}/members?limit=200`,
    `/orgs/${acme.orgId}/channels?limit=200`,
    `/orgs/${acme.orgId}/agents?limit=200`,
    `/agents/${acme.agentId}`,
    `/resolve?ref=${acme.agentId}`,
    `/orgs/${acme.orgId}/runs?limit=200`,
    `/orgs/${acme.orgId}/runs?groupBy=error`,
    `/orgs/${acme.orgId}/timeline?channelId=${acme.channelId}&limit=200`,
    ...(run ? [`/runs/${run.id}/trace`, `/messages/${run.messageId}/explain`, `/usage?runId=${run.id}`] : []),
    "/jobs?limit=200",
    "/jobs?summary=true",
    `/usage?orgId=${acme.orgId}&groupBy=agent`,
    `/orgs/${acme.orgId}/machines`,
    ...machines.map((m) => `/machines/${m.id}`),
    "/signup",
    "/waitlist",
    "/early-access/invitations?limit=200",
    `/analytics?from=${new Date().toISOString().slice(0, 10)}&to=${new Date().toISOString().slice(0, 10)}`,
  ]) {
    const text = await (await op(path)).text();
    for (const secret of secrets) expect(text).not.toContain(secret);
    expect(text).not.toMatch(/"[^"]*(token|password|secret|hash|cipher|key)[^"]*":/i);
  }
});

test("a workspace's deletion: its hold set and let go in silence, both in its detail, and the three events in the feed", async () => {
  enableOperatorEvents();
  try {
    const [doomed] = await t.db.insert(schema.organizations).values({ name: "Doomed" }).returning();
    if (!doomed) throw new Error("no org");
    const orgId = doomed.id;
    await t.db.insert(schema.organizationMembers).values({ orgId, userId: acme.ownerId, role: "owner" });
    const detail = async () => {
      const { deletion, deletionHold } = await body<{ deletion: unknown; deletionHold: unknown }>(
        await op(`/orgs/${orgId}`),
      );
      return { deletion, deletionHold };
    };
    const app = async (method: "POST" | "DELETE") =>
      owner(
        `/api/app/organizations/${orgId}/deletion`,
        method === "POST" ? { json: { code: await deletionCode(t, owner, orgId) } } : { method },
      );

    expect(await body(await put(`/orgs/${orgId}/deletion-hold`, { held: true, reason: "legal_hold" }))).toEqual({
      held: true,
      heldAt: expect.any(String),
      reason: "legal_hold",
    });
    expect(await detail()).toEqual({
      deletion: null,
      deletionHold: { heldAt: expect.any(String), reason: "legal_hold" },
    });
    expect(await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, orgId))).toEqual([]);

    expect((await app("POST")).status).toBe(202);
    expect(await detail()).toEqual({
      deletion: { dueAt: expect.any(String), requestedAt: expect.any(String), requestedBy: acme.ownerId },
      deletionHold: { heldAt: expect.any(String), reason: "legal_hold" },
    });
    expect((await app("DELETE")).status).toBe(204);
    expect((await detail()).deletionHold).toEqual({ heldAt: expect.any(String), reason: "legal_hold" });
    expect((await app("POST")).status).toBe(202);
    expect(await body(await put(`/orgs/${orgId}/deletion-hold`, { held: false }))).toEqual({
      held: false,
      heldAt: null,
      reason: null,
    });
    await t.db
      .update(schema.organizations)
      .set({ deletionDueAt: new Date(Date.now() - 60_000) })
      .where(eq(schema.organizations.id, orgId));
    expect(await purgeWorkspace({ db: t.db }, orgId)).toBe(true);
    expect((await op(`/orgs/${orgId}`)).status).toBe(404);
    expect((await put(`/orgs/${orgId}/deletion-hold`, { held: true })).status).toBe(404);

    const { events } = await body<{ events: { type: string; orgId: string | null; userId: string | null }[] }>(
      await op("/events?limit=1000"),
    );
    expect(events.filter((e) => e.orgId === orgId).map((e) => [e.type, e.userId])).toEqual([
      ["organization.deletion_requested", acme.ownerId],
      ["organization.deletion_canceled", acme.ownerId],
      ["organization.deletion_requested", acme.ownerId],
      ["organization.deleted", acme.ownerId],
    ]);
  } finally {
    enableOperatorEvents(false);
  }
});

test("analytics: counts in the dates, and one connector's; 401 without the token, 400 for bad dates or keys", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const range = `from=${today}&to=${today}`;
  for (const path of [`/analytics?${range}`, `/analytics/connectors/github?${range}`]) {
    for (const authorization of [null, "Bearer wrong"]) expect((await op(path, authorization)).status).toBe(401);
  }
  const code = async (res: Response) => [res.status, ((await res.json()) as { error: { code: string } }).error.code];
  for (const [from, to] of [
    ["2026-10-31", "2026-10-01"],
    // 401 days, both counted.
    ["2025-10-01", "2026-11-05"],
    ["2026-02-30", "2026-03-01"],
    ["yesterday", today],
  ]) {
    for (const path of ["/analytics", "/analytics/connectors/github"]) {
      expect({ path, from, to, got: await code(await op(`${path}?from=${from}&to=${to}`)) }).toEqual({
        path,
        from,
        to,
        got: [400, "analytics.range"],
      });
    }
  }
  expect((await op("/analytics?from=2025-10-02&to=2026-11-05")).status).toBe(200);
  for (const key of ["GitHub", "-github", "two%20words", "x".repeat(101)]) {
    expect(await code(await op(`/analytics/connectors/${key}?${range}`))).toEqual([400, "invalid_request"]);
  }

  const github = { key: "github", via: "mcp" as const, tool: "get_issue" };
  await countToolCall(t.db, { orgId: acme.orgId, agentId: acme.agentId, connector: github, calls: 2, errors: 1 });
  await countComposio(t.db, { orgId: acme.orgId, toolkit: "gmail", action: "GMAIL_FETCH_EMAILS", executions: 1 });
  const all = await body<Record<string, unknown>>(await op(`/analytics?${range}`));
  expect(all).toMatchObject({
    from: today,
    to: today,
    since: today,
    totals: { calls: 2, errors: 1, approvalsAsked: 0, approvalsGiven: 0, workspaces: 1, agents: 1 },
    days: [{ day: today, via: "mcp", calls: 2, errors: 1, workspaces: 1 }],
    connectorsMore: false,
    composio: { days: [{ day: today, executions: 1, failures: 0, events: 0 }], month: { executions: 1 } },
    product: { keptDays: 90 },
  });
  expect(all.connectors).toContainEqual(
    expect.objectContaining({ connector: "github", label: "GitHub", via: "mcp", calls: 2, workspaces: 1 }),
  );
  expect(all.connectors).toContainEqual(
    expect.objectContaining({ connector: "gmail", via: "composio", calls: 0, executions: 1 }),
  );
  expect(await body(await op(`/analytics/connectors/github?${range}`))).toMatchObject({
    connector: "github",
    label: "GitHub",
    days: [{ day: today, via: "mcp", calls: 2, errors: 1, approvals: 0, executions: 0, events: 0 }],
    tools: [{ via: "mcp", tool: "get_issue", calls: 2, errors: 1, approvals: 0, workspaces: 1 }],
    actions: [],
    orgs: [{ orgId: acme.orgId, via: "mcp", calls: 2, agents: 1, lastDay: today }],
    orgsMore: false,
  });
  expect(await body(await op(`/analytics/connectors/nothing.example.com?${range}`))).toMatchObject({
    days: [],
    tools: [],
    actions: [],
    orgs: [],
  });
});

test("work analytics: fleet-wide and one workspace's; 401 without the token, 400 past 90 days", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const range = `from=${today}&to=${today}`;
  const paths = [`/analytics/work`, `/analytics/work/orgs/${acme.orgId}`];
  for (const path of paths) {
    for (const authorization of [null, "Bearer wrong"])
      expect((await op(`${path}?${range}`, authorization)).status).toBe(401);
    const far = new Date(Date.now() - 90 * 86_400_000).toISOString().slice(0, 10);
    const res = await op(`${path}?from=${far}&to=${today}`);
    expect([res.status, ((await res.json()) as { error: { code: string } }).error.code]).toEqual([
      400,
      "analytics.range",
    ]);
  }
  expect((await op(`/analytics/work/orgs/not-a-uuid?${range}`)).status).toBe(400);

  // Earlier tests here spent tokens too: only what this one adds is counted.
  type OrgWork = { orgId: string; agents: { agentId: string; tokens: { input: number; output: number } }[] };
  const agentTokens = async () =>
    (await body<OrgWork>(await op(`/analytics/work/orgs/${acme.orgId}?${range}`))).agents.find(
      (a) => a.agentId === acme.agentId,
    )?.tokens ?? { input: 0, output: 0 };
  const before = await agentTokens();
  await t.db.insert(schema.usageRecords).values({
    orgId: acme.orgId,
    agentId: acme.agentId,
    provider: "anthropic",
    model: "claude-sonnet-5-5",
    requestedModel: "claude-sonnet-5-5",
    inputTokens: 40,
    outputTokens: 2,
    costNanoUsd: 0,
  });
  const fleet = await body<{ bucket: string; workspaces: { orgId: string }[] }>(await op(`/analytics/work?${range}`));
  expect(fleet.bucket).toBe("hour");
  expect(fleet.workspaces.map((w) => w.orgId)).toContain(acme.orgId);
  const after = await agentTokens();
  expect([after.input - before.input, after.output - before.output]).toEqual([40, 2]);
});

test("a workspace's look (ADR 0193): logo and accent set, kept or cleared, as the system, seen by its members", async () => {
  const READ = "operator-read-token-".padEnd(48, "x");
  const app = createOperatorApp(deps, TOKEN, READ);
  const call = (json: unknown, orgId = acme.orgId, authorization: string | null = BEARER) =>
    app.request(`/api/operator/v1/orgs/${orgId}/look`, {
      method: "PUT",
      headers: { ...(authorization === null ? {} : { authorization }), "content-type": "application/json" },
      body: JSON.stringify(json),
    });
  const refusal = async (res: Response) => [res.status, ((await res.json()) as { error: { code: string } }).error.code];
  const JPEG = Buffer.from([
    0xff, 0xd8, 0xff, 0xe1, 0x00, 0x08, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0xff, 0xda, 0x00, 0x02, 0x01, 0xff, 0xd9,
  ]).toString("base64");
  const seen = async () =>
    (
      (await (await owner("/api/app/me")).json()) as { organizations: { id: string; logo?: string; accent?: string }[] }
    ).organizations
      .filter((o) => o.id === acme.orgId)
      .map((o) => ({ logo: o.logo ?? null, accent: o.accent ?? null }))[0];

  expect(await refusal(await call({ accent: "#7c3aed" }, acme.orgId, null))).toEqual([401, "unauthorized"]);
  expect(await refusal(await call({ accent: "#7c3aed" }, acme.orgId, `Bearer ${READ}`))).toEqual([403, "forbidden"]);
  expect(await refusal(await call({}, "0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b"))).toEqual([404, "not_found"]);
  for (const bad of [{ accent: "purple" }, { logo: { contentType: "image/gif", base64: JPEG } }, { logo: "x" }]) {
    expect({ bad, status: (await call(bad)).status }).toEqual({ bad, status: 400 });
  }
  // Bytes that aren't the declared image: the logo's own refusal, and the accent beside it is left alone.
  const svg = { contentType: "image/png", base64: Buffer.from("<svg/>").toString("base64") };
  expect(await refusal(await call({ accent: "#7c3aed", logo: svg }))).toEqual([400, "logo.type"]);
  expect(await seen()).toEqual({ logo: null, accent: null });

  const both = await body<{ logo: string; accent: string }>(
    await call({ accent: "#F97316", logo: { contentType: "image/jpeg", base64: JPEG } }),
  );
  expect(both).toEqual({ accent: "#f97316", logo: expect.stringContaining(`/api/app/org-logos/${acme.orgId}/`) });
  expect(await seen()).toEqual(both);
  expect((await owner(both.logo)).status).toBe(200);

  // An absent field is left alone; null clears it.
  expect(await body(await call({ accent: null }))).toEqual({ accent: null, logo: both.logo });
  expect(await body(await call({ logo: null }))).toEqual({ accent: null, logo: null });
  expect(await body(await call({}))).toEqual({ accent: null, logo: null });

  const audit = await t.db
    .select({ action: schema.auditLog.action, actorType: schema.auditLog.actorType })
    .from(schema.auditLog)
    .where(eq(schema.auditLog.orgId, acme.orgId))
    .orderBy(schema.auditLog.id);
  expect(audit.filter((a) => a.action.startsWith("organization.logo") || a.action.endsWith("accent_changed"))).toEqual([
    { action: "organization.logo_changed", actorType: "system" },
    { action: "organization.accent_changed", actorType: "system" },
    { action: "organization.accent_changed", actorType: "system" },
    { action: "organization.logo_removed", actorType: "system" },
  ]);
});

test("the OpenAPI document is the committed contract (ADR 0056)", async () => {
  const doc = await body(await op("/openapi.json"));
  const file = Bun.file(`${import.meta.dir}/operator-openapi.json`);
  // After a deliberate change: UPDATE_OPERATOR_OPENAPI=1 bun test apps/server/test/operator.test.ts, then bun run format.
  if (process.env.UPDATE_OPERATOR_OPENAPI === "1") await Bun.write(file, `${JSON.stringify(doc, null, 2)}\n`);
  expect(doc).toEqual(await file.json());
});
