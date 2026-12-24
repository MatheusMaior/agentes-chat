import { expect, test } from "bun:test";
import { ApiError } from "../src/api/http";
import type { Message } from "../src/api/types";
import {
  answeredFirst,
  choiceAnsweredBelow,
  choiceDetail,
  choiceLetter,
  choiceOfKey,
  choiceReplyLine,
  choiceReplyRows,
  choiceSummary,
  emptyDraft,
  moveStep,
  otherChoice,
  pickChoice,
} from "../src/lib/choices";
import { buildTimeline } from "../src/lib/timeline";

const Q = [
  { question: "Quando?", options: [{ label: "Hoje" }, { label: "Amanhã" }] },
  { question: "Quem revisa?", options: [{ label: "Ana" }, { label: "Theo" }, { label: "Ninguém" }] },
];

test("options are numbered as a question's answers are, and a number key picks one of them", () => {
  expect([0, 1, 5].map(choiceLetter)).toEqual(["1", "2", "6"]);
  expect(choiceOfKey("2", 3)).toBe(1);
  expect(choiceOfKey("3", 3)).toBe(2);
  expect(choiceOfKey("4", 3)).toBeNull();
  // No zero, no letters, nothing past 9 (one key, one option).
  for (const key of ["0", "b", "B", "10", "Enter"]) expect(choiceOfKey(key, 12)).toBeNull();
});

test("one question answers on the first pick", () => {
  expect(pickChoice(emptyDraft([Q[0] as (typeof Q)[0]]), 1).send).toEqual({ picks: [1] });
});

test("several: each pick moves on, Back and Next walk them, and the last open one sends them all", () => {
  let d = emptyDraft(Q);
  expect(moveStep(d, 1)).toBe(d);
  const first = pickChoice(d, 0);
  expect(first).toEqual({ draft: { step: 1, picks: [0, null], others: [null, null] }, send: null });
  d = moveStep(first.draft, -1);
  expect(d.step).toBe(0);
  const changed = pickChoice(d, 1);
  expect(changed).toEqual({ draft: { step: 1, picks: [1, null], others: [null, null] }, send: null });
  expect(pickChoice(changed.draft, 2).send).toEqual({ picks: [1, 2] });
});

test("Outra resposta: the pick past the last option, with what was written; picking an option again drops it", () => {
  const [when, who] = Q as [(typeof Q)[0], (typeof Q)[0]];
  expect(otherChoice(when)).toBe(2);
  expect(choiceOfKey("3", when.options.length + 1)).toBe(otherChoice(when));
  const wrote = pickChoice(emptyDraft(Q), otherChoice(when), "Na sexta, depois do deploy");
  expect(wrote.draft.others).toEqual(["Na sexta, depois do deploy", null]);
  expect(pickChoice(wrote.draft, 1).send).toEqual({ picks: [2, 1], others: ["Na sexta, depois do deploy", null] });
  // Back to the first question and a plain option this time: nothing written goes.
  const again = pickChoice(moveStep(pickChoice(wrote.draft, 1).draft, -1), 0);
  expect(again.send).toEqual({ picks: [0, 1] });
  expect(choiceSummary(Q, [2, otherChoice(who)], ["Na sexta, depois do deploy", "A Lia"])).toEqual([
    { question: "Quando?", letter: "3", label: "Na sexta, depois do deploy", written: true },
    { question: "Quem revisa?", letter: "4", label: "A Lia", written: true },
  ]);
});

test("the answered card and the compact reply", () => {
  expect(choiceSummary(Q, [1, 0])).toEqual([
    { question: "Quando?", letter: "2", label: "Amanhã" },
    { question: "Quem revisa?", letter: "1", label: "Ana" },
  ]);
  expect(choiceReplyLine("@dev Amanhã")).toBe("Amanhã");
  expect(choiceReplyLine("Amanhã")).toBe("Amanhã");
});

