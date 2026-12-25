import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { eq, schema } from "@agenteschat/db";
import type { ModelRequest } from "@agenteschat/providers";
import {
  addChannelMember,
  answerQuestion,
  countWaitingThreads,
  deleteAccount,
  dismissQuestion,
  dispatchMentions,
  drainOutbox,
  ForbiddenError,
  insertMessage,
  listThreads,
  postPersonMessage,
  removeChannelMember,
  removeMember,
  setMemberRoles,
  workViews,
} from "../src";
import { addMember, type Fixture, setup } from "./fixtures";

setDefaultTimeout(30_000);

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const WHY = "I need a person's answer before I go on: this decides what I change next.";

/** What happens while the model call that asks is in flight. */
let whileAsking: (() => Promise<unknown>) | undefined;
afterEach(() => {
  whileAsking = undefined;
});

/** "@dev ask: <json>": the agent calls `ask_user` with that input, then ends its turn. */
const reply = (req: ModelRequest) => {
  const last = JSON.stringify(req.messages.at(-1)?.content);
  if (last.includes("tool_result")) return { chunks: ["Ok."] };
  const input = /ask: (\{.*?\})(?:\\n|")/.exec(last.replaceAll('\\"', '"'))?.[1];
  return input
    ? { chunks: [], toolUses: [{ name: "ask_user", input: { why: WHY, ...JSON.parse(input) } }], hold: whileAsking?.() }
    : { chunks: ["Feito."] };
};

/** Another agent of the room, at work there on what the owner asked it under `rootId`. */
const infraAtWork = async (rootId: string) => {
  const [other] = await f.db
    .insert(schema.agents)
    .values({ ...f.agent, id: undefined, handle: "infra", name: "Infra" })
    .returning();
  if (!other) throw new Error("no agent");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { agentId: other.id });
  const asked = await say(f.owner.id, "@infra olha isso", rootId);
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, asked.id));
  return { type: "agent" as const, agentId: other.id, runId: run?.id ?? "", hop: 1 };
};

const mention = async (rootId: string, author: Parameters<typeof insertMessage>[1]["author"], body: string) => {
  const said = await f.db.transaction((tx) =>
    insertMessage(tx, { orgId: f.org.id, channelId: f.general.id, threadId: rootId, author, body }),
  );
  await dispatchMentions(f.db, { orgId: f.org.id, messageId: said.id }, { maxHops: 5 });
  return said;
};

const setupRoom = async () => {
  f = await setup({ askUser: true, reply });
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
  return { bia };
};

const say = async (userId: string, body: string, threadId?: string) => {
  const message = await postPersonMessage({ db: f.db, pubsub: f.pubsub }, userId, f.org.id, f.general.id, {
    body,
    threadId,
  });
  await drainOutbox(f.db, f.handlers);
  return message;
};

const ask = (input: Record<string, unknown>) => `@dev ask: ${JSON.stringify(input)}`;

const questions = () => f.db.select().from(schema.agentQuestions);
const deps = () => ({ db: f.db, pubsub: f.pubsub });

