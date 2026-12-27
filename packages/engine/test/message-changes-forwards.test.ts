import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, rowsOf, schema, sql } from "@agenteschat/db";
import {
  type ArtifactDeps,
  addChannelMember,
  CONFIDENTIAL_KEEP_DAYS,
  consolidateItem,
  createArtifact,
  createChannel,
  createFileArtifact,
  createThreadFromRange,
  DELETED_MESSAGE_DAYS,
  deleteMessage,
  drainOutbox,
  editMessage,
  ensureThreadSummary,
  forwardedNote,
  getArtifact,
  getThread,
  insertMessage,
  listDms,
  listMessages,
  markThreadConfidential,
  messageVersionsOf,
  notifyMessage,
  openDm,
  postPersonMessage,
  pruneConfidential,
  pruneMessageVersions,
  recordOldForwards,
  restoreMessage,
  withForwarded,
} from "../src";
import { purgeChannel } from "../src/channel-deletion";
import { runReadOutsideById } from "../src/outside";
import { indexSource } from "../src/search";
import { addMember, type Fixture, setup } from "./fixtures";

/** A message forwarded elsewhere (ADR 0337) and then deleted, edited or brought back (ADR 0336). */

let f: Fixture;
let bia: { id: string };
/** Ana's and Bia's own conversation, and a private channel Bia isn't in. */
let theirs: string;
let secret: string;
const start = async (options: Parameters<typeof setup>[0] = {}) => {
  f = await setup(options);
  bia = await addMember(f.db, f.org.id, "member", "Bia");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  theirs = (await openDm(f.db, f.owner.id, f.org.id, { userId: bia.id })).id;
  secret = (await createChannel(f.db, f.owner.id, f.org.id, { name: "diretoria", visibility: "private" })).id;
};
beforeEach(() => start());
afterEach(() => f?.close());

const deps = () => ({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps });
type Extra = Partial<Parameters<typeof postPersonMessage>[4]>;
const post = (body: string, extra: Extra = {}, channelId = secret, userId = f.owner.id, files = f.artifactDeps) =>
  postPersonMessage({ db: f.db, pubsub: f.pubsub, files }, userId, f.org.id, channelId, { body, ...extra });
const pass = (id: string, body = "", channelId = theirs, userId = f.owner.id) =>
  post(body, { forward: id }, channelId, userId);
const edit = (id: string, body: string, userId = f.owner.id) => editMessage(deps(), userId, f.org.id, id, { body });
const remove = (id: string, userId = f.owner.id) => deleteMessage(deps(), userId, f.org.id, id);
const restore = (id: string, userId = f.owner.id) => restoreMessage(deps(), userId, f.org.id, id);
const eraseLater = () => pruneMessageVersions({ db: f.db }, new Date(Date.now() + (DELETED_MESSAGE_DAYS + 1) * 864e5));
const row = async (id: string) => {
  const [m] = await f.db.select().from(schema.messages).where(eq(schema.messages.id, id));
  if (!m) throw new Error("no row");
  return m;
};
const metaOf = async (id: string) =>
  (await row(id)).meta as { forwarded: Record<string, unknown>; artifacts?: unknown };
const upload = (title: string, channelId = secret) =>
  createFileArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
    title,
    name: title,
    bytes: new TextEncoder().encode(title),
    contentType: "text/plain",
    channelId,
  });
const there = async (id: string) =>
  getArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, id).then(
    () => true,
    () => false,
  );
/** The tables, whichever they are, with a row that says `word`, but the audit log, which names files. */
const saying = async (word: string) => {
  const names = rowsOf<{ name: string }>(
    await f.db.execute(sql`select c.relname as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition and c.relname <> 'audit_log'
      order by 1`),
  );
  const each = names.map(
    ({ name }) =>
      sql`select ${name}::text as name where exists (select 1 from ${sql.identifier(name)} x where to_jsonb(x)::text like ${`%${word}%`})`,
  );
  return rowsOf<{ name: string }>(await f.db.execute(sql.join(each, sql` union all `))).map((r) => r.name);
};
/** Where deleted words wait for Undo, and nowhere else. */
const WAITING = ["message_forwards", "message_versions"];

