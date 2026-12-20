import { afterEach, expect, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import { browser, createTestServer, joinByInvitation, seedOrg, signUp, type TestServer } from "./harness";

let server: TestServer;
afterEach(async () => server?.close());

async function setup() {
  server = await createTestServer({ env: { ALLOW_SIGNUP: "true" } });
  const owner = browser(server);
  await signUp(owner, "owner@example.com");
  const { orgId } = await seedOrg(owner);
  const endpoint = `/api/app/organizations/${orgId}/wiki/git-sync`;
  const [connection] = await server.db
    .insert(schema.connectorConnections)
    .values({
      orgId,
      connector: "gitlab",
      label: "GitLab",
      authType: "api_key",
      toolPrefix: "gitlab",
      serverUrl: "https://gitlab.com",
    })
    .returning();
  if (!connection) throw new Error("Missing test connection");
  const input = {
    connectionId: connection.id,
    repoPath: "gitlab:acme/team/notes",
    branch: "docs/next",
    directory: "/docs/wiki/",
  };
  const save = (patch: Partial<typeof input> & { intervalMinutes?: number } = {}) =>
    owner(endpoint, { method: "PUT", json: { ...input, ...patch } });
  return { owner, orgId, endpoint, input, save };
}

test("wiki Git settings use the host's own path, preserve pause and reject retargeting or deleting a running sync", async () => {
  const { owner, endpoint, input, save } = await setup();
  expect(await (await owner(endpoint)).json()).toEqual({ sync: null });
  for (const patch of [
    { branch: "HEAD" },
    { branch: "main/" },
    { directory: "../folder" },
    { directory: "docs/.git" },
    { repoPath: "bad?query/name" },
    { repoPath: "github:acme/repo" },
  ]) {
    expect((await save(patch)).status).toBe(400);
  }
  const result = await save();
  expect(result.status).toBe(200);
  const { sync } = (await result.json()) as { sync: { id: string } };
  expect(sync).toMatchObject({
    enabled: true,
    host: "gitlab",
    repoPath: "acme/team/notes",
    directory: "docs/wiki",
    intervalMinutes: 5,
    conflicts: [],
  });
  expect((await save({ branch: "other" })).status).toBe(409);
  expect((await owner(endpoint, { method: "PATCH", json: { enabled: false } })).status).toBe(200);
  expect(await (await save({ intervalMinutes: 15 })).json()).toMatchObject({
    sync: { enabled: false, intervalMinutes: 15 },
  });
  await server.db
    .update(schema.wikiGitSyncs)
    .set({ syncingUntil: new Date(Date.now() + 60_000) })
    .where(eq(schema.wikiGitSyncs.id, sync.id));
  expect((await owner(endpoint, { method: "DELETE" })).status).toBe(409);
  expect((await save()).status).toBe(409);
  await server.db.update(schema.wikiGitSyncs).set({ syncingUntil: null }).where(eq(schema.wikiGitSyncs.id, sync.id));
  expect((await owner(endpoint, { method: "DELETE" })).status).toBe(204);
  expect(await (await owner(endpoint)).json()).toEqual({ sync: null });
  await server.db
    .update(schema.connectorConnections)
    .set({ status: "needs_reconnect" })
    .where(eq(schema.connectorConnections.id, input.connectionId));
  expect((await save()).status).toBe(400);
});

test("a manager cannot connect the wiki to Git during a workspace reset", async () => {
  const { owner, orgId, endpoint, save } = await setup();
  await server.db
    .update(schema.organizations)
    .set({ resetRequestedAt: new Date() })
    .where(eq(schema.organizations.id, orgId));
  const response = await save();
  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ error: { code: "org.resetting", params: { name: "Acme" } } });
  expect(await (await owner(endpoint)).json()).toEqual({ sync: null });
});

test("a wiki editor without connector management cannot read or resolve a conflict or use the sync endpoints", async () => {
  const { owner, orgId, endpoint, input, save } = await setup();
  const member = await joinByInvitation(server, owner, orgId, "editor@example.com");
  expect((await save()).status).toBe(200);
  const create = await member(`/api/app/organizations/${orgId}/wiki/pages`, {
    json: { title: "Handbook", body: "Wiki text" },
  });
  expect(create.status).toBe(201);
  for (const [path, method, json] of [
    ["", "GET", undefined],
    ["", "PUT", input],
    ["", "PATCH", { enabled: false }],
    ["/run", "POST", {}],
    [`/conflicts/${crypto.randomUUID()}`, "GET", undefined],
    [`/conflicts/${crypto.randomUUID()}`, "POST", { choice: "git", revision: "a".repeat(64) }],
    ["", "DELETE", undefined],
  ] as const) {
    expect((await member(endpoint + path, { method, json })).status).toBe(403);
  }
});

test("only a selected conflict returns texts, and the API requires the version actually reviewed", async () => {
  const { owner, orgId, endpoint, save } = await setup();
  const { sync } = (await (await save()).json()) as { sync: { id: string } };
  const created = await owner(`/api/app/organizations/${orgId}/wiki/pages`, {
    json: { title: "Intro", body: "Workspace" },
  });
  expect(created.status).toBe(201);
  const [page] = await server.db.select().from(schema.wikiPages).where(eq(schema.wikiPages.orgId, orgId));
  if (!page) throw new Error("Missing page");
  const [file] = await server.db
    .insert(schema.wikiGitSyncFiles)
    .values({
      orgId,
      syncId: sync.id,
      pageId: page.id,
      filePath: "intro.md",
      commonBody: "previous",
      conflictBase: "previous",
      conflictRemote: "Repository",
      conflictKind: "content",
      conflictAt: new Date(),
    })
    .returning();
  if (!file) throw new Error("Missing conflict");
  const url = `${endpoint}/conflicts/${file.id}`;
  const listed = await owner(endpoint);
  expect(await listed.text()).not.toContain("Repository");
  const detail = (await (await owner(url)).json()) as { revision: string };
  expect(detail).toMatchObject({ wikiBody: "Workspace", gitBody: "Repository", baseBody: "previous" });
  expect((await owner(url, { json: { choice: "git" } })).status).toBe(400);
  expect((await owner(url, { json: { choice: "git", revision: "0".repeat(64) } })).status).toBe(409);
  const resolved = await owner(url, { json: { choice: "merge", revision: detail.revision, body: "Combined" } });
  expect(resolved.status).toBe(200);
  expect(await resolved.json()).toMatchObject({ sync: { conflicts: [], pendingCount: 1 } });
  expect((await owner(url)).status).toBe(404);
});