describe("a question for one person", () => {
  test("it waits on them alone: only they answer it, skip it or hear about it", async () => {
    const { bia } = await setupRoom();
    const root = await say(f.owner.id, "plano");
    await say(f.owner.id, ask({ question: "Qual foi o combinado?", person: "@bia" }), root.id);

    const [q] = await questions();
    expect(q).toMatchObject({ requestedForUserId: bia.id, status: "open" });
    const [card] = await f.db
      .select()
      .from(schema.messages)
      .where(eq(schema.messages.id, q?.messageId ?? ""));
    expect(card?.meta.question).toMatchObject({ requestedForUserId: bia.id });

    // The owner of the workspace is no exception.
    const id = q?.id ?? "";
    await expect(answerQuestion(deps(), f.owner.id, f.org.id, id, { text: "eu sei" })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(dismissQuestion(deps(), f.owner.id, f.org.id, id)).rejects.toBeInstanceOf(ForbiddenError);

    const waiting = (await f.db.select().from(schema.notifications)).filter((n) => n.kind === "agent_question");
    expect(waiting.map((n) => n.userId)).toEqual([bia.id]);
    const needsYou = async (userId: string) =>
      (await listThreads(f.db, userId, { orgId: f.org.id, needsYou: true })).threads.map((t) => t.id);
    expect(await needsYou(bia.id)).toEqual([root.id]);
    expect(await needsYou(f.owner.id)).toEqual([]);
    // The Threads entry's red count: the thread waits on her alone.
    expect(await countWaitingThreads(f.db, bia.id, f.org.id)).toBe(1);
    expect(await countWaitingThreads(f.db, f.owner.id, f.org.id)).toBe(0);

    // Replying in the thread doesn't answer it either, unless it is them.
    await say(f.owner.id, "acho que foi sexta", root.id);
    expect((await questions())[0]?.status).toBe("open");
    await say(bia.id, "foi sexta", root.id);
    expect((await questions())[0]).toMatchObject({ status: "answered", answer: "foi sexta", answeredByUserId: bia.id });
    expect(await countWaitingThreads(f.db, bia.id, f.org.id)).toBe(0);
  });

  test("in a channel's main timeline, their plain reply answers it", async () => {
    const { bia } = await setupRoom();
    await say(f.owner.id, ask({ question: "Qual foi o combinado?", person: "bia" }));
    await say(bia.id, "foi sexta");
    expect((await questions())[0]).toMatchObject({ status: "answered", answer: "foi sexta" });
  });

  test("they can skip it from the card", async () => {
    const { bia } = await setupRoom();
    await say(f.owner.id, ask({ question: "Qual foi o combinado?", person: "bia" }));
    const [q] = await questions();
    await dismissQuestion(deps(), bia.id, f.org.id, q?.id ?? "");
    expect((await questions())[0]).toMatchObject({ status: "dismissed", answeredByUserId: bia.id });
  });

  test("a person who can't read the conversation can't be asked there: the agent hears why", async () => {
    await setupRoom();
    const caio = await addMember(f.db, f.org.id, "member", "caio");
    await say(f.owner.id, ask({ question: "Qual foi o combinado?", person: caio.name }));
    await say(f.owner.id, ask({ question: "E agora?", person: "ninguem" }));
    expect(await questions()).toEqual([]);
    const results = (await f.db.select().from(schema.agentRunSteps))
      .filter((s) => s.kind === "tool_result")
      .map((s) => s.data as { content: string; isError: boolean });
    expect(results.map((r) => [r.isError, r.content])).toEqual([
      [true, expect.stringContaining("isn't in this conversation")],
      [true, expect.stringContaining('No one called "ninguem"')],
    ]);
  });

  test("an administrator reads the channel without being in it, so they can be asked; demoted, it goes back to the room", async () => {
    await setupRoom();
    const adm = await addMember(f.db, f.org.id, "admin", "carla");
    await say(f.owner.id, ask({ question: "Qual o orçamento?", person: adm.name }));
    const [q] = await questions();
    expect(q).toMatchObject({ requestedForUserId: adm.id, status: "open" });

    await setMemberRoles(f.db, f.owner.id, f.org.id, adm.id, [], { pubsub: f.pubsub });
    const [after] = await questions();
    expect(after).toMatchObject({ requestedForUserId: null, status: "open" });
    await answerQuestion(deps(), f.owner.id, f.org.id, after?.id ?? "", { text: "R$ 10 mil" });
    expect((await questions())[0]).toMatchObject({ status: "answered", answeredByUserId: f.owner.id });
  });

  test("someone else's message doesn't wait behind it: it gets a run of its own, the question stays theirs", async () => {
    const { bia } = await setupRoom();
    const root = await say(f.owner.id, "plano");
    await say(f.owner.id, ask({ question: "Qual foi o combinado?", person: "bia" }), root.id);
    const said = await say(f.owner.id, "@dev enquanto isso, qual o status?", root.id);

    const runs = await f.db.select().from(schema.agentRuns);
    const waiting = runs.find((r) => r.status === "waiting_input");
    expect(waiting?.pendingMessageIds).toEqual([]);
    expect(runs.find((r) => r.triggerMessageId === said.id)?.status).toBe("done");
    expect((await questions())[0]).toMatchObject({ status: "open", requestedForUserId: bia.id });

    // Theirs still goes to the waiting run.
    await say(bia.id, "foi sexta", root.id);
    expect((await questions())[0]).toMatchObject({ status: "answered", answeredByUserId: bia.id });
    expect((await f.db.select().from(schema.agentRuns)).every((r) => r.status === "done")).toBe(true);
  });

  test("another agent's mention doesn't wait behind it either", async () => {
    await setupRoom();
    const root = await say(f.owner.id, "plano");
    await say(f.owner.id, ask({ question: "Qual foi o combinado?", person: "bia" }), root.id);
    const said = await mention(root.id, await infraAtWork(root.id), "@dev qual o status?");

    const runs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
    expect(runs.find((r) => r.status === "waiting_input")?.pendingMessageIds).toEqual([]);
    expect(runs.filter((r) => r.triggerMessageId === said.id)).toHaveLength(1);
    expect((await questions())[0]?.status).toBe("open");
  });

  test("another agent's mention sent while it was being asked doesn't wait behind it; their own message does", async () => {
    await setupRoom();
    const root = await say(f.owner.id, "plano");
    const infra = await infraAtWork(root.id);
    const said: string[] = [];
    whileAsking = async () => {
      whileAsking = undefined;
      said.push((await mention(root.id, infra, "@dev qual o status?")).id);
      said.push((await mention(root.id, { type: "person", userId: f.owner.id }, "@dev e o prazo?")).id);
    };
    const asked = await say(f.owner.id, ask({ question: "Qual foi o combinado?", person: f.owner.name }), root.id);

    const runs = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.agentId, f.agent.id));
    const waiting = runs.find((r) => r.triggerMessageId === asked.id);
    expect(waiting).toMatchObject({ status: "waiting_input", pendingMessageIds: [said[1]] });
    expect(runs.filter((r) => r.triggerMessageId === said[0])).toHaveLength(1);
    expect((await questions()).find((q) => q.runId === waiting?.id)?.status).toBe("open");
  });

  const leaving: [string, (userId: string) => Promise<unknown>][] = [
    [
      "leaves the channel",
      (id) => removeChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: id }, { pubsub: f.pubsub }),
    ],
    ["leaves the workspace", (id) => removeMember(f.db, f.owner.id, f.org.id, id, { pubsub: f.pubsub })],
    ["deletes their account", (id) => deleteAccount(f.db, id, { pubsub: f.pubsub })],
  ];
  for (const [how, leave] of leaving) {
    test(`the person it is for ${how}: it goes back to the room, whose reply answers it`, async () => {
      const { bia } = await setupRoom();
      const root = await say(f.owner.id, "plano");
      await say(f.owner.id, ask({ question: "Qual foi o combinado?", person: "bia" }), root.id);
      await leave(bia.id);

      const [q] = await questions();
      expect(q).toMatchObject({ status: "open", requestedForUserId: null });
      const [card] = await f.db
        .select()
        .from(schema.messages)
        .where(eq(schema.messages.id, q?.messageId ?? ""));
      expect(card?.meta.question).toMatchObject({ requestedForUserId: null });
      const open = (await f.db.select().from(schema.notifications)).filter(
        (n) => n.kind === "agent_question" && !n.doneAt,
      );
      expect(open.map((n) => n.userId)).toEqual([f.owner.id]);
      await answerQuestion(deps(), f.owner.id, f.org.id, q?.id ?? "", { text: "sexta" });
      expect((await questions())[0]).toMatchObject({ status: "answered", answeredByUserId: f.owner.id });
    });
  }

  test("a long work's view carries who it waits for", async () => {
    const { bia } = await setupRoom();
    await say(f.owner.id, ask({ question: "Qual foi o combinado?", person: "bia" }));
    const [run] = await f.db.select().from(schema.agentRuns);
    const [work] = await f.db
      .insert(schema.agentWorks)
      .values({
        orgId: f.org.id,
        agentId: f.agent.id,
        channelId: f.general.id,
        anchorMessageId: run?.triggerMessageId ?? "",
        title: "Combinado",
        ownThread: false,
        how: "agent",
        lastUpdateAt: new Date(),
        status: "live",
      })
      .returning();
    await f.db.update(schema.agentRuns).set({ workId: work?.id });
    const view = (await workViews(f.db, f.org.id, [work?.id ?? ""])).get(work?.id ?? "");
    expect(view?.question).toMatchObject({ requestedForUserId: bia.id });
  });
});

