import { describe, expect, test } from "bun:test";
import { CHAT_RHYTHM, CHAT_STYLES } from "@agenteschat/client/lib/chat-look";
import { eventRowFrame, rowFrame } from "../../src/features/chat/logic";

const read = (rel: string) => Bun.file(new URL(`../../src/features/${rel}`, import.meta.url).pathname).text();

/** The style's body in a sheet: from its key to the next key at its depth. */
const styleOf = (sheet: string, key: string) => {
  const at = sheet.search(new RegExp(`^  ${key}: \\{`, "m"));
  expect(at).toBeGreaterThanOrEqual(0);
  const end = sheet.indexOf("\n  }", at);
  const line = sheet.indexOf("\n", at);
  return sheet.slice(at, sheet.slice(at, line).trimEnd().endsWith("{") ? end : line);
};

describe("one rhythm, the web's numbers (chat-rhythm-css.test.ts holds them to the sheet)", () => {
  test("from what shows to what shows: a row gives its plate's room back, whatever stands next to it", () => {
    for (const style of CHAT_STYLES) {
      const { part, turn, block } = CHAT_RHYTHM[style];
      for (const gap of [part, turn]) {
        const above = rowFrame(block, turn);
        const row = rowFrame(block, gap);
        // Row under a row: the plate under the first, its given-back room, the second's top and its plate.
        expect(above.paddingVertical + above.marginBottom + row.marginTop + row.paddingVertical).toBe(gap);
        // Row under a line, which has no plate.
        expect(row.marginTop + row.paddingVertical).toBe(gap);
        // A line under a row, at `gap`: the row ends on what shows.
        expect(above.paddingVertical + above.marginBottom).toBe(0);
      }
    }
  });

  test("the rows take their room from it, the parts from the body's gap, none from a margin of its own", async () => {
    const row = await read("chat/MessageRow.tsx");
    expect(row).toContain("rowFrame(rhythm.block, rowGap)");
    expect(row).toContain("quoteAbove && styles.replied");
    expect(row).toContain("bodyStyle={[styles.body, { gap: rhythm.part }]}");
    expect(row).toContain("[styles.meParts, { gap: rhythm.part }]");
    const parts: [string, string[]][] = [
      ["chat/MessageRow.tsx", ["msg", "me", "status", "stopped", "reacts"]],
      ["chat/look.ts", ["bubblesRow", "compactRow"]],
      ["chat/ToolCalls.tsx", ["block", "steps"]],
      ["chat/Receipts.tsx", ["one", "group"]],
      ["chat/TeamChecks.tsx", ["list"]],
      ["chat/ReachLines.tsx", ["list"]],
      ["chat/WorkLine.tsx", ["line"]],
      ["chat/ChatMedia.tsx", ["wrap", "sticker"]],
      ["chat/issue-work.tsx", ["card"]],
      ["browser/TrailCard.tsx", ["card"]],
      ["voice/VoiceMessage.tsx", ["box"]],
      ["ai/UsagePauseCard.tsx", ["acts"]],
      ["chat/asks.tsx", ["done"]],
      ["missions/cards.tsx", ["mcard", "askcard", "inv"]],
    ];
    expect(styleOf(row, "msg")).not.toContain("paddingVertical");
    expect(styleOf(row, "me")).not.toContain("paddingVertical");
    for (const [file, keys] of parts) {
      const sheet = await read(file);
      for (const key of keys) expect(styleOf(sheet, key)).not.toMatch(/margin(Top|Bottom|Vertical)/);
    }
  });

  test("a card under a message stands the card gap off it, in its row or in one of its own", async () => {
    const row = await read("chat/MessageRow.tsx");
    // In bubbles the card gap is the parts' own (`cardGap`): every part one gap apart.
    expect(row).toContain("const cardGap = rhythm.card;");
    expect(row).toContain("cardRow ? cardGap : rhythm.part");
    expect(row).toContain("const cardTop = body || media ? cardGap - rhythm.part : 0;");
    // Both sides share the same frame for their parts.
    expect(row).toContain("<RowParts top={cardTop} part={bubblePart}>");
    for (const file of [
      "chat/asks.tsx",
      "chat/issue-work.tsx",
      "chat/WorkLine.tsx",
      "chat/Receipts.tsx",
      "chat/TeamChecks.tsx",
      "chat/ReachLines.tsx",
      "missions/cards.tsx",
      "browser/TrailCard.tsx",
      "right-hand/TeamWeekCard.tsx",
    ]) {
      expect(await read(file)).toContain("useCardTop(");
    }
  });

  test("an event pill is a part: the body sets its top, the list its row's, and none sets one of its own", async () => {
    const asks = await read("chat/asks.tsx");
    // Decided and waiting alike; a pill alone (a mission's screen) keeps the part's 8.
    expect(asks.match(/const ownTop = useOwnTop\(8\);/g)).toHaveLength(2);
    expect(asks.match(/style=\{\[styles\.done, ownTop\]\}/g)).toHaveLength(2);
    for (const file of ["ai/NoAiCard.tsx", "ai/OfferCard.tsx", "ai/StretchCard.tsx", "ai/CostlyProposalCard.tsx"]) {
      const sheet = await read(file);
      expect(sheet).toMatch(/<Ask(Waiting|Done)/);
      expect(sheet).not.toMatch(/margin(Top|Bottom|Vertical)/);
    }
    expect(await read("chat/StoppedLine.tsx")).not.toContain("inRow");
  });

  test("a standalone event and its actions centre on the conversation, clear of both edges", () => {
    for (const style of CHAT_STYLES) {
      const { turn, part } = CHAT_RHYTHM[style];
      for (const gap of [turn, part]) {
        expect(eventRowFrame(gap)).toEqual({ paddingHorizontal: 16, marginTop: gap });
      }
      for (const kind of ["summary", "card"] as const) {
        expect(eventRowFrame(turn, kind).marginTop).toBe(turn);
        expect(eventRowFrame(part, kind)).toEqual({ paddingHorizontal: 16, marginTop: 8 });
      }
    }
  });

  test("what stacks inside a row's words takes the part gap too", async () => {
    const row = await read("chat/MessageRow.tsx");
    // The line it opened with and an unfolded report, outside a bubble, stand a part from the words under them.
    expect(row).toContain("opener && words ? <View style={{ marginBottom: rhythm.part }}>{opener}</View> : opener");
    expect(row).toContain("(inBubble || opener || words) && { marginBottom: rhythm.part }");
    expect(styleOf(row, "report")).not.toContain("marginBottom");
    // A pin's caption stays on its words on either side: the body's gap is paid back on my rows.
    expect(styleOf(row, "pinLine")).not.toContain("marginBottom");
    expect(row).toContain("marginBottom: PIN_GAP - rhythm.part");
    // A row under its quote keeps its plate off the quote.
    expect(styleOf(row, "replied")).toContain("marginTop: 0");
  });

  test("the agents' row stands at the turn's gap across the conversation's width; on a reach line, the list's", async () => {
    const row = await read("chat/MessageRow.tsx");
    expect(row).toContain("<View style={{ marginTop: rhythm.turn }}>\n          <ConsultPairRow");
    const event = await read("chat/EventLine.tsx");
    expect(event).toContain("<View style={{ marginTop: gap }}>\n        <ConsultPairRow");
    // Two on a reach line stack at the list's gap, as its other rows.
    const reach = await read("chat/ReachLines.tsx");
    expect(reach).toContain("list: { gap: LIST_GAP }");
    expect(reach).not.toContain("talkAbove");
  });
});

describe("the long work's card", () => {
  test("one row of at most three actions; sharing with everyone is in the task's menu", async () => {
    const line = await read("chat/WorkLine.tsx");
    expect(line).toContain("const MAX_ACTIONS = 3;");
    expect(line).toContain(".slice(0, MAX_ACTIONS)");
    expect(line).not.toContain("ShareAction");
    expect(line).toContain("export function useShareWork(");
    const screen = await read("issues/IssueScreen.tsx");
    expect(screen).toContain("const shareWork = useShareWork(i);");
    expect(screen).toContain('label: t("work.shareEveryone")');
    // On the task's screen it stands on the screen's margin and card gap, under the work card.
    expect(screen).toContain("<IssueWorkLine issue={i} style={styles.section} />");
    expect(screen).toContain("section: { marginHorizontal: 16, marginTop: 12 },");
  });
});