describe("the copies elsewhere", () => {
  test("a delete takes its words, name and files out of them, not the comment; Undo brings all of it back", async () => {
    const file = await upload("abacaxi.txt");
    const said = await post("o preço do abacaxi", { attachments: [file.id] });
    const [alone, commented] = [await pass(said.id), await pass(said.id, "olha isso", f.general.id)];
    const before = [await row(alone.id), await row(commented.id)];
    const copy = (alone.meta.artifacts as { id: string }[])[0]?.id as string;
    expect(copy).not.toBe(file.id);

    await remove(said.id);
    for (const id of [alone.id, commented.id]) {
      const meta = await metaOf(id);
      expect(meta.forwarded).toEqual({
        messageId: said.id,
        // The apps find a name by the id.
        author: { type: "person", id: null },
        authorName: "",
        body: "",
        createdAt: said.createdAt,
        deleted: true,
        changedAt: expect.any(String),
      });
      expect(meta.artifacts).toBeUndefined();
    }
    expect((await row(commented.id)).body).toBe("olha isso");
    expect(await there(copy)).toBe(false);
    expect((await saying("preço do abacaxi")).sort()).toEqual(WAITING);
    // Agents read that it is gone, and nothing to answer in it.
    expect(forwardedNote(await row(alone.id))).toContain("deleted since");
    expect(forwardedNote(await row(alone.id))).not.toContain("say briefly");
    expect(withForwarded(await row(commented.id))).toBe("olha isso\n(forwarded message, deleted since)");

    await restore(said.id);
    expect([await row(alone.id), await row(commented.id)]).toEqual(before);
    expect(await there(copy)).toBe(true);
    await remove(said.id);
    expect(await metaOf(alone.id)).toMatchObject({ forwarded: { deleted: true } });
    await eraseLater();
    expect(await saying("preço do abacaxi")).toEqual([]);
    expect((await row(commented.id)).body).toBe("olha isso");
  });

  test("an edit changes none of them and marks none as edited; one made later says the new words", async () => {
    const said = await post("reunião às dez");
    const sent = await pass(said.id);
    const before = await row(sent.id);
    await edit(said.id, "reunião às onze");
    expect(await row(sent.id)).toEqual(before);
    expect((await pass(said.id)).meta.forwarded).toMatchObject({ body: "reunião às onze" });
    // Deleted after that, both lose what they said, and Undo gives each its own words again.
    await remove(said.id);
    expect((await saying("reunião às")).sort()).toEqual(WAITING);
    await restore(said.id);
    expect(await row(sent.id)).toEqual(before);
  });

  test("the comment can be edited, to nothing too; the forwarded words stay", async () => {
    const said = await post("o relatório");
    const sent = await pass(said.id, "vejam");
    await edit(sent.id, "");
    expect(await row(sent.id)).toMatchObject({ body: "", meta: { forwarded: { body: "o relatório" } } });
    expect((await messageVersionsOf(f.db, bia.id, f.org.id, sent.id)).map((v) => v.body)).toEqual(["", "vejam"]);
  });

  test("a passage quoted from the forwarded words is still said when the comment changes", async () => {
    const said = await post("o relatório saiu");
    const sent = await pass(said.id, "vejam");
    const quote = await post(
      "> o relatório saiu\n\nboa",
      { quotes: [{ text: "o relatório saiu", messageId: sent.id }] },
      theirs,
    );
    await edit(sent.id, "olhem");
    const [q] = (await row(quote.id)).meta.quotes as { source: { editedSince?: true } }[];
    expect(q?.source).not.toHaveProperty("editedSince");
  });

  test("a deleted one isn't forwarded, nor is what only passed it on; a comment beside it goes alone", async () => {
    const said = await post("segredo da berinjela");
    const [alone, commented] = [await pass(said.id), await pass(said.id, "isto aqui")];
    await remove(said.id);
    await expect(pass(said.id)).rejects.toMatchObject({ code: "message.forward_not_found" });
    await expect(pass(alone.id, "", f.general.id)).rejects.toMatchObject({ code: "message.forward_nothing" });
    const on = await pass(commented.id, "", f.general.id);
    expect(on.meta.forwarded).toMatchObject({ messageId: commented.id, body: "isto aqui" });
    await restore(said.id);
    expect((await metaOf(on.id)).forwarded.body).toBe("isto aqui");
  });

  test("deleted while the forward is being sent: nothing is sent, and no copy of its file stays", async () => {
    const file = await upload("plano.txt");
    const said = await post("o plano", { attachments: [file.id] });
    // Its file is copied after the message was read, and before the forward is written.
    let deleted = false;
    const during: ArtifactDeps = {
      ...f.artifactDeps,
      pubsub: Object.assign(Object.create(f.pubsub), {
        publish: async (...args: Parameters<typeof f.pubsub.publish>) => {
          if (!deleted) {
            deleted = true;
            await remove(said.id);
          }
          return f.pubsub.publish(...args);
        },
      }),
    };
    const count = () => f.db.$count(schema.messages);
    const before = await count();
    await expect(post("", { forward: said.id }, theirs, f.owner.id, during)).rejects.toMatchObject({
      code: "message.forward_not_found",
    });
    expect(deleted).toBe(true);
    expect(await count()).toBe(before);
    const files = await f.db.select().from(schema.artifacts);
    expect(files.filter((a) => a.channelId === theirs)).toMatchObject([{ deletedAt: expect.any(Date) }]);
  });
});

