import { describe, expect, test } from "bun:test";
import { resources } from "@agenteschat/i18n";
import i18next, { type TFunction } from "i18next";
import type { AgentAction } from "../src/api/types";
import { type ConsultPairItem, consultPair, consultPivot, handOffOf } from "../src/lib/consult-group";
import { shownReceipts } from "../src/lib/shown-receipts";
import {
  talkCardFoot,
  talkCardQuestion,
  talkCardWorkFoot,
  talkCardWorking,
  talkFolds,
  talkNoticeOf,
  talkSideParts,
  talkSides,
  talkStateOfPair,
  talkStateOfWork,
} from "../src/lib/talk-line";

function translator(lng: string): TFunction {
  const i18n = i18next.createInstance();
  void i18n.init({ lng, fallbackLng: "en", resources, initAsync: false, interpolation: { escapeValue: false } });
  return i18n.t.bind(i18n) as TFunction;
}

const handOff = (askerAgentId: string, agentId: string, consultationId: string, status = "open") => ({
  notice: {
    kind: "hand_off",
    text: '"x"',
    from: `@${askerAgentId}`,
    refs: { consultationId, askerAgentId, agentId, kind: "question", question: "Relatório de outubro", status },
  },
});
const plain = { notice: { kind: "joined", text: "", refs: {} } };

