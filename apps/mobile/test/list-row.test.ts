import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type LineBox, listRowBand, listRowPlaces, pastTwoLines } from "../src/ui/list-row";
import {
  fullWidthRowText,
  leadBox,
  type OS,
  readingMiddle,
  type TextVariant,
  variantMetrics,
} from "../src/ui/type-scale";

const src = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");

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

  test("ListRow lays it out so: the row centres one line of parts, each lead and end a column down its band", () => {
    const row = src("ui/ListRow.tsx");
    expect(row).toContain("maxHeight: listRowBand(os, leadingSize, {");
    expect(row).toContain("const twoLine = titleLine + LINE_GAP + previewLine;");
    // The parts' line, centred in the row's 72; the words centred in it, the face's column stretched down its band.
    expect(row).toContain('line: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: GAP },');
    expect(row).toContain(
      'avatar: { width: LIST_AVATAR, alignSelf: "stretch", alignItems: "center", justifyContent: "center" },',
    );
    expect(row).toContain('end: { alignSelf: "stretch", justifyContent: "center" },');
    // The unread dot stands where a count badge does, under the time: every row's time ends on one edge. A row with no
    // second line has it on the title's line before its time, never after it (that moved the time off the edge).
    expect(row).toContain("trailing ??");
    expect(row).not.toContain("styles.dotEnd");
    expect(row).toMatch(/\{ minHeight: titleLine \}\]\}>\s*\{dotOnTitle\}\s*\{pinned \?/);
    expect(row.match(/\{dotOnTitle\}/g)).toHaveLength(1);
    // Android reads its words' height as laid out (Material tops a three-line item), whatever draws them, a line of
    // the caller's own included; iOS needs no count.
    expect(row).toContain("setPastTwo(pastTwoLines(e.nativeEvent.layout.height, twoLine, previewLine))");
    expect(row).toContain("lines: pastTwo ? 3 : 2");
    expect(row).not.toContain("onTextLayout");
    // The time and the preview's badge stay on their own lines' first rows; the badge, taller than its line, overhangs
    // it, so an unread row's words are as tall as a read one's and its face sits where theirs does.
    expect(row).toContain("styles.time, styles.timeRow, { minHeight: titleLine }");
    expect(row).toContain("styles.trailing, { height: previewLine }");
  });

  test("every lead fills the face column or says how tall it is, so the band keeps it on the first line", () => {
    // The team's and the wiki's tiles were left at the column's old 52, overflowing the 40.
    expect(src("features/team/TeamEntry.tsx")).toContain('leading={<Tile icon="members" size={LIST_AVATAR} />}');
    expect(src("features/team/TeamScreen.tsx")).toContain('leading={<Tile icon="members" size={LIST_AVATAR} />}');
    expect(src("features/wiki/WikiScreen.tsx")).toContain("const ROW_TILE = LIST_AVATAR;");
    // A task's check and who asks to join (their faces side by side) are smaller: they say so.
    expect(src("features/issues/IssuesScreen.tsx")).toMatch(/size=\{CHECK\}[^\n]*\n\s*leadingSize=\{CHECK\}/);
    expect(src("features/activity/ActivityScreen.tsx")).toContain(
      "{...(!who && join ? { leadingSize: JOIN_FACE } : {})}",
    );
  });
});