describe("a forward of a forward", () => {
  test("with nothing added it follows the first message, whatever happens to the one in between", async () => {
    const said = await post("abacaxi maduro");
    const first = await pass(said.id);
    const second = await pass(first.id, "", f.general.id);
    await remove(first.id);
    expect((await metaOf(second.id)).forwarded).toMatchObject({ messageId: said.id, body: "abacaxi maduro" });
    await remove(said.id);
    expect((await saying("abacaxi maduro")).sort()).toEqual(WAITING);
    expect((await metaOf(second.id)).forwarded.deleted).toBe(true);
    // The one in between comes back with nothing to say, until the first does.
    await restore(first.id);
    expect((await metaOf(first.id)).forwarded).toMatchObject({ deleted: true, body: "" });
    await restore(said.id);
    for (const id of [first.id, second.id])
      expect((await metaOf(id)).forwarded).toMatchObject({ authorName: "ana", body: "abacaxi maduro" });
  });

  const both = "berinjela aqui\n\n> **ana:** abacaxi\n> maduro";
  for (const [order, back] of [
    [["said", "middle"], "said"],
    [["said", "middle"], "middle"],
    [["middle", "said"], "said"],
    [["middle", "said"], "middle"],
  ] as const)
    test(`${order.join(" then ")} deleted, ${back} back: only what is there again is said`, async () => {
      const photo = await upload("foto.txt");
      const said = await post("abacaxi\nmaduro", { attachments: [photo.id] });
      const middle = await pass(said.id, "berinjela aqui");
      const last = await pass(middle.id, "e mais isto", f.general.id, bia.id);
      const onward = await pass(last.id, "", secret);
      const ids = { said: said.id, middle: middle.id };
      const files = async (id: string) =>
        ((await metaOf(id)).artifacts as { title: string }[] | undefined)?.length ?? 0;
      expect((await metaOf(last.id)).forwarded.body).toBe(both);
      expect((await metaOf(onward.id)).forwarded.body).toBe(
        `e mais isto\n\n> **ana:** ${both.replaceAll("\n", "\n> ").replaceAll("> \n", ">\n")}`,
      );
      expect(await files(onward.id)).toBe(1);

      for (const which of order) {
        await remove(ids[which]);
        if (which === "said" && order[0] === "said") {
          expect((await metaOf(last.id)).forwarded).toMatchObject({ body: "berinjela aqui", authorName: "ana" });
          expect((await metaOf(last.id)).forwarded.deleted).toBeUndefined();
          expect((await metaOf(onward.id)).forwarded.body).toBe("e mais isto\n\n> **ana:** berinjela aqui");
          expect(await files(onward.id)).toBe(0);
        }
      }
      for (const word of ["abacaxi", "berinjela"]) expect((await saying(word)).sort()).toEqual(WAITING);
      expect((await metaOf(onward.id)).forwarded.body).toBe("e mais isto");
      expect((await row(last.id)).body).toBe("e mais isto");

      await restore(ids[back]);
      expect((await saying(back === "said" ? "berinjela" : "abacaxi")).sort()).toEqual(WAITING);
      expect((await metaOf(last.id)).forwarded).toMatchObject(
        back === "said" ? { deleted: true, body: "" } : { body: "berinjela aqui" },
      );
      expect(await files(onward.id)).toBe(0);
      await eraseLater();
      expect(await saying(back === "said" ? "berinjela" : "abacaxi")).toEqual([]);
    });

  test("an Undo while the daily erase goes through what is due keeps all the message has", async () => {
    const said = await post("o original é abacaxi");
    const first = await post("primeira");
    const sent = await pass(said.id, "olhem");
    await edit(sent.id, "olhem só");
    await remove(first.id);
    await remove(sent.id);
    let erasing = 0;
    const db = new Proxy(f.db, {
      get: (target, key) => {
        const own = Reflect.get(target, key);
        if (key !== "transaction" && key !== "delete") return own;
        return (...args: unknown[]) => {
          const erase = () => (own as (...a: unknown[]) => PromiseLike<unknown>).apply(target, args);
          // Once the page is read, before the first of it is erased.
          if (erasing++ > 0) return erase();
          if (key === "transaction") return restore(sent.id).then(erase);
          return {
            where: (which: unknown) =>
              restore(sent.id).then(() => target.delete(args[0] as never).where(which as never)),
          };
        };
      },
    });
    await pruneMessageVersions({ db }, new Date(Date.now() + (DELETED_MESSAGE_DAYS + 1) * 864e5));
    expect(erasing).toBeGreaterThan(0);
    expect((await row(sent.id)).body).toBe("olhem só");
    expect((await messageVersionsOf(f.db, f.owner.id, f.org.id, sent.id)).map((v) => v.body)).toEqual([
      "olhem só",
      "olhem",
    ]);
    await expect(restore(first.id)).rejects.toMatchObject({ code: "message.erased" });
    await remove(said.id);
    expect((await metaOf(sent.id)).forwarded).toMatchObject({ deleted: true, body: "" });
    await eraseLater();
    expect(await saying("abacaxi")).toEqual([]);
  });

  test("both back: every one of them as it was", async () => {
    const said = await post("abacaxi", { attachments: [(await upload("foto.txt")).id] });
    const middle = await pass(said.id, "berinjela");
    const last = await pass(middle.id, "", f.general.id);
    const ids = [middle.id, last.id];
    const before = await Promise.all(ids.map(row));
    for (const undo of [
      [said.id, middle.id],
      [middle.id, said.id],
    ]) {
      await remove(middle.id);
      await remove(said.id);
      for (const id of undo) await restore(id);
      expect(await Promise.all(ids.map(row))).toEqual(before);
      for (const m of before)
        for (const a of m.meta.artifacts as { id: string }[]) expect(await there(a.id)).toBe(true);
    }
  });

  test("the channel of a deleted message goes for good: what it said never comes back", async () => {
    const said = await post("abacaxi");
    const middle = await pass(said.id, "berinjela");
    const last = await pass(middle.id, "", f.general.id);
    await remove(said.id);
    await f.db.update(schema.channels).set({ deletedAt: new Date() }).where(eq(schema.channels.id, secret));
    await purgeChannel({ db: f.db }, f.org.id, secret);
    await remove(middle.id);
    await restore(middle.id);
    for (const id of [middle.id, last.id]) expect(JSON.stringify(await row(id))).not.toContain("abacaxi");
    await eraseLater();
    expect(await saying("abacaxi")).toEqual([]);
  });
});