describe("one agent asking another is one line", () => {
  test("another agent's request and an answer with its question are talk rows; other notices aren't", () => {
    expect(talkNoticeOf(handOff("theo", "atlas", "c1"))).toMatchObject({
      askerId: "theo",
      askedId: "atlas",
      handed: true,
    });
    const answer = {
      notice: {
        kind: "consult_reply",
        text: "written for the asking agent",
        from: "@infra",
        refs: { consultationId: "c2", askerAgentId: "dev", agentId: "infra", question: "Q?", status: "answered" },
      },
    };
    expect(talkNoticeOf(answer)).toMatchObject({ askerId: "dev", askedId: "infra", handed: false });
    expect(talkNoticeOf(plain)).toBeNull();
    expect(talkNoticeOf(undefined)).toBeNull();
  });

  test("rows next to each other asking one agent fold into one line, each asker once", () => {
    const rows = [
      { id: "a", meta: handOff("theo", "atlas", "c1") },
      { id: "b", meta: handOff("iris", "atlas", "c2") },
      { id: "c", meta: handOff("theo", "atlas", "c3") },
      { id: "d", meta: handOff("iris", "atlas", "c4") },
    ];
    const { groups, folded } = talkFolds(rows);
    // The same two again: another line. Each line is in its newest row's place.
    expect([...groups.keys()]).toEqual(["b", "d"]);
    expect([...folded]).toEqual(["a", "c"]);
    for (const talks of groups.values())
      expect(talkSides(talks)).toEqual({ askers: ["theo", "iris"], asked: ["atlas"] });
  });

  test("one agent asking several folds the other way; any other row between breaks the run", () => {
    const { groups } = talkFolds([
      { id: "a", meta: handOff("theo", "atlas", "c1") },
      { id: "b", meta: handOff("theo", "ada", "c2") },
      { id: "x", meta: plain },
      { id: "c", meta: handOff("iris", "rio", "c3") },
    ]);
    expect(talkSides(groups.get("b") ?? [])).toEqual({ askers: ["theo"], asked: ["atlas", "ada"] });
    // Alone after the break: no fold.
    expect(groups.has("c")).toBe(false);
  });

  test("the same two agents again is another line, each opening its own talk", () => {
    const { groups, folded } = talkFolds([
      { id: "a", meta: handOff("theo", "atlas", "c1") },
      { id: "b", meta: handOff("theo", "atlas", "c2") },
    ]);
    expect([groups.size, folded.size]).toEqual([0, 0]);
  });

  test("the same two again after the first was answered is one line; another pair or a row between keeps them apart", () => {
    const answered = handOff("ada", "rio", "c1", "answered");
    const { groups, folded } = talkFolds([
      { id: "a", meta: answered },
      { id: "b", meta: handOff("ada", "rio", "c2") },
    ]);
    // In the newest's place: the line already on screen for "b" stays where it is as "a" folds into it.
    expect(groups.get("b")?.map((x) => x.item.id)).toEqual(["c1", "c2"]);
    expect([...folded]).toEqual(["a"]);
    expect(
      talkFolds([
        { id: "a", meta: answered },
        { id: "x", meta: plain },
        { id: "b", meta: handOff("ada", "rio", "c2") },
      ]).groups.size,
    ).toBe(0);
    expect(
      talkFolds([
        { id: "a", meta: answered },
        { id: "b", meta: handOff("theo", "iris", "c2") },
      ]).groups.size,
    ).toBe(0);
  });

  test("an earlier one that failed keeps its own line", () => {
    const { groups, folded } = talkFolds([
      { id: "a", meta: handOff("ada", "rio", "c1", "failed") },
      { id: "b", meta: handOff("ada", "rio", "c2") },
    ]);
    expect([groups.size, folded.size]).toEqual([0, 0]);
  });

  test("rows with nothing in common on one side stay apart", () => {
    const { groups } = talkFolds([
      { id: "a", meta: handOff("theo", "atlas", "c1") },
      { id: "b", meta: handOff("iris", "ada", "c2") },
    ]);
    expect(groups.size).toBe(0);
  });

  test("an agent's @mention in a channel is a talk row that opens where it was written, and folds with no other", () => {
    const mention = (askerAgentId: string, agentId: string, messageId: string) => ({
      notice: {
        kind: "hand_off",
        text: '"x"',
        from: `@${askerAgentId}`,
        refs: {
          mention: messageId,
          mentionIn: "general",
          mentionThread: "root",
          askerAgentId,
          agentId,
          question: "@atlas a planilha da feira",
          status: "answered",
        },
      },
    });
    expect(talkNoticeOf(mention("theo", "atlas", "m1"))).toMatchObject({
      askerId: "theo",
      askedId: "atlas",
      handed: true,
      mention: { channelId: "general", threadId: "root", messageId: "m1" },
      item: { id: "mention:m1", status: "answered" },
    });
    // A hand-off's row has none; one with neither a consultation nor a mention isn't a talk row.
    expect(talkNoticeOf(handOff("theo", "atlas", "c1"))?.mention).toBeUndefined();
    const bare = mention("theo", "atlas", "m1");
    expect(talkNoticeOf({ notice: { ...bare.notice, refs: { ...bare.notice.refs, mention: "" } } })).toBeNull();
    const { groups, folded } = talkFolds([
      { id: "a", meta: handOff("iris", "atlas", "c1", "answered") },
      { id: "b", meta: mention("theo", "atlas", "m1") },
      { id: "c", meta: handOff("iris", "atlas", "c2") },
    ]);
    expect([groups.size, folded.size]).toEqual([0, 0]);
    // The same run's mention and then its hand-off to the same agent: one line, the hand-off's.
    const after = talkFolds([
      { id: "a", meta: mention("theo", "atlas", "m1") },
      { id: "b", meta: handOff("theo", "atlas", "c1") },
    ]);
    expect([[...after.folded], after.groups.size]).toEqual([["a"], 0]);
    // Mention after mention between the same two: the newest stands for them.
    expect([
      ...talkFolds([
        { id: "a", meta: mention("theo", "atlas", "m1") },
        { id: "b", meta: mention("theo", "atlas", "m2") },
        { id: "c", meta: mention("theo", "atlas", "m3") },
      ]).folded,
    ]).toEqual(["a", "b"]);
    // Another asker's hand-off keeps its own line.
    expect(
      talkFolds([
        { id: "a", meta: mention("theo", "atlas", "m1") },
        { id: "b", meta: handOff("iris", "atlas", "c1") },
      ]).folded.size,
    ).toBe(0);
  });

  test("its dialog offers one choice per asker when several asked one agent", () => {
    expect(consultPivot([{ agentId: "theo", consultedAgentId: "atlas" }])).toBe("theo");
    expect(
      consultPivot([
        { agentId: "theo", consultedAgentId: "atlas" },
        { agentId: "iris", consultedAgentId: "atlas" },
      ]),
    ).toBe("atlas");
  });
});

