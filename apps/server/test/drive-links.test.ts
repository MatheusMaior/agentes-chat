import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { eq, schema, sql } from "@agenteschat/db";
import { runMigration } from "@agenteschat/db/testing";
import {
  grantScopes,
  purgeDeletedArtifacts,
  putHost,
  setRestrictionNotices,
  writePptx,
  writeXlsx,
} from "@agenteschat/engine";
import { Hono } from "hono";
import { createLogger } from "../src/logger";
import { createOperatorApp } from "../src/operator/app";
import { contentHostGate } from "../src/routes/drive-links";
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
/** What the judge reads in the person's words: that they asked for the link, or nothing. */
let asked: boolean;
const PUBLIC_HOST = "https://files.example.com";
type Link = { id: string; url: string; viewUrl: string; expiresAt: string | null };
type Target = { artifactId: string };
type Inspection = { snapshot: string; link: Link | null; count: number; ended: { reason: string } | null };
async function start(webDir?: string) {
  t = await createTestServer({
    env: {
      DRIVE_PUBLIC_URL: PUBLIC_HOST,
      CONTENT_REPORT_EMAIL: "abuse@example.com",
      ASKED_MEANS_APPROVED: "true",
    },
    webDir,
    judge: (kind, question) =>
      kind !== "asked_for_link"
        ? undefined
        : { probabilities: { [question === "lasts" ? "unsaid" : asked ? "yes" : "no"]: 0.9 } },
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
}
beforeEach(async () => {
  requested = undefined;
  lifetime = { minutes: 15 };
  asked = false;
  await start(resolve(import.meta.dir, "../../web"));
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

/** A visitor's request on the public host: a path, or the whole address. */
const visit = (address: string, init?: RequestInit) => t.app.request(new URL(address, PUBLIC_HOST).href, init);
/** A person's browser opening an address, and the same browser loading it into a page. */
const NAVIGATES = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", accept: "text/html,*/*" };
/** The same with no Sec-Fetch headers, as on an http address. */
const OLD_BROWSER = { accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" };
const EMBEDS = { "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image", accept: "image/avif,image/webp,*/*" };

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
  expect(await (await visit(timed.api)).json()).toMatchObject({ expiresAt: null });
  expect(await (await visit(`${timed.api}/file.png`)).text()).toBe("poster");
  const renewedAt = Date.now();
  const renewed = (await (await patch({})).json()) as Link;
  expect(renewed.viewUrl).toBe(timed.viewUrl);
  expectDay(renewed, renewedAt);
  const replacement = await publish(target, "never");
  expect(replacement.expiresAt).toBeNull();
  expect((await visit(timed.viewUrl)).status).toBe(404);
  expect((await visit(replacement.viewUrl)).status).toBe(200);
  expect((await owner(`${path}/${replacement.id}`, { method: "DELETE" })).status).toBe(200);
  for (const url of [replacement.viewUrl, replacement.short, `${replacement.api}/file.png`])
    expect((await visit(url)).status).toBe(404);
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
  // Report works there too, on the app's own address.
  expect((await t.app.request("/report")).status).toBe(200);
  const sent = await owner("/report", { json: { link: link.url, reason: "illegal" } });
  expect(sent.status).toBe(204);
  await t.drain();
  const mail = t.email.sent.find((m) => m.to.includes("abuse@example.com"));
  expect(mail?.text).toContain(`Link: ${link.url}\n`);
  // A visitor's limit holds there as on an address of its own.
  let last = 0;
  for (let i = 0; i < 300; i++) last = (await t.app.request("/s/short")).status;
  expect(last).toBe(429);
});

test("a registered host's links name it in the notice, and take reports", async () => {
  delete t.config.DRIVE_PUBLIC_URL;
  const host = "app.northwind.example";
  await putHost({ db: t.db, blobs: t.adapters.platformBlobs }, new Set(), host, { name: "Northwind Studio" });
  const artifactId = await file("poster.png", "image/png", "poster");
  const { snapshot } = await review({ artifactId });
  const link = (await (await owner(path, { json: { artifactId, snapshot } })).json()) as Link;
  const at = (address: string, init: RequestInit = {}) =>
    t.app.request(address, { ...init, headers: { host, ...init.headers } });
  const { pathname } = new URL(link.url);
  const html = await (await at(pathname, { headers: NAVIGATES })).text();
  expect(html).toContain('data-product="Northwind Studio"');
  expect(html).toContain("Not verified by Northwind Studio.");
  const send = (origin: string) =>
    at("/report", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: JSON.stringify({ link: link.url, reason: "other" }),
    });
  expect((await send("https://app.contoso.example")).status).toBe(403);
  expect((await send(`https://${host}`)).status).toBe(204);
});

test("a signed-out media consumer can HEAD and seek the exact approved version. Renewal keeps the short URL and revocation ends every read", async () => {
  const artifactId = await file("clip.mp4", "video/mp4", "test-clip");
  const target = { artifactId };
  const { snapshot } = await review(target);
  expect((await owner(path, { json: { ...target, snapshot, minutes: 10081 } })).status).toBe(400);
  expect((await t.app.request(path)).status).toBe(401);
  const { id, url, short, api } = await publish(target);
  expect((await review(target)).link?.url).toBe(url);
  const viewer = await visit(`${api}/view`, { headers: { accept: "text/html" } });
  expect(viewer.status).toBe(200);
  expect(viewer.headers.get("location")).toBeNull();
  expect(viewer.headers.get("cache-control")).toContain("no-store");
  expect(await viewer.text()).toContain("public-drive");
  expect((await visit(`${api}/file.jpg`)).status).toBe(404);
  const range = await visit(`${api}/file.mp4`, { headers: { range: "bytes=2-5" } });
  expect(range.status).toBe(206);
  expect(await range.text()).toBe("st-c");
  const extra = await visit(`${short}/extra`, { headers: { accept: "text/html" } });
  expect(extra.status).toBe(404);
  expect(await extra.text()).not.toContain("root");
  const head = await visit(short, { method: "HEAD" });
  expect(head.status).toBe(200);
  expect(head.headers.get("content-length")).toBe("9");
  expect(head.headers.get("content-type")).toBe("video/mp4");
  expect(head.headers.get("location")).toBeNull();
  const read = await visit(short, { headers: { range: "bytes=2-5" } });
  expect(read.status).toBe(206);
  expect(read.headers.get("content-range")).toBe("bytes 2-5/9");
  expect(read.headers.get("content-disposition")).toBe("inline");
  expect(read.headers.get("content-security-policy")).toContain("sandbox allow-same-origin");
  expect(read.headers.get("content-security-policy")).not.toContain("allow-scripts");
  expect(read.headers.get("cache-control")).toContain("no-store");
  expect(await read.text()).toBe("st-c");
  expect(await (await visit(short)).text()).toBe("test-clip");
  const metadata = await (await visit(api)).text();
  for (const secret of [orgId, id, artifactId, "memory://", "revised"]) expect(metadata).not.toContain(secret);
  const key = JSON.parse(metadata).files[0].key;
  expect(await (await visit(`${api}/${key}/content`)).text()).toBe("test-clip");
  const patch = await owner(`${path}/${id}`, { method: "PATCH", json: { minutes: 15 } });
  expect(await patch.json()).toMatchObject({ url });
  expect((await owner(`${path}/${id}`, { method: "DELETE" })).status).toBe(200);
  expect((await review(target)).link).toBeNull();
  for (const url of [short, api, `${api}/view`, `${api}/file.mp4`, `${api}/${key}/content`, `${short}x`])
    expect((await visit(url)).status).toBe(404);
  const revokedPage = await visit(short, { headers: OLD_BROWSER });
  expect(revokedPage.status).toBe(404);
  expect(await revokedPage.text()).toContain("public-drive");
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
  expect(new Uint8Array(await (await visit(`${api}/file`)).arrayBuffer())).toEqual(new Uint8Array(bytes));
  const page = await visit(short);
  expect(page.headers.get("content-type")).toContain("text/html");
  expect(await page.text()).toContain("public-drive");
  const data = (await (await visit(api)).json()) as { files: { key: string }[] };
  const key = data.files[0]?.key;
  const preview = await visit(`${api}/${key}/preview`);
  expect(preview.status).toBe(200);
  const text = await preview.text();
  for (const expected of ["North", "South", "Reports"]) expect(text).toContain(expected);
  for (const secret of [orgId, id, artifactId]) expect(text).not.toContain(secret);
  const another = await publish({ artifactId: await file("unsafe.html", "text/html", "<script>alert(1)</script>") });
  expect((await visit(`${another.api}/${key}/content`)).status).toBe(404);
  const other = (await (await visit(another.api)).json()) as { files: { key: string }[] };
  const attachment = await visit(`${another.api}/${other.files[0]?.key}/content`);
  const direct = await visit(`${another.api}/file`);
  expect(direct.headers.get("content-disposition")).toStartWith("attachment;");
  expect(direct.headers.get("content-security-policy")).toContain("sandbox");
  expect((await visit(`${another.api}/file.html`)).status).toBe(404);
  expect(attachment.headers.get("content-disposition")).toStartWith("attachment;");
  expect(attachment.headers.get("content-security-policy")).toContain("sandbox");
  await t.db
    .update(schema.drivePublicLinks)
    .set({ expiresAt: new Date(0) })
    .where(eq(schema.drivePublicLinks.id, id));
  expect((await visit(short)).status).toBe(404);
  expect((await visit(`${api}/view`)).status).toBe(404);
  expect((await visit(`${api}/file`)).status).toBe(404);
  expect((await visit(`${api}/${key}/preview`)).status).toBe(404);
  expect((await owner(`${path}/${id}`, { method: "PATCH", json: { minutes: 60 } })).status).toBe(404);
});

test("a letter the server reads out opens in the anonymous viewer as a page, its markup as text", async () => {
  const artifactId = await file("letter.rtf", "application/rtf", "{\\rtf1 Dear Ana, <b>hello</b>}");
  const { api } = await publish({ artifactId });
  const data = (await (await visit(api)).json()) as { files: { key: string; preview: boolean }[] };
  expect(data.files[0]?.preview).toBe(true);
  const preview = await (await visit(`${api}/${data.files[0]?.key}/preview`)).json();
  expect(preview).toMatchObject({ kind: "document" });
  expect((preview as { html: string }).html).toContain("Dear Ana, &lt;b&gt;hello&lt;/b&gt;");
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
  const listing = (await (await visit(single.api)).json()) as { files: unknown[] };
  expect(listing.files).toHaveLength(1);
  expect(listing).toMatchObject({ single: true, files: [{ name: "poster.png", path: [] }] });
  expect(JSON.stringify(listing)).not.toContain("Campaign");
  expect(await (await visit(single.short)).text()).toBe("poster");
  expect((await owner(`${base}/artifacts/${artifactId}`, { method: "DELETE" })).status).toBe(204);
  expect((await visit(single.short)).status).toBe(404);
  expect((await owner(`${base}/artifacts/${artifactId}/restore`, { json: {} })).status).toBe(200);
  expect((await review({ artifactId })).link).toBeNull();
  expect((await visit(single.short)).status).toBe(404);
});

test("legacy Drive and folder links fail closed before cleanup, even with one item or no expiration", async () => {
  const { artifactId, folderId } = await posterInFolder();
  const { drivePublicLinks: links, drivePublicItems: items } = schema;
  // Reproduce both old targets with valid tokens, a real publisher and an otherwise readable saved item.
  for (const legacyFolder of [null, folderId]) {
    const link = await publish({ artifactId }, legacyFolder ? "never" : 60);
    const { files } = (await (await visit(link.api)).json()) as { files: { key: string }[] };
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
      expect((await visit(url)).status).toBe(404);
    expect((await visit(link.short, { method: "HEAD" })).status).toBe(404);
  }
  const kept = await publish({ artifactId }, "never");
  expect(await t.db.$count(links)).toBe(3);
  expect(await t.db.$count(items)).toBe(3);
  await runMigration(t.db, "revoke_public_drive_collections");
  expect(await t.db.$count(links)).toBe(1);
  expect(await t.db.$count(items)).toBe(1);
  expect((await review({ artifactId })).link?.url).toBe(kept.url);
  expect(await (await visit(kept.short)).text()).toBe("poster");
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
  expect(await (await visit(new URL(link.url).pathname)).text()).toBe("original");
  expect((await owner(`${path}/${link.id}`, { method: "DELETE" })).status).toBe(200);
  expect((await visit(new URL(link.url).pathname)).status).toBe(404);
});

test("asked for by name, even at never ask, the link is made at once, on the separate public host", async () => {
  await grantScopes(t.db, orgId, agentId, [{ scope: "drive:write", connectionId: null }]);
  await t.db
    .update(schema.agents)
    .set({ approvalsLevel: "never", approvalsLevelOwn: true })
    .where(eq(schema.agents.id, agentId));
  const artifactId = await file("cover.jpeg", "image/jpeg", "jpeg bytes");
  requested = { file_id: artifactId };
  lifetime = {};
  asked = true;
  const start = Date.now();
  await owner(`${base}/channels/${channelId}/messages`, {
    json: { body: "@dev give me a public link to the cover, for the printer" },
  });
  await t.drain();
  expect(await t.db.$count(schema.approvals)).toBe(0);
  const { link } = await review({ artifactId });
  if (!link) throw new Error("missing link");
  expectDay(link, start);
  expect(link.viewUrl).toStartWith(`${PUBLIC_HOST}/api/public-drive/`);
  const result = JSON.stringify(t.provider.calls.at(-1)?.request.messages);
  expect(result).toContain(link.viewUrl);
  const direct = link.viewUrl.replace(/view$/, "file.jpg");
  expect(result).toContain(direct);
  expect(await (await visit(direct)).text()).toBe("jpeg bytes");
  // Turned off in Share, it is gone.
  expect((await owner(`${path}/${link.id}`, { method: "DELETE" })).status).toBe(200);
  expect((await visit(direct)).status).toBe(404);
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
    expect(await (await visit(direct)).text()).toBe("jpeg bytes");
    expect((await owner(`${path}/${link.id}`, { method: "DELETE" })).status).toBe(200);
    expect((await visit(direct)).status).toBe(404);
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
  expect(await (await visit(link.short)).text()).toBe("old picture");
  const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "owner@example.com"));
  if (!user) throw new Error("owner missing");
  await t.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, user.id));
  expect((await visit(link.short)).status).toBe(404);
  expect((await visit(link.api)).status).toBe(404);
  expect((await visit(`${link.api}/view`)).status).toBe(404);
  expect((await visit(`${link.api}/file.png`)).status).toBe(404);
});