describe("files", () => {
  test("a file that went as it is leaves the copy with the words, and goes to the trash with its message", async () => {
    const file = await upload("aberto.txt", f.general.id);
    const said = await post("", { attachments: [file.id] }, f.general.id);
    const sent = await pass(said.id);
    expect(sent.meta.artifacts).toMatchObject([{ id: file.id }]);
    await remove(said.id);
    expect((await metaOf(sent.id)).artifacts).toBeUndefined();
    expect(await there(file.id)).toBe(false);
    await restore(said.id);
    expect((await metaOf(sent.id)).artifacts).toMatchObject([{ id: file.id }]);
    expect(await there(file.id)).toBe(true);
  });

  test("a copy used there since stays in the Drive, without its link on the forwarded message", async () => {
    const said = await post("", { attachments: [(await upload("nota.txt")).id] });
    const sent = await pass(said.id);
    const copy = (sent.meta.artifacts as { id: string }[])[0]?.id as string;
    const again = await post("de novo", { attachments: [copy] }, theirs);
    await remove(said.id);
    expect((await metaOf(sent.id)).artifacts).toBeUndefined();
    expect(await metaOf(again.id)).toMatchObject({ artifacts: [{ id: copy }] });
    expect(await there(copy)).toBe(true);
  });

  test("a copied document goes and comes back too; one somebody wrote in since stays", async () => {
    const make = (title: string) =>
      createArtifact(f.artifactDeps, { type: "person", userId: f.owner.id }, f.org.id, {
        title,
        content: { kind: "document", markdown: `# ${title}` },
        channelId: secret,
      });
    const said = await post("", { attachments: [(await make("Ata")).id, (await make("Pauta")).id] });
    const sent = await pass(said.id);
    const [untouched, written] = (sent.meta.artifacts as { id: string }[]).map((a) => a.id) as [string, string];
    await f.db
      .update(schema.liveDocs)
      .set({ editedAt: new Date(Date.now() + 1000) })
      .where(eq(schema.liveDocs.artifactId, written));
    await remove(said.id);
    expect([await there(untouched), await there(written)]).toEqual([false, true]);
    await restore(said.id);
    expect(await there(untouched)).toBe(true);
    // The same when the one that passed it on goes.
    await remove(sent.id);
    expect([await there(untouched), await there(written)]).toEqual([false, true]);
    await restore(sent.id);
    expect(await there(untouched)).toBe(true);
  });

  test("who passed it on has left: the copy still goes with the words, and comes back", async () => {
    const said = await post("", { attachments: [(await upload("nota.txt", f.general.id)).id] }, f.general.id);
    const room = await createChannel(f.db, bia.id, f.org.id, { name: "sala", visibility: "private" });
    // From a private conversation it goes as a copy.
    const inside = await pass(said.id, "", theirs);
    await f.db
      .update(schema.artifacts)
      .set({ channelId: theirs })
      .where(eq(schema.artifacts.id, (inside.meta.artifacts as { id: string }[])[0]?.id as string));
    const sent = await pass(inside.id, "", room.id, bia.id);
    const copy = (sent.meta.artifacts as { id: string }[])[0]?.id as string;
    await f.db.delete(schema.organizationMembers).where(eq(schema.organizationMembers.userId, bia.id));
    const state = async () =>
      (await f.db.select().from(schema.artifacts).where(eq(schema.artifacts.id, copy)))[0]?.deletedAt;
    await remove(said.id);
    expect(await state()).toBeInstanceOf(Date);
    await restore(said.id);
    expect(await state()).toBeNull();
  });

  test("a file an agent's email waits to send, or sent, stays", async () => {
    const [waits, went] = [await upload("a.txt"), await upload("b.txt")];
    const said = await post("manda pro cliente", { attachments: [waits.id, went.id] });
    await f.db.insert(schema.agentMailItems).values({
      orgId: f.org.id,
      agentId: f.agent.id,
      direction: "out",
      state: "sent",
      at: new Date(),
      attachments: [{ id: went.id, name: "b.txt", size: 1, contentType: "text/plain", pin: "1" }],
    });
    const run = await runOf(said.id);
    await f.db.insert(schema.approvals).values({
      orgId: f.org.id,
      runId: run.id,
      agentId: f.agent.id,
      channelId: secret,
      threadRootId: said.id,
      toolUseId: "tool-1",
      tool: "mail_own_send",
      scope: "mail:send",
      actionHash: "hash",
      title: "Send an email",
      params: { file_ids: [waits.id] },
      expiresAt: new Date(Date.now() + 3600_000),
    });
    await remove(said.id);
    expect([await there(waits.id), await there(went.id)]).toEqual([true, true]);
  });
});

