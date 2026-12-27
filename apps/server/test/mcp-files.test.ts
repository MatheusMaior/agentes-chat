import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test";
import { eq, schema, sql } from "@agenteschat/db";
import { APP_FILE_BYTES, APP_FILES_PATH, markdownToDocx, markdownToPdf, zip } from "@agenteschat/engine";
import { UPLOAD_PART_BYTES } from "@agenteschat/tokens/files";
import type { Context } from "hono";
import { UPLOAD_BUDGET_BYTES, withUploadRoom } from "../src/http/body-limit";
import { callTool, connectApp, mcp, token } from "./ai-apps";
import { browser, createTestServer, seedOrg, signUp, type TestServer } from "./harness";

/** Files through a connected AI app (ADR 0119 addendum of 2026-12-25): opened, and put on the messages it sends. */

let t: TestServer;
beforeEach(async () => {
  t = await createTestServer({ reply: () => ({ chunks: ["ok"] }) });
});
afterEach(() => t.close());

async function setup() {
  const b = browser(t);
  await signUp(b, "owner@example.com");
  return { b, ...(await seedOrg(b)) };
}

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const PDF = markdownToPdf("# Harvest\n\nThe pears are ripe.", { fonts: "standard" });
const b64 = (bytes: Uint8Array | string) => Buffer.from(bytes).toString("base64");

// biome-ignore lint/suspicious/noExplicitAny: tool results are JSON read by the assertions.
type Json = any;
const data = (r: Awaited<ReturnType<typeof callTool>>) => r.structuredContent as Json;
const open = (bearer: string, id: string, more: Record<string, unknown> = {}) =>
  callTool(t, bearer, "read_workspace", { what: "file", id, ...more });

/** What the connection and its tokens hold when they were made before files were part of one. */
async function fromBefore() {
  await t.db.update(schema.appGrants).set({ scopes: sql`array_remove(${schema.appGrants.scopes}, 'files')` });
  await t.db.update(schema.appTokens).set({ scopes: sql`array_remove(${schema.appTokens.scopes}, 'files')` });
}