test("any other name sends a public link to the content address, keeping its path and query, and never the bytes", async () => {
  const { short, api } = await publish({ artifactId: await file("poster.png", "image/png", "poster") });
  for (const host of ["localhost:3000", "app.northwind.example", "files.example.com.evil.example"])
    for (const address of [short, `${api}/file.png?a=1&b=%2F`, `${api}/view`, "/s/anything"])
      for (const method of ["GET", "HEAD"]) {
        const sent = await t.app.request(address, { method, headers: { host, "x-forwarded-host": "evil.example" } });
        expect(sent.status).toBe(307);
        expect(sent.headers.get("location")).toBe(`${PUBLIC_HOST}${address}`);
        expect(sent.headers.get("cache-control")).toContain("no-store");
        expect(await sent.text()).toBe("");
      }
});

test("the content address answers public links alone, however its name is written, and no socket opens there", async () => {
  const { short } = await publish({ artifactId: await file("poster.png", "image/png", "poster") });
  const cookie = { cookie: "better-auth.session_token=x" };
  for (const host of ["files.example.com", "FILES.example.com", "files.example.com..", "files.example.com:8443"]) {
    const at = (address: string, init: RequestInit = {}) =>
      t.app.request(address, { ...init, headers: { host, ...cookie, ...init.headers } });
    for (const address of [
      "/index.html",
      "/login",
      "/api/health",
      "/api/instance",
      "/api/app/me",
      "/api/auth/get-session",
      "/api/openapi.json",
      "/api/ws",
      "/mcp",
      "/install",
      "/sw.js",
      "/public-drive.html",
      "/api/public-drive",
      "/api/public-drive/a/b/c/d",
      "/assets/../index.html",
      "/s",
    ]) {
      const refused = await at(address, { headers: NAVIGATES });
      expect([address, refused.status, await refused.text()]).toEqual([address, 404, "Not found"]);
      expect(refused.headers.get("set-cookie")).toBeNull();
    }
    expect((await at("/api/auth/sign-in/email", { method: "POST", body: "{}" })).status).toBe(404);
    expect((await at(short, { method: "POST" })).status).toBe(404);
    expect(await (await at(short)).text()).toBe("poster");
    expect(await (await at("/robots.txt")).text()).toBe("User-agent: *\nDisallow: /\n");
    const home = await at("/");
    expect(home.status).toBe(200);
    expect(home.headers.get("set-cookie")).toBeNull();
    const socket = await t.realtime.fetch(
      new Request(`http://localhost/api/ws?orgId=${orgId}`, { headers: { host, upgrade: "websocket", ...cookie } }),
      { upgrade: () => expect.unreachable("no socket on the content address") } as never,
      (r) => t.app.fetch(r),
    );
    expect(socket?.status).toBe(404);
  }
  // Nor under a Host nobody can read, such as two of them joined.
  const joined = { host: "files.example.com, app.example.com" };
  for (const address of ["/login", "/api/health", "/api/auth/get-session"])
    expect((await t.app.request(address, { headers: joined })).status).toBe(404);
  // A dot at the end of the setting's own name changes nothing.
  t.config.DRIVE_PUBLIC_URL = `${PUBLIC_HOST}.`;
  for (const host of ["files.example.com", "files.example.com."]) {
    expect(await (await t.app.request(short, { headers: { host } })).text()).toBe("poster");
    expect((await t.app.request("/api/health", { headers: { host } })).status).toBe(404);
  }
  t.config.DRIVE_PUBLIC_URL = `${ORIGIN.replace("localhost", "localhost.")}`;
  expect((await t.app.request("/api/health")).status).toBe(200);
  t.config.DRIVE_PUBLIC_URL = PUBLIC_HOST;
  // The app's own address keeps its pages and never the content address's.
  expect((await t.app.request("/api/health")).status).toBe(200);
  expect(await (await t.app.request("/robots.txt")).text()).not.toContain("Disallow");
  expect((await t.app.request("/report", { method: "POST" })).status).toBe(404);
});