const runOf = async (messageId: string) => {
  const m = await row(messageId);
  const [run] = await f.db
    .insert(schema.agentRuns)
    .values({
      orgId: f.org.id,
      agentId: f.agent.id,
      channelId: m.channelId,
      threadRootId: m.threadId ?? m.id,
      triggerMessageId: m.id,
      trigger: "mention",
      hop: 0,
    })
    .returning();
  if (!run) throw new Error("no run");
  return run;
};

describe("what a copy's words reached", () => {
  test("its replies, quotes, inbox items, thread, lists and the search say it is gone; Undo writes them again", async () => {
    const said = await post("vender o abacaxi");
    const sent = await pass(said.id);
    await notifyMessage(deps(), f.org.id, sent.id);
    await indexSource(f.context, { orgId: f.org.id, kind: "message", sourceId: sent.id });
    const reply = await post("combinado", { replyTo: sent.id }, theirs, bia.id);
    const quote = await post(
      "> vender o abacaxi\n\nsim",
      { quotes: [{ text: "vender o abacaxi", messageId: sent.id }] },
      theirs,
      bia.id,
    );
    const answer = await post("no fio", { threadId: sent.id }, theirs, bia.id);
    const lines = async () => ({
      reply: (await row(reply.id)).meta.replyTo as { excerpt: string; deleted?: true },
      quote: ((await row(quote.id)).meta.quotes as { source: { deleted?: true } }[])[0]?.source.deleted,
      thread: await getThread(f.db, bia.id, f.org.id, sent.id),
      dm: JSON.stringify((await listDms(f.db, bia.id, f.org.id)).find((d) => d.channelId === theirs)),
    });
    expect(await lines()).toMatchObject({ reply: { excerpt: "vender o abacaxi" }, quote: undefined });
    expect((await saying("vender o abacaxi")).sort()).toEqual(["messages", "notifications", "search_documents"]);

    await remove(said.id);
    expect(await lines()).toMatchObject({
      reply: { excerpt: "", deleted: true },
      quote: true,
      thread: { rootDeleted: true },
    });
    // The passage is in the quoter's own words, and stays there as any quote's does.
    const quoter = await row(quote.id);
    await f.db.delete(schema.messages).where(eq(schema.messages.id, quote.id));
    expect((await saying("vender o abacaxi")).sort()).toEqual(WAITING);
    await f.db.insert(schema.messages).values(quoter);
    expect(await f.db.select().from(schema.notifications)).toEqual([]);

    await restore(said.id);
    expect(await lines()).toMatchObject({ reply: { excerpt: "vender o abacaxi" }, quote: undefined });
    expect((await getThread(f.db, bia.id, f.org.id, sent.id)).rootDeleted).toBeUndefined();
    expect(answer.threadId).toBe(sent.id);
  });

  test("a list says the last message was one that is gone", async () => {
    const said = await post("vender o abacaxi");
    await pass(said.id);
    await remove(said.id);
    const [dm] = (await listDms(f.db, bia.id, f.org.id)).filter((d) => d.channelId === theirs);
    expect(dm?.lastMessage).toMatchObject({ meta: { forwarded: { deleted: true } } });
  });

  test("a confidential thread's words, once pruned, don't come back with the Undo of what they passed on", async () => {
    const said = await post("a folha é abacaxi");
    const sent = await pass(said.id, "guardem", f.general.id);
    await remove(said.id);
    await f.db.transaction((tx) =>
      markThreadConfidential(tx, { orgId: f.org.id, channelId: f.general.id, rootId: sent.id }),
    );
    await f.db
      .update(schema.confidentialThreads)
      .set({ markedAt: new Date(Date.now() - (CONFIDENTIAL_KEEP_DAYS + 1) * 864e5) });
    await pruneConfidential({ db: f.db, pubsub: f.pubsub });
    expect(await saying("abacaxi")).toEqual(["message_versions"]);
    await restore(said.id);
    expect(JSON.stringify(await row(sent.id))).not.toContain("abacaxi");
  });

  test("a thread named by it is named again", async () => {
    const said = await post("vender o abacaxi");
    const sent = await pass(said.id, "", f.general.id);
    const thread = await createThreadFromRange(deps(), f.owner.id, {
      orgId: f.org.id,
      channelId: f.general.id,
      firstMessageId: sent.id,
      lastMessageId: sent.id,
    });
    expect((await row(thread.id)).body).toBe("vender o abacaxi");
    await remove(said.id);
    expect((await row(thread.id)).body).toBe("Thread");
  });

  test("a thread's summary that read it goes, and one being written meanwhile is not kept", async () => {
    await f.close();
    let change: (() => Promise<unknown>) | undefined;
    await start({ reply: () => ({ chunks: ["vão vender o abacaxi"], hold: change?.() }) });
    const said = await post("vender o abacaxi");
    const sent = await pass(said.id, "o que acham?", f.general.id);
    await post("eu topo", { threadId: sent.id }, f.general.id);
    const summarize = () => ensureThreadSummary(f.context, f.org.id, sent.id, { force: true });
    expect((await summarize())?.content).toContain("abacaxi");
    await remove(said.id);
    expect((await saying("abacaxi")).sort()).toEqual(WAITING);
    await restore(said.id);
    await post("bora", { threadId: sent.id }, f.general.id);
    change = () => remove(said.id);
    expect((await summarize())?.content ?? "").toBe("");
    expect((await saying("abacaxi")).sort()).toEqual(WAITING);
  });

  test("an inbox item being written while it is deleted keeps none of it", async () => {
    const said = await post("vender o abacaxi");
    const sent = await pass(said.id);
    // The delete lands after the message was read, right before the item is written.
    let done = false;
    const db = new Proxy(f.db, {
      get: (target, key) => {
        const own = Reflect.get(target, key);
        if (key !== "select") return own;
        return (...args: Parameters<typeof target.select>) => {
          const query = target.select(...args);
          const from = query.from.bind(query);
          query.from = ((table: Parameters<typeof from>[0]) => {
            if (done || (table as unknown) !== schema.notifications) return from(table);
            done = true;
            const at = { where: () => ({ limit: () => remove(said.id).then(() => []) }) };
            return at as unknown as ReturnType<typeof from>;
          }) as typeof query.from;
          return query;
        };
      },
    });
    await notifyMessage({ ...deps(), db }, f.org.id, sent.id);
    expect(done).toBe(true);
    expect(await f.db.select().from(schema.notifications)).toEqual([]);
  });

  test("memory that came from a copy with nothing beside it goes and comes back; a comment keeps it", async () => {
    const said = await post("o cofre é azul");
    const learn = async (content: string, from: string[]) =>
      (
        await consolidateItem(f.db, {
          orgId: f.org.id,
          kind: "fact",
          scopeType: "agent",
          scopeId: f.agent.id,
          agentId: f.agent.id,
          subject: content,
          content,
          sourceIds: from,
          evidence: from.map((ref) => ({ type: "human" as const, ref, at: new Date().toISOString() })),
          confidence: 0.95,
          createdByKind: "person",
          createdById: f.owner.id,
        })
      ).item.id;
    const contentOf = async (id: string) =>
      (await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.id, id)))[0]?.content;
    const [alone, commented] = [await pass(said.id), await pass(said.id, "guarda isto")];
    const other = await post("outro assunto");
    const items = [
      await learn("O cofre é azul", [alone.id]),
      await learn("A cor do cofre", [alone.id, other.id]),
      await learn("Guardar", [commented.id]),
    ];
    const contents = () => Promise.all(items.map(contentOf));
    await remove(said.id);
    expect(await contents()).toEqual(["", "A cor do cofre", "Guardar"]);
    await expect(learn("De novo o cofre", [alone.id])).rejects.toMatchObject({ code: "conflict" });
    await remove(other.id);
    expect(await contents()).toEqual(["", "", "Guardar"]);
    await restore(said.id);
    expect(await contents()).toEqual(["O cofre é azul", "A cor do cofre", "Guardar"]);
  });

  test("a run that read outside words in a message is still held as one that did once it is deleted", async () => {
    const outside = await insertMessage(f.db, {
      orgId: f.org.id,
      channelId: f.general.id,
      author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
      body: "o que a página diz",
      meta: { readOutside: true },
    });
    const passed = await pass(outside.id, "resolve isto");
    const [forwarded, posts] = [passed.id, (await post("resolve", { meta: { outsideContext: [{ text: "x" }] } })).id];
    for (const id of [forwarded, posts]) {
      const run = await runOf(id);
      await remove(id);
      expect(await runReadOutsideById(f.db, f.org.id, run.id)).toBe(true);
    }
  });

  test("the apps are told of every copy, as of an edited message", async () => {
    const said = await post("vender o abacaxi");
    const sent = await pass(said.id);
    const seen: { type: string; messageId?: string; changedMessage?: { id: string; editedAt: string | null } }[] = [];
    const stop = await f.pubsub.subscribe(`channel:${theirs}`, (raw) => {
      seen.push(typeof raw === "string" ? JSON.parse(raw) : (raw as never));
    });
    await remove(said.id);
    await stop();
    expect(seen).toMatchObject([
      {
        type: "message.created",
        changedMessage: { id: sent.id, editedAt: null, meta: { forwarded: { deleted: true } } },
      },
    ]);
    const [listed] = await listMessages(f.db, bia.id, f.org.id, theirs, {});
    expect(listed?.meta.forwarded).toMatchObject({ deleted: true });
    await drainOutbox(f.db, f.handlers);
  });
});

