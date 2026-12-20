import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
// React Native as the tests run it (iOS), mocked before the rhythm loads: `TOUCH` is the running system's.
import "./app-state";

const {
  BUBBLE_X,
  CARD_PAD,
  CHAT_CARD_EDGES,
  GROUPED_ROW,
  GROUPED_ROW_OF,
  SCREEN_X,
  SHEET_BAR,
  SHEET_BAR_OF,
  SHEET_GAP,
  SHEET_X,
  SPACE,
  TOOL_H,
  TOUCH,
  TOUCH_OF,
} = await import("../src/ui/rhythm");
const { MATERIAL_PANE_BAR } = await import("../src/ui/pane-bar");
const { controlRadius } = await import("../src/ui/radius");

const SRC = join(import.meta.dir, "../src");
const source = (file: string) => readFileSync(new URL(`../src/ui/${file}`, import.meta.url), "utf8");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });

test("the phone's page rhythm: sides 16, cards 16 inside, a toolbar's controls 32 with a finger's target, grouped rows 52", () => {
  expect(SCREEN_X).toBe(16);
  expect(CARD_PAD).toBe(16);
  expect(CHAT_CARD_EDGES.bubbles.x).toBe(BUBBLE_X);
  expect(CHAT_CARD_EDGES.lines.x).toBe(CARD_PAD);
  expect(TOOL_H).toBe(32);
  // A finger's target: Apple's 44 points, Android's 48dp (its accessibility minimum, Material's interactive size).
  expect(TOUCH_OF).toEqual({ ios: 44, android: 48 });
  expect(TOUCH).toBe(44);
  expect(source("rhythm.ts")).toContain(
    'export const TOUCH = TOUCH_OF[Platform.OS === "android" ? "android" : "ios"];',
  );
  // A wrapping row's label starts where a one-line row's does: its 22-point line centred in 52. Whatever leads a row
  // sits in one 36-point column.
  expect(GROUPED_ROW).toEqual({ minHeight: 52, padX: 16, padY: 10, tallPadY: 15, lead: 36 });
  // Android's is Material 3's list item: 56 with one line, the 40 column of the list's avatar, a wrapping label's 24
  // line centred in 56. The running system's is picked as `TOUCH` is.
  expect(GROUPED_ROW_OF.android).toEqual({ minHeight: 56, padX: 16, padY: 10, tallPadY: 16, lead: 40 });
  expect(GROUPED_ROW_OF.ios).toEqual(GROUPED_ROW);
  expect(source("rhythm.ts")).toContain(
    'export const GROUPED_ROW = GROUPED_ROW_OF[Platform.OS === "android" ? "android" : "ios"];',
  );
});

test("every sheet's body has one rhythm: a screen's sides, 12 between its blocks, the system bar's row on top", () => {
  expect(SHEET_X).toBe(SCREEN_X);
  expect(SHEET_GAP).toBe(12);
  // The system bar's row in a sheet: on iOS 26 its 44 buttons 16 under the sheet's top edge (`BAR_BUTTON`); before it
  // a 56 navigation bar from the edge (`BAR_BEFORE_26`). The running system's is one of the two.
  expect(SHEET_BAR_OF).toEqual({ glass: { height: 44, top: 16 }, before26: { height: 56, top: 0 } });
  expect([SHEET_BAR_OF.glass, SHEET_BAR_OF.before26]).toContain(SHEET_BAR);
  const sheet = source("Sheet.tsx");
  const body = sheet.slice(sheet.indexOf("export function useSheetBody("));
  expect(body).toContain("paddingHorizontal: SHEET_X,");
  expect(body).toContain("gap: SHEET_GAP,");
  // The sheets that are routes and a screen's sheet steps take that body rather than numbers of their own.
  const screen = source("SheetScreen.tsx");
  expect(screen).toContain("const body = useSheetBody();");
  expect(screen).toContain("contentContainerStyle={body}");
  expect(screen).not.toMatch(/padding(Horizontal|Top): \d|gap: \d/);
  const steps = readFileSync(join(SRC, "features/shared/SheetHost.tsx"), "utf8");
  expect(steps).toContain("contentContainerStyle={body}");
  expect(steps).not.toMatch(/gap: \d/);
  const picker = readFileSync(join(SRC, "features/shared/PickerSheet.tsx"), "utf8");
  expect(picker).toContain("search: { paddingHorizontal: SHEET_X,");
  expect(picker).not.toMatch(/paddingHorizontal: 1[68]\b/);
});

