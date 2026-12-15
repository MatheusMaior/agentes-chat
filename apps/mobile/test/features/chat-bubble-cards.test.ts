import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { bubbleFaceAt, CHAT_TEXT, CHAT_TEXT_MAX_SCALE, chatTitleOf, workCardTop } from "../../src/features/chat/logic";
import { variantMetrics } from "../../src/ui/type-scale";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

test("in bubbles, the cards under a message's words are parts of that message, in the bubbles' gray", () => {
  const row = src("features/chat/MessageRow.tsx");
  // The bubbles' own gray (its material is a value: test/features/card-material.test.ts), their light edge over a
  // background.
  expect(row).toContain("const bubblePart = bubbled ? { fill: otherFill, edge: bubbleEdge } : null;");
  expect(row).toContain("<RowParts top={cardTop} part={bubblePart}>");
  expect(row).toContain("<BubblePartContext.Provider value={part}>");
  // One gap between every part of a message (its bubble, a card, its thread, its reactions), as between bubbles:
  // nothing joins closer, nothing stands further; cards of a message with no words start where it does.
  expect(row).not.toContain("BUBBLE_JOIN");
  expect(row).toContain("const cardGap = rhythm.card;");
  expect(row).toContain("const cardTop = body || media ? cardGap - rhythm.part : 0;");
  // The thread's link (and a file's comments, and the agents replying) starts its faces where the words over it do,
  // in the conversation's shape.
  const cards = src("features/chat/cards.tsx");
  expect(cards).toMatch(/tlink: \{[^}]*paddingHorizontal: MESSAGE_CARD_X,[^}]*\}/);
  expect(cards.match(/style=\{\[styles\.tlinkBox, surface, cardCorners\]\}/g)).toHaveLength(3);
  // Every card on the shared surface takes the bubble part's gray there, with no line and no shadow.
  expect(src("features/shared/parts.tsx")).toContain("? { backgroundColor: part.fill, ...part.edge }");
  // The ones outlined elsewhere (its tools, what it changed, a check, a poll, the work it handed) take the one frame
  // of a message's card: the bubble's fill and no outline there (`useMessageCardFrame`, below).
  expect(src("features/chat/Receipts.tsx")).toContain("const frame = [styles.card, card.style];");
  // Base card styles can set an outline. The bubble clears it before applying a wallpaper's edge.
  expect(src("features/chat/look.ts")).toContain(
    "{ backgroundColor: part.fill, borderWidth: 0 }, cardCorners, part.edge",
  );
  // A voice message in bubbles is said in its bubble: the name over its player, the bubble its only frame.
  const voiceRow = src("features/chat/MessageRow.tsx");
  expect(voiceRow).toContain("{voiceOf(meta) && !voiced ? <VoiceMessage message={m} /> : null}");
});

test("one frame for every card in a message, the bubbles' material in every look, the bubble's sides", () => {
  // What the frame is made of is a value (`cardMaterial`, test/features/card-material.test.ts): every card here takes
  // it through `useMessageCardFrame`.
  const framed = [
    "features/chat/Receipts.tsx",
    "features/chat/ToolCalls.tsx",
    "features/chat/FeedbackOffer.tsx",
    "features/chat/WorkLine.tsx",
    "features/right-hand/TeamWeekCard.tsx",
    "features/blocks/PollCard.tsx",
    "features/blocks/ChoicesCard.tsx",
    "features/blocks/LiveBlock.tsx",
    "features/chat/asks.tsx",
    "features/chat/issue-work.tsx",
    "features/missions/cards.tsx",
    "features/files/MessageFiles.tsx",
    "features/browser/HandoffCard.tsx",
    "features/live-files/LiveFileCard.tsx",
  ];
  for (const file of framed) {
    const text = src(file);
    expect([file, text.includes(" = useMessageCardFrame();")]).toEqual([file, true]);
    // Never a surface of its own beside the frame's: that is what left two kinds of card in one conversation.
    expect([
      file,
      /backgroundColor: c(olors)?\.raised, borderColor: c(olors)?\.line2 \}, cardCorners/.test(text),
    ]).toEqual([file, false]);
  }
  // A bubble has no sky across its top, in a poll, a choice or a block as in a request.
  for (const file of ["features/blocks/PollCard.tsx", "features/blocks/LiveBlock.tsx"])
    expect([file, src(file).includes("{card.bubble ? null : (")]).toEqual([file, true]);
  // A choice card is a request card (`AskCard`): its sky comes with it, drawn from a bubble's own fill there.
  expect(src("features/blocks/ChoicesCard.tsx")).toContain("<AskCard");
  // Ordinary cards use the message inset. Receipts, requests and work share the words' edge in a bubble.
  expect(src("ui/rhythm.ts")).toContain("export const MESSAGE_CARD_X = 16;");
  expect(src("ui/RowAction.tsx")).toContain(
    "export const ROW_CARD_INSET = { paddingLeft: MESSAGE_CARD_X, paddingRight: MESSAGE_CARD_X - FACE_PAD } as const;",
  );
  for (const file of [
    "features/chat/asks.tsx",
    "features/chat/issue-work.tsx",
    "features/missions/cards.tsx",
    "features/files/MessageFiles.tsx",
  ])
    expect([file, src(file).includes("paddingHorizontal: MESSAGE_CARD_X")]).toEqual([file, true]);
  // A tool block's head and rows on the same 16 (the lines' 4 and a row's own 12).
  expect(src("features/chat/ToolCalls.tsx")).toContain("const ROW_PAD = 12;");
});