test("nothing answers at a name under the content address, but the app's own addresses there still open", async () => {
  const { short } = await publish({ artifactId: await file("poster.png", "image/png", "poster") });
  const status = async (host: string, address: string, init: RequestInit = {}) =>
    (await t.app.request(address, { ...init, headers: { host, ...NAVIGATES, ...init.headers } })).status;
  const socket = async (host: string) => {
    let opened = false;
    const answer = await t.realtime.fetch(
      new Request(`http://localhost/api/ws?orgId=${orgId}`, { headers: { host, upgrade: "websocket" } }),
      { upgrade: () => (opened = true) } as never,
      (r) => t.app.fetch(r),
    );
    return opened ? "opened" : answer?.status;
  };
  for (const host of ["www.files.example.com", "A.B.Files.example.com.", "x.files.example.com:8443"]) {
    for (const address of ["/", "/login", "/api/health", "/api/auth/get-session", "/robots.txt", "/report", short])
      expect([host, address, await status(host, address)]).toEqual([host, address, 404]);
    expect(await status(host, "/api/auth/sign-in/email", { method: "POST", body: "{}" })).toBe(404);
    expect(await socket(host)).toBe(404);
  }
  // A name that only ends alike is another one.
  expect(await status("otherfiles.example.com", "/api/health")).toBe(200);
  // The app and its site under the same domain as the content address.
  t.config.DRIVE_PUBLIC_URL = "https://example.com";
  t.config.PUBLIC_URL = "https://chat.example.com";
  t.config.EXTRA_TRUSTED_ORIGINS = ["https://team.example.com"];
  t.config.LANDING_URL = "https://www.example.com";
  for (const host of ["chat.example.com", "team.example.com", "www.example.com"]) {
    expect([host, await status(host, "/api/health")]).toEqual([host, 200]);
    expect(await status(host, short)).toBe(307);
  }
  expect(await status("other.example.com", "/api/health")).toBe(404);
  expect(await status("example.com", "/api/health")).toBe(404);
});