describe("passed on by a server from before the table that ties them", () => {
  /** As that server left it. */
  const untied = () => f.db.delete(schema.messageForwards);
  const tie = () => recordOldForwards(deps());

  test("it follows its original from then on, with the file copied for it; once more changes nothing", async () => {
    const [file, open] = [await upload("abacaxi.txt"), await upload("aberto.txt", f.general.id)];
    await f.db.update(schema.artifacts).set({ share: "everyone" }).where(eq(schema.artifacts.id, open.id));
    const said = await post("vender o abacaxi", { attachments: [file.id, open.id] });
    const sent = await pass(said.id);
    const before = await row(sent.id);
    const ties = () => f.db.select().from(schema.messageForwards);
    const own = await ties();
    await untied();
    expect(await tie()).toBe(1);
    expect(await ties()).toEqual(own);
    expect(await tie()).toBe(0);
    expect(await row(sent.id)).toEqual(before);

    const copy = own[0]?.brought.files.find((x) => x.copied)?.id as string;
    await remove(said.id);
    expect((await metaOf(sent.id)).forwarded).toMatchObject({ deleted: true, body: "" });
    expect((await metaOf(sent.id)).artifacts).toBeUndefined();
    expect([await there(copy), await there(open.id)]).toEqual([false, true]);
    await restore(said.id);
    expect(await row(sent.id)).toEqual(before);
    expect(await there(copy)).toBe(true);
    await remove(said.id);
    await eraseLater();
    expect(await saying("vender o abacaxi")).toEqual([]);
  });

  test("one that can't be tied is told of at the end, and those after it are tied all the same", async () => {
    const said = await post("vender o abacaxi");
    const [bad, good] = [await pass(said.id), await pass(said.id)];
    await untied();
    const names = (source: string) =>
      f.db.execute(
        sql`update messages set meta = jsonb_set(meta, '{forwarded,messageId}', to_jsonb(${source}::text)) where id = ${bad.id}`,
      );
    await names("no id");
    await expect(tie()).rejects.toThrow("1 forwarded messages weren't tied");
    const tied = async () => (await f.db.select().from(schema.messageForwards)).map((row) => row.messageId);
    expect(await tied()).toEqual([good.id]);
    // The next start tries that one alone again.
    await names(said.id);
    expect(await tie()).toBe(1);
    expect((await tied()).sort()).toEqual([bad.id, good.id].sort());
  });

  test("its original deleted before that: the words go then, and what they reached; Undo brings them back", async () => {
    const said = await post("vender o abacaxi");
    const sent = await pass(said.id);
    const reply = await post("sim", { replyTo: sent.id }, theirs);
    const { item } = await consolidateItem(f.db, {
      orgId: f.org.id,
      kind: "fact",
      scopeType: "agent",
      scopeId: f.agent.id,
      agentId: f.agent.id,
      subject: "Venda",
      content: "Vão vender o abacaxi",
      sourceIds: [sent.id],
      evidence: [{ type: "human", ref: sent.id, at: new Date().toISOString() }],
      confidence: 0.95,
      createdByKind: "person",
      createdById: f.owner.id,
    });
    await untied();
    await remove(said.id);
    expect((await metaOf(sent.id)).forwarded.body).toBe("vender o abacaxi");
    await tie();
    expect((await metaOf(sent.id)).forwarded).toMatchObject({ deleted: true, body: "" });
    expect((await row(reply.id)).meta.replyTo).toMatchObject({ deleted: true, excerpt: "" });
    expect((await saying("abacaxi")).sort()).toEqual(WAITING);
    await restore(said.id);
    expect((await metaOf(sent.id)).forwarded.body).toBe("vender o abacaxi");
    const [back] = await f.db.select().from(schema.contextItems).where(eq(schema.contextItems.id, item.id));
    expect(back?.content).toBe("Vão vender o abacaxi");
  });

  test("deleted itself before that, it comes back with what is left of its original", async () => {
    const said = await post("vender o abacaxi");
    const sent = await pass(said.id, "olhem");
    await untied();
    await remove(sent.id);
    await tie();
    await remove(said.id);
    await restore(sent.id);
    expect(await row(sent.id)).toMatchObject({ body: "olhem", meta: { forwarded: { deleted: true, body: "" } } });
  });
});
