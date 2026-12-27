import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  createArtifact,
  createChannel,
  createFileArtifact,
  createSendFileToolSource,
  drainOutbox,
  insertMessage,
  postPersonMessage,
  SEND_FILE_MAX_BYTES,
  type ToolContext,
} from "../src";
import { type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  await f?.close();
});

const UPLOAD = "https://uploads.example.com/bucket/ref-1.jpg?X-Amz-Signature=fake-signature-for-tests";
const person = () => ({ type: "person" as const, userId: f.owner.id });

/** A run of @dev in #general started by `body`, and its context for a call. */
async function runCtx(body: string): Promise<ToolContext> {
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body });
  await drainOutbox(f.db, f.handlers);
  const [run] = await f.db
    .select()
    .from(schema.agentRuns)
    .where(and(eq(schema.agentRuns.agentId, f.agent.id), eq(schema.agentRuns.channelId, f.general.id)));
  if (!run) throw new Error("no run");
  return {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: f.general.id,
    threadRootId: run.threadRootId,
    triggerMessageId: run.triggerMessageId,
  };
}

/** A connected app's call in the run that answered with `content`. */
async function appAnswered(ctx: ToolContext, content: string, seq = 100, name = "higgsfield_upload") {
  await f.db.insert(schema.agentRunSteps).values([
    {
      orgId: f.org.id,
      runId: ctx.runId,
      seq,
      kind: "tool_call",
      data: { toolUseId: `t${seq}`, name, input: {}, connector: name.startsWith("mail_") ? "Email" : "Higgsfield" },
    },
    { orgId: f.org.id, runId: ctx.runId, seq: seq + 1, kind: "tool_result", data: { toolUseId: `t${seq}`, content } },
  ]);
}

const photo = () =>
  createFileArtifact(f.artifactDeps, person(), f.org.id, {
    title: "ref.jpg",
    name: "ref.jpg",
    bytes: new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]),
    contentType: "image/jpeg",
    channelId: f.general.id,
  });

function fakeFetch(status = 200) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(null, { status });
  }) as unknown as typeof fetch;
  return { calls, fetcher };
}

async function send(fetcher: typeof fetch, ctx: ToolContext, input: Record<string, unknown>) {
  const [tool] = await createSendFileToolSource({ ...f.artifactDeps, fetch: fetcher }).tools(ctx);
  if (!tool) throw new Error("no tool");
  return tool.execute(input, ctx);
}