describe("the state word shows only while it isn't done", () => {
  test("from the pair: at work, waiting on you, failed, nothing once answered", () => {
    expect(talkStateOfPair({ word: { key: "chat.consultPair.asking" }, tone: "live" })).toEqual({
      key: "chat.consultPair.asking",
      tone: "working",
    });
    expect(talkStateOfPair({ word: { key: "chat.consultPair.waitingYourApproval" }, tone: "you" })?.tone).toBe(
      "waiting",
    );
    expect(talkStateOfPair({ word: { key: "chat.consultPair.waitingComputer" }, tone: "wait" })?.tone).toBe("working");
    expect(talkStateOfPair({ word: { key: "chat.consultPair.noAnswer" }, tone: "bad" })?.tone).toBe("failed");
    expect(talkStateOfPair({ word: null, tone: null })).toBeNull();
    // A note that reached its agent is done: its "delivered" isn't said on the line.
    expect(talkStateOfPair({ word: { key: "chat.consultPair.delivered" }, tone: null })).toBeNull();
  });

  test("an answered hand-off says no word", () => {
    const now = Date.parse("2026-11-14T13:40:00.000Z");
    const done = handOffOf(handOff("theo", "atlas", "c1", "answered"));
    const pair = done ? consultPair([done.item], now) : null;
    expect(pair && talkStateOfPair(pair)).toBeNull();
  });

  test("from handed work: every state, amber only for the reader's own", () => {
    const w = { requestedByUserId: "me", question: null } as const;
    expect(talkStateOfWork({ ...w, status: "done", state: null }, "me")).toBeNull();
    expect(talkStateOfWork({ ...w, status: "failed", state: null }, "me")).toMatchObject({ tone: "failed" });
    expect(talkStateOfWork({ ...w, status: "canceled", state: null }, "me")).toMatchObject({ tone: "failed" });
    expect(talkStateOfWork({ ...w, status: "queued", state: null }, "me")?.key).toBe("chat.consultPair.queued");
    expect(talkStateOfWork({ ...w, status: "live", state: "working" }, "me")?.key).toBe("chat.consultPair.working");
    expect(talkStateOfWork({ ...w, status: "live", state: "waiting_approval" }, "me")).toEqual({
      key: "chat.consultPair.waitingYourApproval",
      tone: "waiting",
    });
    expect(talkStateOfWork({ ...w, status: "live", state: "waiting_approval" }, "other")?.tone).toBe("working");
    expect(
      talkStateOfWork(
        {
          ...w,
          status: "live",
          state: "waiting_input",
          question: { text: "?", messageId: null, requestedForUserId: "x" },
        },
        "me",
      )?.key,
    ).toBe("chat.consultPair.waitingInput");
    expect(talkStateOfWork({ ...w, status: "live", state: "waiting_computer" }, "me")?.key).toBe(
      "chat.consultPair.waitingComputer",
    );
  });

  test("an approval asked of someone else waits on them, not on who asked for the work", () => {
    const w = { requestedByUserId: "me", question: null, status: "live", state: "waiting_approval" } as const;
    expect(talkStateOfWork({ ...w, approval: { askedOf: ["owner"] } }, "me")).toEqual({
      key: "chat.consultPair.waitingApproval",
      tone: "working",
    });
    expect(talkStateOfWork({ ...w, approval: { askedOf: ["owner"] } }, "owner")?.key).toBe(
      "chat.consultPair.waitingYourApproval",
    );
    expect(talkStateOfWork({ ...w, approval: { askedOf: [] } }, "me")?.tone).toBe("working");
  });
});

