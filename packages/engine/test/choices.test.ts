import { afterEach, expect, test } from "bun:test";
import { eq, schema, sql } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import {
  ASK_CHOICES_LINE,
  answerChoices,
  buildRunContext,
  ConflictError,
  choiceReplyText,
  choicesText,
  createAgent,
  createBlockToolSource,
  drainOutbox,
  getArtifact,
  getChoices,
  HOW_YOU_WORK,
  insertMessage,
  listArtifacts,
  listMessages,
  MAX_MESSAGE_LENGTH,
  NEW_AGENT_DEFAULTS,
  openAgentDm,
  postPersonMessage,
  type ToolContext,
  toolKind,
  ValidationError,
  validateContent,
} from "../src";
import { runReadOutsideById } from "../src/outside";
import { addMember, type Fixture, setup } from "./fixtures";

let f: Fixture;
afterEach(async () => {
  const current = f;
  f = undefined as unknown as Fixture;
  await current?.close();
});

const person = (userId: string) => ({ type: "person" as const, userId });
const QUESTIONS = [
  {
    question: "Como sigo com o deploy?",
    options: [{ label: "Fazer agora", description: "Sobe em 5 min" }, { label: "Deixar para amanhã" }],
  },
];

function agent(req: ModelRequest) {
  const text = JSON.stringify(req.messages.at(-1)?.content);
  if (text.includes("tool_result")) return { chunks: ["Escolhe aí."] };
  if (text.includes("deploy")) {
    return {
      chunks: [],
      toolUses: [{ name: "ask_choices", input: { title: "Deploy", questions: QUESTIONS } }],
    };
  }
  return { chunks: ["ok"] };
}

const asked = async () => {
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev e o deploy?",
  });
  await drainOutbox(f.db, f.handlers);
  const [row] = await f.db.select().from(schema.artifacts);
  if (!row) throw new Error("no card");
  return row;
};

const deps = () => ({ ...f.artifactDeps, pubsub: f.pubsub });

test("an agent asks with a card: in its reply, out of the Drive, with the options as given", async () => {
  f = await setup({ blockTools: true, reply: agent });
  const row = await asked();
  expect(row).toMatchObject({ kind: "choices", inDrive: false, title: "Deploy", channelId: f.general.id });
  const reply = (await listMessages(f.db, f.owner.id, f.org.id, f.general.id)).at(-1);
  expect(reply?.meta.artifacts).toEqual([{ id: row.id, version: 1, title: "Deploy" }]);
  const shown = await getArtifact(f.artifactDeps, person(f.owner.id), f.org.id, row.id);
  expect(shown.content).toEqual({ kind: "choices", questions: QUESTIONS });
  expect(await listArtifacts(f.db, person(f.owner.id), f.org.id)).toEqual([]);
  expect(await getChoices(f.artifactDeps, f.owner.id, f.org.id, row.id)).toEqual({ id: row.id, answer: null });
});

test("a pick goes to the agent as the person's own message, once; the card then shows it", async () => {
  f = await setup({ blockTools: true, reply: agent });
  const row = await asked();
  const { message, choices } = await answerChoices(deps(), f.owner.id, f.org.id, row.id, { picks: [1] });
  expect(message.body).toBe("@dev Como sigo com o deploy? Deixar para amanhã");
  expect(message.author).toMatchObject({ type: "person", id: f.owner.id });
  expect(message.meta.choiceReply).toEqual({
    id: row.id,
    title: "Deploy",
    answers: [{ question: "Como sigo com o deploy?", answer: "Deixar para amanhã" }],
  });
  expect(choices.answer).toMatchObject({ userId: f.owner.id, picks: [1], messageId: message.id });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, message.id));
  expect(run?.agentId).toBe(f.agent.id);
  // Someone else, a moment later: the first answer stands.
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "oi" });
  await expect(answerChoices(deps(), bia.id, f.org.id, row.id, { picks: [0] })).rejects.toThrow(ConflictError);
  expect((await getChoices(f.artifactDeps, f.owner.id, f.org.id, row.id)).answer?.picks).toEqual([1]);
});

test("the run a one-question pick starts reads the question it answers", async () => {
  f = await setup({ blockTools: true, reply: agent });
  const row = await asked();
  const { message } = await answerChoices(deps(), f.owner.id, f.org.id, row.id, { picks: [0] });
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, message.id));
  if (!run) throw new Error("no run");
  const { messages } = await buildRunContext(f.db, run, f.agent, { maxMessages: 10 });
  expect(JSON.stringify(messages.at(-1)?.content)).toContain("Como sigo com o deploy? Fazer agora");
});