describe("a question that doesn't say who it is for", () => {
  test("it names the person behind the run and nobody else here: it is theirs", async () => {
    const { bia } = await setupRoom();
    await say(bia.id, ask({ question: "Qual foi o combinado, Bia?" }));
    expect((await questions())[0]?.requestedForUserId).toBe(bia.id);
  });

  test("it names someone else: their name alone proves nothing, it stays with the room", async () => {
    const { bia } = await setupRoom();
    await say(f.owner.id, ask({ question: "Bia, qual foi o combinado?" }));
    const [q] = await questions();
    expect(q?.requestedForUserId).toBeNull();
    await answerQuestion(deps(), bia.id, f.org.id, q?.id ?? "", { text: "sexta" });
  });

  test("it names two people, or nobody: anyone here answers, as ever", async () => {
    const { bia } = await setupRoom();
    await say(bia.id, ask({ question: "Bia e ana, qual foi o combinado?" }));
    await say(f.owner.id, ask({ question: "Qual ambiente?" }));
    expect((await questions()).map((q) => q.requestedForUserId)).toEqual([null, null]);
  });

  test("it names who just wrote here: they are who it replies to, even with someone else behind the run", async () => {
    let turn = 0;
    f = await setup({
      askUser: true,
      reply: (req: ModelRequest) => {
        if (!JSON.stringify(req.messages).includes("primeira")) return { chunks: ["Feito."] };
        turn++;
        if (turn > 2) return { chunks: ["Ok."] };
        const question = turn === 1 ? "A primeira, qual foi?" : "Bia, e a segunda?";
        return { chunks: [], toolUses: [{ name: "ask_user", input: { why: WHY, question } }] };
      },
    });
    const bia = await addMember(f.db, f.org.id, "member", "bia");
    await addChannelMember(f.db, f.owner.id, f.org.id, f.general.id, { userId: bia.id });
    const root = await say(f.owner.id, "plano");
    await say(f.owner.id, "@dev me ajuda com a primeira", root.id);
    await say(bia.id, "foi sexta", root.id);
    expect((await questions()).map((q) => q.requestedForUserId).sort()).toEqual([bia.id, null].sort());
  });

  test("the name has to be a whole word", async () => {
    const { bia } = await setupRoom();
    await say(bia.id, ask({ question: "Quem cuida da biallelic?" }));
    expect((await questions())[0]?.requestedForUserId).toBeNull();
  });
});