test("every request to the content address counts once to its visitor's limit, the built files to one of their own", async () => {
  const { short } = await publish({ artifactId: await file("poster.png", "image/png", "poster") });
  const paths = ["/", "/robots.txt", "/report", "/login", "/s/a/b", "/api/public-drive/a/b/c/d"];
  const status = async (address: string, init?: RequestInit) => (await visit(address, init)).status;
  for (let i = 0; i < 299; i++) expect(await status(paths[i % paths.length] ?? "/")).not.toBe(429);
  expect(await status(short)).toBe(200);
  for (const address of [...paths, short]) expect([address, await status(address)]).toEqual([address, 429]);
  expect(await status("/report", { method: "POST" })).toBe(429);
  expect((await visit("/")).headers.get("x-robots-tag")).toContain("noindex");
  for (let i = 0; i < 300; i++) expect(await status("/assets/gone.js")).toBe(404);
  expect(await status("/assets/gone.js")).toBe(429);
  expect(await status("/", { headers: { "x-forwarded-for": "203.0.113.9" } })).toBe(200);
});

/** The gate alone, with what it wrote to the log. */
function loggedGate() {
  const warned: unknown[] = [];
  const log = { warn: (_message: string, fields: unknown) => warned.push(fields) };
  const deps = { config: t.config, db: t.db, adapters: t.adapters, log };
  const gate = new Hono().use("*", contentHostGate(deps as unknown as Parameters<typeof contentHostGate>[0]));
  const open = async (host: string) =>
    expect((await gate.request("/s/anything", { headers: { host } })).status).toBe(307);
  return { warned, open };
}

test("the log says once that the proxy seems to hide the visitor's Host, never for a name of the server's", async () => {
  t.config.LANDING_URL = "https://www.example.com";
  await putHost({ db: t.db, blobs: t.adapters.platformBlobs }, new Set(), "app.northwind.example", { name: "N" });
  const { warned, open } = loggedGate();
  for (const host of ["localhost:3000", "localhost", "www.example.com", "app.northwind.example"]) await open(host);
  expect(warned).toEqual([]);
  for (let i = 0; i < 3; i++) await open("127.0.0.1:3000");
  expect(warned).toEqual([{ host: "127.0.0.1:3000" }]);
});

test("where the app shares the content address's name, a Host that lost its port is one of those", async () => {
  t.config.DRIVE_PUBLIC_URL = "https://localhost:8443";
  const { warned, open } = loggedGate();
  await open("localhost:3000");
  expect(warned).toEqual([]);
  await open("localhost");
  expect(warned).toEqual([{ host: "localhost" }]);
});

test("of the built app, the content address serves the scripts and styles alone", async () => {
  const webDir = await mkdtemp(join(tmpdir(), "content-host-"));
  await Bun.write(join(webDir, "index.html"), "<!doctype html><html>the app</html>");
  await Bun.write(join(webDir, "sw.js"), "worker");
  await Bun.write(join(webDir, "assets/viewer.js"), "viewer");
  await Bun.write(
    join(webDir, "public-drive.html"),
    await Bun.file(resolve(import.meta.dir, "../../web/public-drive.html")).text(),
  );
  const built = await createTestServer({ env: { DRIVE_PUBLIC_URL: PUBLIC_HOST }, webDir });
  try {
    const get = async (address: string) => {
      const res = await built.app.request(`${PUBLIC_HOST}${address}`);
      return [res.status, await res.text()];
    };
    expect(await get("/assets/viewer.js")).toEqual([200, "viewer"]);
    for (const address of ["/assets/viewer.js", "/assets/gone.js"])
      expect((await built.app.request(`${PUBLIC_HOST}${address}`)).headers.get("x-robots-tag")).toContain("noindex");
    for (const address of ["/assets/gone.js", "/index.html", "/sw.js", "/login", "/org/x", "/report"])
      expect(await get(address)).toEqual([404, "Not found"]);
    expect((await get("/"))[1]).toContain("<title>agentes.chat</title>");
    expect(await (await built.app.request("/")).text()).toContain("the app");
  } finally {
    await built.close();
    await rm(webDir, { recursive: true });
  }
});

