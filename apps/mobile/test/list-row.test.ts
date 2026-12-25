import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buttonUnder,
  LIST_ROW,
  type LineBox,
  listRowBand,
  listRowPlaces,
  pastTwoLines,
  ROOMY_ROW,
  valueUnder,
} from "../src/ui/list-row";
import { PAGE_X } from "../src/ui/page";
import {
  CONTENT_MAX_SCALE,
  fullWidthRowText,
  leadBox,
  type OS,
  readingMiddle,
  rowLines,
  type TextVariant,
  variantMetrics,
} from "../src/ui/type-scale";

const src = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");

test("a conversation's row stands on the conversation's margins, its face a step over the other lists'", () => {
  expect(ROOMY_ROW.row.paddingHorizontal).toBe(PAGE_X);
  expect(ROOMY_ROW.avatar).toBe(50);
  expect(ROOMY_ROW.inset).toBe(84);
  // Its loading rows are drawn from the same numbers.
  expect(ROOMY_ROW.portrait.width).toBe(ROOMY_ROW.avatar);
  // No hairline parts the rows: the air between two faces does.
  expect(ROOMY_ROW.row.minHeight - ROOMY_ROW.avatar).toBe(26);
  for (const os of ["ios", "android"] as const) {
    // Two lines of words, 44 tall, stand in the middle of the face.
    const band = listRowBand(os, ROOMY_ROW.avatar, { title: line(os, "title"), twoLine: 44, lines: 2 });
    expect(listRowPlaces(ROOMY_ROW.avatar, 44, band)).toEqual({ lead: 0, words: 3, end: 25 });
  }
});

test("the other lists keep their own row: a 40 face on the screen's margins", () => {
  expect(LIST_ROW).toMatchObject({ avatar: 40, inset: 68, row: { minHeight: 72, paddingHorizontal: 16 } });
});

/** A line of a variant at the text size `k`, as `textLineOf` gives it (`lineHeight`: one set over the variant). */
function line(os: OS, variant: TextVariant, k = 1, lineHeight?: number): LineBox {
  const m = variantMetrics(os, variant);
  const height = (lineHeight ?? m.lineHeight) * k;
  return { height, middle: readingMiddle(m.fontSize * k, height) };
}

/** A `ListRow`'s words on `os` at the text size `k`: the name's line, the faint line over the preview, the preview's. */
function rowWords(os: OS, k = 1) {
  const title = line(os, os === "android" ? "body" : "title", k);
  const over = line(os, "footnote", k).height;
  const preview = line(os, "small", k, 20).height;
  const gap = 2;
  return {
    title,
    twoLine: title.height + gap + preview,
    /** One line, two, three (with the line over the preview) and four (a two-line preview under it). */
    heights: [
      title.height,
      title.height + gap + preview,
      title.height + gap + over + gap + preview,
      title.height + gap + over + gap + 2 * preview,
    ],
  };
}

const FACE = 40;