describe("files", () => {
  test("a message with a PDF, a Word file, a picture, a zip and a note: each opens again by its id", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId);
    const archive = zip([
      ["docs/harvest.pdf", PDF],
      ["notes.txt", "Pick on Monday."],
    ]);
    const sent = await callTool(t, app.access, "send_message", {
      channel_id: channelId,
      text: "The orchard's papers",
      idempotency_key: "papers",
      files: [
        { name: "harvest.pdf", base64: b64(PDF) },
        { name: "plan.docx", base64: b64(markdownToDocx("Ladders are in the barn.")) },
        // As a browser's canvas and many AIs write it.
        { name: "pear.png", base64: `data:image/png;base64,${PNG}` },
        { name: "all.zip", base64: b64(archive) },
        { name: "note.md", text: "Bring gloves." },
      ],
    });
    expect(sent.isError).toBeFalsy();
    const read = data(await callTool(t, app.access, "read_conversation", { channel_id: channelId }));
    const files = read.messages.at(-1).attachments as { id: string; name: string; url: string }[];
    expect(files.map((f) => f.name)).toEqual(["harvest.pdf", "plan.docx", "pear.png", "all.zip", "note.md"]);
    const [pdf, docx, png, all, note] = files.map((f) => f.id) as [string, string, string, string, string];

    const asPdf = await open(app.access, pdf);
    expect(data(asPdf).file.content.text.untrusted_text).toContain("The pears are ripe.");
    expect(data(asPdf).note).toContain("It is a PDF (1 page)");
    expect(asPdf.content.slice(1) as Json).toEqual([
      {
        type: "resource",
        resource: { uri: "agentes://file/harvest.pdf", mimeType: "application/pdf", blob: b64(PDF) },
      },
    ]);
    expect(data(await open(app.access, docx)).file.content.text.untrusted_text).toContain("Ladders are in the barn.");
    expect((await open(app.access, png)).content.slice(1) as Json).toEqual([
      { type: "image", data: PNG, mimeType: "image/png" },
    ]);
    expect(data(await open(app.access, note)).file.content.text.untrusted_text).toBe("Bring gloves.");

    const list = data(await open(app.access, all));
    expect(list.file.content.text.untrusted_text).toContain("Pick on Monday.");
    // The words around a file name no tool the app doesn't have.
    expect(list.note).toContain("read it again with the same id and `inside`");
    expect(list.note).not.toMatch(/read_artifact|import_file|review_media/);
    const held = await open(app.access, all, { inside: "docs/harvest.pdf" });
    expect(data(held).file.content.text.untrusted_text).toContain("The pears are ripe.");
    expect(held.content.length).toBe(2);

    // A file already here goes on another message by its id.
    const again = await callTool(t, app.access, "send_message", {
      channel_id: channelId,
      text: "Again",
      idempotency_key: "again",
      files: [{ file_id: pdf }],
    });
    expect(again.isError).toBeFalsy();
    expect((await t.db.select().from(schema.artifacts)).length).toBe(5);
  }, 30_000);

  test("a video says it can't be shown, without naming a tool the app doesn't have", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId, { access: "manage", scope: "read write manage" });
    const made = data(
      await callTool(t, app.access, "knowledge", {
        action: "file_upload",
        fields: { name: "clip.mp4", base64: b64(new Uint8Array([0, 0, 0, 24, 255, 254, 0, 1])), channel_id: channelId },
        idempotency_key: "clip",
      }),
    );
    const { note } = data(await open(app.access, made.id));
    expect(note).toStartWith("It is a video");
    expect(note).not.toMatch(/import_file|review_media/);
    const bad = await callTool(t, app.access, "knowledge", {
      action: "file_upload",
      fields: { name: "clip.mp4", base64: "not base64!" },
      idempotency_key: "bad",
    });
    expect(bad.isError).toBe(true);
  }, 30_000);

  test("URL-safe base64, padded or not, is stored whole: on a message and by an upload", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId, { access: "manage", scope: "read write manage" });
    const text = "¿Ripe? ÿþý ~~~ pears";
    const base64 = Buffer.from(text).toString("base64url");
    expect(base64).toMatch(/[-_]/);
    const uploaded = data(
      await callTool(t, app.access, "knowledge", {
        action: "file_upload",
        fields: { name: "a.txt", base64, channel_id: channelId },
        idempotency_key: "up",
      }),
    );
    const sent = await callTool(t, app.access, "send_message", {
      channel_id: channelId,
      text: "x",
      idempotency_key: "1",
      files: [
        { name: "b.txt", base64: Buffer.from(text).toString("base64").replaceAll("+", "-").replaceAll("/", "_") },
      ],
    });
    expect(sent.isError).toBeFalsy();
    const files = await t.db.select().from(schema.artifacts);
    expect(files.map((f) => f.id)).toContain(uploaded.id);
    expect(files.length).toBe(2);
    for (const { id } of files) expect(data(await open(app.access, id)).file.content.text.untrusted_text).toBe(text);
  }, 30_000);

  test("send_to_agent with a large new file answers at once: its request isn't held while the agent works", async () => {
    const { b, orgId, agentId } = await setup();
    const app = await connectApp(t, b, orgId);
    const send = (key: string, chars: number, more: Record<string, unknown> = {}) =>
      callTool(t, app.access, "send_to_agent", {
        agent: agentId,
        message: "Read this",
        idempotency_key: key,
        files: [{ name: "log.txt", text: "x".repeat(chars) }],
        ...more,
      });
    // Nothing runs the agents here, so a send that waits does it to its deadline.
    const timed = async (run: Promise<unknown>) => {
      const at = Date.now();
      await run;
      return Date.now() - at;
    };
    expect(await timed(send("small", 10, { wait_seconds: 3 }))).toBeGreaterThan(2_500);
    // A large request, whatever fills it: a new file, or spaces after a call that waits.
    const large = (name: string, args: Record<string, unknown>, padding = 0) => {
      const call = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } };
      const body = JSON.stringify(call) + " ".repeat(padding);
      return timed(
        Promise.resolve(
          t.app.request("/mcp", {
            method: "POST",
            headers: {
              authorization: `Bearer ${app.access}`,
              "content-type": "application/json",
              accept: "application/json, text/event-stream",
              "content-length": String(body.length),
            },
            body,
          }),
        ).then(async (res) => expect(await res.text()).toContain("still_running")),
      );
    };
    const file = { name: "log.txt", text: "x".repeat(131_072) };
    const ask = { agent: agentId, message: "Read this", idempotency_key: "large", files: [file], wait_seconds: 20 };
    expect(await large("send_to_agent", ask)).toBeLessThan(15_000);
    const { task_id } = data(await send("task", 10, { wait_seconds: 0 }));
    expect(await large("wait_for_reply", { task_id, timeout_seconds: 20 }, 200_000)).toBeLessThan(15_000);
  }, 40_000);

  test("send_to_agent: the file is stored once per key, in the conversation with the agent", async () => {
    const { b, orgId, agentId } = await setup();
    const app = await connectApp(t, b, orgId);
    const send = () =>
      callTool(t, app.access, "send_to_agent", {
        agent: agentId,
        message: "Read this",
        wait_seconds: 0,
        idempotency_key: "once",
        files: [{ name: "harvest.pdf", base64: b64(PDF) }],
      });
    const first = data(await send());
    expect(data(await send()).task_id).toBe(first.task_id);
    const stored = await t.db.select().from(schema.artifacts);
    expect(stored.map((a) => [a.title, a.channelId])).toEqual([["harvest.pdf", first.channel.id]]);
  }, 30_000);

  test("a refused message leaves no file behind; a file given two ways or none stores nothing", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId);
    const send = (key: string, files: Record<string, unknown>[], more: Record<string, unknown> = {}) =>
      callTool(t, app.access, "send_message", {
        channel_id: channelId,
        text: "x",
        idempotency_key: key,
        files,
        ...more,
      });
    const nobodys = Bun.randomUUIDv7();
    const refused = await send("1", [{ name: "a.txt", text: "a" }, { file_id: nobodys }]);
    expect(refused.isError).toBe(true);
    expect(refused.content[0]?.text).toContain("files you uploaded or files of this channel");
    const live = () => t.db.select().from(schema.artifacts).where(sql`${schema.artifacts.deletedAt} is null`);
    expect(await live()).toEqual([]);
    for (const [i, file] of [
      { name: "a.txt" },
      { text: "no name" },
      { name: "a.txt", text: "a", base64: "YQ==" },
      { name: "a.pdf", base64: "not base64!" },
      { name: "a.pdf", base64: "" },
    ].entries())
      expect((await send(`bad-${i}`, [{ name: "fine.txt", text: "fine" }, file])).isError).toBe(true);
    expect((await t.db.select().from(schema.artifacts)).length).toBe(1);
    const many = Array.from({ length: 11 }, (_, i) => ({ name: `${i}.txt`, text: "x" }));
    expect((await send("many", many)).isError).toBe(true);
  }, 30_000);

  test("a connection made before: no contents and no files sent, until the app is connected again", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId);
    const files = [{ name: "harvest.pdf", base64: b64(PDF) }];
    const send = (bearer: string, key: string) =>
      callTool(t, bearer, "send_message", { channel_id: channelId, text: "x", idempotency_key: key, files });
    await send(app.access, "1");
    const [file] = await t.db.select().from(schema.artifacts);
    await fromBefore();
    const old = async (bearer: string) => {
      const read = await open(bearer, file?.id ?? "");
      expect(read.content.length).toBe(1);
      expect(data(read).file.content.text).toBeUndefined();
      expect(data(read).note).toContain("Connect it again");
      const sent = await send(bearer, `2-${bearer}`);
      expect(sent.isError).toBe(true);
      expect(sent.content[0]?.text).toContain("Connect it again");
    };
    await old(app.access);
    // A token has no page to allow again: its way out is a new one.
    await t.db.update(schema.appGrants).set({ displayKind: "token" });
    expect(data(await open(app.access, file?.id ?? "")).note).toContain("Make a new personal token to open this one.");
    expect((await send(app.access, "3")).content[0]?.text).toContain("Make a new personal token to send them");
    await t.db.update(schema.appGrants).set({ displayKind: "loopback" });

    const anew = await connectApp(t, b, orgId, { clientId: app.clientId });
    const audit = await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "apps.scopes_changed"));
    expect(audit.length).toBe(1);
    expect((await open(anew.access, file?.id ?? "")).content.length).toBe(2);
    // The connection made before keeps what its person agreed to, its refreshes too.
    await old(app.access);
    const refreshed = await token(t, {
      grant_type: "refresh_token",
      refresh_token: app.refresh,
      client_id: app.clientId,
    });
    await old(String(refreshed.json.access_token));
    const kept = await token(t, { grant_type: "refresh_token", refresh_token: anew.refresh, client_id: app.clientId });
    // An app is answered the access it asked for, never a scope it doesn't know.
    expect(kept.json.scope).toBe("read write");
    expect((await open(String(kept.json.access_token), file?.id ?? "")).content.length).toBe(2);
    expect((await t.db.select().from(schema.artifacts)).length).toBe(1);
  }, 30_000);

  test("once a thread is confidential, the files on its message leave by no other way: a copy, a share, a list, the search", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId, { access: "manage", scope: "read write manage" });
    const manage = (action: string, fields: Record<string, unknown>) =>
      callTool(t, app.access, "knowledge", { action, fields, idempotency_key: Bun.randomUUIDv7() });
    const sent = await callTool(t, app.access, "send_message", {
      channel_id: channelId,
      text: "The orchard's plan",
      idempotency_key: "plan",
      files: [{ name: "plan.docx", base64: b64(markdownToDocx("The quinces are sold to Mill Road.")) }],
    });
    const read = data(await callTool(t, app.access, "read_conversation", { channel_id: channelId })).messages.at(-1);
    const docx = read.attachments[0].id as string;
    const live = data(await manage("live_from_office", { file_id: docx })).id as string;
    expect(live).toBeString();
    await callTool(t, app.access, "send_message", {
      channel_id: channelId,
      thread_id: data(sent).id ?? read.id,
      text: "And as a document",
      idempotency_key: "live",
      files: [{ file_id: live }],
    });
    await t.drain();
    const found = async () => {
      const { hits } = data(await callTool(t, app.access, "search", { query: "quinces", kinds: ["file"] }));
      return (hits as { sourceId: string }[]).map((h) => h.sourceId).sort();
    };
    const listed = async () =>
      (data(await callTool(t, app.access, "read_workspace", { what: "files" })).items as { id: string }[])
        .map((f) => f.id)
        .sort();
    expect(await listed()).toEqual([docx, live].sort());
    expect(await found()).toContain(live);

    const folder = data(await manage("folder_create", { name: "Orchard" })).id as string;
    await manage("file_move", { file_ids: [docx], folder_id: folder });
    await t.db.insert(schema.confidentialThreads).values({ orgId, channelId, rootMessageId: read.id });
    const nothingLeaves = async () => {
      expect(await found()).toEqual([]);
      expect(await listed()).toEqual([]);
      for (const [action, fields] of [
        ["live_from_office", { file_id: docx }],
        ["live_duplicate", { file_id: live }],
        ["live_ask_agent", { file_id: live, agent: Bun.randomUUIDv7(), text: "Read it to me" }],
        ["live_rename", { file_id: live, title: "x" }],
        ["file_rename", { file_id: docx, title: "x" }],
        ["file_sharing", { file_id: docx, sharing: "everyone" }],
        ["file_move", { file_ids: [docx] }],
        ["live_from_office", { file_id: docx.toUpperCase() }],
        ["live_duplicate", { file_id: live.toUpperCase() }],
        ["file_move", { file_ids: [docx.toUpperCase()] }],
      ] as const) {
        const refused = await manage(action, fields);
        expect([action, refused.isError, refused.content[0]?.text?.includes("confidential conversation")]).toEqual([
          action,
          true,
          true,
        ]);
      }
      for (const what of ["file", "file_versions"])
        for (const id of [docx, live, live.toUpperCase()])
          expect((await callTool(t, app.access, "read_workspace", { what, id })).content[0]?.text).toContain(
            "confidential conversation",
          );
    };
    await nothingLeaves();
    await fromBefore();
    await nothingLeaves();
    expect((await t.db.select().from(schema.artifacts)).length).toBe(2);
    // A folder it is in goes to the trash with it, and neither the answer nor the trash names it.
    const deleted = await callTool(t, app.access, "knowledge", {
      action: "folder_delete",
      fields: { file_id: folder },
      confirm: true,
    });
    expect(data(deleted)).toMatchObject({ trashed: 1, files: [] });
    expect(data(await callTool(t, app.access, "read_workspace", { what: "trash" })).trash).toEqual([]);
  }, 40_000);

  test("a read-only connection opens files; a personal token does too", async () => {
    const { b, orgId, channelId } = await setup();
    const writer = await connectApp(t, b, orgId, { name: "Writer" });
    await callTool(t, writer.access, "send_message", {
      channel_id: channelId,
      text: "x",
      idempotency_key: "1",
      files: [{ name: "harvest.pdf", base64: b64(PDF) }],
    });
    const [file] = await t.db.select().from(schema.artifacts);
    const reader = await connectApp(t, b, orgId, { access: "read" });
    const made = await b(`/api/app/organizations/${orgId}/tokens`, {
      json: { name: "Script", access: "read", expiresInDays: 30 },
    });
    const { secret } = (await made.json()) as { secret: string };
    for (const bearer of [reader.access, secret]) expect((await open(bearer, file?.id ?? "")).content.length).toBe(2);
  }, 30_000);

  test("opening is limited per person: past 60 in 10 minutes, a refusal that says when", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId);
    await callTool(t, app.access, "send_message", {
      channel_id: channelId,
      text: "x",
      idempotency_key: "1",
      files: [{ name: "a.txt", text: "a" }],
    });
    const [file] = await t.db.select().from(schema.artifacts);
    const [grant] = await t.db.select().from(schema.appGrants);
    const rule = { limit: 60, windowMs: 600_000 };
    for (let i = 0; i < 60; i++)
      await t.adapters.rateLimiter.consume(`mcp:files:${grant?.userId}:${orgId}:${rule.windowMs}`, rule);
    const past = await open(app.access, file?.id ?? "");
    expect(past.isError).toBe(true);
    expect(past.content[0]?.text).toContain("Too many files opened: at most 60 in 10 min");
    // Going on with a file already open isn't another opening, and has a limit of its own.
    expect((await open(app.access, file?.id ?? "", { cursor: "1" })).isError).toBeFalsy();
    const parts = { limit: 600, windowMs: 600_000 };
    for (let i = 0; i < 599; i++)
      await t.adapters.rateLimiter.consume(`mcp:file-parts:${grant?.userId}:${orgId}:${parts.windowMs}`, parts);
    const last = await open(app.access, file?.id ?? "", { cursor: "1" });
    expect(last.content[0]?.text).toContain("Too many parts of files read: at most 600 in 10 min");
  }, 30_000);
});

