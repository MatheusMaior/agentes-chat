import { afterEach, describe, expect, test } from "bun:test";
import { and, eq, schema } from "@agenteschat/db";
import {
  addChannelMember,
  consolidateItem,
  createAgent,
  DELETED_MESSAGE_DAYS,
  deleteMessage,
  drainOutbox,
  editContextItem,
  getAgent,
  getContextItems,
  insertContextItem,
  listProposals,
  memoriesFor,
  postPersonMessage,
  proposeFromItem,
  pruneMessageVersions,
  RIGHT_HAND,
  reflectThread,
  restoreMessage,
  SETTLE_JOB,
  undoProposal,
} from "../src";
import { consolidateByMeaning, consolidateOrg } from "../src/context/consolidate";
import { settleProposals } from "../src/context/proposal-review";
import { decideProposal } from "../src/context/proposals";
import { createFakeJudge, type Judge } from "../src/judge";
import { spreadRule } from "../src/right-hand-rules";
import { indexSource } from "../src/search";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(() => f?.close());

const deps = () => ({ db: f.db, pubsub: f.pubsub, artifacts: f.artifactDeps });
const post = (body: string, threadId?: string) =>
  postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body, threadId });
const remove = (id: string) => deleteMessage(deps(), f.owner.id, f.org.id, id);
const restore = (id: string) => restoreMessage(deps(), f.owner.id, f.org.id, id);
const items = () => f.db.select().from(schema.contextItems);
const itemOf = async (id: string) => (await items()).find((i) => i.id === id);
const proposals = () => f.db.select().from(schema.contextProposals);
/** Every table that may keep the words, as one text. */
const everything = async () =>
  JSON.stringify([
    await items(),
    await proposals(),
    await f.db.select().from(schema.messageVersions),
    await f.db.select().from(schema.messages),
  ]);
const eraseLater = () => pruneMessageVersions({ db: f.db }, new Date(Date.now() + (DELETED_MESSAGE_DAYS + 1) * 864e5));

type NewItem = Parameters<typeof consolidateItem>[1];
/** What `from` said, remembered for the fixture's agent in a person's name. */
const learn = async (content: string, from: string[], more: Partial<NewItem> = {}) =>
  (
    await consolidateItem(f.db, {
      orgId: f.org.id,
      kind: "lesson",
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
      ...more,
    })
  ).item;
/** A judge that lets `meanwhile` happen before its first answer. */
const slowJudge = (meanwhile: () => Promise<unknown>, answer?: Parameters<typeof createFakeJudge>[0]): Judge => {
  const judge = createFakeJudge(answer);
  let first = true;
  return {
    ...judge,
    ask: async (request) => {
      if (first) {
        first = false;
        await meanwhile();
      }
      return judge.ask(request);
    },
  };
};