test("DRIVE_PUBLIC_URL on one of the app's own addresses locks nobody out of it", async () => {
  t.config.DRIVE_PUBLIC_URL = ORIGIN;
  const artifactId = await file("poster.png", "image/png", "poster");
  const { snapshot } = await review({ artifactId });
  const link = (await (await owner(path, { json: { artifactId, snapshot } })).json()) as Link;
  expect(link.url).toStartWith(`${ORIGIN}/s/`);
  expect(await (await t.app.request(new URL(link.url).pathname)).text()).toBe("poster");
  expect((await t.app.request("/api/health")).status).toBe(200);
});

test("a person opening a picture's address gets its page with the notice, everything else its bytes", async () => {
  const artifactId = await file("poster <b>.png", "image/png", "poster");
  const { short, api } = await publish({ artifactId });
  const code = short.slice(3);
  const { files } = (await (await visit(api)).json()) as { files: { key: string }[] };
  const content = `${api}/${files[0]?.key}/content`;
  for (const address of [short, `${api}/file.png`, content, `${api}/view`, api]) {
    for (const headers of [NAVIGATES, OLD_BROWSER]) {
      const opened = await visit(address, { headers: { ...headers, "accept-language": "pt-BR" } });
      expect(opened.status).toBe(200);
      expect(opened.headers.get("vary")).toContain("sec-fetch-mode");
      const html = await opened.text();
      expect(html).toContain('<html lang="pt-BR" data-product="agentes.chat" data-report>');
      expect(html).toContain("<title>poster &lt;b&gt;.png</title>");
      expect(html).toContain("Feito por um usuário ou agente. Não verificado pelo agentes.chat.");
      expect(html).toContain(`href="/report#${code}">Denunciar</a>`);
    }
  }
  // Drawn again in its place by the viewer: the same words as apps/web/test/public-drive.test.tsx.
  expect(await (await visit(short, { headers: NAVIGATES })).text()).toContain(
    `<div role="note" class="ac-notice ac-actline ac-notice--warn public-drive__notice"><p class="ac-notice__text"><span>Made by a user or an agent. Not verified by agentes.chat. <a class="ac-link public-drive__report" href="/report#${code}">Report</a></span></p></div>`,
  );
  for (const address of [short, `${api}/file.png`, content])
    for (const headers of [
      EMBEDS,
      { accept: "*/*" },
      undefined,
      { ...NAVIGATES, "sec-fetch-dest": "iframe" },
      // Programs that fetch a file and name web pages among all they take.
      { accept: "text/html, image/gif, image/jpeg, *; q=.2, */*; q=.2" },
      { accept: "text/markdown, text/html, */*" },
    ]) {
      const read = await visit(address, { headers });
      expect(read.headers.get("content-type")).toBe("image/png");
      expect(await read.text()).toBe("poster");
    }
  // Safari's player asks for ranges with neither header saying what for.
  const part = await visit(short, { headers: { range: "bytes=0-2", accept: "*/*" } });
  expect([part.status, await part.text()]).toEqual([206, "pos"]);
  const saved = await visit(`${content}?download`, { headers: NAVIGATES });
  expect(saved.headers.get("content-disposition")).toStartWith("attachment;");
  expect(await saved.text()).toBe("poster");
  const gone = await visit(`${api}/file.jpg`, { headers: NAVIGATES });
  expect(gone.status).toBe(404);
  expect(await gone.text()).toContain("<title>This link is unavailable</title>");
});

test("the page's one inline script, its theme, runs by its hash alone", async () => {
  const { short } = await publish({ artifactId: await file("notes.txt", "text/plain", "words") });
  const page = await visit(short, { headers: NAVIGATES });
  const scripts = (await page.text())
    .split("<script>")
    .slice(1)
    .map((after) => after.split("</script>")[0] ?? "");
  expect(scripts).toHaveLength(1);
  expect(scripts[0]).toContain("prefers-color-scheme: dark");
  const hash = new Bun.CryptoHasher("sha256").update(scripts[0] ?? "").digest("base64");
  expect(page.headers.get("content-security-policy")).toContain(`script-src 'self' 'sha256-${hash}';`);
});

test("a server without the built app sends a picture's bytes to a browser too, never a missing page", async () => {
  await t.close();
  await start();
  const { short, api } = await publish({ artifactId: await file("poster.png", "image/png", "poster") });
  for (const address of [short, `${api}/file.png`]) {
    const opened = await visit(address, { headers: NAVIGATES });
    expect([opened.status, await opened.text()]).toEqual([200, "poster"]);
  }
  expect((await visit(api, { headers: NAVIGATES })).headers.get("content-type")).toContain("application/json");
});

test("a page that can't open its link offers Report only while the link can still be reported", async () => {
  const target = { artifactId: await file("poster.png", "image/png", "poster") };
  const { id, short } = await publish(target);
  await t.db.update(schema.drivePublicLinks).set({ expiresAt: new Date(0) });
  const opened = async (address: string) => {
    const page = await visit(address, { headers: NAVIGATES });
    expect(page.status).toBe(404);
    return page.text();
  };
  expect(await opened(short)).toContain(`href="/report#${short.slice(3)}"`);
  await t.db.delete(schema.drivePublicLinks).where(eq(schema.drivePublicLinks.id, id));
  for (const address of [short, "/s/short"]) {
    const html = await opened(address);
    expect(html).toContain("Not verified by agentes.chat.");
    expect(html).not.toContain("/report");
    expect(html).not.toContain("data-report");
  }
});

test("a presentation's pictures reach the anonymous viewer inside its preview", async () => {
  const png = Uint8Array.from(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  );
  const pptx = await writePptx(
    {
      theme: "sky",
      w: 1920,
      h: 1080,
      slides: [
        {
          id: "s1",
          index: 0,
          layout: "blank",
          notes: "",
          elements: [{ id: "e1", type: "image", x: 0, y: 0, w: 100, h: 100, z: "0", asset: "p1" }],
        },
      ],
    },
    async () => ({ bytes: png, type: "image/png" }),
  );
  const type = "application/vnd.openxmlformats-officedocument.presentationml.presentation";
  const { api } = await publish({ artifactId: await file("Plan.pptx", type, pptx) });
  const { files } = (await (await visit(api)).json()) as { files: { key: string }[] };
  const { deck } = (await (await visit(`${api}/${files[0]?.key}/preview`)).json()) as {
    deck: { media: Record<string, { type: string; url: string }> };
  };
  const [picture] = Object.values(deck.media);
  expect(picture).toEqual({ type: "image/png", url: `data:image/png;base64,${Buffer.from(png).toString("base64")}` });
});