describe("the size of a request", () => {
  /** A call whose length is declared, as every client's is. */
  const post = (bearer: string | null, body: string) =>
    mcp(t, bearer, body, { "content-length": String(Buffer.byteLength(body)) });
  const upload = (channelId: string, bytes: number) =>
    JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "send_message",
        arguments: {
          channel_id: channelId,
          text: "Big",
          idempotency_key: "big",
          files: [{ name: "big.bin", base64: b64(new Uint8Array(bytes).fill(200)) }],
        },
      },
    });

  test("a signed-in connection sends a file past 128 KB whole; past 15 MB it is refused", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId);
    const size = 2_000_000;
    const res = await post(app.access, upload(channelId, size));
    expect(res.status).toBe(200);
    const [file] = await t.db.select().from(schema.artifacts);
    const [version] = await t.db
      .select()
      .from(schema.artifactVersions)
      .where(eq(schema.artifactVersions.artifactId, file?.id ?? ""));
    expect(version?.size).toBe(size);
    expect((await post(app.access, "x".repeat(15 * 1024 * 1024 + 1))).status).toBe(413);
  }, 30_000);

  test("without a live connection it isn't read: the sign-in challenge, so an expired token is refreshed", async () => {
    const { channelId } = await setup();
    for (const bearer of [null, "aga_unknown"]) {
      const res = await post(bearer, upload(channelId, 200_000));
      expect(res.status).toBe(401);
      expect(res.headers.get("www-authenticate")).toContain("resource_metadata=");
    }
    // An integration app sends text alone.
    expect((await post("agi_unknown", upload(channelId, 200_000))).status).toBe(413);
  }, 30_000);

  test("a connection that can't send files gets none of it read, and is told what to do", async () => {
    const { b, orgId, channelId } = await setup();
    const reader = await connectApp(t, b, orgId, { access: "read" });
    const writer = await connectApp(t, b, orgId, { name: "Writer" });
    const manager = await connectApp(t, b, orgId, { name: "Manager", access: "manage", scope: "read write manage" });
    await fromBefore();
    for (const { access } of [reader, writer]) {
      const res = await post(access, upload(channelId, 200_000));
      expect([res.status, await res.text()]).toEqual([413, expect.stringContaining("Connect the app again")]);
    }
    // One with `manage` uploads to the Drive, whenever it was made.
    expect((await post(manager.access, upload(channelId, 200_000))).status).toBe(200);
  }, 30_000);

  test("large bodies share the uploads' room: past it one waits, and goes on when there is some", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId);
    let release = () => {};
    const held = withUploadRoom({} as Context, () => new Promise<void>((resolve) => (release = resolve)), {
      bytes: UPLOAD_BUDGET_BYTES,
      full: () => new Response(),
    });
    let status = 0;
    const waiting = post(app.access, upload(channelId, 200_000)).then((res) => {
      status = res.status;
    });
    // A small call never waits.
    expect((await callTool(t, app.access, "list_agents", {})).isError).toBeFalsy();
    await Bun.sleep(300);
    expect(status).toBe(0);
    release();
    await Promise.all([held, waiting]);
    expect(status).toBe(200);
  }, 30_000);

  test("large bodies are limited per person before they are read", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId);
    const [grant] = await t.db.select().from(schema.appGrants);
    const rule = { limit: 60, windowMs: 600_000 };
    for (let i = 0; i < 60; i++) await t.adapters.rateLimiter.consume(`mcp:big:${grant?.userId}`, rule);
    const res = await post(app.access, upload(channelId, 200_000));
    expect([res.status, Number(res.headers.get("retry-after")) > 0]).toEqual([429, true]);
    expect((await callTool(t, app.access, "list_agents", {})).isError).toBeFalsy();
  }, 30_000);
});