describe("a list row's face, dot and chevron stand on its words' first line, never in their middle", () => {
  test("iPhone: one line centred on the face; past the face's height, the face's top with the name's line", () => {
    const w = rowWords("ios");
    expect(w.heights).toEqual([22, 44, 64, 84]);
    const [one, two, three, four] = w.heights.map((h, i) =>
      listRowPlaces(FACE, h, listRowBand("ios", FACE, { title: w.title, twoLine: w.twoLine, lines: i + 1 })),
    );
    // One line: the name's line on the face's middle, the dot and the chevron there too.
    expect(one?.lead).toBe(0);
    expect((one?.words ?? 0) + w.title.height / 2).toBe(FACE / 2);
    expect(one?.end).toBe(FACE / 2);
    // The common two-line row (the name over its preview, 44 beside the 40 face): the face 2 points up, no more.
    const centred = (44 - FACE) / 2;
    expect(centred - (two?.lead ?? 0)).toBeLessThanOrEqual(2);
    expect(two?.words).toBe(0);
    // Three and four lines (a place: its name, where and what I did, its last line): the face's top with the name's
    // line, and the dot and the chevron on the face's middle, not on the words' (32 and 42 down).
    for (const [places, height] of [
      [three, 64],
      [four, 84],
    ] as const) {
      expect(places?.lead).toBe(0);
      expect(places?.words).toBe(0);
      expect(places?.end).toBe(FACE / 2);
      expect(places?.end).toBeLessThan(height / 2 - 10);
    }
  });

  test("Android: centred in one- and two-line rows, at the top in three-line ones, as Material 3's list item", () => {
    const w = rowWords("android");
    expect(w.heights).toEqual([24, 46, 64, 84]);
    const [one, two, three, four] = w.heights.map((h, i) =>
      listRowPlaces(FACE, h, listRowBand("android", FACE, { title: w.title, twoLine: w.twoLine, lines: i + 1 })),
    );
    expect(one?.lead).toBe(0);
    expect((one?.words ?? 0) + 12).toBe(FACE / 2);
    // Two lines: the face on the words' middle (3 under their top), its ends too.
    expect(two?.lead).toBe((46 - FACE) / 2);
    expect(two?.end).toBe(46 / 2);
    for (const places of [three, four]) {
      expect(places?.lead).toBe(0);
      expect(places?.end).toBe(FACE / 2);
    }
  });

  test("a large text size keeps the face on the name's line: its middle where the eye reads that line", () => {
    for (const os of ["ios", "android"] as const)
      for (const k of [1.5, 2, 2.5]) {
        const w = rowWords(os, k);
        const words = w.heights[2] ?? 0;
        const places = listRowPlaces(FACE, words, listRowBand(os, FACE, { ...w, lines: 3 }));
        // Never past the first line's middle, never above the words.
        expect(places.words).toBe(0);
        expect(places.lead + FACE / 2).toBeCloseTo(Math.max(FACE / 2, w.title.middle), 6);
        expect(places.lead + FACE / 2).toBeLessThan(w.title.height);
      }
    // One line, however large: centred on the face or the face on it.
    const big = rowWords("ios", 2.5);
    const one = listRowPlaces(FACE, big.title.height, listRowBand("ios", FACE, { ...big, lines: 1 }));
    expect(one.lead + FACE / 2).toBeCloseTo(one.words + big.title.height / 2, 6);
  });

  test("a lead smaller than a face (a task's check) has its middle on the name's line, where the eye reads it", () => {
    const w = rowWords("ios");
    const check = 24;
    const words = 2 * w.title.height + 2 + 20;
    const places = listRowPlaces(check, words, listRowBand("ios", check, { ...w, lines: 3 }));
    expect(places.lead + check / 2).toBeCloseTo(w.title.middle, 6);
  });

  test("Android reads three lines off the words' height, whatever draws them: a line of the caller's own counts", () => {
    for (const k of [1, 1.25, 1.5, 2]) {
      const w = rowWords("android", k);
      const preview = line("android", "small", k, 20).height;
      const past = (height: number) => pastTwoLines(height, w.twoLine, preview);
      const [one, two, three, four] = w.heights as [number, number, number, number];
      // One line, the name over its preview, the name wrapping once (Activity's sentences), the name over the faint
      // line: two lines at most, centred as Material's two-line item.
      expect(
        [one, two, 2 * w.title.height, w.title.height + 2 + line("android", "footnote", k).height].map(past),
      ).toEqual([false, false, false, false]);
      // The name, the faint line and the preview; a preview that wraps: three and more, at the top.
      expect([three, four].map(past)).toEqual([true, true]);
      // Tasks' row: its title over a line of its own (who has it, its state) that wraps, two of the preview's lines
      // 2 apart. Counted as one line, it was centred as a two-line item, the 24 check between the title and that line.
      const own = w.title.height + 2 + preview + 2 + preview;
      expect(past(own)).toBe(true);
      const check = 24;
      const topped = listRowPlaces(check, own, listRowBand("android", check, { ...w, lines: 3 }));
      expect(topped.lead + check / 2).toBeCloseTo(Math.max(check / 2, w.title.middle), 6);
      const counted = listRowPlaces(check, own, listRowBand("android", check, { ...w, lines: 2 }));
      expect(counted.lead + check / 2 - w.title.middle).toBeGreaterThan(8 * k);
    }
  });

  test("large type gets the whole row on a narrow screen without changing a wide or default layout", () => {
    expect(fullWidthRowText(320, 1)).toBe(false);
    expect(fullWidthRowText(360, 1.8)).toBe(false);
    expect(fullWidthRowText(360, 2)).toBe(true);
    expect(fullWidthRowText(402, 3.1)).toBe(true);
    expect(fullWidthRowText(874, 3.1)).toBe(false);
    expect(fullWidthRowText(768, 3.1)).toBe(false);
  });

  test("a row's name and preview take a second line at the accessibility sizes, their words growing up to double", () => {
    // iOS's largest ordinary size still says a line of each; its first accessibility one is 28/17.
    expect([1, 1.35].map((k) => rowLines(k))).toEqual([1, 1]);
    expect([28 / 17, CONTENT_MAX_SCALE].map((k) => rowLines(k))).toEqual([2, 2]);
    // A row that gives them more keeps it, and one with no limit has none.
    expect(rowLines(CONTENT_MAX_SCALE, 3)).toBe(3);
    expect(rowLines(CONTENT_MAX_SCALE, 0)).toBe(0);
    // Everyone can have the text at twice its size, and every scale Android has.
    expect(CONTENT_MAX_SCALE).toBe(2);
    // The widest name of a channel people use whole ("atendimento", 11 letters of about 0.56 em) fits the row beside
    // its time on a 402 screen; at iOS's largest size it did not.
    const room = 402 - 2 * PAGE_X - ROOMY_ROW.avatar - ROOMY_ROW.gap - 8;
    const words = (k: number) => 11 * 17 * 0.56 * k + 5 * 13 * 0.55 * k;
    expect(words(CONTENT_MAX_SCALE)).toBeLessThan(room);
    expect(words(53 / 17)).toBeGreaterThan(room);
  });
});