describe("the phone's talk card", () => {
  const t = translator("pt-BR");
  const en = translator("en");
  const NOW = Date.parse("2026-11-14T13:40:00.000Z");
  const at = (ms: number) => new Date(NOW - ms).toISOString();
  const item = (over: Partial<ConsultPairItem> = {}): ConsultPairItem => ({
    id: "q1",
    kind: "question",
    agentId: "theo",
    consultedAgentId: "atlas",
    status: "open",
    waiting: null,
    question: "O **deploy** de ontem passou?",
    answer: null,
    expiresAt: "",
    createdAt: at(12_000),
    answeredAt: null,
    ...over,
  });

  test("a question out: said of the agent answering it, no clock, that agent in its aura, the question in plain words", () => {
    const items = [item()];
    const pair = consultPair(items, NOW, "theo");
    if (!pair) throw new Error("no pair");
    expect(talkCardFoot(t, pair)).toEqual({ text: "Respondendo", tone: "live" });
    expect(talkCardFoot(en, pair)?.text).toBe("Answering");
    expect(talkCardWorking(items, pair)).toEqual(["atlas"]);
    expect(talkCardQuestion(items, pair)).toBe("O deploy de ontem passou?");
  });

  test("what waits on the reader is amber; nobody is at work meanwhile", () => {
    const items = [item()];
    const pair = consultPair(items, NOW, "theo", "approval");
    if (!pair) throw new Error("no pair");
    expect(talkCardFoot(t, pair)).toEqual({ text: "Esperando sua aprovação", tone: "you" });
    expect(talkCardWorking(items, pair)).toEqual([]);
  });

  test("came back: nothing under the question; didn't finish: red", () => {
    const answered = [
      item({ status: "answered", answer: "Passou. Está no ar desde 18:40.", createdAt: at(40_000), answeredAt: at(0) }),
    ];
    const done = consultPair(answered, NOW, "theo");
    if (!done) throw new Error("no pair");
    expect(talkCardFoot(t, done)).toBeNull();
    const failed = [item({ kind: "note", status: "failed", answer: "Não consegui abrir os registros." })];
    const bad = consultPair(failed, NOW, "theo");
    if (!bad) throw new Error("no pair");
    expect(talkCardFoot(t, bad)).toEqual({ text: "Não terminou", tone: "bad" });
  });

  test("two asked: one answered, the other still answering in its aura, the count", () => {
    const items = [
      item({ status: "answered", answer: "Passou.", answeredAt: at(2_000) }),
      item({ id: "q2", consultedAgentId: "iris" }),
    ];
    const pair = consultPair(items, NOW, "theo");
    if (!pair) throw new Error("no pair");
    expect(talkCardFoot(t, pair)).toEqual({ text: "1 de 2 responderam", tone: "live" });
    expect(talkCardWorking(items, pair)).toEqual(["iris"]);
  });

  test("handed work: its line's word as the card's state; done, none", () => {
    expect(talkCardWorkFoot(t, { key: "chat.consultPair.working", tone: "working" })).toEqual({
      text: "Trabalhando",
      tone: "live",
    });
    expect(talkCardWorkFoot(t, { key: "chat.consultPair.notFinished", tone: "failed" })?.tone).toBe("bad");
    expect(talkCardWorkFoot(t, null)).toBeNull();
  });
});