describe("two messages deleted, one brought back", () => {
  const orders = [
    ["a", "b", "a"],
    ["a", "b", "b"],
    ["b", "a", "a"],
    ["b", "a", "b"],
  ] as const;
  for (const [first, second, back] of orders)
    test(`${first} then ${second} deleted, ${back} back: what ${back} said and nothing of the other, which the erase takes for good`, async () => {
      let answer: unknown;
      f = await setup({ reply: () => ({ chunks: [JSON.stringify(answer)] }) });
      const root = await post("um assunto");
      const ids = { a: (await post("gosta de café", root.id)).id, b: (await post("mora em Lima", root.id)).id };
      const note = (text: string, ...sources: string[]) => ({ name: "Bia", type: "person", note: text, sources });
      answer = {
        summary: "",
        items: [],
        entities: [
          note("gosta de café", "m2"),
          note("mora em Lima", "m3"),
          note("trabalha com vendas", "m2", "m3"),
          note("toca violão", "m1"),
        ],
      };
      await reflectThread(f.context, { orgId: f.org.id, threadRootId: root.id });
      const profile = async () => {
        const [head] = (await items()).filter((i) => i.kind === "entity_profile" && !i.supersededBy);
        return head?.content.split("\n").filter(Boolean);
      };
      const lines = { a: "- gosta de café", b: "- mora em Lima", both: "- trabalha com vendas", root: "- toca violão" };
      const whole = [lines.a, lines.b, lines.both, lines.root];
      expect(await profile()).toEqual(whole);
      const all = await items();
      const alone = { a: await learn("café sem açúcar", [ids.a]), b: await learn("rua das flores", [ids.b]) };
      const shared = await learn("vende na loja", [ids.a, ids.b]);
      const present = async (id: string) => (await itemOf(id))?.status === "active";

      await remove(ids[first]);
      expect(await profile()).toEqual([lines[second], lines.both, lines.root]);
      expect(await present(shared.id)).toBe(true);
      await remove(ids[second]);
      expect(await profile()).toEqual([lines.root]);
      expect(await present(shared.id)).toBe(false);

      await restore(ids[back]);
      const other = back === "a" ? "b" : "a";
      expect(await profile()).toEqual([lines[back], lines.both, lines.root]);
      expect([await present(alone[back].id), await present(alone[other].id)]).toEqual([true, false]);
      expect(await itemOf(shared.id)).toMatchObject({
        status: "active",
        content: "vende na loja",
        title: shared.title,
      });

      const gone = other === "a" ? ["café"] : ["Lima", "flores"];
      expect(await eraseLater()).toBe(1);
      const left = await everything();
      for (const word of gone) expect(left).not.toContain(word);
      expect(await profile()).toEqual([lines[back], lines.both, lines.root]);
      expect(all).toHaveLength(4);
    });

  test("both back in either order: every version as it was, and deleted once more it goes again", async () => {
    let answer: unknown;
    f = await setup({ reply: () => ({ chunks: [JSON.stringify(answer)] }) });
    const root = await post("um assunto");
    const [a, b] = [await post("gosta de café", root.id), await post("mora em Lima", root.id)];
    const note = (text: string, source: string) => ({ name: "Bia", type: "person", note: text, sources: [source] });
    answer = { summary: "", items: [], entities: [note("gosta de café", "m2"), note("mora em Lima", "m3")] };
    await reflectThread(f.context, { orgId: f.org.id, threadRootId: root.id });
    const said = async () =>
      (await items())
        .map(({ id, status, scopeId, title, content, subjectKey }) => ({
          id,
          status,
          scopeId,
          title,
          content,
          subjectKey,
        }))
        .sort((x, y) => x.id.localeCompare(y.id));
    const before = await said();
    for (const [first, second] of [
      [a, b],
      [b, a],
    ] as const)
      for (const back of [
        [a, b],
        [b, a],
      ]) {
        await remove(first.id);
        await remove(second.id);
        expect((await said()).every((i) => i.content === "" && i.scopeId === null && i.status === "archived")).toBe(
          true,
        );
        for (const m of back) await restore(m.id);
        expect(await said()).toEqual(before);
      }
  });

  test("a line taken out never makes another version's older line look like its own", async () => {
    let answer: unknown;
    f = await setup({ reply: () => ({ chunks: [JSON.stringify(answer)] }) });
    // From before profiles named their messages: nobody's to take.
    const old = await insertContextItem(f.db, {
      orgId: f.org.id,
      kind: "entity_profile",
      scopeType: "entity",
      scopeId: "bia",
      subject: "bia",
      title: "Bia (person)",
      content: "- fala francês",
    });
    const root = await post("um assunto");
    const [a, b] = [await post("gosta de café", root.id), await post("mora em Lima", root.id)];
    const note = (text: string, source: string) => ({ name: "Bia", type: "person", note: text, sources: [source] });
    answer = { summary: "", items: [], entities: [note("gosta de café", "m2"), note("mora em Lima", "m3")] };
    await reflectThread(f.context, { orgId: f.org.id, threadRootId: root.id });
    const head = (await items()).find((i) => i.kind === "entity_profile" && !i.supersededBy);
    // Nor is a line a person wrote by hand the note of the messages behind the version they changed.
    await editContextItem(f.db, f.owner.id, f.org.id, head?.id as string, {
      content: `${head?.content}\n- prefere manhãs`,
    });
    await remove(a.id);
    await remove(b.id);
    const profiles = (await items()).filter((i) => i.kind === "entity_profile");
    expect(profiles.map((i) => i.content.split("\n").filter(Boolean))).toEqual([
      ["- fala francês"],
      ["- fala francês"],
      ["- fala francês"],
      ["- fala francês", "- prefere manhãs"],
    ]);
    expect((await itemOf(old.id))?.content).toBe("- fala francês");
  });
});

