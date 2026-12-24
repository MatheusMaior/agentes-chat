import { describe, expect, test } from "bun:test";
import { CHAT_TEXT_SIZES, facesShown } from "@agenteschat/client/lib/chat-look";
import { AGENT_GRADIENTS, type AgentColorName, contrastOf } from "@agenteschat/ui/agent/engine";
import {
  BUBBLE_LEAD,
  BUBBLES_EDGE,
  bubbleFill,
  bubbleInk,
  CHAT_TEXT,
  chatCellOf,
  chatCodeOf,
  chatNameOf,
  chatTimeOf,
  MSG_INSET,
  MSG_TEXT,
  nameInk,
  quietInset,
  ROW_BODY_INSET,
  rowBodyInset,
  showBubbleAuthor,
} from "../../src/features/chat/logic";
import { voiceTones } from "../../src/features/voice/logic";
import { appColors } from "../../src/ui/palette";
import { typeScale } from "../../src/ui/type-scale";

const read = (rel: string) => Bun.file(new URL(`../../src/features/${rel}`, import.meta.url).pathname).text();

describe("the bubbles' colors", () => {
  const colors = [...Object.keys(AGENT_GRADIENTS), "#ffff00", "#00ffff", "#ffffff"] as AgentColorName[];

  test("every color: white on the strong bubble is AA", () => {
    for (const color of colors) {
      expect(contrastOf("#ffffff", bubbleFill(color, "strong", appColors("light"), false))).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("every color: my words on the light bubble, the default, are AA in both themes", () => {
    for (const theme of ["light", "dark"] as const) {
      const palette = appColors(theme);
      expect(bubbleInk("light", palette)).toBeUndefined();
      for (const color of colors) {
        const fill = bubbleFill(color, "light", palette, theme === "dark");
        expect(contrastOf(palette.ink, fill)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test("every color: a name is AA on the bubble of both themes", () => {
    for (const color of colors) {
      expect(contrastOf(nameInk(color, false), appColors("light").bubble)).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(nameInk(color, true), appColors("dark").bubble)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("my recording keeps a visible wave and a readable clock on both solid bubble tones", () => {
    for (const theme of ["light", "dark"] as const) {
      const palette = appColors(theme);
      for (const tone of ["ink", "strong"] as const) {
        const ink = bubbleInk(tone, palette);
        if (!ink) throw new Error("A solid bubble needs ink");
        for (const color of colors) {
          const fill = bubbleFill(color, tone, palette, theme === "dark");
          const { wave, clock } = voiceTones(fill, ink);
          expect(contrastOf(wave, fill)).toBeGreaterThanOrEqual(3);
          expect(contrastOf(clock, fill)).toBeGreaterThanOrEqual(4.5);
          expect(wave).not.toBe(ink);
        }
      }
    }
  });
});

describe("the rows follow the same choice as the web", () => {
  test("in a DM only a second agent helping needs a name, a group identifies each new speaker", () => {
    expect(showBubbleAuthor(false, false)).toBe(false);
    expect(showBubbleAuthor(false, true)).toBe(true);
    expect(showBubbleAuthor(true, false)).toBe(true);
  });

  test("a DM whose sides say who spoke has no face: its bodies and quiet rows start at the rows' own padding", () => {
    const dm = (style: "comfortable" | "bubbles") => ({ style, faces: facesShown(style, true) });
    expect(rowBodyInset(dm("bubbles"))).toEqual({ left: BUBBLES_EDGE, right: ROW_BODY_INSET.bubbles.right });
    expect(rowBodyInset(dm("comfortable"))).toEqual({ left: MSG_INSET, right: ROW_BODY_INSET.comfortable.right });
    expect(quietInset(dm("bubbles"))).toBe(BUBBLES_EDGE);
    expect(rowBodyInset({ style: "bubbles", faces: true }).left).toBe(BUBBLES_EDGE + BUBBLE_LEAD);
    expect(quietInset(dm("comfortable"))).toBe(MSG_INSET);
    // A channel, and a DM in a look with everyone on the left, keep the face and the words' column.
    for (const style of ["comfortable", "bubbles", "left", "compact"] as const) {
      expect(rowBodyInset({ style, faces: facesShown(style, false) })).toEqual(ROW_BODY_INSET[style]);
      expect(quietInset({ style, faces: facesShown(style, false) })).toBe(
        style === "bubbles" ? BUBBLES_EDGE + BUBBLE_LEAD : MSG_TEXT,
      );
    }
    expect(quietInset({ style: "left", faces: facesShown("left", true) })).toBe(MSG_TEXT);
  });
});

describe("Tamanho do texto on the phone", () => {
  /** Points, before the system's own text size: the words and their line. */
  const STEPS = { xs: [12, 17], sm: [14, 20], md: [16, 23], lg: [18, 25], xl: [20, 28] } as const;

  for (const step of CHAT_TEXT_SIZES)
    test(`${step}: the words and their line follow the step, the name two points under them`, () => {
      const [fontSize, lineHeight] = STEPS[step];
      expect(CHAT_TEXT[step]).toEqual({ fontSize, lineHeight });
      expect(chatNameOf(CHAT_TEXT[step])).toEqual({ fontSize: Math.max(12, fontSize - 2), lineHeight: lineHeight - 3 });
      const byline = chatNameOf(CHAT_TEXT[step], true);
      expect(byline.fontSize).toBe(Math.max(12, fontSize - 3));
      expect(byline.lineHeight).toBeGreaterThanOrEqual(byline.fontSize + 3);
      expect(byline.lineHeight).toBeLessThan(lineHeight);
      expect(lineHeight / fontSize).toBeGreaterThanOrEqual(1.35);
      expect(lineHeight / fontSize).toBeLessThanOrEqual(1.45);
      // The time on the name's line, never bigger than the name; code two points under the words, inline or fenced.
      const time = chatTimeOf(CHAT_TEXT[step]);
      expect(time).toEqual({ fontSize: Math.max(11, fontSize - 3), lineHeight: lineHeight - 3 });
      expect(time.fontSize).toBeLessThan(chatNameOf(CHAT_TEXT[step]).fontSize);
      expect(chatCodeOf(CHAT_TEXT[step])).toEqual({ fontSize: fontSize - 2, lineHeight: lineHeight - 1 });
    });

  test("a table's cells grow and shrink with the words, by the same points, the default table as it is", async () => {
    for (const os of ["ios", "android"] as const) {
      const { subhead, footnote } = typeScale(os);
      for (const step of CHAT_TEXT_SIZES) {
        const by = CHAT_TEXT[step].fontSize - CHAT_TEXT.md.fontSize;
        for (const cell of [subhead, footnote]) {
          const grown = chatCellOf(cell, CHAT_TEXT[step]);
          expect(grown.fontSize).toBe(cell.fontSize + by);
          expect(grown.lineHeight - cell.lineHeight).toBe(Math.round(by * 1.4));
          expect(grown.lineHeight).toBeGreaterThan(grown.fontSize);
        }
      }
      expect(chatCellOf(subhead, CHAT_TEXT.md)).toEqual({ fontSize: subhead.fontSize, lineHeight: subhead.lineHeight });
    }
    const spans = await read("chat/MessageSpans.tsx");
    expect(spans).toContain('sized ? chatCellOf(variantStyle(head ? "label" : "subhead"), sized) : null');
    expect(spans).toContain("maxFontSizeMultiplier={sized ? CHAT_TEXT_MAX_SCALE : undefined}");
  });
});
