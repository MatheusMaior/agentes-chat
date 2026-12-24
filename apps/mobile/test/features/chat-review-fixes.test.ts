import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { codingUpdateLabel, type Message } from "@agenteschat/client";
import { INLINE_HEIGHT } from "../../src/features/blocks/logic";
import { keptHeightAfter } from "../../src/features/chat/kept-sizes";
import {
  buildRows,
  hangsUnder,
  hidesBody,
  type Inline,
  pinnedAsListed,
  postedCardLayout,
  replyCards,
  runInConversation,
  tableColumnWidths,
  tableResolvesLate,
} from "../../src/features/chat/logic";
import { rowWordsOf } from "../../src/features/chat/row-text";
import { translator } from "./fixtures";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

describe("a table's columns never go back to the letters' guess, and follow cells that load later", () => {
  const cell = (text: string, kind: "text" | "bold" = "text"): Inline[] => [{ kind, text }];
  test("a table holding a pill, a channel or a mention keeps measuring; words alone measure once", () => {
    const header = [cell("Arquivo"), cell("Status")];
    expect(tableResolvesLate(header, [[cell("Relatório"), cell("ok", "bold")]])).toBe(false);
    const file: Inline[] = [{ kind: "link", text: "x", href: "https://example.test/f/1" }];
    expect(tableResolvesLate(header, [[file, cell("ok")]])).toBe(true);
    const id: Inline[] = [{ kind: "id", text: "0193", id: "0193" }];
    expect(tableResolvesLate(header, [[cell("a"), id]])).toBe(true);
    const channel: Inline[] = [{ kind: "channel", text: "#geral", name: "geral" }];
    expect(tableResolvesLate([channel, cell("b")], [])).toBe(true);
    expect(tableResolvesLate(header, [[[{ kind: "mention", text: "@ada" }], cell("c")]])).toBe(true);
  });

  test("new cells draw at the widths measured last, not at the guess", () => {
    const header = [cell("Valor")];
    const rows = [[cell("R$ 1.234.567.890,00")]];
    // The guess by letters is far from the 120 measured last, which is what new cells draw at until measured.
    expect(tableColumnWidths(header, rows, {})[0]).not.toBe(121);
    expect(tableColumnWidths(header, rows, { 0: 120 })[0]).toBe(121);
    const spans = src("features/chat/MessageSpans.tsx");
    expect(spans).toContain(
      "const widths = tableColumnWidths(header, rows, { ...measured.before, ...drawn }, fontScale);",
    );
    // The copy's own measures keep what was measured before (`...m`), and a copy per content says every column.
    expect(spans).toContain(
      "m.key !== columnsKey || m.columns[col] === w ? m : { ...m, columns: { ...m.columns, [col]: w } },",
    );
    expect(spans).toMatch(/\{unmeasured \|\| late \? \(\s*<View\s*key=\{columnsKey\}/);
  });
});

describe("a live block that gets shorter while cut takes its real height", () => {
  test("a reading under the cut can't be a clamped one: it lowers the height, and the cut goes", () => {
    // Details opened: 520 whole, cut at the card's height. Closed again, the parts read 300 under the cut.
    expect(keptHeightAfter(520, 300, true, INLINE_HEIGHT)).toBe(300);
    // A long text clamped by the cut reads the whole room: still the rule that only raises.
    expect(keptHeightAfter(520, INLINE_HEIGHT, true, INLINE_HEIGHT)).toBeNull();
    expect(keptHeightAfter(520, 600, true, INLINE_HEIGHT)).toBe(600);
    // Without a cap (a message's words) nothing changes.
    expect(keptHeightAfter(520, 300, true)).toBeNull();
  });

  test("no loop: once under the cut, the uncut reading is the same height", () => {
    let kept = 520;
    for (let i = 0; i < 4; i++) {
      const cut = kept > INLINE_HEIGHT;
      kept = keptHeightAfter(kept, 300, cut, INLINE_HEIGHT) ?? kept;
    }
    expect(kept).toBe(300);
  });
});

describe("the instant 'pensando…' is skipped only for a run that will take the message", () => {
  test("a run in the same conversation, as the server steers", () => {
    const timeline = { threadId: null as unknown as string, triggerMessageId: "root" };
    const mission = { threadId: "mission", triggerMessageId: "m9" };
    // Writing in the timeline: the timeline's run takes it, a mission thread's run doesn't.
    expect(runInConversation(timeline, null)).toBe(true);
    expect(runInConversation(mission, null)).toBe(false);
    // Writing in the mission's thread: its run takes it, the timeline's doesn't (unless it answers that root).
    expect(runInConversation(mission, "mission")).toBe(true);
    expect(runInConversation(timeline, "mission")).toBe(false);
    expect(runInConversation(timeline, "root")).toBe(true);
  });
});

describe("a message from an older page follows its pin", () => {
  const m = (id: string, pinned?: boolean) => ({ id, ...(pinned ? { pinned } : {}) }) as Message;
  test("pinned or unpinned in the pins list, the older row says so; the rest stay the same objects", () => {
    const older = [m("a"), m("b", true), m("c")];
    const next = pinnedAsListed(older, [{ messageId: "a" }]);
    expect(next.map((x) => Boolean(x.pinned))).toEqual([true, false, false]);
    expect(next[2]).toBe(older[2]);
    // Nothing to change, or the list not loaded: the very same list.
    expect(pinnedAsListed(older, [{ messageId: "b" }])).toBe(older);
    expect(pinnedAsListed(older, undefined)).toBe(older);
  });
});

describe("a card a run posts on the way never keeps the run's work", () => {
  test("only a reply keeps the turn and a bare card occupies its own row", () => {
    expect(postedCardLayout({}, "Done", false)).toEqual({ keepTurn: true, cardRow: false });
    for (const name of ["actionCard", "approvalId", "question", "secret", "handoff", "coding"] as const) {
      const card = { [name]: "shown" };
      expect(postedCardLayout(card, "", false)).toEqual({ keepTurn: false, cardRow: true });
      expect(postedCardLayout(card, "Details", false)).toEqual({ keepTurn: false, cardRow: false });
      expect(postedCardLayout(card, "", true)).toEqual({ keepTurn: false, cardRow: false });
    }
  });

  test("a launch is the agent's own words with a thread link, while old automatic statuses stay hidden", async () => {
    const message = {
      id: "root",
      channelId: "chat",
      threadId: null,
      author: { type: "agent", id: "developer" },
      body: "Fix totals",
      meta: { codingTask: { id: "cart" } },
      mentionedAgentIds: [],
      agentRunId: null,
      createdAt: "",
    } satisfies Message;
    const t = await translator("pt-BR");
    const acknowledged = {
      ...message,
      body: "Vou conferir o cálculo com o T3 Code.",
      meta: { codingTask: { id: "cart", acknowledged: true } },
    };
    expect(rowWordsOf(acknowledged, t, "pt-BR", false).body).toBe(acknowledged.body);
    expect(hangsUnder(acknowledged, false, [], null)).toBe(true);
    expect(replyCards(acknowledged, 0).cardCount).toBe(0);
    expect(hidesBody({ ...acknowledged, threadId: "discussion" })).toBe(true);
    expect(rowWordsOf(message, t, "pt-BR", false).body).toBe("");
    expect(hangsUnder(message, true, [], null)).toBe(true);
    expect(hangsUnder({ ...message, meta: {} }, true, [], null)).toBe(true);
    expect(replyCards(message, 0).cardCount).toBe(0);
    expect(replyCards(message, 1, true)).toMatchObject({
      summaryIndex: 0,
      requestIndex: 1,
      cardCount: 2,
    });
    expect(hidesBody({ ...message, author: { type: "person", id: "member" } })).toBe(false);
    expect(hidesBody({ ...message, author: { type: "agent", id: null } })).toBe(false);
    expect(replyCards({ ...message, author: { type: "person", id: "member" } }, 0).cardCount).toBe(0);
    expect(hidesBody({ ...message, local: "pending" })).toBe(false);
    expect(replyCards({ ...message, local: "pending" }, 0).cardCount).toBe(0);
    expect(hidesBody({ ...message, meta: { codingUpdate: { id: "cart" } } })).toBe(false);
    expect(replyCards({ ...message, meta: { codingUpdate: { id: "cart" } } }, 0).cardCount).toBe(0);
  });
});

test("an agent relaying an external update keeps its byline separate from either adjacent answer", () => {
  const author = { type: "agent", id: "ada" } as const;
  const answer = {
    id: "first",
    channelId: "chat",
    threadId: "root",
    author,
    body: "I checked the cart",
    mentionedAgentIds: [],
    agentRunId: null,
    createdAt: "2026-01-04T18:00:00Z",
  } satisfies Message;
  const meta = { readOutside: true, codingUpdate: { id: "cart", provider: "t3" } };
  const relay = { ...answer, id: "relay", body: "Include guests?", meta, createdAt: "2026-01-04T18:01:00Z" };
  const next = { ...answer, id: "last", createdAt: "2026-01-04T18:02:00Z" };
  for (const style of ["bubbles", "compact", "comfortable", "left"] as const) {
    const rows = buildRows([answer, relay, next], undefined, style).filter((r) => r.kind === "message");
    expect(rows.map((r) => r.grouped)).toEqual([false, false, false]);
    expect(rows.map((r) => r.message.author)).toEqual([author, author, author]);
    expect(rows.map((r) => codingUpdateLabel(r.message))).toEqual([null, "T3 Code", null]);
  }
  expect(codingUpdateLabel({ ...relay, meta: { readOutside: true, codingUpdate: { id: "cart" } } })).toBe("");
  expect(codingUpdateLabel({ ...relay, meta: { ...meta, readOutside: false } })).toBeNull();
  expect(codingUpdateLabel({ ...relay, author: { type: "person", id: "u" } })).toBeNull();
});
