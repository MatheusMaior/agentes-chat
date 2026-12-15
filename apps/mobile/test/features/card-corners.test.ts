import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BUBBLE_PART_CORNERS,
  BUBBLE_RADIUS,
  bubbleCorners,
  MESSAGE_CARD_CORNERS,
  MY_BUBBLE_CORNERS,
} from "../../src/features/shared/bubble-part";
import { corners, insetCorners, RADIUS } from "../../src/ui/radius";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

test("the phone's corner scale is the design system's", () => {
  const tokens = readFileSync(join(import.meta.dir, "../../../../packages/ui/src/styles/tokens.css"), "utf8");
  const web = (name: string) => Number(tokens.match(new RegExp(`--radius-${name}: (\\d+)px;`))?.[1]);
  for (const [name, value] of Object.entries(RADIUS)) expect([name, value]).toEqual([name, web(name)]);
});

test("a shape names its four corners: a corner named earlier never wins over it", () => {
  // React Native draws a corner's own radius over `borderRadius`: a card whose base named its corners (14) kept them
  // under a later `borderRadius: 18`, and stood under the bubble with smaller corners than it.
  for (const shape of [MESSAGE_CARD_CORNERS, BUBBLE_PART_CORNERS, bubbleCorners("mid", false), MY_BUBBLE_CORNERS]) {
    expect(Object.keys(shape).sort()).toEqual([
      "borderBottomLeftRadius",
      "borderBottomRightRadius",
      "borderTopLeftRadius",
      "borderTopRightRadius",
    ]);
    expect("borderRadius" in shape).toBe(false);
  }
  // No bubble to join in the other looks: every corner as round as a bubble's.
  expect(MESSAGE_CARD_CORNERS).toEqual(corners(18, 18, 18, 18));
  expect(MY_BUBBLE_CORNERS).toEqual(corners(24, 6, 24, 24));
  expect(BUBBLE_PART_CORNERS).toEqual(bubbleCorners("solo", false));
  expect(insetCorners(BUBBLE_PART_CORNERS, 5)).toEqual(corners(13, 13, 13, 13));
});

test("only adjacent corners on the speaker's side tighten", () => {
  const big = RADIUS.xl;
  const small = RADIUS.sm;
  expect(BUBBLE_RADIUS).toBe(big);
  for (const mine of [false, true]) expect(bubbleCorners("solo", mine)).toEqual(corners(big, big, big, big));
  expect(bubbleCorners("start", false)).toEqual(corners(big, big, big, small));
  expect(bubbleCorners("mid", false)).toEqual(corners(small, big, big, small));
  expect(bubbleCorners("end", false)).toEqual(corners(small, big, big, big));
  expect(bubbleCorners("start", true)).toEqual(corners(big, big, small, big));
  expect(bubbleCorners("mid", true)).toEqual(corners(big, small, small, big));
  expect(bubbleCorners("end", true)).toEqual(corners(big, small, big, big));
});

test("every card in a message takes the message card's corners, last over its own", () => {
  const look = src("features/chat/look.ts");
  expect(look).toContain("if (part) return part.corners ?? BUBBLE_PART_CORNERS;");
  expect(look).toContain("return inBody ? MESSAGE_CARD_CORNERS : null;");
  const cards = [
    "features/chat/Receipts.tsx",
    "features/chat/asks.tsx",
    "features/chat/ToolCalls.tsx",
    "features/chat/FeedbackOffer.tsx",
    "features/chat/ChatMedia.tsx",
    "features/chat/issue-work.tsx",
    "features/right-hand/TeamWeekCard.tsx",
    "features/browser/TrailCard.tsx",
    "features/browser/HandoffCard.tsx",
    "features/files/MessageFiles.tsx",
    "features/files/MediaMosaic.tsx",
    "features/blocks/PollCard.tsx",
    "features/blocks/ChoicesCard.tsx",
    "features/blocks/LiveBlock.tsx",
    "features/live-files/LiveFileCard.tsx",
    "features/missions/cards.tsx",
  ];
  for (const file of cards) {
    const text = src(file);
    // Its own corners, or the one frame that carries them (`useMessageCardFrame`, chat-bubble-cards.test.ts).
    const shaped =
      text.includes("const cardCorners = useMessageCardCorners();") || text.includes(" = useMessageCardFrame();");
    expect([file, shaped]).toEqual([file, true]);
    // Never the bubble's corners by hand: the hook says which.
    expect([file, text.includes("BUBBLE_PART_CORNERS")]).toEqual([file, false]);
  }
  // The work under a reply (the agent's own long work, or one it handed) is a bubble of the message, in its frame.
  expect(src("features/chat/WorkLine.tsx")).toContain("const frame = [styles.handed, card.style];");
});