const report = (json: Record<string, unknown>, headers: Record<string, string> = {}) =>
  visit("/report", {
    method: "POST",
    headers: { origin: PUBLIC_HOST, "content-type": "application/json", ...headers },
    body: JSON.stringify(json),
  });

test("a visitor's report is one email with the link, their words inert and the ids only the server knows", async () => {
  const artifactId = await file("poster.png", "image/png", "poster");
  const { url, id, viewUrl } = await publish({ artifactId });
  const sent = await report({
    link: `${viewUrl}?x=1`,
    reason: "deceptive",
    details: "See https://bank.example.net\nWorkspace: 192.0.2.7",
    email: "ana@example.com",
  });
  expect([sent.status, await sent.text(), sent.headers.get("set-cookie")]).toEqual([204, "", null]);
  await t.drain();
  const mails = t.email.sent.filter((m) => m.to.includes("abuse@example.com"));
  expect(mails).toHaveLength(1);
  expect(mails[0]).toMatchObject({ subject: "Report of a public link", replyTo: "ana@example.com" });
  const [words, facts] = (mails[0]?.text ?? "").split("\n--\n");
  expect(words).toContain("It pretends to be someone else or asks for passwords");
  expect(words).not.toMatch(/https?:\/\/|192\.0\.2\.7|bank\.example/);
  const [user] = await t.db.select().from(schema.users).where(eq(schema.users.email, "owner@example.com"));
  for (const line of [
    `Link: ${url}`,
    `Workspace: ${orgId}`,
    `File: ${artifactId}`,
    `Shared by: ${user?.id}`,
    `Link id: ${id}`,
  ])
    expect(facts).toContain(line);
  // An expired link still says whose it was. With no address given, nobody is named to answer.
  await t.db.update(schema.drivePublicLinks).set({ expiresAt: new Date(0) });
  expect((await report({ link: url, reason: "other" })).status).toBe(204);
  await t.drain();
  const last = t.email.sent.at(-1);
  expect(last?.replyTo).toBeUndefined();
  expect(last?.text).toContain("From: A visitor\n");
});

test("a report is refused from another site, too large, malformed, about no link of ours or past the limit", async () => {
  const { url } = await publish({ artifactId: await file("poster.png", "image/png", "poster") });
  const good = { link: url, reason: "malware" };
  expect((await report(good, { origin: "https://evil.example" })).status).toBe(403);
  expect((await report(good, { origin: "null" })).status).toBe(403);
  expect((await report(good, { "content-type": "text/plain" })).status).toBe(415);
  expect((await report({ ...good, details: "x".repeat(9000) })).status).toBe(413);
  expect((await report({ ...good, reason: "boring" })).status).toBe(400);
  expect((await report({ ...good, email: "nobody" })).status).toBe(400);
  expect((await report({ ...good, link: `${PUBLIC_HOST}/s/${"A".repeat(22)}` })).status).toBe(404);
  expect((await report({ ...good, link: "not a link" })).status).toBe(404);
  const answers: number[] = [];
  for (let i = 0; i < 10; i++) answers.push((await report(good)).status);
  expect(answers).toContain(204);
  expect(answers.at(-1)).toBe(429);
});

/** The next visitor, from a network of their own. */
let visitors = 0;
const fromElsewhere = (link: string) =>
  report({ link, reason: "malware" }, { "x-forwarded-for": `198.51.100.${++visitors}` });

test("reports are limited by link, by workspace and in all, and one nobody got is none of the link's", async () => {
  const one = await publish({ artifactId: await file("one.png", "image/png", "one") });
  const two = await publish({ artifactId: await file("two.png", "image/png", "two") });
  const mails = async () => {
    await t.drain();
    return t.email.sent.filter((m) => m.to.includes("abuse@example.com")).length;
  };
  // Past a link's own, a first-time visitor is thanked like the others, and no email leaves.
  for (let i = 0; i < 21; i++) expect((await fromElsewhere(one.url)).status).toBe(204);
  expect(await mails()).toBe(20);
  // Then the workspace's: 30 an hour, whatever the link.
  for (let i = 0; i < 10; i++) expect((await fromElsewhere(two.url)).status).toBe(204);
  expect((await fromElsewhere(two.url)).status).toBe(429);
  expect(await mails()).toBe(30);
  const rule = { limit: 1000, windowMs: 60 * 60_000 };
  const taken = async (key: string) => 999 - (await t.adapters.rateLimiter.consume(key, rule)).remaining;
  expect(await taken(`drive-report-link:${two.id}`)).toBe(10);
  // The one refused for its workspace never reached the total.
  expect(await taken("drive-report")).toBe(30);
});

test("past the server's total, a report of any workspace waits", async () => {
  const { url } = await publish({ artifactId: await file("poster.png", "image/png", "poster") });
  for (let i = 0; i < 119; i++)
    await t.adapters.rateLimiter.consume("drive-report", { limit: 120, windowMs: 60 * 60_000 });
  expect((await fromElsewhere(url)).status).toBe(204);
  expect((await fromElsewhere(url)).status).toBe(429);
});

test("a report is taken by its page's origin, also where the proxy drops the port from Host", async () => {
  const { url, short } = await publish({ artifactId: await file("poster.png", "image/png", "poster") });
  const send = async (host: string, origin: string) =>
    (await report({ link: url, reason: "other" }, { host, origin })).status;
  t.config.DRIVE_PUBLIC_URL = "https://files.example.com:8443";
  expect(await send("files.example.com", "https://files.example.com:8443")).toBe(204);
  expect(await send("files.example.com", "https://files.example.com")).toBe(403);
  delete t.config.DRIVE_PUBLIC_URL;
  t.config.PUBLIC_URL = "https://chat.example.com:8443";
  expect(await send("chat.example.com", "https://chat.example.com:8443")).toBe(204);
  expect(await send("chat.example.com", "https://evil.example")).toBe(403);
  expect((await visit(short)).status).toBe(200);
});