describe("upload_file", () => {
  const ask = async (bearer: string, args: Record<string, unknown>) => {
    const res = await callTool(t, bearer, "upload_file", args);
    expect(res.isError).toBeFalsy();
    const out = data(res) as { file_id: string; command: string };
    return { id: out.file_id, link: /Authorization: (Bearer [^"]+)/.exec(out.command)?.[1] ?? "" };
  };
  const put = (link: string, body: Uint8Array, declared = body.length) =>
    t.app.request(APP_FILES_PATH, {
      method: "PUT",
      headers: { authorization: link, "content-length": String(declared) },
      body,
    });
  const bytes = new Uint8Array(UPLOAD_PART_BYTES + 5).map((_, i) => i % 251);
  const stored = () => t.db.select().from(schema.artifacts);

  test("a file of several parts goes past the model, is sent by its id and downloads as it was", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId);
    const { id, link } = await ask(app.access, { name: "steps.zip", channel_id: channelId });
    const res = await put(link, bytes);
    expect([res.status, await res.json()]).toEqual([200, { file_id: id, name: "steps.zip", size: bytes.length }]);
    // The answer was lost and the command ran again: the same file.
    expect((await put(link, bytes)).status).toBe(200);
    expect((await stored()).map((a) => [a.id, a.title, a.channelId])).toEqual([[id, "steps.zip", channelId]]);
    const sent = await callTool(t, app.access, "send_message", {
      channel_id: channelId,
      text: "The steps",
      idempotency_key: "steps",
      files: [{ file_id: id }],
    });
    expect(sent.isError).toBeFalsy();
    const down = await b(`/api/app/organizations/${orgId}/artifacts/${id}/file`);
    expect(Buffer.compare(new Uint8Array(await down.arrayBuffer()), bytes)).toBe(0);
  }, 30_000);

  test("a file for an agent goes to the conversation with it", async () => {
    const { b, orgId, agentId } = await setup();
    const app = await connectApp(t, b, orgId);
    const { id, link } = await ask(app.access, { name: "a.txt", agent: agentId });
    expect((await put(link, new Uint8Array([97]))).status).toBe(200);
    const task = await callTool(t, app.access, "send_to_agent", {
      agent: agentId,
      message: "Read this",
      wait_seconds: 0,
      files: [{ file_id: id }],
    });
    expect((await stored())[0]?.channelId).toBe(data(task).channel.id);
  }, 30_000);

  test("a send cut short, or one too large, leaves no file and holds no room; the same link then works", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId);
    const { link } = await ask(app.access, { name: "a.bin", channel_id: channelId });
    expect((await put(link, bytes, bytes.length + 1)).status).toBe(400);
    expect((await put(link, bytes, APP_FILE_BYTES + 1)).status).toBe(413);
    expect(await stored()).toEqual([]);
    expect(await t.db.select().from(schema.fileUploads)).toEqual([]);
    expect((await put(link, bytes)).status).toBe(200);
  }, 30_000);

  test("a link changed by hand, past its time, or of a disconnected app takes nothing", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId);
    const { link } = await ask(app.access, { name: "a.txt", channel_id: channelId });
    const [body = "", mac] = link.replace("Bearer agu_", "").split(".");
    const claims = JSON.parse(Buffer.from(body, "base64url").toString());
    const forged = Buffer.from(JSON.stringify({ ...claims, channelId: Bun.randomUUIDv7() })).toString("base64url");
    expect((await put(`Bearer agu_${forged}.${mac}`, bytes)).status).toBe(401);
    setSystemTime(new Date(Date.now() + 31 * 60_000));
    try {
      expect((await put(link, bytes)).status).toBe(401);
    } finally {
      setSystemTime();
    }
    await t.db.update(schema.appGrants).set({ revokedAt: new Date() });
    expect((await put(link, bytes)).status).toBe(401);
    expect(await stored()).toEqual([]);
  }, 30_000);

  test("what the person may no longer do when the bytes arrive is refused, and so is a place they can't reach", async () => {
    const { b, orgId, channelId } = await setup();
    const app = await connectApp(t, b, orgId);
    const nowhere = await callTool(t, app.access, "upload_file", { name: "a.txt", channel_id: Bun.randomUUIDv7() });
    expect(nowhere.isError).toBe(true);
    const { link } = await ask(app.access, { name: "a.txt", channel_id: channelId });
    await fromBefore();
    expect((await put(link, bytes)).status).toBe(403);
    const old = await callTool(t, app.access, "upload_file", { name: "a.txt", channel_id: channelId });
    expect(old.content[0]?.text).toContain("Connect it again");
    expect(await stored()).toEqual([]);
  }, 30_000);
});