test("the reply's questions and answers apart, while its words still say them", () => {
  const answers = [
    { question: "Quando?", answer: "Amanhã" },
    { question: "Quem revisa?", answer: "Ana" },
  ];
  const meta = { choiceReply: { id: "c1", title: "Deploy", answers } };
  expect(choiceReplyRows("@dev Quando? Amanhã\nQuem revisa? Ana", meta)).toEqual(answers);
  // An older reply, words that no longer match, or a malformed pair: one line, as before.
  expect(choiceReplyRows("@dev Quando? Amanhã", { choiceReply: { id: "c1", title: "Deploy" } })).toBeNull();
  expect(choiceReplyRows("@dev Quando? Depois", meta)).toBeNull();
  expect(choiceReplyRows("Quando? 1", { choiceReply: { answers: [{ question: "Quando?", answer: 1 }] } })).toBeNull();
});

test("someone answering first is told apart from a failed pick", () => {
  expect(answeredFirst(new ApiError(409, "choices.answered", "x"))).toBe(true);
  expect(answeredFirst(new ApiError(500, "internal", "x"))).toBe(false);
  expect(answeredFirst(new Error("offline"))).toBe(false);
});

test("the agent's mark leads its recommended option's line, before its description; other options keep theirs", () => {
  expect(choiceDetail({ label: "Clara", recommended: true }, "Recommended")).toBe("Recommended");
  expect(choiceDetail({ label: "Clara", description: "Fundo branco", recommended: true }, "Going with this")).toBe(
    "Going with this · Fundo branco",
  );
  expect(choiceDetail({ label: "Escura", description: "Fundo preto" }, "Recommended")).toBe("Fundo preto");
  expect(choiceDetail({ label: "Escura" }, "Recommended")).toBeUndefined();
});

const card: Message = {
  id: "ask",
  author: { type: "agent", id: "dev" },
  agentRunId: "run",
  channelId: "dm",
  threadId: null,
  mentionedAgentIds: [],
  body: "Escolha os detalhes.",
  meta: {
    artifacts: [
      { id: "c1", version: 1 },
      { id: "keep", version: 1 },
    ],
  },
  createdAt: "2026-10-16T10:00:00Z",
};
const choiceReply = {
  id: "c1",
  answers: [
    { question: "Quando?", answer: "Hoje" },
    { question: "Quem?", answer: "Ana" },
  ],
};
const reply: Message = {
  ...card,
  id: "answer",
  author: { type: "person", id: "person" },
  agentRunId: null,
  body: "@dev Quando? Hoje\nQuem? Ana",
  meta: { choiceReply },
  createdAt: "2026-10-16T10:01:00Z",
};

test("only the card repeated in the next visible reply is folded, including when history loads out of order", () => {
  const first = (list: Message[]) => buildTimeline(list, [], []).find((r) => r.kind === "message");
  expect(first([reply, card])).toMatchObject({ message: card, answeredChoiceId: "c1" });
  expect(
    first([card, { ...reply, id: "between", body: "Oi", meta: {}, createdAt: "2026-10-16T10:00:30Z" }, reply]),
  ).not.toHaveProperty("answeredChoiceId");
  expect(first([card, { ...reply, createdAt: "2026-10-17T10:00:00Z" }])).not.toHaveProperty("answeredChoiceId");
  expect(first([card])).not.toHaveProperty("answeredChoiceId");
  expect(card.meta?.artifacts).toEqual([
    { id: "c1", version: 1 },
    { id: "keep", version: 1 },
  ]);
});

test("keep the card when a reply is edited, old, unsent, unrelated or cannot stand in for the entire card", () => {
  expect(choiceAnsweredBelow(card, reply)).toBe("c1");
  for (const change of [
    { local: "pending" },
    { local: "failed" },
    { author: card.author },
    { threadId: "elsewhere" },
    { channelId: "other" },
    { body: "Quando? Hoje" },
    { meta: {} },
    { meta: { choiceReply: { id: "c1" } } },
    { meta: { choiceReply: { ...choiceReply, id: "other" } } },
  ] satisfies Partial<Message>[])
    expect(choiceAnsweredBelow(card, { ...reply, ...change })).toBeUndefined();
  for (const change of [
    { local: "failed" },
    { body: "  " },
    { author: reply.author },
    { meta: {} },
    { meta: { artifacts: [{ id: "c1", deleted: true }] } },
  ] satisfies Partial<Message>[])
    expect(choiceAnsweredBelow({ ...card, ...change }, reply)).toBeUndefined();
});