test("a claim whose message never went out (a crash in between) stops holding the card", async () => {
  f = await setup({ blockTools: true, reply: agent });
  const row = await asked();
  const bia = await addMember(f.db, f.org.id, "member", "bia");
  await f.db.insert(schema.choiceAnswers).values({
    artifactId: row.id,
    orgId: f.org.id,
    userId: bia.id,
    picks: [0],
    createdAt: new Date(Date.now() - 10 * 60_000),
  });
  expect((await getChoices(f.artifactDeps, f.owner.id, f.org.id, row.id)).answer).toBeNull();
  const { choices } = await answerChoices(deps(), f.owner.id, f.org.id, row.id, { picks: [1] });
  expect(choices.answer?.userId).toBe(f.owner.id);
  expect(choices.answer?.picks).toEqual([1]);
});

test("a pick must name one option of each question", async () => {
  f = await setup({ blockTools: true, reply: agent });
  const row = await asked();
  for (const picks of [[], [2], [0, 1], [-1], [0.5], [3]])
    await expect(answerChoices(deps(), f.owner.id, f.org.id, row.id, { picks })).rejects.toThrow(ValidationError);
  // "Outra resposta" (the pick past the last option) needs its words, and no more than a message holds.
  for (const others of [[""], ["   "], [null], ["x".repeat(MAX_MESSAGE_LENGTH + 1)]])
    await expect(answerChoices(deps(), f.owner.id, f.org.id, row.id, { picks: [2], others })).rejects.toThrow(
      ValidationError,
    );
  expect((await getChoices(f.artifactDeps, f.owner.id, f.org.id, row.id)).answer).toBeNull();
});

test("Outra resposta: what the person wrote reaches the agent in place of an option, and the card shows it", async () => {
  f = await setup({ blockTools: true, reply: agent });
  const row = await asked();
  const { message, choices } = await answerChoices(deps(), f.owner.id, f.org.id, row.id, {
    picks: [2],
    others: ["  Só depois da reunião de sexta  "],
  });
  expect(message.body).toBe("@dev Como sigo com o deploy? Só depois da reunião de sexta");
  expect(message.meta.choiceReply).toEqual({
    id: row.id,
    title: "Deploy",
    answers: [{ question: "Como sigo com o deploy?", answer: "Só depois da reunião de sexta" }],
    others: ["Só depois da reunião de sexta"],
  });
  expect(choices.answer).toMatchObject({ picks: [2], others: ["Só depois da reunião de sexta"] });
  // Anyone opening the card later reads it too.
  const later = await getChoices(f.artifactDeps, f.owner.id, f.org.id, row.id);
  expect(later.answer?.others).toEqual(["Só depois da reunião de sexta"]);
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, message.id));
  expect(run?.agentId).toBe(f.agent.id);
});

test("the answer carries that its card was written after reading outside, whatever is still in the conversation", async () => {
  f = await setup({ blockTools: true, reply: agent });
  await insertMessage(f.db, {
    orgId: f.org.id,
    channelId: f.general.id,
    author: { type: "agent", agentId: f.agent.id, runId: null, hop: 0, stretchId: null },
    body: "From the inbox.",
    meta: { readOutside: true },
  });
  const row = await asked();
  const { message } = await answerChoices(deps(), f.owner.id, f.org.id, row.id, { picks: [2], others: ["Não"] });
  await f.db.delete(schema.messages).where(sql`${schema.messages.meta} ? 'readOutside'`);
  expect(message.meta).toMatchObject({ choiceReply: { outside: true } });
  // Theirs all the same: only the question isn't.
  expect(message.meta.readOutside).toBeUndefined();
  const [run] = await f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, message.id));
  expect(await runReadOutsideById(f.db, f.org.id, run?.id ?? "")).toBe(true);
});

test("a long written answer reaches the agent whole: it holds what a chat message holds", async () => {
  f = await setup({ blockTools: true, reply: agent });
  const row = await asked();
  const long = "Primeiro confirmamos o prazo com o time e depois avisamos o cliente. ".repeat(40).trim();
  expect(long.length).toBeGreaterThan(1000);
  const { message } = await answerChoices(deps(), f.owner.id, f.org.id, row.id, { picks: [2], others: [long] });
  expect(message.body).toBe(`@dev Como sigo com o deploy? ${long}`);
});

test("an option an agent wrote that only says other goes: every question takes a written answer of its own", () => {
  const card = validateContent({
    kind: "choices",
    questions: [
      { question: "Qual cor?", options: [{ label: "Azul" }, { label: "Verde" }, { label: "Outra" }] },
      { question: "Quem?", options: [{ label: "Ana" }, { label: "Other (write it)", description: "Diga quem" }] },
      { question: "Onde?", options: [{ label: "Outra cidade" }, { label: "Aqui" }] },
    ],
  });
  expect(card).toEqual({
    kind: "choices",
    questions: [
      { question: "Qual cor?", options: [{ label: "Azul" }, { label: "Verde" }] },
      { question: "Quem?", options: [{ label: "Ana" }] },
      { question: "Onde?", options: [{ label: "Outra cidade" }, { label: "Aqui" }] },
    ],
  });
  expect(choiceReplyText([{ question: "Qual cor?", options: [{ label: "Azul" }] }], [1], ["Vermelho"])).toBe(
    "Qual cor? Vermelho",
  );
});