test("a sheet's action row leads with a grouped row's column: its text starts where the list's hairline does", () => {
  const parts = readFileSync(join(SRC, "features/shared/parts.tsx"), "utf8");
  expect(parts).toContain("actionLead: { width: GROUPED_ROW.lead,");
  expect(parts).toContain('actionTall: { alignItems: "flex-start", paddingVertical: GROUPED_ROW.tallPadY }');
  expect(parts).toMatch(/action: \{[^}]*gap: 12,[^}]*paddingHorizontal: GROUPED_ROW\.padX,/);
  // GroupedList starts the hairline after the same column and the same 12.
  const grouped = source("Grouped.tsx");
  expect(grouped).toContain("const LEAD = GROUPED_ROW.lead;");
  expect(grouped).toContain("GROUPED_ROW.padX + LEAD + 12");
  expect(GROUPED_ROW.padX + GROUPED_ROW.lead + 12).toBe(64);
});

test("the kit's screens, grouped rows and toolbar controls read those numbers instead of their own", () => {
  const grouped = source("Grouped.tsx");
  expect(grouped).not.toMatch(/minHeight: 50|paddingHorizontal: 14|\b14 \+ LEAD/);
  expect(grouped).toContain("minHeight: GROUPED_ROW.minHeight");
  // The segmented control is a touch-first capsule now (40, a screen's views 44): its own segment heights.
  expect(source("Segmented.tsx")).toContain("const SEGMENT_H = 34;");
  expect(source("Filters.tsx")).toContain("minHeight: TOOL_H");
  expect(source("Filters.tsx")).toContain("gap: 8");
  expect(source("LargeTitleHead.tsx")).toContain("paddingHorizontal: SCREEN_X");
  expect(source("SectionHeader.tsx")).toContain("paddingHorizontal: SCREEN_X");
  expect(source("Row.tsx")).toContain("paddingHorizontal: CARD_PAD");
});