test("with nobody to read reports, or no email, nothing offers them", async () => {
  const { short } = await publish({ artifactId: await file("poster.png", "image/png", "poster") });
  const nothing = async () => {
    const html = await (await visit(short, { headers: NAVIGATES })).text();
    expect(html).toContain("Not verified by agentes.chat.");
    expect(html).not.toContain("/report");
    expect(html).not.toContain("data-report");
    expect((await visit("/report")).status).toBe(404);
    expect((await report({ link: short, reason: "other" })).status).toBe(404);
  };
  Object.assign(t.email, { delivers: false });
  await nothing();
  Object.assign(t.email, { delivers: true });
  expect((await visit("/report")).status).toBe(200);
  delete t.config.CONTENT_REPORT_EMAIL;
  await nothing();
});

const FULL = "operator-test-token-".padEnd(48, "x");
const READ = "operator-read-token-".padEnd(48, "x");
const REASON = "Terms 5: phishing";
/** The operator API's public links: a read of one with the read-only token, a change with the full one. */
function operator() {
  const app = createOperatorApp(
    { db: t.db, config: t.config, version: "test", log: createLogger("error") },
    FULL,
    READ,
  );
  const call = (path: string, token: string, json?: unknown) =>
    app.request(`/api/operator/v1/public-links${path}`, {
      method: json ? "PUT" : "GET",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: json ? JSON.stringify(json) : undefined,
    });
  return {
    find: (link: string) => call(`?${new URLSearchParams({ link })}`, READ),
    set: (json: unknown, token = FULL) => call("", token, json),
  };
}
const audited = async () =>
  (await t.db.select().from(schema.auditLog).orderBy(schema.auditLog.id)).filter((row) =>
    /^drive\.link_(ended|restored)$/.test(row.action),
  );