describe("written while its message is deleted", () => {
  test("update_memory keeps none of the words of a message that is gone, whatever the memory came from before", async () => {
    let [step, itemId, asked] = [0, "", ""];
    f = await setup({
      contextTools: true,
      reply: () => {
        step++;
        if (step > 1) return { chunks: ["feito"] };
        return {
          chunks: [],
          hold: remove(asked),
          toolUses: [{ name: "update_memory", input: { item_id: itemId, content: "O escritório muda para Lima" } }],
        };
      },
    });
    const earlier = await post("o escritório é em Quito");
    itemId = (await learn("O escritório é em Quito", [earlier.id], { kind: "fact" })).id;
    asked = (await post("@dev o escritório muda para Lima, atualiza a memória")).id;
    await drainOutbox(f.db, f.handlers);
    const results = (await f.db.select().from(schema.agentRunSteps)).filter((s) => s.kind === "tool_result");
    expect(results.map((s) => s.data)).toMatchObject([{ name: "update_memory", isError: true }]);
    expect(await items()).toHaveLength(1);
    expect(await itemOf(itemId)).toMatchObject({ status: "active", content: "O escritório é em Quito" });
  });

  test("update_memory: the new text names the message it came from, so it goes with that one alone", async () => {
    let [step, itemId] = [0, ""];
    f = await setup({
      contextTools: true,
      reply: () =>
        ++step > 1
          ? { chunks: ["feito"] }
          : {
              chunks: [],
              toolUses: [{ name: "update_memory", input: { item_id: itemId, content: "O escritório muda para Lima" } }],
            },
    });
    const earlier = await post("o escritório é em Quito");
    itemId = (await learn("O escritório é em Quito", [earlier.id], { kind: "fact" })).id;
    const asked = await post("@dev o escritório muda para Lima, atualiza a memória");
    await drainOutbox(f.db, f.handlers);
    const next = (await itemOf(itemId))?.supersededBy as string;
    expect(await itemOf(next)).toMatchObject({ content: "O escritório muda para Lima", sourceIds: [asked.id] });
    await remove(asked.id);
    expect(await itemOf(next)).toMatchObject({ status: "archived", content: "" });
    expect((await itemOf(itemId))?.content).toBe("O escritório é em Quito");
  });

  test("what someone asks to keep for the whole team, waiting for who may say yes, is not asked for them anymore", async () => {
    let [step, asked] = [0, ""];
    f = await setup({
      contextTools: true,
      reply: () => {
        if (++step > 1) return { chunks: ["feito"] };
        const input = { content: "Ninguém publica na sexta", kind: "rule", for: "team", basis: "person_said" };
        return {
          chunks: [],
          hold: deleteMessage(deps(), ana.id, f.org.id, asked),
          toolUses: [{ name: "remember", input }],
        };
      },
    });
    const ana = await addMember(f.db, f.org.id, "member", "Ana");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: ana.id });
    const body = "@dev pessoal, lembrem: ninguém publica na sexta";
    asked = (await postPersonMessage(deps(), ana.id, f.org.id, f.general.id, { body })).id;
    await drainOutbox(f.db, f.handlers);
    const results = (await f.db.select().from(schema.agentRunSteps)).filter((s) => s.kind === "tool_result");
    expect(results.map((s) => s.data)).toMatchObject([
      { name: "remember", isError: true, content: expect.stringContaining("was deleted") },
    ]);
    expect([await items(), await proposals()]).toEqual([[], []]);
  });

  test("the daily pass keeps every message behind memories it joins", async () => {
    f = await setup();
    const said = [await post("um"), await post("dois"), await post("três")];
    for (const m of said)
      await insertContextItem(f.db, {
        orgId: f.org.id,
        kind: "fact",
        scopeType: "agent",
        scopeId: f.agent.id,
        agentId: f.agent.id,
        content: "A loja abre às nove da manhã",
        sourceIds: [m.id],
        createdByKind: "person",
      });
    await consolidateOrg(f.context, f.org.id);
    const [kept] = (await items()).filter((i) => i.status === "active");
    expect([...(kept?.sourceIds ?? [])].sort()).toEqual(said.map((m) => m.id).sort());
  });

  test("a new version or a copy made from memory read before is refused once that memory is forgotten", async () => {
    f = await setup();
    const [m, other] = [await post("saio na sexta"), await post("a loja abre às nove")];
    const mine = await learn("Sai na sexta", [m.id], { kind: "fact" });
    // The agent's owner, no admin: what they save is judged first.
    const ana = await addMember(f.db, f.org.id, "member", "Ana");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: ana.id });
    await f.db.update(schema.agents).set({ ownerUserId: ana.id }).where(eq(schema.agents.id, f.agent.id));
    const retitled = editContextItem(
      f.db,
      ana.id,
      f.org.id,
      mine.id,
      { title: "Agenda" },
      slowJudge(() => remove(m.id)),
    );
    await expect(retitled).rejects.toMatchObject({ code: "conflict" });
    expect(await items()).toHaveLength(1);

    // The daily pass: the twin's message goes while the judge compares them, and the one that stays stays as it was.
    await restore(m.id);
    const twin = await learn("Vai embora sexta-feira", [other.id], { kind: "fact" });
    await f.db
      .update(schema.contextItems)
      .set({ createdAt: new Date(Date.now() - 864e5) })
      .where(eq(schema.contextItems.id, mine.id));
    const judge = slowJudge(
      () => remove(m.id),
      (kind) => (kind === "memory_relation" ? "same" : undefined),
    );
    expect(await consolidateByMeaning({ ...f.context, judge }, f.org.id)).toMatchObject({ moved: 0 });
    expect(await itemOf(twin.id)).toMatchObject({ status: "active", supersededBy: null });
  });

  test("the search index never keeps the old words of what changed while its vector was made", async () => {
    f = await setup({ embeddings: { kinds: ["context_item"] } });
    const m = await post("mora em Lima");
    const item = await learn("Mora em Lima", [m.id]);
    const embed = f.embeddings.embed.bind(f.embeddings);
    f.embeddings.embed = async (...args) => {
      f.embeddings.embed = embed;
      await f.db.update(schema.contextItems).set({ content: "Mora longe" }).where(eq(schema.contextItems.id, item.id));
      return embed(...args);
    };
    const search = { db: f.db, search: f.search, gateway: f.gateway };
    await f.db.delete(schema.outbox);
    await indexSource(search, { orgId: f.org.id, kind: "context_item", sourceId: item.id });
    await drainOutbox(f.db, f.handlers);
    const [doc] = await f.db.select().from(schema.searchDocuments).where(eq(schema.searchDocuments.sourceId, item.id));
    expect(doc?.body).toBe("Mora longe");
  });
});