describe("the app's other rows keep what leads them on the first line of words that take more than two", () => {
  test("a grouped row (settings, members): two lines stay centred, past them the label's first line tops its lead", () => {
    const grouped = src("ui/Grouped.tsx");
    // A media row's head with a label that wraps (an invitation's address): on its first line too.
    expect(grouped).toContain("const headFirst = flat && laid.label > (ANDROID ? 2 : 1);");
    // The tile's middle on the label's line, what ends the row there too, whichever made `line`.
    expect(grouped).toContain("<View style={[styles.lead, tileOnLine, dim]}>");
    expect(grouped).toMatch(/\{chevron && !ANDROID \? \(\s*<View style=\{\[onLine\(ROW_MARK\.disclosure\), dim\]\}>/);
  });

  test("a card's row keeps the meta and chevron on the first line when the title or subtitle wraps", () => {
    const row = src("ui/Row.tsx");
    expect(row).toContain("titleLines = 1,");
    expect(row).toContain("numberOfLines={titleLines}");
    expect(row).toContain("const tall = titleLines !== 1 || subtitleLines !== 1 || Boolean(below);");
    expect(row).toContain('alignItems: tall ? "flex-start" : "center",');
    expect(row).toContain("<View style={line ? leadBox(line, ROW_MARK.disclosure) : null}>");
  });

  test("a sheet's action and a search's result: past two lines the lead stands on the label's first line", () => {
    const parts = src("features/shared/parts.tsx");
    expect(parts).toContain("const firstLine = !ANDROID && !tall && labelLines + (it.hint ? 1 : 0) > 2;");
    expect(parts).toContain("const countsLines = !ANDROID && !it.oneLine;");
    expect(parts).toContain(
      "{(tall || firstLine) && !it.leading ? <View style={onLine(ACTION_GLYPH)}>{leading}</View> : leading}",
    );
    expect(parts).toContain('actionFirstLine: { alignItems: "flex-start" },');
  });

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

  test("a task's step: past one line its mark and its time stand on the first (Android past two)", () => {
    const screen = src("features/task-manager/TaskScreen.tsx");
    expect(screen).toContain("const top = lines > (ANDROID ? 2 : 1);");
    expect(screen).toContain("style={[styles.step, top ? styles.stepTop : null]}");
    expect(screen).toContain('stepTop: { alignItems: "flex-start" },');
    // The mark's box as tall as the words' line, the mark in its middle; one line stays centred in the row.
    expect(screen).toContain("<View style={[styles.lead, { height: line }]}>{leading}</View>");
    expect(screen).toContain('lead: { width: GROUPED_ROW.lead, alignItems: "center", justifyContent: "center" },');
    expect(screen).toContain("onTextLayout={(e) => setLines(Math.max(1, e.nativeEvent.lines.length))}");
  });

  test("a grouped row's × and buttons stand on the label's line with its marks; a reorder grip too", () => {
    const grouped = src("ui/Grouped.tsx");
    // Each finger circle's middle on the line's: the glyph in it lands where the eye reads the label (12.4 under the
    // line's top), not 4 over it (the ×) or 3 under it (a button), as the circles' own margins put them.
    const ios = rowWords("ios");
    const circle = { marginTop: ios.title.middle - 44 / 2 };
    expect(circle.marginTop + 44 / 2).toBeCloseTo(ios.title.middle, 6);
    expect(-14 + 44 / 2 - ios.title.middle).toBeLessThan(-4);
    expect(-7 + 44 / 2 - ios.title.middle).toBeGreaterThan(2);
    expect(grouped).toContain(
      "? { marginTop: line.middle - TOUCH / 2, marginBottom: line.height - line.middle - TOUCH / 2 }",
    );
    expect(grouped).toContain("[styles.button, styles.remove, buttonOnLine, pressed ? pressedFill : null]");
    expect(grouped).toContain("<View style={[styles.buttons, ANDROID ? m3.buttons : null, buttonOnLine]}>");
    // A list's handle beside the row (`ReorderList`) is told where the label reads while the row tops its marks.
    expect(grouped).toContain("const tellLine = useContext(RowFirstLine);");
    expect(grouped).toContain("(tall && !ANDROID ? GROUPED_ROW.tallPadY : GROUPED_ROW.padY)");
    const reorder = src("ui/ReorderList.tsx");
    expect(reorder).toContain("<RowFirstLine.Provider value={setLineAt}>");
    expect(reorder).toContain("lineAt === null ? null : [styles.handleTop, { paddingTop: lineAt - GRIP / 2 }]");
    expect(reorder).toContain('handleTop: { justifyContent: "flex-start" },');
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

  test("a board's row on iOS: the thumbnail's top with the name's line, the chevron on it", () => {
    const parts = src("features/dashboards/parts.tsx");
    expect(parts).toContain("style={[styles.boardRow, IOS ? styles.boardRowTop : null]}");
    expect(parts).toContain('boardRowTop: { alignItems: "flex-start" },');
    expect(parts).toContain("<View style={leadBox(titleLine, ROW_MARK.disclosure)}>");
  });

  test("a task's row in the task manager and an approval's agent keep their face on the first line", () => {
    const tasks = src("features/task-manager/rows.tsx");
    expect(tasks).toContain("maxHeight: listRowBand(os, FACE, {");
    expect(tasks).toMatch(/<View style=\{styles\.parts\}>\s*\{face \? \(\s*<View style=\{\[styles\.face, band\]\}>/);
    expect(tasks).toContain('face: { alignSelf: "stretch", justifyContent: "center" },');
    const approvals = src("features/approvals/parts.tsx");
    expect(approvals).toMatch(
      /<LineIcon variant="subhead" size=\{20\}>\s*<AgentFace agentId=\{g\.agentId\} size=\{20\} \/>/,
    );
    expect(approvals).toContain('byAgentWho: { flexDirection: "row", alignItems: "flex-start", gap: 8 },');
  });
});
