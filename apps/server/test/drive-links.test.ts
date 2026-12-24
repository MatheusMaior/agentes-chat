import { afterEach, beforeEach, expect, test } from "bun:test";
import { resolve } from "node:path";
import { eq, schema } from "@agenteschat/db";
import { runMigration } from "@agenteschat/db/testing";
import { grantScopes, purgeDeletedArtifacts, writeXlsx } from "@agenteschat/engine";
import {
  type Browser,
  browser,
  createTestServer,
  joinByInvitation,
  ORIGIN,
  seedOrg,
  signUp,
  type TestServer,
} from "./harness";

let t: TestServer;
let owner: Browser;
let base: string;
let orgId: string;
let path: string;
let channelId: string;
let agentId: string;
let requested: Record<string, unknown> | undefined;
let lifetime: { minutes?: number; never_expires?: boolean };
const PUBLIC_HOST = "https://files.example.com";
type Link = { id: string; url: string; viewUrl: string; expiresAt: string | null };
type Target = { artifactId: string };
type Inspection = { snapshot: string; link: Link | null; count: number };
beforeEach(async () => {
  requested = undefined;
  lifetime = { minutes: 15 };
  t = await createTestServer({
    env: { DRIVE_PUBLIC_URL: PUBLIC_HOST },
    webDir: resolve(import.meta.dir, "../../web"),
    reply: (req) => {
      if (!requested || JSON.stringify(req.messages.at(-1)?.content).includes("tool_result"))
        return { chunks: ["OK."] };
      return {
        chunks: [],
        toolUses: [
          {
            name: "request_public_link",
            input: {
              ...requested,
              ...lifetime,
              why: "The person asked for a public file URL to send to the publisher.",
            },
          },
        ],
      };
    },
  });
  owner = browser(t);
  await signUp(owner, "owner@example.com");
  ({ orgId, channelId, agentId } = await seedOrg(owner));
  base = `/api/app/organizations/${orgId}`;
  path = `${base}/drive/public-link`;
});
afterEach(() => t.close());

async function file(
  name: string,
  type: string,
  bytes: string | Uint8Array,
  fields: Record<string, string> = {},
  id?: string,
) {
  const form = new FormData();
  form.set("file", new File([typeof bytes === "string" ? bytes : new Uint8Array(bytes)], name, { type }));
  for (const [key, value] of Object.entries(fields)) form.set(key, value);
  const created = await owner(`${base}/artifacts${id ? `/${id}` : ""}/files`, { method: "POST", body: form });
  expect(created.status).toBe(id ? 200 : 201);
  return ((await created.json()) as { id: string }).id;
}
async function posterInFolder() {
  const folder = await owner(`${base}/drive-folders`, { json: { name: "Campaign" } });
  expect(folder.status).toBe(201);
  const { id: folderId } = (await folder.json()) as { id: string };
  const artifactId = await file("poster.png", "image/png", "poster", { folderId });
  return { artifactId, folderId };
}
async function review(target: Target) {
  const r = await owner(`${path}?${new URLSearchParams(target)}`);
  expect(r.status).toBe(200);
  return (await r.json()) as Inspection;
}
async function publish(target: Target, minutes?: number | "never") {
  const { snapshot } = await review(target);
  const r = await owner(path, { json: { ...target, minutes, snapshot } });
  expect(r.status).toBe(201);
  const link = (await r.json()) as Link;
  expect(link.url).toStartWith(`${PUBLIC_HOST}/s/`);
  const short = new URL(link.url).pathname;
  expect(short).toMatch(/^\/s\/[A-Za-z0-9_-]{22}$/);
  const api = short.replace("/s/", "/api/public-drive/");
  expect(link.viewUrl).toBe(`${PUBLIC_HOST}${api}/view`);
  return { ...link, short, api };
}

