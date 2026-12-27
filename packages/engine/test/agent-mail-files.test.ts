import { afterEach, describe, expect, test } from "bun:test";
import { desc, eq, schema } from "@agenteschat/db";
import * as Y from "yjs";
import {
  type ApprovalsLevel,
  addFileVersion,
  createArtifact,
  createChannel,
  createFileArtifact,
  decideApproval,
  decideApprovals,
  deleteArtifact,
  finishSends,
  getApproval,
  openPersonAgentDm,
  postPersonMessage,
  renameArtifact,
  setAgentMailServer,
  type ToolContext,
  updateAgent,
} from "../src";
import { readAgentEmailThread } from "../src/agent-mail/views";
import { appendChanges } from "../src/live/store";
import { type MailWorld, mailWorld } from "./agent-mail-fixtures";
import { giveMail, imapAccount, mailSetup } from "./mail-fixtures";

/** Files of the Drive on an email from an agent's own address: named to a person first, and only those leave. */

let w: MailWorld;
afterEach(async () => {
  setAgentMailServer(null);
  const current = w;
  w = undefined as unknown as MailWorld;
  await current?.f.close();
});

const { agentMailItems, agentRuns, approvals, auditLog } = schema;
const MINUTE = 60_000;
const person = () => ({ type: "person" as const, userId: w.f.owner.id });
const setLevel = (approvalsLevel: ApprovalsLevel) =>
  updateAgent(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id, { approvalsLevel });
const bytes = (text: string) => new TextEncoder().encode(text);

async function chat(): Promise<ToolContext> {
  const dm = await openPersonAgentDm(w.f.db, w.f.org.id, w.f.owner.id, w.f.agent.id);
  const message = await postPersonMessage(w.f, w.f.owner.id, w.f.org.id, dm.id, { body: "Send Rui the files." });
  const [run] = await w.f.db.select().from(agentRuns).where(eq(agentRuns.triggerMessageId, message.id));
  return w.contextOf(run?.id);
}
const upload = (name: string, content: Uint8Array, channelId = w.f.general.id) =>
  createFileArtifact(w.f.artifactDeps, person(), w.f.org.id, {
    title: name,
    name,
    bytes: content,
    contentType: "text/plain",
    channelId,
  });
const write = () =>
  createArtifact(w.f.artifactDeps, person(), w.f.org.id, {
    title: "Proposal",
    content: { kind: "document", markdown: "Forty a month." },
    channelId: w.f.general.id,
  });
/** Somebody types in a document. */
async function typedIn(fileId: string) {
  const doc = new Y.Doc();
  doc.getMap("test").set("typed", "more");
  const change = { update: Y.encodeStateAsUpdate(doc), actor: { type: "person" as const, id: w.f.owner.id } };
  await appendChanges(w.f.db, w.f.org.id, fileId, [change], new Date());
}
const email = (file_ids: string[], more: Record<string, unknown> = {}) => ({
  to: ["rui@example.net"],
  subject: "Files",
  body: "Here they are.",
  file_ids,
  ...more,
});
async function lastCard() {
  const [card] = await w.f.db.select().from(approvals).orderBy(desc(approvals.createdAt)).limit(1);
  if (!card) throw new Error("no card");
  return card;
}
/** A person's yes to the last request, done as its run does when it goes on. */
async function approved(ctx: ToolContext) {
  const { id } = await lastCard();
  await decideApproval(w.f, w.f.owner.id, w.f.org.id, id, { decision: "approve", read: true, files: true });
  return w.f.tools?.executeApproved(ctx, await lastCard());
}
const sentFiles = () =>
  w.ms.sent.map((s) => s.attachments.map((a) => [a.filename, Buffer.from(a.content, "base64").toString("latin1")]));

