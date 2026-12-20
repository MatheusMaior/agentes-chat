import { describe, expect, test } from "bun:test";
import {
  CHAT_TEXT_SIZES,
  chatLookOf,
  facesShown,
  mineOnRight,
  openAtOf,
  textSizeOf,
} from "@agenteschat/client/lib/chat-look";
import { AGENT_GRADIENTS, type AgentColorName, contrastOf, gradientOf, mixHex } from "@agenteschat/ui/agent/engine";
import {
  BUBBLE_LEAD,
  BUBBLES_EDGE,
  bubbleFill,
  bubbleInk,
  CHAT_TEXT,
  CHAT_TEXT_MAX_SCALE,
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
import { chatScreenSource } from "./chat-screen-source";

const read = (rel: string) => Bun.file(new URL(`../../src/features/${rel}`, import.meta.url).pathname).text();

describe("the bubbles' colors", () => {
  test("light is a tint of the agent's deep color on the page, stronger on a dark page; strong is the color darkened", () => {
    const deep = gradientOf("green")[1];
    expect(bubbleFill("green", "light", appColors("light"), false)).toBe(mixHex("#ffffff", deep, 0.2));
    expect(bubbleFill("green", "light", appColors("dark"), true)).toBe(mixHex(appColors("dark").bg, deep, 0.3));
    expect(bubbleFill("green", "strong", appColors("light"), false)).toBe(mixHex(deep, "#000000", 0.18));
  });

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
  test("the same bubbles in a DM and a group, with the name and face only in the group", () => {
    for (const dm of [true, false]) {
      const { style, tone } = chatLookOf(undefined, dm);
      expect(style).toBe("bubbles");
      expect(tone).toBe("light");
      expect(mineOnRight(style)).toBe(true);
      expect(facesShown(style, dm)).toBe(!dm);
    }
    expect(chatLookOf({ channelStyle: "compact" }, false).style).toBe("compact");
    expect(mineOnRight("left")).toBe(false);
  });

  test("compact holds no column of times: a pull shows them, its face at the rows' edge", async () => {
    const row = await read("chat/MessageRow.tsx");
    expect(row).not.toContain("compactClock");
    expect(row).toContain("{hasBubble || compact ? (");
    expect(row).toContain('move={bubbled ? "giveWay" : compact ? "slide" : null}');
    expect(await read("chat/swipe-time.tsx")).toContain("const slide = useContext(PullStyles)?.slide;");
    expect(await read("chat/look.ts")).toContain(
      "compactRow: { paddingLeft: MSG_INSET, paddingRight: 12, gap: COMPACT_GAP },",
    );
    expect(await read("me/ChatLookPage.tsx")).not.toContain("compactClock");
  });

  test("a personal workspace calls its channels group conversations", async () => {
    const page = await read("me/ChatLookPage.tsx");
    // Its channels are its group conversations: the tab and the tone's header say so.
    expect(page).toContain('label: t(modeKey(org, "settings.account.chat.channels"))');
    expect(page).toContain('modeKey(org, "settings.account.chat.toneChannels")');
  });

  test("my row reads the conversation's look", async () => {
    const row = await read("chat/MessageRow.tsx");
    expect(row).toContain("const onRight = mine && mineOnRight(look.style);");
    expect(row).toContain("if (onRight) {");
    const chat = chatScreenSource();
    expect(chat).toContain("<RowLookContext.Provider value={rowLook}>");
    expect(chat).toContain('Boolean(dm) || thread.data?.channelKind === "dm"');
  });

  test("in a DM only a second agent helping needs a name, a group identifies each new speaker", () => {
    expect(showBubbleAuthor(false, false)).toBe(false);
    expect(showBubbleAuthor(false, true)).toBe(true);
    expect(showBubbleAuthor(true, false)).toBe(true);
  });

  test("opening at the last read message goes to the line, once, with no glide", async () => {
    const chat = chatScreenSource();
    expect(chat).toContain("firstUnreadId(list, openFrom.at, meId)");
    expect(chat).toContain("void openAtLine(key).then(() => {");
    // The "Novas" line itself, at the top of the room under the bar: sent to the list's top as it was, it landed
    // behind the bar, the line and the first new message hidden.
    expect(chat).toContain("const line = list?.getState().indexByKey(DIVIDER_KEY);");
    expect(chat).toContain("const viewOffset = band.current.top + BAND_GAP;");
    expect(chat).toContain(
      "void list.scrollToIndex({ index, animated: false, viewPosition: 0, viewOffset }).finally(landed);",
    );
    expect(chat).toContain("band.current = { top: hasPin ? 0 : headerHeight, lift };");
    // The list shows once it is there, never its end first, and with the rows that load beside the messages (the
    // threads' links, the agents' questions) already in: none grows under the person. Those two hold it at most
    // `ROWS_WAIT_MS` once the messages are in; its fallback still shows it. Messages already on the phone show at once,
    // never held behind those two reads.
    expect(chat).toContain("onReady={onListReady}");
    expect(chat).toMatch(
      /if \(\s*listReady\.current &&\s*atReadDone\.current &&\s*!goingToLine\.current &&\s*\(rowsCompleteRef\.current \|\| rowsWaitOver\.current\)\s*\)\s*revealList\(\);/,
    );
    expect(chat).toContain("const ROWS_WAIT_MS = 200;");
    expect(chat).toMatch(
      /rowsWaitOver\.current = true;\s*if \(PERF_BENCH\) markChatOpening\("rowsWaitOver"\);\s*revealOpened\(\);\s*\}, ROWS_WAIT_MS\);/,
    );
    expect(chat).toMatch(
      /const rowsComplete =\s*openedOnPhone \|\| \(\(isThread \|\| !readable \|\| channelThreads\.isFetched\) && consultations\.isFetched\);/,
    );
    expect(chat).toContain("const timer = setTimeout(revealLate, SHOW_LIST_MS);");
    expect(chat).toMatch(/const revealLate = useCallback\(\(\) => \{[^}]*revealList\(\);\s*\}, \[revealList\]\);/);
    // Never over a message the screen was asked to open at, nor when asked for its end (`unreadOnOpening`).
    expect(chat).toContain("readFrom.current = opensAtLastRead(org?.chatPrefs, unreadAtOpening)");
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

  test("the look says it, and every row with a face column and every quiet row reads it", async () => {
    expect(await read("chat/look.ts")).toContain("faces: facesShown(style, dm)");
    const queue = await read("queue/parts.tsx");
    expect(queue).toContain("{faces ? (");
    expect(await read("chat/QuoteLine.tsx")).toContain(
      "look.faces ? WORDS_START[look.style] : rowBodyInset(look).left",
    );
    expect(await read("chat/look.ts")).toContain("return { paddingLeft: body.left, paddingRight: body.right };");
    expect(chatScreenSource()).toContain("const quiet = quietInset(rowLook);");
    for (const file of ["chat/AgentReceipts.tsx", "queue/parts.tsx"]) {
      const src = await read(file);
      expect(src).toContain("useQuietInset()");
      expect(src).not.toContain("MSG_TEXT");
    }
  });

  test("Conversa's preview draws it as the conversation does", async () => {
    const page = await read("me/ChatLookPage.tsx");
    // One preview, in the look the conversation hands its rows, with the conversation's own words and frames.
    expect(page).toContain("const faced = !right && facesShown(style, dm);");
    expect(page).toContain("<RowLookContext.Provider value={look}>");
    expect(page).toContain("<MessageText body={line.text}");
    expect(page).toContain("lookRows.bubblesRow");
  });

  test("Você opens Conversa, which saves on the server", async () => {
    // From Você's Aparência.
    expect(await read("me/AppearanceScreen.tsx")).toContain('onPress={push("/me/chat-look")}');
    const page = await read("me/ChatLookPage.tsx");
    expect(page).toContain("useSetChatPrefs(orgId)");
    expect(page).toContain("save(dm ? { dmStyle: s } : { channelStyle: s })");
  });

  test("a conversation opens at the last read message until the person picks the newest, as on the web", async () => {
    expect(openAtOf(undefined)).toBe("read");
    expect(openAtOf({ openAt: "latest" })).toBe("latest");
    expect(await read("me/ChatLookPage.tsx")).toContain("const openAt = openAtOf(prefs);");
    expect(chatScreenSource()).toContain("opensAtLastRead(org?.chatPrefs");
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

  test("the default is md: 16 on 23, a point under the system's body, the name two under it", () => {
    expect(textSizeOf(undefined)).toBe("md");
    const md = CHAT_TEXT.md;
    expect(md).toEqual({ fontSize: typeScale("ios").body.fontSize - 1, lineHeight: 23 });
    expect(chatNameOf(md)).toEqual({ fontSize: 14, lineHeight: 20 });
    expect(chatNameOf(md, true)).toEqual({ fontSize: 13, lineHeight: 16 });
    const sizes = CHAT_TEXT_SIZES.map((s) => CHAT_TEXT[s].fontSize);
    expect([...sizes].sort((a, b) => a - b)).toEqual(sizes);
  });

  test("the system's text size still grows the words and the name, up to twice", async () => {
    expect(CHAT_TEXT_MAX_SCALE).toBe(2);
    const words = await read("chat/MessageText.tsx");
    expect(words).toContain("const sized = small || card ? null : look.text;");
    expect(words).toContain("const fit = sized ? { maxFontSizeMultiplier: CHAT_TEXT_MAX_SCALE } : {};");
    // Outside a conversation (a task's text, a document) the page's own body, as before.
    expect(words).toContain("(sized ?? styles.line)");
    for (const file of ["chat/MessageText.tsx", "chat/MessageRow.tsx", "chat/LiveRows.tsx", "chat/MessageSpans.tsx"])
      expect(await read(file)).not.toContain("allowFontScaling={false}");
    expect(await read("chat/MessageRow.tsx")).toContain(
      "maxFontSizeMultiplier={nameSize ? CHAT_TEXT_MAX_SCALE : undefined}",
    );
  });

  test("a list item keeps its words in a bubble as wide as its words", async () => {
    const words = await read("chat/MessageText.tsx");
    expect(words).toContain("style={[line, styles.item, inked]}");
    expect(words).toContain("item: { flexShrink: 1 },");
  });

  test("every conversation reads the step from its look, and Conversa saves it on the server with a preview", async () => {
    expect(await read("chat/look.ts")).toContain("const text = CHAT_TEXT[textSizeOf(org?.chatPrefs)];");
    expect(await read("chat/look.ts")).toMatch(/ROW_LOOK_DEFAULT: RowLook = \{[^}]*\btext: null,?\s*\}/);
    const page = await read("me/ChatLookPage.tsx");
    // A stepped slider (small A, five steps, big A) the preview follows while it moves; saved when it lands.
    expect(page).toContain("save({ textSize: v })");
    expect(page).toContain(
      "<ChatPreview style={style} tone={tone} size={shownSize} dm={dm} wallpaper={shownWallpaper} />",
    );
    expect(page).toContain('accessibilityRole="adjustable"');
    expect(page).toContain("accessibilityValue={{ text: labels[value] }}");
    expect(page).toContain("{labels[DEFAULT_TEXT_SIZE]}");
    expect(page).toContain('t("settings.account.chat.textSizePhone")');
  });

  test("the time beside the name and code follow the step, capped as the words", async () => {
    // At the default (16 on 23): the time three points under the words, the tags' 13; code two under them.
    expect(chatTimeOf(CHAT_TEXT.md).fontSize).toBe(13);
    expect(chatCodeOf(CHAT_TEXT.md)).toEqual({ fontSize: 14, lineHeight: 22 });
    // Capped as the name is: an uncapped time grows past the name and the words at the system's largest sizes.
    const row = await read("chat/MessageRow.tsx");
    expect(row).toContain("const timeSize = look.text ? chatTimeOf(look.text) : undefined;");
    expect(row).toContain("maxFontSizeMultiplier={timeSize ? CHAT_TEXT_MAX_SCALE : undefined}");
    // A receipt at the end of someone else's name line centres on that line, as tall as the name's at every step.
    expect(row).toContain("[styles.whoMark, nameSize ? { height: nameSize.lineHeight } : null]");
    const card = await read("chat/CodeCard.tsx");
    expect(card).toContain("sized ? chatCodeOf(sized) : null");
    expect(card).toContain("maxFontSizeMultiplier={sized ? CHAT_TEXT_MAX_SCALE : undefined}");
    expect(await read("chat/MessageSpans.tsx")).toContain("{ fontSize: chatCodeOf(sized).fontSize }");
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