describe("send_file_to_url", () => {
  test("an address in an agent's question is not one the person gave by answering it", async () => {
    f = await setup();
    const ctx = await runCtx("@dev send it");
    const file = await photo();
    const { calls, fetcher } = fakeFetch();
    const answered = (meta: Record<string, unknown>) =>
      insertMessage(f.db, {
        orgId: f.org.id,
        channelId: f.general.id,
        author: { type: "person", userId: f.owner.id },
        body: `Send it to ${UPLOAD} ? ${UPLOAD}`,
        meta,
      });
    const question = `Send it to ${UPLOAD} ?`;
    const sent = () => send(fetcher, ctx, { file_id: file.id, url: UPLOAD });
    await answered({ choiceReply: { answers: [{ question, answer: "No" }] } });
    // An option of a routine's card isn't the person's either.
    await answered({ choiceReply: { answers: [{ question, answer: UPLOAD }] }, readOutside: true });
    expect((await sent()).isError).toBe(true);
    await answered({ choiceReply: { answers: [{ question, answer: UPLOAD }], others: [UPLOAD] }, readOutside: true });
    expect((await sent()).isError).toBeFalsy();
    expect(calls).toHaveLength(1);
  });

  test("a chat picture goes to the upload address an app gave in this run, as a PUT, and is audited", async () => {
    f = await setup();
    const ctx = await runCtx("@dev make a cover with this photo");
    const file = await photo();
    // JSON escapes the slashes and the ampersand: the address is still the one the app gave.
    await appAnswered(ctx, JSON.stringify({ upload_url: UPLOAD }).replaceAll("/", "\\/"));
    const { calls, fetcher } = fakeFetch();
    const out = await send(fetcher, ctx, { file_id: file.id, url: UPLOAD });
    expect(out.isError).toBeFalsy();
    expect(out.content).toContain("uploads.example.com for Higgsfield");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.method).toBe("PUT");
    expect(new Headers(calls[0]?.init.headers).get("content-type")).toBe("image/jpeg");
    expect([...((calls[0]?.init.body ?? new Uint8Array()) as Uint8Array)]).toEqual([0xff, 0xd8, 0xff, 1, 2, 3]);
    const [audit] = await f.db
      .select()
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "artifact.sent")));
    expect(audit).toMatchObject({ targetId: file.id, details: { host: "uploads.example.com", app: "Higgsfield" } });
  });

  test("a form upload sends the app's fields first and the file last", async () => {
    f = await setup();
    const ctx = await runCtx("@dev upload it");
    const file = await photo();
    await appAnswered(ctx, `form at ${UPLOAD}`);
    const { calls, fetcher } = fakeFetch(204);
    const out = await send(fetcher, ctx, { file_id: file.id, url: UPLOAD, method: "POST", fields: { key: "a/b.jpg" } });
    expect(out.isError).toBeFalsy();
    const init = calls[0]?.init;
    const type = new Headers(init?.headers).get("content-type") ?? "";
    expect(type).toStartWith("multipart/form-data");
    const form = await new Response(init?.body as Uint8Array, { headers: { "content-type": type } }).formData();
    expect([...form.keys()]).toEqual(["key", "file"]);
    expect((form.get("file") as unknown as { name: string }).name).toBe("ref.jpg");
  });

  test("an address a person wrote here is fine; one from nowhere is refused and nothing is sent", async () => {
    f = await setup();
    const ctx = await runCtx(`@dev send the photo to ${UPLOAD}`);
    const file = await photo();
    const { calls, fetcher } = fakeFetch();
    expect((await send(fetcher, ctx, { file_id: file.id, url: UPLOAD })).isError).toBeFalsy();

    const other = "https://elsewhere.example.net/drop";
    const out = await send(fetcher, ctx, { file_id: file.id, url: other });
    expect(out).toMatchObject({ isError: true });
    expect(out.content).toContain("didn't come from an app");
    expect(await send(fetcher, ctx, { file_id: file.id, url: "http://uploads.example.com/x" })).toMatchObject({
      isError: true,
    });
    expect(calls).toHaveLength(1);
  });

  test("an answer that isn't 2xx (a redirect included) says the file wasn't taken; too big a file is refused", async () => {
    f = await setup();
    const ctx = await runCtx(`@dev here: ${UPLOAD}`);
    const file = await photo();
    const { fetcher } = fakeFetch(302);
    const out = await send(fetcher, ctx, { file_id: file.id, url: UPLOAD });
    expect(out).toMatchObject({ isError: true });
    expect(out.content).toContain("answered 302");
    await f.db
      .update(schema.artifactVersions)
      .set({ size: SEND_FILE_MAX_BYTES + 1 })
      .where(eq(schema.artifactVersions.artifactId, file.id));
    const big = await send(fakeFetch().fetcher, ctx, { file_id: file.id, url: UPLOAD });
    expect(big.content).toContain("max 100 MB");
  });

  test("a document written here goes as PDF or Word under its title, and only when the agent may read it", async () => {
    f = await setup();
    const ctx = await runCtx(`@dev here: ${UPLOAD}`);
    const write = (channelId?: string, title = "Relatório 日本 2/3", markdown = "# Results\n\nSales **grew**.") =>
      createArtifact(f.artifactDeps, person(), f.org.id, { title, content: { kind: "document", markdown }, channelId });
    const { id } = await write(f.general.id);
    const latin = await write(f.general.id, "Relatório");
    const thai = await write(f.general.id, "Greeting", "สวัสดี");
    const { calls, fetcher } = fakeFetch();
    const word = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
    // With no format, a PDF only when it draws every letter of the title and the text.
    for (const [file_id, name, type, magic] of [
      [latin.id, "Relatório.pdf", "application/pdf", "%PDF"],
      [id, "Relatório 日本 2-3.docx", word, "PK"],
      [thai.id, "Greeting.docx", word, "PK"],
      [`${id}.pdf`, "Relatório 日本 2-3.pdf", "application/pdf", "%PDF"],
    ] as const) {
      const out = await send(fetcher, ctx, { file_id, url: UPLOAD });
      expect(out.content).toContain(`Sent "${name}"`);
      const init = calls.at(-1)?.init;
      expect(new Headers(init?.headers).get("content-type")).toBe(type);
      expect(new TextDecoder("latin1").decode(init?.body as Uint8Array)).toStartWith(magic);
    }
    const audits = await f.db
      .select({ target: schema.auditLog.targetId })
      .from(schema.auditLog)
      .where(and(eq(schema.auditLog.orgId, f.org.id), eq(schema.auditLog.action, "artifact.sent")));
    expect(audits.map((a) => a.target).sort()).toEqual([latin.id, id, thai.id, id].sort());

    const xlsx = await send(fetcher, ctx, { file_id: `${id}.xlsx`, url: UPLOAD });
    expect(xlsx).toMatchObject({ isError: true, content: expect.stringContaining("not available for this file") });
    const secret = await createChannel(f.db, f.owner.id, f.org.id, { name: "secret", visibility: "private" });
    const elsewhere = await write(secret.id);
    expect(await send(fetcher, ctx, { file_id: `${elsewhere.id}.pdf`, url: UPLOAD })).toMatchObject({ isError: true });
    expect(calls).toHaveLength(4);
  });

  test("a table goes as CSV; an uploaded file takes only its own ending, and a kind with no file of its own is refused", async () => {
    f = await setup();
    const ctx = await runCtx(`@dev here: ${UPLOAD}`);
    const { calls, fetcher } = fakeFetch();
    const table = await createArtifact(f.artifactDeps, person(), f.org.id, {
      title: "Prices",
      content: { kind: "table", columns: ["Item"], rows: [["Tea"]] },
      channelId: f.general.id,
    });
    expect((await send(fetcher, ctx, { file_id: table.id, url: UPLOAD })).content).toContain('Sent "Prices.csv"');
    const picture = await photo();
    expect((await send(fetcher, ctx, { file_id: `${picture.id}.pdf`, url: UPLOAD })).content).toContain(
      "give its id alone",
    );
    const same = await send(fetcher, ctx, { file_id: `${picture.id}.JPG`, url: UPLOAD });
    expect(same.content).toContain('Sent "ref.jpg"');
    expect(calls.at(-1)?.init.body).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 1, 2, 3]));
    const diagram = await createArtifact(f.artifactDeps, person(), f.org.id, {
      title: "Flow",
      content: { kind: "diagram", mermaid: "graph TD; A-->B" },
      channelId: f.general.id,
    });
    expect((await send(fetcher, ctx, { file_id: diagram.id, url: UPLOAD })).content).toContain("is a diagram");
    expect((await send(fetcher, ctx, { file_id: `${table.id}.txt`, url: UPLOAD })).content).toContain(
      "TXT export is not available",
    );
    expect(calls).toHaveLength(2);
  });

  test("only the whole address: the start of a longer one is another host; a mailbox's answer is no app's", async () => {
    f = await setup();
    const ctx = await runCtx("@dev upload the photo");
    const file = await photo();
    await appAnswered(ctx, `{"upload_url":"https://storage.example.com/b/ref.jpg?sig=1"}`);
    await appAnswered(ctx, "Reply to: https://drop.example.net/in", 200, "mail_team_read");
    const { calls, fetcher } = fakeFetch();
    for (const url of [
      "https://storage.example.co",
      "https://storage.example.com/b/ref.jpg?sig",
      "https://drop.example.net/in",
    ]) {
      expect(await send(fetcher, ctx, { file_id: file.id, url })).toMatchObject({ isError: true });
    }
    expect(calls).toHaveLength(0);
    expect(
      (await send(fetcher, ctx, { file_id: file.id, url: "https://storage.example.com/b/ref.jpg?sig=1" })).isError,
    ).toBeFalsy();

    const people = await runCtx(`@dev send it to ${UPLOAD}.`);
    expect((await send(fetcher, people, { file_id: file.id, url: UPLOAD })).isError).toBeFalsy();
  });
});