describe("files on an agent's own email", () => {
  test("a person sees each by name, and a yes sends those, a document as its PDF", async () => {
    w = await mailWorld();
    const file = await upload("prices.txt", bytes("Tea 4"));
    const doc = await write();
    const ctx = await chat();
    // To a colleague too, whom an email with no files asks nobody for.
    const to = { to: [w.f.owner.email] };
    expect(await w.call(ctx, "mail_own_send", email([], to))).toMatchObject({ asked: false });
    expect(await w.call(ctx, "mail_own_send", email([file.id, `${doc.id}.PDF`], to))).toMatchObject({ asked: true });
    const card = await lastCard();
    expect(card.title).toEndWith('"Files" with prices.txt, Proposal.pdf');
    const view = await getApproval(w.f.db, w.f.owner.id, w.f.org.id, card.id);
    expect(view.email?.files).toEqual([
      { id: file.id, version: 1, name: "prices.txt", size: 5 },
      { id: doc.id, version: null, name: "Proposal.pdf", size: expect.any(Number) },
    ]);
    // What is uploaded over it since is not what was approved.
    await addFileVersion(w.f.artifactDeps, person(), w.f.org.id, file.id, {
      name: "prices.txt",
      bytes: bytes("Tea 9"),
    });
    expect((await approved(ctx))?.content).toStartWith("Sent");
    expect(sentFiles().at(-1)).toEqual([
      ["prices.txt", "Tea 4"],
      ["Proposal.pdf", expect.stringMatching(/^%PDF/)],
    ]);
    const [item] = await w.f.db.select().from(agentMailItems).where(eq(agentMailItems.approvalId, card.id));
    const thread = await readAgentEmailThread(w.f.db, w.f.owner.id, w.f.org.id, w.f.agent.id, item?.threadId ?? "");
    expect(thread.items.at(-1)?.attachments).toEqual(view.email?.files as never);
    // Cut off by a restart and run again: it went, whatever became of its files.
    await typedIn(doc.id);
    await w.f.db.update(approvals).set({ executedAt: new Date(), result: null }).where(eq(approvals.id, card.id));
    expect((await w.f.tools?.executeApproved(ctx, await lastCard()))?.content).toStartWith("Sent");
    expect(w.ms.sent).toHaveLength(2);
    const audits = await w.f.db.select().from(auditLog).where(eq(auditLog.action, "mail.sent"));
    expect(audits.map((a) => a.details.files)).toContainEqual(["prices.txt", "Proposal.pdf"]);
  });

  test("a document changed or a file deleted after the card is not sent", async () => {
    w = await mailWorld();
    const doc = await write();
    const file = await upload("prices.txt", bytes("Tea 4"));
    const ctx = await chat();
    await w.call(ctx, "mail_own_send", email([doc.id]));
    await typedIn(doc.id);
    expect(await approved(ctx)).toMatchObject({ isError: true, content: expect.stringContaining("was changed") });
    await w.call(ctx, "mail_own_send", email([file.id]));
    await deleteArtifact(w.f.artifactDeps, w.f.owner.id, w.f.org.id, file.id);
    expect(await approved(ctx)).toMatchObject({ isError: true });
    expect(w.ms.sent).toEqual([]);
  });

  test("a run a stranger's email started always asks, on a card to read whole, and hears nothing of a file it can't have", async () => {
    w = await mailWorld();
    const file = await upload("prices.txt", bytes("Tea 4"));
    const closed = await createChannel(w.f.db, w.f.owner.id, w.f.org.id, { name: "board", visibility: "private" });
    const secret = await upload("salaries.txt", bytes("Ana 90"), closed.id);
    for (const level of ["risky", "never"] as const) {
      await setLevel(level);
      const { item } = await w.arrives({ from: `rui-${level}@example.net` });
      const ctx = await w.contextOf(item.runId);
      const reply = (id: string) => w.call(ctx, "mail_own_reply", { email_id: item.id, body: "Here.", file_ids: [id] });
      const refused = await reply(secret.id);
      expect(refused).toMatchObject({ isError: true, text: `File ${secret.id} can't be attached.` });
      expect(await reply(file.id)).toMatchObject({ asked: true });
      expect((await lastCard()).origin).toEqual({ kind: "unattended", stranger: true, inside: true });
      expect((await approved(ctx))?.content).not.toContain("prices");
    }
    expect(sentFiles()).toEqual([[["prices.txt", "Tea 4"]], [["prices.txt", "Tea 4"]]]);
  });

  test("from a mailbox too, such a run's file waits on a card to read whole, and leaves by the name it shows", async () => {
    const m = await mailSetup({
      make: async (options) => {
        w = await mailWorld(options);
        return w.f;
      },
    });
    const account = await imapAccount(m);
    await giveMail(m, account.id, "read_write", { sendWithoutAsking: true, allowedRecipients: ["rui@example.net"] });
    // Written as a link, which other cards of such a run undo.
    const file = await upload("Plan [final](2).txt", bytes("Ana 90"));
    const body = "word ".repeat(1000).trim();
    for (const level of ["risky", "never"] as const) {
      await setLevel(level);
      const { item } = await w.arrives({ from: `rui-${level}@example.net` });
      const ctx = await w.contextOf(item.runId);
      expect(await w.call(ctx, "mail_support_send", email([file.id], { body }))).toMatchObject({ asked: true });
      const card = await lastCard();
      expect(card.origin).toEqual({ kind: "unattended", stranger: true, inside: true });
      const all = { ids: [card.id], decision: "approve" as const, files: true };
      expect((await decideApprovals(w.f, w.f.owner.id, w.f.org.id, all)).skipped).toEqual([card.id]);
      const view = await getApproval(w.f.db, w.f.owner.id, w.f.org.id, card.id);
      expect(view.email).toMatchObject({ body, files: [{ name: "Plan [final](2).txt" }] });
      expect((await approved(ctx))?.content).toStartWith("Sent");
    }
    expect(m.box.state.sent.map((s) => s.attachments?.map((a) => a.filename))).toEqual([
      ["Plan [final](2).txt"],
      ["Plan [final](2).txt"],
    ]);
  });

  test("a yes from a place that doesn't name the files sends nothing: an older app, a batch", async () => {
    w = await mailWorld();
    const file = await upload("prices.txt", bytes("Tea 4"));
    const ctx = await chat();
    await w.call(ctx, "mail_own_send", email([file.id]));
    const { id } = await lastCard();
    const [db, me, org] = [w.f, w.f.owner.id, w.f.org.id] as const;
    await expect(decideApproval(db, me, org, id, { decision: "approve", read: true })).rejects.toMatchObject({
      code: "approval.read_first",
    });
    expect(await decideApprovals(db, me, org, { ids: [id], decision: "approve" })).toMatchObject({ skipped: [id] });
    expect(await decideApprovals(db, me, org, { ids: [id], decision: "approve", files: true })).toMatchObject({
      approvals: [{ id, status: "approved" }],
      skipped: [],
    });
  });

  test("a name leaves as its card shows it, with nothing hidden in it", async () => {
    w = await mailWorld();
    const file = await upload("invoice\u202efdp\u200b  1.txt", bytes("Tea 4"));
    const ctx = await chat();
    await w.call(ctx, "mail_own_send", email([file.id]));
    const { id } = await lastCard();
    const view = await getApproval(w.f.db, w.f.owner.id, w.f.org.id, id);
    expect(view.email?.files?.[0]?.name).toBe("invoicefdp 1.txt");
    await approved(ctx);
    expect(sentFiles()).toEqual([[["invoicefdp 1.txt", "Tea 4"]]]);
  });

  test("two emails that differ only by a file both leave, the same one again doesn't", async () => {
    w = await mailWorld();
    await setLevel("never");
    const [a, b] = [await upload("a.txt", bytes("a")), await upload("b.txt", bytes("b"))];
    const ctx = await chat();
    for (const [ids, isError] of [
      [[a.id], false],
      [[b.id], false],
      [[], false],
      [[b.id, b.id.toUpperCase()], true],
    ] as const)
      expect([ids, (await w.call(ctx, "mail_own_send", email([...ids]))).isError]).toEqual([ids, isError]);
    expect(sentFiles()).toEqual([[["a.txt", "a"]], [["b.txt", "b"]], []]);
  });

  test("past 10 MB together it is refused before anybody is asked; one the mail service won't take is told", async () => {
    w = await mailWorld();
    const [a, b] = [await upload("a.bin", new Uint8Array(6 << 20)), await upload("b.bin", new Uint8Array(6 << 20))];
    const ctx = await chat();
    const big = await w.call(ctx, "mail_own_send", email([a.id, b.id]));
    expect(big).toMatchObject({ isError: true, text: expect.stringContaining("10 MB") });
    await setLevel("never");
    const program = await upload("setup.exe", bytes("MZ"));
    w.ms.next("POST /inboxes/", { status: 422, name: "validation_error" });
    const said = await w.call(ctx, "mail_own_send", email([program.id]));
    expect(said).toMatchObject({ isError: true, text: expect.stringContaining("one of its files") });
  });

  test("one that waited for the mail service leaves with its files, and not once they changed", async () => {
    w = await mailWorld();
    await setLevel("never");
    const file = await upload("a.txt", bytes("first"));
    const doc = await write();
    const renamed = await write();
    const ctx = await chat();
    w.ms.next("POST /inboxes/", "unreachable", 3);
    for (const id of [file.id, doc.id, renamed.id])
      expect((await w.call(ctx, "mail_own_send", email([id]))).text).toContain("goes out by itself");
    await addFileVersion(w.f.artifactDeps, person(), w.f.org.id, file.id, { name: "a.txt", bytes: bytes("second") });
    await typedIn(doc.id);
    await renameArtifact(w.f.artifactDeps, person(), w.f.org.id, renamed.id, "Our margin is 80 percent");
    await finishSends(w.f.db, new Date(Date.now() + 5 * MINUTE), { artifacts: w.f.artifactDeps });
    expect(sentFiles()).toEqual([[["a.txt", "first"]]]);
    expect((await w.items()).map((i) => [i.state, i.reason])).toEqual([
      ["sent", null],
      ["failed", "file_changed"],
      ["failed", "file_changed"],
    ]);
  });
});