const day = 24 * 60 * 60 * 1000;
function expectDay(link: Link, started: number) {
  const expires = Date.parse(link.expiresAt ?? "");
  expect(expires).toBeGreaterThanOrEqual(started + day);
  expect(expires).toBeLessThanOrEqual(Date.now() + day);
}

test("24 hours by default. Only an explicit choice removes expiry, and either lifetime can be revoked", async () => {
  const target = { artifactId: await file("poster.png", "image/png", "poster") };
  const { snapshot } = await review(target);
  for (const minutes of [null, 0, -1, "0", "forever", false]) {
    expect((await owner(path, { json: { ...target, snapshot, minutes } })).status).toBe(400);
  }
  const start = Date.now();
  const timed = await publish(target);
  expectDay(timed, start);
  const patch = async (json: Record<string, unknown>) => owner(`${path}/${timed.id}`, { method: "PATCH", json });
  expect((await patch({ minutes: null })).status).toBe(400);
  const permanent = await patch({ minutes: "never" });
  expect(await permanent.json()).toMatchObject({ url: timed.url, viewUrl: timed.viewUrl, expiresAt: null });
  expect((await review(target)).link?.expiresAt).toBeNull();
  await purgeDeletedArtifacts(t.engine.artifacts, new Date(Date.now() + 365 * day));
  expect(await (await t.app.request(timed.api)).json()).toMatchObject({ expiresAt: null });
  expect(await (await t.app.request(`${timed.api}/file.png`)).text()).toBe("poster");
  const renewedAt = Date.now();
  const renewed = (await (await patch({})).json()) as Link;
  expect(renewed.viewUrl).toBe(timed.viewUrl);
  expectDay(renewed, renewedAt);
  const replacement = await publish(target, "never");
  expect(replacement.expiresAt).toBeNull();
  expect((await t.app.request(timed.viewUrl)).status).toBe(404);
  expect((await t.app.request(replacement.viewUrl)).status).toBe(200);
  expect((await owner(`${path}/${replacement.id}`, { method: "DELETE" })).status).toBe(200);
  for (const url of [replacement.viewUrl, replacement.short, `${replacement.api}/file.png`])
    expect((await t.app.request(url)).status).toBe(404);
});