test("several questions reach the agent one per line; a bad card is refused", () => {
  const questions = [
    { question: "Quando?", options: [{ label: "Hoje" }, { label: "Amanhã" }] },
    { question: "Quem revisa?", options: [{ label: "Ana" }, { label: "Theo" }, { label: "Ninguém" }] },
  ];
  expect(choiceReplyText(questions, [1, 2])).toBe("Quando? Amanhã\nQuem revisa? Ninguém");
  expect(validateContent({ kind: "choices", questions })).toEqual({ kind: "choices", questions });
  const bad = [
    [],
    [{ question: "X", options: [{ label: "só uma" }] }],
    [{ question: "X", options: [{ label: "a" }, { label: "a" }] }],
    [{ question: " ", options: [{ label: "a" }, { label: "b" }] }],
    Array.from({ length: 6 }, () => questions[0]),
  ];
  for (const q of bad) expect(() => validateContent({ kind: "choices", questions: q })).toThrow(ValidationError);
});

test("offered only to a run a person is behind, where people read; it speaks only here", async () => {
  f = await setup({ blockTools: true, reply: agent });
  const source = createBlockToolSource(f.artifactDeps);
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const ctx = {
    db: f.db,
    orgId: f.org.id,
    agentId: f.agent.id,
    runId: run.id,
    channelId: f.general.id,
    threadRootId: run.threadRootId,
    triggerMessageId: run.triggerMessageId,
  } as ToolContext;
  const names = async (c: ToolContext) => (await source.tools(c)).map((t) => t.name);
  expect(await names(ctx)).toContain("ask_choices");
  expect(await names({ ...ctx, background: true })).not.toContain("ask_choices");
  const ops = await createAgent(f.db, f.owner.id, f.org.id, { name: "Ops", handle: "ops" }, NEW_AGENT_DEFAULTS);
  const agentsDm = await openAgentDm(f.db, f.org.id, f.agent.id, ops.id);
  expect(await names({ ...ctx, channelId: agentsDm.id })).not.toContain("ask_choices");
  expect(toolKind({ name: "ask_choices", scope: "" })).toEqual({ kind: "here" });
});

test("the prompt says when to use a card only where the tool is", async () => {
  f = await setup();
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, { body: "@dev oi" });
  const [run] = await f.db.select().from(schema.agentRuns);
  if (!run) throw new Error("no run");
  const system = async (choices: boolean) =>
    systemText((await buildRunContext(f.db, run, f.agent, { maxMessages: 10, toolsAvailable: true, choices })).system);
  expect(await system(true)).toContain(ASK_CHOICES_LINE);
  expect(await system(false)).not.toContain("ask_choices");
  expect(ASK_CHOICES_LINE).toContain("Never for an open question");
});

const CONCEPTS = [
  {
    question: "Qual visual para a capa?",
    options: [{ label: "Clara", recommended: true as const }, { label: "Escura" }, { label: "Colorida" }],
  },
];

test("a card may mark the option the agent recommends, at most one per question; going on needs one in each", () => {
  expect(validateContent({ kind: "choices", questions: CONCEPTS })).toEqual({ kind: "choices", questions: CONCEPTS });
  expect(validateContent({ kind: "choices", questions: CONCEPTS, goOn: true })).toEqual({
    kind: "choices",
    questions: CONCEPTS,
    goOn: true,
  });
  expect(choicesText(CONCEPTS)).toContain("1) Clara [recommended]");
  const two = [
    {
      question: "X",
      options: [
        { label: "a", recommended: true },
        { label: "b", recommended: true },
      ],
    },
  ];
  expect(() => validateContent({ kind: "choices", questions: two })).toThrow(ValidationError);
  expect(() => validateContent({ kind: "choices", questions: QUESTIONS, goOn: true })).toThrow(ValidationError);
});

test("asking with a choice card after a nudge doesn't also turn the reply into a question", async () => {
  f = await setup({
    blockTools: true,
    judge: (kind) => (kind === "follow_through" ? "ask" : undefined),
    reply: (_req, call) => {
      if (call === 1) return { chunks: ["Preciso da sua decisão sobre o horário do deploy."] };
      if (call === 2)
        return { chunks: [], toolUses: [{ name: "ask_choices", input: { title: "Deploy", questions: QUESTIONS } }] };
      return { chunks: ["Qual horário você prefere?"] };
    },
  });
  const row = await asked();
  const main = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
  expect(main.at(-1)?.meta.artifacts).toEqual([{ id: row.id, title: "Deploy", version: 1 }]);
  expect(await f.db.select().from(schema.agentQuestions)).toEqual([]);
  expect((await f.db.select().from(schema.agentRuns))[0]?.status).toBe("done");
});