describe("receipts under a reply (shownReceipts)", () => {
  const action = (kind: string, id = "t1") => ({ kind, target: { id } }) as unknown as AgentAction;
  test("never what it learned or how it works: its own words say that", () => {
    const list = [
      action("memory.saved"),
      action("memory.updated"),
      action("memory.forgotten"),
      action("skill.created"),
      action("skill.updated"),
      action("issue.created"),
    ];
    expect(shownReceipts({ actions: list, meta: {} }).map((a) => a.kind)).toEqual(["issue.created"]);
  });

  test("not a task it handed on (its chip stands for it), nor a change its card already applied", () => {
    const handed = { tasks: [{ issueId: "t1", number: 3, title: "x", channelId: "c", rootId: "r" }] };
    expect(shownReceipts({ actions: [action("issue.created", "t1")], meta: handed })).toEqual([]);
    expect(shownReceipts({ actions: [action("issue.created", "t2")], meta: handed })).toHaveLength(1);
    expect(shownReceipts({ actions: null, meta: null })).toEqual([]);
  });

  test("never an agent or a team made with its card: the card says it was made", () => {
    const made = (action: string) =>
      ({ kind: "workspace.changed", target: { id: "a1" }, params: { action } }) as unknown as AgentAction;
    const kept = shownReceipts({ actions: [made("create_agent"), made("create_team"), made("create_role")], meta: {} });
    expect(kept.map((a) => a.params.action)).toEqual(["create_role"]);
  });

  test("never a file shared here whose card is on the reply: the card is the file", () => {
    const shared = (id: string) =>
      ({
        kind: "workspace.changed",
        target: { id },
        params: { action: "drive_file", variant: "share", title: "Relatório" },
      }) as unknown as AgentAction;
    const meta = { artifacts: [{ id: "f1", version: 1 }] };
    expect(shownReceipts({ actions: [shared("f1"), shared("f2")], meta }).map((a) => a.target.id)).toEqual(["f2"]);
  });

  test("a change a card on the reply says, in whatever state, never twice: only what no card shows keeps its receipt", () => {
    const change = (proposalId: string) =>
      ({ kind: "agent.settings_changed", target: { id: "a1" }, params: { proposalId } }) as unknown as AgentAction;
    const kept = (meta: Record<string, unknown>) =>
      shownReceipts({ actions: [change("p1"), change("p2")], meta }).map((a) => a.params.proposalId);
    // The agent's bubble that asked for it (`meta.memoryUpdates`), made from its button.
    expect(kept({ memoryUpdates: [{ action: "proposed", proposalId: "p1", proposalIds: ["p1"] }] })).toEqual(["p2"]);
    // An older card of one change.
    expect(kept({ proposalId: "p1" })).toEqual(["p2"]);
    // The right hand's settings card, and a rule's choice.
    expect(kept({ actionCard: { kind: "settings_proposal", forUserId: "u1", proposalIds: ["p1", "p2"] } })).toEqual([]);
    const choices = [
      { key: "all", accept: ["p2"], agentIds: ["a1"], label: "Todos", line: "Responder em português." },
      { key: "just", accept: [], agentIds: ["a1"], label: "Só a Ada", line: "Responder em português." },
    ];
    expect(kept({ actionCard: { kind: "rule_choice", proposalIds: ["p2"], choices } })).toEqual(["p1"]);
    // Nothing on the reply says them.
    expect(kept({})).toEqual(["p1", "p2"]);
  });
});

describe("a side of the line: each agent where its name goes, the language's list between", () => {
  const more = (n: number) => `mais ${n}`;
  test("one, two, and more than two agents", () => {
    expect(talkSideParts("pt-BR", ["theo"], more)).toEqual([{ agentId: "theo" }]);
    expect(talkSideParts("pt-BR", ["theo", "iris"], more)).toEqual([{ agentId: "theo" }, " e ", { agentId: "iris" }]);
    expect(talkSideParts("pt-BR", ["theo", "iris", "ada", "bia"], more)).toEqual([
      { agentId: "theo" },
      ", ",
      { agentId: "iris" },
      " e ",
      "mais 2",
    ]);
  });
  test("the language's own words", () => {
    expect(talkSideParts("en", ["theo", "iris"], more)).toEqual([{ agentId: "theo" }, " and ", { agentId: "iris" }]);
  });
  test("the same line where Intl.ListFormat is missing (the phone's Hermes), never a throw", () => {
    const listFormat = Object.getOwnPropertyDescriptor(Intl, "ListFormat") as PropertyDescriptor;
    Reflect.deleteProperty(Intl, "ListFormat");
    try {
      expect(talkSideParts("pt-BR", ["theo", "iris", "ada", "bia"], more)).toEqual([
        { agentId: "theo" },
        ", ",
        { agentId: "iris" },
        " e ",
        "mais 2",
      ]);
      expect(talkSideParts("en", ["theo", "iris"], more)).toEqual([{ agentId: "theo" }, " and ", { agentId: "iris" }]);
    } finally {
      Object.defineProperty(Intl, "ListFormat", listFormat);
    }
  });
});