test("without a separate public host, the workspace also serves the viewer and direct JPEG anonymously", async () => {
  delete t.config.DRIVE_PUBLIC_URL;
  const target = { artifactId: await file("cover.jpeg", "image/jpeg", "original") };
  const { snapshot } = await review(target);
  const response = await owner(path, { json: { ...target, snapshot, minutes: 60 } });
  const link = (await response.json()) as Link;
  expect(link.viewUrl).toStartWith(`${ORIGIN}/api/public-drive/`);
  expect(link.url).toStartWith(`${ORIGIN}/s/`);
  const direct = link.viewUrl.replace(/view$/, "file.jpg");
  const head = await t.app.request(direct, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(head.headers.get("content-type")).toBe("image/jpeg");
  expect(head.headers.get("location")).toBeNull();
  expect(head.headers.get("referrer-policy")).toBe("no-referrer");
  expect(await (await t.app.request(direct)).text()).toBe("original");
  expect((await t.app.request(link.viewUrl)).status).toBe(200);
  expect((await t.app.request(link.viewUrl.replace(/view$/, "file.png"))).status).toBe(404);
});

test("a signed-out media consumer can HEAD and seek the exact approved version. Renewal keeps the short URL and revocation ends every read", async () => {
  const artifactId = await file("clip.mp4", "video/mp4", "test-clip");
  const target = { artifactId };
  const { snapshot } = await review(target);
  expect((await owner(path, { json: { ...target, snapshot, minutes: 10081 } })).status).toBe(400);
  expect((await t.app.request(path)).status).toBe(401);
  const { id, url, short, api } = await publish(target);
  expect((await review(target)).link?.url).toBe(url);
  const viewer = await t.app.request(`${api}/view`, { headers: { accept: "text/html" } });
  expect(viewer.status).toBe(200);
  expect(viewer.headers.get("location")).toBeNull();
  expect(viewer.headers.get("cache-control")).toContain("no-store");
  expect(await viewer.text()).toContain("public-drive");
  expect((await t.app.request(`${api}/file.jpg`)).status).toBe(404);
  const range = await t.app.request(`${api}/file.mp4`, { headers: { range: "bytes=2-5" } });
  expect(range.status).toBe(206);
  expect(await range.text()).toBe("st-c");
  const extra = await t.app.request(`${short}/extra`, { headers: { accept: "text/html" } });
  expect(extra.status).toBe(404);
  expect(await extra.text()).not.toContain("root");
  const head = await t.app.request(short, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(head.headers.get("content-length")).toBe("9");
  expect(head.headers.get("content-type")).toBe("video/mp4");
  expect(head.headers.get("location")).toBeNull();
  const read = await t.app.request(short, { headers: { range: "bytes=2-5" } });
  expect(read.status).toBe(206);
  expect(read.headers.get("content-range")).toBe("bytes 2-5/9");
  expect(read.headers.get("content-disposition")).toBe("inline");
  expect(read.headers.get("content-security-policy")).toContain("sandbox allow-same-origin");
  expect(read.headers.get("content-security-policy")).not.toContain("allow-scripts");
  expect(read.headers.get("cache-control")).toContain("no-store");
  expect(await read.text()).toBe("st-c");
  expect(await (await t.app.request(short)).text()).toBe("test-clip");
  const metadata = await (await t.app.request(api)).text();
  for (const secret of [orgId, id, artifactId, "memory://", "revised"]) expect(metadata).not.toContain(secret);
  const key = JSON.parse(metadata).files[0].key;
  expect(await (await t.app.request(`${api}/${key}/content`)).text()).toBe("test-clip");
  const patch = await owner(`${path}/${id}`, { method: "PATCH", json: { minutes: 15 } });
  expect(await patch.json()).toMatchObject({ url });
  expect((await owner(`${path}/${id}`, { method: "DELETE" })).status).toBe(200);
  expect((await review(target)).link).toBeNull();
  for (const url of [short, api, `${api}/view`, `${api}/file.mp4`, `${api}/${key}/content`, `${short}x`])
    expect((await t.app.request(url)).status).toBe(404);
  const expiredPage = await t.app.request(short, { headers: { accept: "text/html" } });
  expect(expiredPage.status).toBe(404);
  expect(await expiredPage.text()).toContain("public-drive");
});

test("a sheet opens in the anonymous viewer with tabs and cells. An expired or unrelated key grants nothing", async () => {
  const bytes = writeXlsx({
    sheets: ["North", "South"].map((name) => ({ name, rows: 1, cols: 1, cells: [{ r: 0, c: 0, v: "Reports" }] })),
  });
  const artifactId = await file(
    "Reports.xlsx",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    bytes,
  );
  const { id, short, api } = await publish({ artifactId });
  await file("revised.csv", "text/csv", "private revision", {}, artifactId);
  expect(new Uint8Array(await (await t.app.request(`${api}/file`)).arrayBuffer())).toEqual(new Uint8Array(bytes));
  const page = await t.app.request(short);
  expect(page.headers.get("content-type")).toContain("text/html");
  expect(await page.text()).toContain("public-drive");
  const data = (await (await t.app.request(api)).json()) as { files: { key: string }[] };
  const key = data.files[0]?.key;
  const preview = await t.app.request(`${api}/${key}/preview`);
  expect(preview.status).toBe(200);
  const text = await preview.text();
  for (const expected of ["North", "South", "Reports"]) expect(text).toContain(expected);
  for (const secret of [orgId, id, artifactId]) expect(text).not.toContain(secret);
  const another = await publish({ artifactId: await file("unsafe.html", "text/html", "<script>alert(1)</script>") });
  expect((await t.app.request(`${another.api}/${key}/content`)).status).toBe(404);
  const other = (await (await t.app.request(another.api)).json()) as { files: { key: string }[] };
  const attachment = await t.app.request(`${another.api}/${other.files[0]?.key}/content`);
  const direct = await t.app.request(`${another.api}/file`);
  expect(direct.headers.get("content-disposition")).toStartWith("attachment;");
  expect(direct.headers.get("content-security-policy")).toContain("sandbox");
  expect((await t.app.request(`${another.api}/file.html`)).status).toBe(404);
  expect(attachment.headers.get("content-disposition")).toStartWith("attachment;");
  expect(attachment.headers.get("content-security-policy")).toContain("sandbox");
  await t.db
    .update(schema.drivePublicLinks)
    .set({ expiresAt: new Date(0) })
    .where(eq(schema.drivePublicLinks.id, id));
  expect((await t.app.request(short)).status).toBe(404);
  expect((await t.app.request(`${api}/view`)).status).toBe(404);
  expect((await t.app.request(`${api}/file`)).status).toBe(404);
  expect((await t.app.request(`${api}/${key}/preview`)).status).toBe(404);
  expect((await owner(`${path}/${id}`, { method: "PATCH", json: { minutes: 60 } })).status).toBe(404);
});

test("even the owner must choose one file to inspect or publish, with no folder or Drive fallback", async () => {
  const { artifactId, folderId } = await posterInFolder();
  const { snapshot, count } = await review({ artifactId });
  expect(count).toBe(1);
  const invalid: Record<string, string>[] = [{}, { folderId }, { artifactId, folderId }, { artifactId: "" }];
  for (const target of invalid) {
    expect((await owner(`${path}?${new URLSearchParams(target)}`)).status).toBe(400);
    expect((await owner(path, { json: { ...target, snapshot, minutes: "never" } })).status).toBe(400);
  }
  expect(await t.db.$count(schema.drivePublicLinks)).toBe(0);
  const other = await file("other.png", "image/png", "other", { folderId });
  expect((await owner(path, { json: { artifactId: other, snapshot } })).status).toBe(409);
  const single = await publish({ artifactId });
  await file("new.png", "image/png", "new", { folderId });
  const listing = (await (await t.app.request(single.api)).json()) as { files: unknown[] };
  expect(listing.files).toHaveLength(1);
  expect(listing).toMatchObject({ single: true, files: [{ name: "poster.png", path: [] }] });
  expect(JSON.stringify(listing)).not.toContain("Campaign");
  expect(await (await t.app.request(single.short)).text()).toBe("poster");
  expect((await owner(`${base}/artifacts/${artifactId}`, { method: "DELETE" })).status).toBe(204);
  expect((await t.app.request(single.short)).status).toBe(404);
  expect((await owner(`${base}/artifacts/${artifactId}/restore`, { json: {} })).status).toBe(200);
  expect((await review({ artifactId })).link).toBeNull();
  expect((await t.app.request(single.short)).status).toBe(404);
});

test("legacy Drive and folder links fail closed before cleanup, even with one item or no expiration", async () => {
  const { artifactId, folderId } = await posterInFolder();
  const { drivePublicLinks: links, drivePublicItems: items } = schema;
  // Reproduce both old targets with valid tokens, a real publisher and an otherwise readable saved item.
  for (const legacyFolder of [null, folderId]) {
    const link = await publish({ artifactId }, legacyFolder ? "never" : 60);
    const { files } = (await (await t.app.request(link.api)).json()) as { files: { key: string }[] };
    const key = files[0]?.key;
    await t.db.update(links).set({ artifactId: null, folderId: legacyFolder }).where(eq(links.id, link.id));
    expect((await owner(`${path}/${link.id}`, { method: "PATCH", json: { minutes: "never" } })).status).toBe(404);
    for (const url of [
      link.short,
      link.api,
      link.viewUrl,
      `${link.api}/file.png`,
      `${link.api}/${key}/content`,
      `${link.api}/${key}/preview`,
    ])
      expect((await t.app.request(url)).status).toBe(404);
    expect((await t.app.request(link.short, { method: "HEAD" })).status).toBe(404);
  }
  const kept = await publish({ artifactId }, "never");
  expect(await t.db.$count(links)).toBe(3);
  expect(await t.db.$count(items)).toBe(3);
  await runMigration(t.db, "revoke_public_drive_collections");
  expect(await t.db.$count(links)).toBe(1);
  expect(await t.db.$count(items)).toBe(1);
  expect((await review({ artifactId })).link?.url).toBe(kept.url);
  expect(await (await t.app.request(kept.short)).text()).toBe("poster");
});

test("an agent cannot ask an administrator to publish the Drive, a folder or a mixed target", async () => {
  await grantScopes(t.db, orgId, agentId, [{ scope: "drive:write", connectionId: null }]);
  const { artifactId: fileId, folderId } = await posterInFolder();
  for (const target of [
    { shared_drive: true },
    { folder_id: folderId },
    { file_id: fileId, shared_drive: true },
    { file_id: fileId, folder_id: folderId },
  ]) {
    requested = target;
    await owner(`${base}/channels/${channelId}/messages`, {
      json: { body: "@dev create a public link to the collection" },
    });
    await t.drain();
  }
  const tool = t.provider.calls
    .flatMap((call) => call.request.tools ?? [])
    .find((tool) => tool.name === "request_public_link");
  expect(tool?.inputSchema.required).toContain("file_id");
  expect(tool?.inputSchema.properties).not.toHaveProperty("folder_id");
  expect(tool?.inputSchema.properties).not.toHaveProperty("shared_drive");
  expect(await t.db.$count(schema.approvals, eq(schema.approvals.tool, "request_public_link"))).toBe(0);
  expect(await t.db.$count(schema.drivePublicLinks)).toBe(0);
});

test("even at never ask, a person must confirm each agent request. Declined and stale snapshots publish nothing", async () => {
  await grantScopes(t.db, orgId, agentId, [{ scope: "drive:write", connectionId: null }]);
  await t.db
    .update(schema.agents)
    .set({ approvalsLevel: "never", approvalsLevelOwn: true })
    .where(eq(schema.agents.id, agentId));
  const artifactId = await file("reel.mp4", "video/mp4", "original");
  requested = { file_id: artifactId };
  const ask = async () => {
    await owner(`${base}/channels/${channelId}/messages`, {
      json: { body: "@dev create a temporary public link to my reel for 15 minutes" },
    });
    await t.drain();
    const { approvals } = (await (await owner(`${base}/approvals?status=pending`)).json()) as {
      approvals: { id: string; params: unknown }[];
    };
    expect(approvals).toHaveLength(1);
    expect(approvals[0]).toMatchObject({
      canDecide: true,
      tool: "request_public_link",
      params: { file_id: artifactId, minutes: 15, snapshot: { count: 1 } },
      // With the asker's own access: someone else is offered "Ask me instead", never the decision.
      approvers: { askerOnly: true },
    });
    expect((await review({ artifactId })).link).toBeNull();
    return approvals[0]?.id;
  };
  const decide = async (id: string | undefined, decision: string) => {
    const res = await owner(`${base}/approvals/${id}/${decision}`, { json: {} });
    expect(res.status).toBe(200);
    await t.drain();
  };
  await decide(await ask(), "refuse");
  expect((await review({ artifactId })).link).toBeNull();
  const stale = await ask();
  await t.db.update(schema.artifacts).set({ title: "A different title" }).where(eq(schema.artifacts.id, artifactId));
  await decide(stale, "approve");
  expect((await review({ artifactId })).link).toBeNull();
  await decide(await ask(), "approve");
  const { link } = await review({ artifactId });
  if (!link) throw new Error("missing approved link");
  const result = JSON.stringify(t.provider.calls.at(-1)?.request.messages);
  expect(result).toContain(link.viewUrl);
  expect(result).toContain(link.viewUrl.replace(/view$/, "file.mp4"));
  expect(await (await t.app.request(new URL(link.url).pathname)).text()).toBe("original");
  expect((await owner(`${path}/${link.id}`, { method: "DELETE" })).status).toBe(200);
  expect((await t.app.request(new URL(link.url).pathname)).status).toBe(404);
});

test("an agent gets an anonymous .jpg and a viewer only after approval of the exact lifetime", async () => {
  await grantScopes(t.db, orgId, agentId, [{ scope: "drive:write", connectionId: null }]);
  const artifactId = await file("cover.jpeg", "image/jpeg", "jpeg bytes");
  requested = { file_id: artifactId };
  for (const permanent of [false, true]) {
    lifetime = permanent ? { never_expires: true } : {};
    await owner(`${base}/channels/${channelId}/messages`, {
      json: { body: `@dev give me a direct public JPEG URL${permanent ? " without expiration" : ""}` },
    });
    await t.drain();
    const { approvals } = (await (await owner(`${base}/approvals?status=pending`)).json()) as {
      approvals: { id: string; detail: string }[];
    };
    expect(approvals).toHaveLength(1);
    const approval = approvals[0];
    if (!approval) throw new Error("missing approval");
    expect(approval).toMatchObject({
      params: { snapshot: { minutes: permanent ? "never" : 1440, name: "cover.jpeg" } },
    });
    expect(approval.detail).toContain(permanent ? "No expiration" : "24 hours");
    expect((await review({ artifactId })).link).toBeNull();
    const start = Date.now();
    expect((await owner(`${base}/approvals/${approval.id}/approve`, { json: {} })).status).toBe(200);
    await t.drain();
    const { link } = await review({ artifactId });
    if (!link) throw new Error("missing approved link");
    if (permanent) expect(link.expiresAt).toBeNull();
    else expectDay(link, start);
    const direct = link.viewUrl.replace(/view$/, "file.jpg");
    const result = JSON.stringify(t.provider.calls.at(-1)?.request.messages);
    expect(result).toContain(link.viewUrl);
    expect(result).toContain(direct);
    expect(result).toContain(link.expiresAt ?? "No expiration");
    expect(await (await t.app.request(direct)).text()).toBe("jpeg bytes");
    expect((await owner(`${path}/${link.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await t.app.request(direct)).status).toBe(404);
  }
});

test("a member can read a shared file without being allowed to publish it, inspect the address or change another workspace's link", async () => {
  const other = await joinByInvitation(t, owner, orgId, "visitor@example.com");
  const otherOrg = await seedOrg(other);
  const artifactId = await file("shared.png", "image/png", "old picture");
  const link = await publish({ artifactId }, "never");
  expect((await other(`${base}/artifacts/${artifactId}`)).status).toBe(200);
  expect((await other(path)).status).toBe(400);
  expect((await other(`${path}?artifactId=${artifactId}`)).status).toBe(403);
  expect((await other(`${path}/${link.id}`, { method: "DELETE" })).status).toBe(403);
  const otherPath = `/api/app/organizations/${otherOrg.orgId}/drive/public-link`;
  expect((await other(`${otherPath}/${link.id}`, { method: "DELETE" })).status).toBe(404);
  expect((await other(`${otherPath}?artifactId=${artifactId}`)).status).toBe(404);
  expect(await (await t.app.request(link.short)).text()).toBe("old picture");
  const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "owner@example.com"));
  if (!user) throw new Error("owner missing");
  await t.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, user.id));
  expect((await t.app.request(link.short)).status).toBe(404);
  expect((await t.app.request(link.api)).status).toBe(404);
  expect((await t.app.request(`${link.api}/view`)).status).toBe(404);
  expect((await t.app.request(`${link.api}/file.png`)).status).toBe(404);
});