describe("a change proposed from memory", () => {
  const WORDS = "Nunca publica na sexta";
  const proposed = async (messageId: string) => {
    const item = await learn(WORDS, [messageId]);
    await f.db.update(schema.contextItems).set({ recurrence: 3 }).where(eq(schema.contextItems.id, item.id));
    const p = await proposeFromItem(f.context, { ...item, recurrence: 3 });
    if (!p) throw new Error("not proposed");
    return { item, p };
  };
  const listed = async () => (await listProposals(f.db, f.owner.id, f.org.id)).map((p) => p.id);
  const instructions = async () => (await getAgent(f.db, f.org.id, f.agent.id))?.instructions ?? "";
  const settle = (id: string) =>
    settleProposals({ context: f.context }, { orgId: f.org.id, ids: [id], origin: "memory" });

  test("one that waits goes with it, is applied by nobody, and comes back to be reviewed", async () => {
    f = await setup();
    const m = await post("nunca publique na sexta");
    const { p } = await proposed(m.id);
    const heard: string[] = [];
    const off = await f.pubsub.subscribe(`user:${f.org.id}:${f.owner.id}`, (e) => {
      heard.push(`${(e as { type: string }).type}:${(e as { status?: string }).status ?? ""}`);
    });
    await remove(m.id);
    expect(await listed()).toEqual([]);
    expect(JSON.stringify(await proposals())).not.toContain("sexta");
    await expect(decideProposal(f.db, f.owner.id, f.org.id, p.id, "accept")).rejects.toMatchObject({
      code: "proposal.decided",
    });
    expect(await settle(p.id)).toEqual({ applied: [], left: [] });
    expect(await instructions()).not.toContain("sexta");
    await Bun.sleep(5);
    expect(heard).toContain("proposal.decided:stale");

    await f.db.update(schema.outbox).set({ status: "done" }).where(eq(schema.outbox.kind, SETTLE_JOB));
    await restore(m.id);
    expect(await listed()).toEqual([p.id]);
    expect((await proposals())[0]).toMatchObject({ status: "pending", proposedText: p.proposedText, diff: p.diff });
    const queued = await f.db
      .select()
      .from(schema.outbox)
      .where(and(eq(schema.outbox.kind, SETTLE_JOB), eq(schema.outbox.status, "pending")));
    expect(queued.map((j) => j.payload)).toEqual([{ ids: [p.id], origin: "memory" }]);
    await Bun.sleep(5);
    expect(heard).toContain("proposal.created:");
    await off();

    await remove(m.id);
    await eraseLater();
    expect(await everything()).not.toContain("sexta");
  });

  test("its review was writing the rule when the message went: nothing is applied", async () => {
    let meanwhile: (() => Promise<unknown>) | undefined;
    const verdict = { id: "c1", apply: true, why: "ok", rule: "Não publica na sexta.", replaces: "" };
    f = await setup({
      reply: () => ({ chunks: [JSON.stringify({ changes: [verdict] })], hold: meanwhile?.() }),
    });
    const m = await post("nunca publique na sexta");
    const { p } = await proposed(m.id);
    meanwhile = () => remove(m.id);
    expect((await settle(p.id)).applied).toEqual([]);
    expect(await instructions()).not.toContain("sexta");
    expect(JSON.stringify(await proposals())).not.toContain("sexta");
  });

  test("one already applied stays; put back after that, it wakes no empty memory and teaches none of the words", async () => {
    f = await setup();
    const m = await post("nunca publique na sexta");
    const { item, p } = await proposed(m.id);
    await decideProposal(f.db, f.owner.id, f.org.id, p.id, "accept");
    await remove(m.id);
    expect(await instructions()).toContain(WORDS);
    expect(await listed()).toEqual([p.id]);
    await undoProposal(deps(), f.owner.id, f.org.id, p.id);
    expect(await instructions()).not.toContain(WORDS);
    expect(await itemOf(item.id)).toMatchObject({ status: "archived", content: "" });
    expect(await items()).toHaveLength(1);
  });

  test("the lesson a refusal leaves goes with the message too", async () => {
    f = await setup();
    const m = await post("nunca publique na sexta");
    const { p } = await proposed(m.id);
    await decideProposal(f.db, f.owner.id, f.org.id, p.id, "reject");
    const lesson = (await items()).find((i) => i.content.startsWith("A person refused"));
    expect(lesson?.content).toContain(WORDS);
    // It is about the change: the message shows no mark of it.
    const marks = await memoriesFor(f.db, f.org.id, [{ id: m.id, channelId: f.general.id, authorType: "person" }]);
    expect((marks.get(m.id) ?? []).map((i) => i.id)).not.toContain(lesson?.id as string);
    await remove(m.id);
    expect(JSON.stringify([await items(), await proposals()])).not.toContain("sexta");
    await restore(m.id);
    expect(await itemOf(lesson?.id as string)).toMatchObject({ status: "active", content: lesson?.content });
    expect((await proposals())[0]?.status).toBe("rejected");
  });

  describe("on the right hand's card", () => {
    const start = async () => {
      f = await setup({ rightHand: true, judge: (kind) => (kind === "rule_spread" ? 0.9 : undefined) });
      await createAgent(
        f.db,
        f.owner.id,
        f.org.id,
        { name: "Mia", handle: "mia", role: "Writer", instructions: "Write posts." },
        { model: "claude-sonnet-5-5" },
      );
      const m = await post("nunca publique na sexta");
      const rule = await learn(WORDS, [m.id], { kind: "rule" });
      return { m, rule };
    };
    const cards = async () => {
      const [lodi] = await f.db.select().from(schema.agents).where(eq(schema.agents.builtin, RIGHT_HAND));
      return f.db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.authorAgentId, lodi?.id ?? ""));
    };

    test("the card that quotes it goes and comes back, with what it asks", async () => {
      const { m, rule } = await start();
      await spreadRule(f.jobDeps, f.org.id, rule.id);
      const [card] = await cards();
      if (!card) throw new Error("no card");
      expect(card.body).toContain(WORDS);
      const events = f.listen(card.channelId);
      await remove(m.id);
      expect(await cards()).toMatchObject([{ id: card.id, body: "" }]);
      expect(JSON.stringify([await cards(), await proposals()])).not.toContain("sexta");
      await Bun.sleep(5);
      expect(events.map((e) => e.type)).toEqual(["message.deleted"]);
      await f.db.delete(schema.outbox).where(eq(schema.outbox.kind, SETTLE_JOB));
      await restore(m.id);
      expect(await cards()).toMatchObject([{ id: card.id, body: card.body, meta: card.meta, deletedAt: null }]);
      expect((await proposals())[0]).toMatchObject({ status: "pending" });
      // A person picks it on the card: no review decides it.
      expect(await f.db.select().from(schema.outbox).where(eq(schema.outbox.kind, SETTLE_JOB))).toEqual([]);
      await Bun.sleep(5);
      expect(events.at(-1)).toMatchObject({ type: "message.created", changed: true, changedMessage: { id: card.id } });
    });

    test("no card is made of a rule whose message went while it was looked at", async () => {
      const { m, rule } = await start();
      const context = {
        ...f.context,
        judge: slowJudge(
          () => remove(m.id),
          (kind) => (kind === "rule_spread" ? 0.9 : undefined),
        ),
      };
      await spreadRule({ ...f.jobDeps, context }, f.org.id, rule.id);
      expect(await cards()).toEqual([]);
      expect(await proposals()).toEqual([]);
      expect(await getContextItems(f.db, f.org.id, [rule.id])).toEqual([]);
    });
  });
});