test("one hierarchy for the words of every card in a message", () => {
  // A step under the message's words (17): the title 15 semibold, what it is 13 semibold over it; on Android Material
  // 3's title small (14/20 medium) over label medium (12/16 medium).
  expect(variantMetrics("ios", "cardTitle")).toEqual({ fontSize: 15, lineHeight: 20, fontWeight: "600" });
  expect(variantMetrics("ios", "cardKind")).toEqual({ fontSize: 13, lineHeight: 18, fontWeight: "600" });
  expect(variantMetrics("android", "cardTitle")).toEqual({
    fontSize: 14,
    lineHeight: 20,
    fontWeight: "500",
    letterSpacing: 0.1,
  });
  expect(variantMetrics("android", "cardKind")).toEqual({
    fontSize: 12,
    lineHeight: 16,
    fontWeight: "500",
    letterSpacing: 0.5,
  });
  const titled = [
    "features/chat/WorkLine.tsx",
    "features/chat/asks.tsx",
    "features/chat/issue-work.tsx",
    "features/missions/cards.tsx",
    "features/files/MessageFiles.tsx",
  ];
  for (const file of titled) expect([file, src(file).includes('variant="cardTitle"')]).toEqual([file, true]);
  // Never the message's own size for a card's title, nor a caption for what it is.
  for (const file of [
    "features/missions/cards.tsx",
    "features/files/MessageFiles.tsx",
    "features/chat/issue-work.tsx",
  ]) {
    const card = src(file);
    expect([file, /<Text variant="(body|callout)"/.test(card)]).toEqual([file, false]);
    expect([file, card.includes('variant="caption" tone="muted" style={styles.bold}')]).toEqual([file, false]);
  }
  // The waiting card, a thread's link, the tool block's head and the name line's words take the same roles.
  expect(src("features/shared/WaitingCard.tsx")).toContain('<Text variant="cardTitle" numberOfLines={3}>');
  expect(src("features/chat/ToolCalls.tsx")).toContain('<Text variant="label" tone="ink2" numberOfLines={1}>');
  expect(src("features/chat/cards.tsx")).toContain('<Text variant="label" tone="ink2">');
  expect(src("features/chat/MessageRow.tsx")).not.toContain(
    'variant="caption" tone="muted" numberOfLines={1} style={styles.medium}',
  );
  // "Show more" is an action said as a word, in a bubble as under a folded text.
  for (const file of ["features/chat/ClippedMessage.tsx", "features/chat/FoldedBody.tsx"])
    expect([file, src(file).includes('<Text variant="label" tone="ink2"')]).toEqual([file, true]);
});

test("a message that is only a request is the agent's bubble itself: its name over it, its face at its foot", () => {
  const row = src("features/chat/MessageRow.tsx");
  // The request counts as the message's bubble: its face at the foot of a turn's last one, as any bubble's (ADR 0273,
  // addendum of 2026-12-14, the second round), and its name over it, never inside the card.
  expect([bubbleFaceAt("solo", true), bubbleFaceAt("end", true), bubbleFaceAt("start", true)]).toEqual([
    "base",
    "base",
    "space",
  ]);
  expect(row).not.toContain("BubbleHead");
  const asks = src("features/chat/asks.tsx");
  // No name and no time on the card: it reads as a message, the name line over it keeps those.
  expect(asks).not.toContain("useBubbleHead");
  expect(asks).not.toContain(".time}");
  // No sky across a request card's top; a preview fades into the card's own face.
  expect(asks).not.toContain("<CardSky agentId={agentId} fill={fill} ended={ended} />");
  expect(asks).toContain("colors={[withOpacity(fill, 0), fill]}");
});

test("background work keeps the reply's text edge, including long updates, results and the separate Stop target", () => {
  const line = src("features/chat/WorkLine.tsx");
  const bubble = line.slice(line.indexOf("function WorkBubble("), line.indexOf("export function RoutineRunBubble("));
  expect(bubble).toContain('CHAT_CARD_EDGES[card.bubble ? "bubbles" : "lines"]');
  expect(src("features/chat/asks.tsx")).toContain('CHAT_CARD_EDGES[place === "bubbles" ? "bubbles" : "lines"]');
  expect(bubble).toContain("paddingLeft: edges.x");
  expect(bubble).toContain("chatTitleOf(text)");
  expect(bubble).toContain("chatQuietOf(text)");
  expect(bubble).not.toMatch(/AgentFace|StatusBadge|numberOfLines/);
  expect(bubble).toContain("{detail.text}");
  expect(bubble).toContain("onPress={go?.onPress}");
  expect(bubble.indexOf('<IconButton icon="stop"')).toBeGreaterThan(bubble.indexOf("</Pressable>"));
  expect(line).not.toMatch(/handed: \{[^}]*borderWidth/);
});

test("Stop stays on the first line with a full iOS and Android target across all chat text sizes", () => {
  for (const text of Object.values(CHAT_TEXT)) {
    for (const scale of [0.85, 1, 1.3, CHAT_TEXT_MAX_SCALE]) {
      const line = chatTitleOf(text).lineHeight * scale;
      for (const pad of [10, 12]) {
        for (const target of [44, 48]) {
          const top = workCardTop(line, pad, target);
          expect(top.title + line / 2).toBeCloseTo(top.stop + target / 2);
          expect(top.title).toBeGreaterThanOrEqual(pad - 0.001);
          expect(top.stop).toBeGreaterThanOrEqual(0);
        }
        expect(workCardTop(line, pad, 0).title).toBeCloseTo(pad);
      }
    }
  }
});