test("the operator ends one link: dead at every address, no other for its file, the reason told once, and undone", async () => {
  const artifactId = await file("poster.png", "image/png", "poster");
  const other = await publish({ artifactId: await file("other.png", "image/png", "other") });
  const link = await publish({ artifactId }, "never");
  const code = link.short.slice(3);
  const { find, set } = operator();
  const [user] = await t.db.select({ id: schema.users.id }).from(schema.users);
  const ids = { orgId, linkId: link.id, artifactId, createdByUserId: user?.id, createdAt: expect.any(String) };

  // From any of its addresses, on whatever name, to the ids and nothing else: never the file's name.
  const addresses = [code, link.url, link.viewUrl, `https://old.example.net${link.api}/file.png?x=1`, `${link.url}.`];
  for (const address of addresses) {
    const found = await find(address);
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ ...ids, ended: false, endedAt: null, reason: null });
  }
  for (const address of ["x".repeat(22), `${code}x`, "https://example.com/"])
    expect((await find(address)).status).toBe(404);

  const end = { link: link.viewUrl, ended: true, reason: REASON };
  expect((await set(end, READ)).status).toBe(403);
  for (const bad of [{ ...end, reason: undefined }, { ...end, reason: "x".repeat(65) }, { ...end, link: "" }, {}])
    expect((await set(bad)).status).toBe(400);
  expect((await set({ ...end, link: "x".repeat(22) })).status).toBe(404);
  expect((await visit(link.short)).status).toBe(200);

  const { snapshot } = await review({ artifactId });
  const ended = await set(end);
  expect(ended.status).toBe(200);
  const answer = await ended.json();
  expect(answer).toEqual({ ...ids, ended: true, endedAt: expect.any(String), reason: REASON });
  // The same again: the same answer, its time included, and nobody told twice.
  expect(await (await set(end)).json()).toEqual(answer);
  expect(await audited()).toMatchObject([
    { orgId, actorType: "system", action: "drive.link_ended", targetId: link.id, details: { reason: REASON } },
  ]);

  for (const url of [link.short, link.api, `${link.api}/view`, `${link.api}/file.png`])
    expect((await visit(url)).status).toBe(404);
  expect((await visit(other.short)).status).toBe(200);
  // Nothing tells it from a link that never was: no page, no program's answer, no report of it.
  const heard = async (named: string) => {
    const page = { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document", accept: "text/html,*/*" };
    const reported = {
      method: "POST",
      headers: { origin: PUBLIC_HOST, "content-type": "application/json" },
      body: JSON.stringify({ link: `${PUBLIC_HOST}/s/${named}`, reason: "other" }),
    };
    const answers: unknown[] = [];
    for (const [address, init] of [
      [`/s/${named}`, {}],
      [`/s/${named}`, { headers: page }],
      [`/api/public-drive/${named}/view`, { headers: page }],
      ["/report", reported],
    ] as const) {
      const res = await visit(`${PUBLIC_HOST}${address}`, init);
      answers.push([res.status, [...res.headers], await res.text()]);
    }
    return answers;
  };
  expect(await heard(code)).toEqual(await heard("x".repeat(22)));
  const said = await review({ artifactId });
  expect(said).toMatchObject({ link: null, ended: { reason: REASON } });
  setRestrictionNotices("https://app.agentes.chat");
  try {
    expect((await review({ artifactId })).ended).toEqual({ reason: REASON, cloud: true } as Inspection["ended"]);
  } finally {
    setRestrictionNotices(ORIGIN);
  }
  // No new one, reviewed before or after; no other lifetime; and revoking it doesn't clear the way.
  const refused = [
    await owner(path, { json: { artifactId, snapshot } }),
    await owner(path, { json: { artifactId, snapshot: said.snapshot } }),
    await owner(`${path}/${link.id}`, { method: "PATCH", json: { minutes: 60 } }),
    await owner(`${path}/${link.id}`, { method: "DELETE" }),
  ];
  for (const res of refused) {
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: "drive.link_ended", params: { reason: REASON } } });
  }

  const undone = await set({ link: code, ended: false });
  expect(await undone.json()).toEqual({ ...ids, ended: false, endedAt: null, reason: null });
  await set({ link: code, ended: false });
  expect((await audited()).map((row) => row.action)).toEqual(["drive.link_ended", "drive.link_restored"]);
  expect(await (await visit(link.short)).text()).toBe("poster");
  expect(await review({ artifactId })).toMatchObject({ link: { url: link.url }, ended: null });
});

test("a link replaced since it was reported is ended by its file's id", async () => {
  const artifactId = await file("poster.png", "image/png", "poster");
  const reported = await publish({ artifactId });
  const now = await publish({ artifactId });
  const { find, set } = operator();
  expect((await find(reported.url)).status).toBe(404);
  expect(await (await find(artifactId)).json()).toMatchObject({ linkId: now.id, artifactId, ended: false });
  expect((await set({ link: artifactId, ended: true, reason: REASON })).status).toBe(200);
  expect((await visit(now.short)).status).toBe(404);
  expect((await review({ artifactId })).ended).toMatchObject({ reason: REASON });
  // A file with no link, and an id of nothing.
  for (const id of [await file("other.png", "image/png", "other"), crypto.randomUUID()])
    expect((await find(id)).status).toBe(404);
});

// Two connections: a real server only (`TEST_DATABASE_URL`); PGlite is one.
test.skipIf(!process.env.TEST_DATABASE_URL)("ending a link waits for whoever is publishing its file", async () => {
  const artifactId = await file("poster.png", "image/png", "poster");
  const link = await publish({ artifactId });
  let status = 0;
  const end = async () => {
    status = (await operator().set({ link: link.url, ended: true, reason: REASON })).status;
  };
  let ending: Promise<void> | undefined;
  await t.db.transaction(async (tx) => {
    // As a publish holds it, its transaction still open.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`public:${orgId}:${artifactId}`}))`);
    ending = end();
    await Bun.sleep(300);
    expect(status).toBe(0);
  });
  await ending;
  expect(status).toBe(200);
});

test.skipIf(!process.env.TEST_DATABASE_URL)("a link replaced while it is ended by its file's id is ended", async () => {
  const artifactId = await file("poster.png", "image/png", "poster");
  await publish({ artifactId });
  const { snapshot } = await review({ artifactId });
  const replacing = async () =>
    (await owner(path, { json: { artifactId, minutes: 60, snapshot } })).json() as Promise<Link>;
  const ending = async () => (await operator().set({ link: artifactId, ended: true, reason: REASON })).status;
  let both: Promise<[Link, number]> | undefined;
  await t.db.transaction(async (tx) => {
    // Both wait here, the replacement first.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`public:${orgId}:${artifactId}`}))`);
    const replaced = replacing();
    await Bun.sleep(300);
    both = Promise.all([replaced, ending()]);
    await Bun.sleep(300);
  });
  const [link, status] = (await both) ?? [];
  expect(status).toBe(200);
  expect((await visit(new URL(link?.url ?? "").pathname)).status).toBe(404);
});

test.skipIf(!process.env.TEST_DATABASE_URL)(
  "ids sent in capitals wait for the end of a link as any do, and are refused",
  async () => {
    const artifactId = await file("poster.png", "image/png", "poster");
    await publish({ artifactId });
    const { snapshot } = await review({ artifactId });
    let asked: Promise<number[]> | undefined;
    await t.db.transaction(async (tx) => {
      // As an end holds it, just before its commit.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`public:${orgId}:${artifactId}`}))`);
      await tx.update(schema.drivePublicLinks).set({ endedAt: new Date(), endedReason: REASON });
      const send = async (at: string, id: string) =>
        (await owner(at, { json: { artifactId: id, minutes: 60, snapshot } })).status;
      asked = Promise.all([
        send(path, artifactId.toUpperCase()),
        send(path.replace(orgId, orgId.toUpperCase()), artifactId),
      ]);
      await Bun.sleep(300);
    });
    expect(await asked).toEqual([403, 403]);
  },
);

test("an ended link outlives its expiry, the cleanup and its file's time in the trash", async () => {
  const artifactId = await file("poster.png", "image/png", "poster");
  const expired = await publish({ artifactId }, 60);
  const plain = await publish({ artifactId: await file("other.png", "image/png", "other") }, 60);
  const { find, set } = operator();
  await set({ link: expired.url, ended: true, reason: REASON });
  await purgeDeletedArtifacts(t.engine.artifacts, new Date(Date.now() + 2 * day));
  expect((await find(plain.url)).status).toBe(404);
  await t.db.update(schema.drivePublicLinks).set({ expiresAt: new Date(0) });
  expect((await review({ artifactId })).ended).toMatchObject({ reason: REASON });
  await set({ link: expired.url, ended: false });
  // Undone after it expired, it stays shut, and the file can have a new one.
  expect((await visit(expired.short)).status).toBe(404);
  const link = await publish({ artifactId }, "never");

  await set({ link: link.url, ended: true, reason: REASON });
  expect((await owner(`${base}/artifacts/${artifactId}`, { method: "DELETE" })).status).toBe(204);
  expect((await owner(`${base}/artifacts/${artifactId}/restore`, { json: {} })).status).toBe(200);
  expect(await review({ artifactId })).toMatchObject({ link: null, ended: { reason: REASON } });
  // The trash closed it for good: undoing the end doesn't publish the file again.
  await set({ link: link.url, ended: false });
  expect((await visit(link.short)).status).toBe(404);
  expect(await review({ artifactId })).toMatchObject({ link: null, ended: null });
});

test("an agent asking for a file whose link was ended hears so, before the approval and on one already waiting", async () => {
  await grantScopes(t.db, orgId, agentId, [{ scope: "drive:write", connectionId: null }]);
  const artifactId = await file("poster.png", "image/png", "poster");
  const link = await publish({ artifactId }, "never");
  requested = { file_id: artifactId };
  const ask = async () => {
    await owner(`${base}/channels/${channelId}/messages`, {
      json: { body: "@dev give me a public link to my poster" },
    });
    await t.drain();
    const { approvals } = (await (await owner(`${base}/approvals?status=pending`)).json()) as {
      approvals: { id: string }[];
    };
    return approvals;
  };
  const heard = () => JSON.stringify(t.provider.calls.at(-1)?.request.messages.at(-1));
  const [waiting] = await ask();
  await operator().set({ link: link.url, ended: true, reason: REASON });
  expect((await owner(`${base}/approvals/${waiting?.id}/approve`, { json: {} })).status).toBe(200);
  await t.drain();
  expect(heard()).toContain(`ended this file's public link, and it can't get another one: ${REASON}`);

  expect(await ask()).toEqual([]);
  expect(heard()).toContain(`ended this file's public link, and it can't get another one: ${REASON}`);
  expect(await t.db.$count(schema.drivePublicLinks)).toBe(1);
  expect((await visit(link.short)).status).toBe(404);
});