describe("the app's other rows keep what leads them on the first line of words that take more than two", () => {
  test("a task's screen: the agent's face tops its name and the wait that wraps, the chevron on the name's line", () => {
    // iOS: the 36 face beside the name over the state (44), and over a wait that wraps with what comes next (84).
    const ios = rowWords("ios");
    const iosBand = (lines: number) => listRowBand("ios", 36, { title: ios.title, twoLine: ios.twoLine, lines });
    for (const words of [44, 64, 84]) expect(listRowPlaces(36, words, iosBand(3)).lead).toBe(0);
    // Android: centred on its two lines (Material's two-line item), at the top past them.
    const android = rowWords("android");
    const androidBand = (lines: number) =>
      listRowBand("android", 36, { title: android.title, twoLine: android.twoLine, lines });
    expect(listRowPlaces(36, 46, androidBand(2)).lead).toBe((46 - 36) / 2);
    expect(listRowPlaces(36, 66, androidBand(3)).lead).toBe(0);
    // The chevron's box on the name's line: its middle where the eye reads it.
    const box = leadBox(ios.title, 17);
    expect(box.paddingTop + 17 / 2).toBeCloseTo(ios.title.middle, 6);
    const screen = src("features/task-manager/TaskScreen.tsx");
    expect(screen).toContain("maxHeight: listRowBand(os, WHO_FACE, { title: name, twoLine, lines: pastTwo ? 3 : 2 })");
    expect(screen).toMatch(
      /<View style=\{\[styles\.whoFace, band\]\}>\s*<AgentFace agentId=\{agentId\} size=\{WHO_FACE\}/,
    );
    expect(screen).toContain('whoFace: { alignSelf: "stretch", justifyContent: "center" },');
    expect(screen).toContain("<View style={[styles.firstLine, leadBox(name, ROW_MARK.disclosure)]}>");
    expect(screen).toContain("setPastTwo(pastTwoLines(e.nativeEvent.layout.height, twoLine, stateLine))");
  });

  test("a card's rows: the week card's places and a setup card's asks keep their lead and chevron on the first line", () => {
    // A place: its title (15/20) over its line (13/18), both wrapping. The 32 face's top with the title's line once the
    // words are taller than it; the kind's 18 icon on the title's middle, where the eye reads it.
    const title = line("ios", "small");
    const twoLine = title.height + line("ios", "footnote").height;
    for (const words of [twoLine, twoLine + 20, twoLine + 38])
      expect(listRowPlaces(32, words, listRowBand("ios", 32, { title, twoLine, lines: 3 })).lead).toBe(0);
    const icon = listRowPlaces(18, twoLine + 20, listRowBand("ios", 18, { title, twoLine, lines: 3 }));
    expect(icon.lead + 18 / 2).toBeCloseTo(title.middle, 6);
    const week = src("features/right-hand/TeamWeekCard.tsx");
    expect(week).toContain(
      "maxHeight: listRowBand(os, agentId ? FACE : KIND_ICON, { title: titleLine, twoLine, lines: pastTwo ? 3 : 2 }),",
    );
    expect(week).toContain("<View style={[styles.lead, styles.leadBand, band]}>");
    expect(week).toContain('leadBand: { alignSelf: "stretch", justifyContent: "center" },');
    expect(week).toContain("<View style={[styles.onFirst, leadBox(titleLine, ROW_MARK.disclosure)]}>");
    // An ask: past one line (Android past two) the icon and the chevron on its first; one line stays centred.
    const setup = src("features/agents/setup/SetupCard.tsx");
    expect(setup).toContain('const top = lines > (Platform.OS === "android" ? 2 : 1);');
    expect(setup).toContain("contentStyle={[styles.taskIn, top ? styles.taskTop : null]}");
    expect(setup).toContain("<View style={top ? leadBox(line, ASK_ICON) : null}>");
    expect(setup).toContain('taskTop: { alignItems: "flex-start" },');
  });
});

test("a word button goes under the words it squeezes past two lines, and stays there while they are the same", () => {
  expect(buttonUnder(null, "Conta do time", 1)).toBeNull();
  expect(buttonUnder(null, "marina@example.com", 2)).toBeNull();
  const long = "Conta reserva da equipe de atendimento";
  expect(buttonUnder(null, long, 3)).toBe(long);
  // The row's width back, it takes two lines: beside the button again, it would be squeezed again.
  expect(buttonUnder(long, long, 2)).toBe(long);
  // Another name, or another width, is measured beside the button anew.
  expect(buttonUnder(long, "Conta do time", 1)).toBeNull();
});

test("a name asked whole goes under its label once the row's end would wrap it, and stays there", () => {
  expect(valueUnder(null, "Conta do time", 1)).toBeNull();
  const long = "Conta reserva da equipe de atendimento";
  expect(valueUnder(null, long, 2)).toBe(long);
  // Under the label it has the row's width and takes one line: back at the row's end, it would wrap again.
  expect(valueUnder(long, long, 1)).toBe(long);
  // Another account picked, or another width, is measured at the row's end anew.
  expect(valueUnder(long, "Conta do time", 1)).toBeNull();
});