test("a small button and a card's footer button are 34 tall (Android: 40), their targets grown to a finger's above and below only", () => {
  const button = source("Button.tsx");
  expect(button).toMatch(/const SMALL: ButtonMetrics = \{\s*height: 34,\s*radius: controlRadius\(34\),\s*padding: 14,/);
  // The wide one is 50 tall. The primary uses ink by default, with an optional tint for notifications.
  // A request's other choices use the keys of its card (`DecisionKeys`) in place of the usual tonal fill.
  expect(button).toMatch(
    /md: \{ height: 50, radius: controlRadius\(50\), padding: 22, text: "headline", weight: weights\.semibold \},/,
  );
  expect(button).toContain(
    'const fill = primary ? (tint ?? colors.ink) : key ? key.fill : variant === "secondary" ? colors.tonal : null;',
  );
  expect(button).toMatch(/tint\s*\? TINT_TEXT\s*:\s*look\.text/);
  expect(button).not.toContain("LinearGradient");
  expect(button).toMatch(/card: SMALL,\s*sm: SMALL,/);
  // Android: Material 3's buttons. Small 40 with 16 at its sides and Label Large words; medium (the wide one) 56 with
  // 24 and Title Medium words. A word in the top bar is the small one on each system.
  const android = button.slice(button.indexOf("const ANDROID_SMALL"));
  expect(android).toMatch(
    /height: 40,\s*radius: controlRadius\(40\),\s*padding: 16,\s*text: "subhead",\s*weight: weights\.medium,\s*tracking: 0\.1,/,
  );
  expect(android).toMatch(
    /md: \{\s*height: 56,\s*radius: controlRadius\(56\),\s*padding: 24,\s*text: "headline",\s*weight: weights\.medium,\s*tracking: 0\.15,?\s*\},/,
  );
  expect(android).toMatch(/card: ANDROID_SMALL,\s*sm: ANDROID_SMALL,/);
  expect(button).toMatch(/bar: SMALL,/);
  expect(android).toMatch(/bar: ANDROID_SMALL,/);
  expect(button).toContain("export const BUTTON_SIZES = SIZES[os];");
  expect(button).toContain("const grow = (TOUCH - height) / 2;");
  expect(button).toContain("return grow > 0 ? { top: grow, bottom: grow } : undefined;");
  expect(button).toContain("hitSlop={slopOf(s.height)}");
  expect(source("HoldButton.tsx")).toContain("hitSlop={slopOf(s.height)}");
  // A held button keeps its size's side room as a pressed one does: its words never touch its rounded ends.
  expect(button).toContain("paddingHorizontal: sides");
  expect(source("HoldButton.tsx")).toContain("paddingHorizontal: s.padding");
  // The small one grows to the finger's target on each system; Android's wide one (56) is already past it.
  expect([(TOUCH_OF.ios - 34) / 2, (TOUCH_OF.android - 40) / 2]).toEqual([5, 4]);
  // Nothing sizes a button of its own past the kit's sizes.
  const sized = files(SRC).filter((f) => /<(Button|HoldButton)\b[^>]*\bminHeight/.test(readFileSync(f, "utf8")));
  expect(sized.map((f) => relative(SRC, f))).toEqual([]);
});

test("a chip wraps with its icon on the first line, 24 tall by default and 20 when compact", () => {
  const chip = source("Chip.tsx");
  const label = chip.slice(chip.indexOf("<RNText maxFontSizeMultiplier"), chip.indexOf("{label}"));
  expect(label).not.toContain("numberOfLines");
  expect(chip).toContain('alignItems: "flex-start"');
  expect(chip).toContain("const height = compact ? 20 : HEIGHT;");
  expect(chip).toContain("paddingVertical: (height - LINE) / 2");
  // The pill on iOS; on Android the same 24 with Material's small corner (8), the shape of its chips.
  expect(chip).toContain("const CORNER = ANDROID ? 8 : HEIGHT / 2;");
  expect(chip).toContain("borderRadius: compact ? 4 : CORNER,");
  expect(chip).toContain('<View style={{ height: line, justifyContent: "center" }}>');
});

test("Android's pane bar sizes its title by its icon buttons' real width: the finger's target they are laid out in", () => {
  // pane-bar.ts stays pure (no React Native), so its 48 is a number of its own: held to Android's target, which
  // `IconButton` lays a bar's buttons out in there (`ICON_BUTTON_SIZE`). If either moved, the pane's title math would
  // drift from the buttons beside it.
  expect(MATERIAL_PANE_BAR.button).toBe(TOUCH_OF.android);
  expect(source("IconButton.tsx")).toContain("export const ICON_BUTTON_SIZE = ANDROID ? TOUCH : CIRCLE;");
});

test("an icon button in a row or a heading is the toolbar's 32, its target still a finger's", () => {
  const button = source("IconButton.tsx");
  expect(button).toContain("const side = small ? TOOL_H : CIRCLE;");
  // iOS: the circle, its target grown past it.
  expect(button).toContain("hitSlop={small ? (TOUCH - TOOL_H) / 2 : 4}");
  // Android: laid out in Material's 48 target (no slop a clipping bar could cut), the circle a ripple as wide as it.
  expect(button).toContain("target: { width: TOUCH, height: TOUCH },");
  expect(button).toContain("ripple={{ borderless: true, radius: side / 2 }}");
  expect(button).toContain("export const ICON_BUTTON_SIZE = ANDROID ? TOUCH : CIRCLE;");
});

test("a strip that scrolls sideways under a screen's title runs edge to edge, its first item on the title's line", () => {
  expect(source("Filters.tsx")).toContain("paddingHorizontal: SCREEN_X");
  const tasks = readFileSync(join(SRC, "features/issues/IssuesScreen.tsx"), "utf8");
  expect(tasks).toContain("paddingLeft: SCREEN_X");
  expect(tasks).toContain("width - PEEK - SCREEN_X");
});

test("no screen keeps a 20-point side of its own: screens read SCREEN_X and cards CARD_PAD", () => {
  // A button's own padding isn't a screen's side.
  const NOT_A_SIDE = new Set(["ui/Button.tsx"]);
  const offenders = files(SRC)
    .filter((path) => !NOT_A_SIDE.has(relative(SRC, path)))
    .flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, i) =>
          /\b(padding|paddingHorizontal|marginHorizontal): 20\b/.test(line) ? [`${relative(SRC, path)}:${i + 1}`] : [],
        ),
    );
  expect(offenders).toEqual([]);
});