for (const goOn of [false, true]) {
  test(`a promised next step waits for a pick only when the card asks for one (go_on: ${goOn})`, async () => {
    const promise = "Vou preparar a capa.";
    f = await setup({
      blockTools: true,
      judge: (kind, _id, state) => (kind === "follow_through" && state.reply === promise ? "continue" : undefined),
      reply: (_req, call) =>
        call === 1
          ? {
              chunks: [],
              toolUses: [{ name: "ask_choices", input: { title: "Capa", questions: CONCEPTS, go_on: goOn } }],
            }
          : { chunks: [call === 2 ? promise : "Preparei a capa clara."] },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev faz a capa",
    });
    await drainOutbox(f.db, f.handlers);
    const main = await listMessages(f.db, f.owner.id, f.org.id, f.general.id);
    expect(main.filter((m) => m.meta.artifacts)).toHaveLength(1);
    expect(main.at(-1)?.body).toBe(goOn ? "Preparei a capa clara." : promise);
    expect(f.provider.calls).toHaveLength(goOn ? 3 : 2);
  });
}

test("go_on: the card keeps the recommendation and the agent is told to build it now, not to wait", async () => {
  const results: string[] = [];
  f = await setup({
    blockTools: true,
    reply: (req: ModelRequest) => {
      const text = JSON.stringify(req.messages.at(-1)?.content);
      if (text.includes("tool_result")) {
        results.push(text);
        return { chunks: ["Fui com a clara; escolha outra e refaço."] };
      }
      return {
        chunks: [],
        toolUses: [{ name: "ask_choices", input: { title: "Capa", questions: CONCEPTS, go_on: true } }],
      };
    },
  });
  await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
    body: "@dev faz a capa",
  });
  await drainOutbox(f.db, f.handlers);
  const [row] = await f.db.select().from(schema.artifacts);
  if (!row) throw new Error("no card");
  const shown = await getArtifact(f.artifactDeps, person(f.owner.id), f.org.id, row.id);
  expect(shown.content).toEqual({ kind: "choices", questions: CONCEPTS, goOn: true });
  expect(results.join()).toContain("Go on with it now, in this turn");
  expect(results.join()).not.toContain("end your turn");
});

const runsFor = (messageId: string) =>
  f.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.triggerMessageId, messageId));

test("go_on: picking what the agent went with is on record and wakes nobody; another pick wakes it to redo", async () => {
  const goOnCard = async () => {
    f = await setup({
      blockTools: true,
      reply: (req: ModelRequest) =>
        JSON.stringify(req.messages.at(-1)?.content).includes("tool_result")
          ? { chunks: ["Fui com a clara."] }
          : {
              chunks: [],
              toolUses: [{ name: "ask_choices", input: { title: "Capa", questions: CONCEPTS, go_on: true } }],
            },
    });
    await postPersonMessage({ db: f.db, pubsub: f.pubsub }, f.owner.id, f.org.id, f.general.id, {
      body: "@dev faz a capa",
    });
    await drainOutbox(f.db, f.handlers);
    const [row] = await f.db.select().from(schema.artifacts);
    if (!row) throw new Error("no card");
    return row;
  };
  let row = await goOnCard();
  const same = await answerChoices(deps(), f.owner.id, f.org.id, row.id, { picks: [0] });
  expect(same.choices.answer?.picks).toEqual([0]);
  expect(await runsFor(same.message.id)).toEqual([]);
  await f.close();
  row = await goOnCard();
  const other = await answerChoices(deps(), f.owner.id, f.org.id, row.id, { picks: [1] });
  expect((await runsFor(other.message.id)).map((r) => r.agentId)).toEqual([f.agent.id]);
  // Written instead of picked: it may ask anything, so it wakes the agent too.
  await f.close();
  row = await goOnCard();
  const wrote = await answerChoices(deps(), f.owner.id, f.org.id, row.id, { picks: [3], others: ["Clara, mas azul"] });
  expect(await runsFor(wrote.message.id)).toHaveLength(1);
});

test("the rules: what was made goes as itself; taste work gets concepts and goes on unless the person asked first", () => {
  expect(HOW_YOU_WORK).toContain("never a link to the conversation about it");
  expect(ASK_CHOICES_LINE).toContain("`go_on`");
  expect(ASK_CHOICES_LINE).toContain("asked to choose first (save that as their rule)");
  expect(ASK_CHOICES_LINE).toContain("spends money or sends something outside");
});