test("a group's header can carry an ⓘ for the whole group, its text under the header", () => {
  const grouped = source("Grouped.tsx");
  expect(grouped).toMatch(/export function GroupedHeader\(\{ children, aside, hint \}/);
  // On the header's own line: the footnote on iOS, Material's 14/20 title small on Android.
  expect(grouped).toContain("useInfoHint({ ...hint, variant: SMALL_TEXT.variant })");
  expect(grouped).toMatch(
    /const SMALL_TEXT = ANDROID\s*\? \(\{ variant: "subhead", tone: "muted" \} as const\)\s*: \(\{ variant: "footnote", tone: "faint" \} as const\);/,
  );
});

test("a row's ⓘ sits right after its label, and a short fact about its value goes on the value's line", () => {
  const grouped = source("Grouped.tsx");
  expect(grouped).toContain("<Row {...props} said={hint.text} labelAfter={info.button} />");
  // A labeled field's ⓘ never shares the label's column (a two-word label broke in two lines): after the value.
  expect(grouped).toMatch(/\{children\}\n\s+<\/View>\n\s+\{info\.button\}/);
  expect(grouped).toMatch(/<View style=\{styles\.labelLine\}>\s*<Text\s+variant="body"/);
  // The label keeps to its words, never the line's whole room (that put the ⓘ under the switch at the row's end), with
  // Android's hair space of slack so a label that just fits keeps its last word; wrapped, the ⓘ follows its last word
  // by the one-line gap (the last line's reported width counts the hair space, as the one-line box does).
  expect(grouped).toMatch(
    /<View style=\{styles\.labelLine\}>\s*<Text[^>]*style=\{\[styles\.shrink, \{ color: tone \}\]\}\s*>[\s\S]*?: label\}\s*\{LABEL_SLACK\}\s*<\/Text>\s*\{\/\*[\s\S]*?\*\/\}\s*\{tail \? <View style=\{styles\.tailRoom\} \/> : null\}\s*\{tail \? \(\s*<View style=\{\[styles\.tail, \{ left: tail\.x \+ LABEL_GAP, top: tail\.y \}\]\}>\{labelAfter\}<\/View>\s*\) : \(\s*labelAfter\s*\)\}/,
  );
  expect(grouped).toContain('const LABEL_SLACK = ANDROID ? "\\u200A" : "";');
  expect(grouped).toContain('labelLine: { flexDirection: "row", alignItems: "flex-start", gap: LABEL_GAP },');
  // In the system's secondary label on iOS, the secondary ink on Android (4.5:1).
  expect(grouped).toMatch(
    /\{valueNote \? \(\s*<Text variant="footnote" numberOfLines=\{1\} style=\{\{ color: quiet \}\}>/,
  );
  expect(grouped).toContain("const quiet = ANDROID ? c.muted : c.label2;");
});

test("no screen keeps a grouped row of its own at the old 50: its rows and fields read GROUPED_ROW", () => {
  // Not a grouped list's rows: the chat's receipt cards (a 50 row around a 32 action) and a new channel's bordered name
  // field. The sheets' bars are the kit's `SheetBar` now.
  const CARD_ROWS = new Set([
    "features/chat/TeamChecks.tsx",
    "features/chat/ReachLines.tsx",
    "features/new/NewChannelForm.tsx",
  ]);
  const offenders = files(join(SRC, "features"))
    .filter((path) => !CARD_ROWS.has(relative(SRC, path)))
    .flatMap((path) =>
      readFileSync(path, "utf8")
        .split("\n")
        .flatMap((line, i) => (/\bminHeight: 50\b/.test(line) ? [`${relative(SRC, path)}:${i + 1}`] : [])),
    );
  expect(offenders).toEqual([]);
});

test("a pressable control's corner is 30% of its height, the web's, and a button or a hold button is never a capsule", () => {
  // The web's `--control-r-*` for its 32, 40 and 48, and the phone's 34, 50 and Android's 56.
  expect([32, 40, 48].map(controlRadius)).toEqual([10, 12, 14]);
  expect([34, 50, 56].map(controlRadius)).toEqual([10, 15, 17]);
  for (const file of ["Button.tsx", "HoldButton.tsx"])
    expect([file, source(file).includes("RADIUS.full")]).toEqual([file, false]);
  // The hold button takes its corner and its side padding from Button's sizes.
  const hold = source("HoldButton.tsx");
  expect(hold).toContain("const s = BUTTON_SIZES[size];");
  expect(hold).toContain("style={[styles.face, { borderRadius: s.radius, paddingHorizontal: s.padding }]}");
});

test("a hold button rests as Button's primary, and the hold sweeps a lighter shade of the ink across it", () => {
  const hold = source("HoldButton.tsx");
  const rest = hold.slice(hold.indexOf("<Pressable"), hold.indexOf("<Animated.View style={[StyleSheet.absoluteFill"));
  expect(rest).toContain("<LinearGradient colors={look.gradient} style={StyleSheet.absoluteFill} />");
  expect(rest).not.toContain("mixHex");
  const sweep = hold.slice(
    hold.indexOf("<Animated.View style={[StyleSheet.absoluteFill"),
    hold.indexOf("</Animated.View>"),
  );
  expect(sweep).toContain("fillStyle");
  expect(sweep).toContain("mixHex(look.gradient[0], bg, 0.3), mixHex(look.gradient[1], bg, 0.3)");
});

test("a button that is working keeps its size: the spinner draws over its words, which stay laid out unseen", () => {
  const button = source("Button.tsx");
  expect(button).toContain('const labelColor = loading ? "transparent" : textColor;');
  expect(button).toMatch(
    /\{loading \? \(\s*<View pointerEvents="none" style=\{\[StyleSheet\.absoluteFill, styles\.spinner\]\}>\s*<ActivityIndicator size="small" color=\{textColor\} \/>/,
  );
  // Nothing else in the face appears or goes while it works.
  const face = button.slice(button.indexOf("          styles.face,"), button.indexOf("</PressScale>"));
  expect(face.match(/loading \?/g)?.length).toBe(1);
});

test("a grouped row says its help once: a sub line or an ⓘ, never both; beside an ⓘ only a status", () => {
  const grouped = source("Grouped.tsx");
  expect(grouped).toMatch(
    /export type GroupedRowProps = RowProps &\s*\(\s*\| \{ sub\?: string; hint\?: never; status\?: never \}\s*\| \{[^}]*hint\?: \{ name: string; text: string \};[^}]*status\?: string;\s*sub\?: never;\s*\}\s*\);/,
  );
  // The types hold it at every call (a row may still pick one or the other by a condition).
});

/**
 * The spacing ratchet: per file, how many paddings, margins and gaps are written as a number off the scale (`SPACE`).
 * A file's count may only go down, a new file starts at none. `UPDATE_SPACING=1 bun test test/rhythm.test.ts` writes
 * the counts as they are, after moving a screen onto the scale.
 */
test("every padding, margin and gap is on the spacing scale, or one of a file's old ones that only go down", () => {
  expect(SPACE).toEqual({ 1: 4, 2: 8, 3: 12, 4: 16, 6: 24, 8: 32 });
  const onScale = new Set<number>([0, ...Object.values(SPACE)]);
  const SPACING =
    /\b(?:(?:padding|margin)(?:Horizontal|Vertical|Top|Bottom|Left|Right|Start|End)?|gap|rowGap|columnGap): (-?\d+(?:\.\d+)?)\b/g;
  const root = join(import.meta.dir, "..");
  const counts: Record<string, number> = {};
  for (const path of [...files(SRC), ...files(join(root, "app"))]) {
    const off = [...readFileSync(path, "utf8").matchAll(SPACING)].filter((m) => !onScale.has(Math.abs(Number(m[1]))));
    if (off.length) counts[relative(root, path)] = off.length;
  }
  const baselinePath = join(import.meta.dir, "spacing-ratchet.json");
  if (process.env.UPDATE_SPACING)
    writeFileSync(baselinePath, `${JSON.stringify(counts, Object.keys(counts).sort(), 2)}\n`);
  const baseline: Record<string, number> = JSON.parse(readFileSync(baselinePath, "utf8"));
  const grew = Object.entries(counts)
    .filter(([file, n]) => n > (baseline[file] ?? 0))
    .map(([file, n]) => `${file}: ${n} (was ${baseline[file] ?? 0})`);
  expect(grew).toEqual([]);
});

test("a hold button's words wrap inside its padding on a narrow card, never cut with …", () => {
  const hold = source("HoldButton.tsx");
  const at = hold.indexOf("<RNText");
  const words = hold.slice(at, hold.indexOf("{label}", at));
  expect(words).not.toContain("numberOfLines");
  expect(words).toContain("styles.words");
  expect(hold).toContain('words: { flexShrink: 1, textAlign: "center", paddingVertical: 4 },');
  expect(hold).toContain('maxWidth: "100%",');
});
