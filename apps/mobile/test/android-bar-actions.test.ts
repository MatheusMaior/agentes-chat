import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * Android's top bar actions, title and docked bar as Material 3 draws them (iOS keeps its own): icon buttons with no
 * container and the overflow last, the bar's end 4 from the edge, menus from their button, a saving word with its own
 * spinner, the conversation's title with no pill, counts as badges, a sheet's action rows as list items, the snackbar
 * over a docked bar, and no app toast after a copy where the system confirms it itself.
 */
const src = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");
/** A file from the repository's root (the dependency patches, the root package). */
const root = (path: string) => readFileSync(join(import.meta.dir, "../../..", path), "utf8");
/** A function's text, from its signature to the next top-level declaration. */
const body = (source: string, start: string, end: string) => {
  const from = source.indexOf(start);
  expect(from).toBeGreaterThan(-1);
  return source.slice(from, source.indexOf(end, from + start.length));
};

describe("a bar button's menu on Android is Material 3's, from the button itself", () => {
  const bar = src("ui/headerActions.tsx");
  const menu = body(bar, "function BarMenu(", "\n}\n");

  test("Jetpack Compose's DropdownMenu, loaded only on Android, anchored to the whole button", () => {
    expect(bar).toContain(
      'Platform.OS === "android" ? (require("@expo/ui/jetpack-compose") as typeof import("@expo/ui/jetpack-compose")) : null;',
    );
    expect(bar).toContain("const ANCHOR = composeModifiers ? [composeModifiers.fillMaxSize()] : [];");
    // A menu action is the menu's button; the others stay plain icon buttons.
    expect(bar).toMatch(/a\.menu \? \(\s*<BarMenu key=\{.+?\} action=\{a\} onPick=\{\(j\) => pick\(i, j\)\(\)\} \/>/);
    expect(menu).toContain("<Host colorScheme={scheme} style={StyleSheet.absoluteFill}>");
    expect(menu).toMatch(
      /expanded=\{open\}\s+onDismissRequest=\{\(\) => setOpen\(false\)\}\s+color=\{colors\.chrome\}/,
    );
    expect(menu).toContain("modifiers={ANCHOR}");
    // The Compose view lies under the button and takes no touch: the button opens it.
    expect(menu).toContain('<View style={StyleSheet.absoluteFill} pointerEvents="none">');
    expect(menu.indexOf("</Host>")).toBeLessThan(menu.indexOf("<IconButton"));
    expect(menu).toContain("onPress={() => setOpen(true)}");
  });

  test("its rows: a 24-point icon and Label Large, the choice in effect selectable, a destructive one in danger", () => {
    expect(bar).toContain("const MENU_ICON = 24;");
    expect(menu).toContain('style={{ typography: "labelLarge" }}');
    expect(menu).toContain("m.checked !== undefined ? (");
    expect(menu).toContain("selected={m.checked}");
    expect(menu).toContain("colors={{ containerColor: colors.chrome, selectedContainerColor: colors.tonal }}");
    expect(menu).toContain('{glyph("check", m.destructive ? colors.danger : colors.ink)}');
    expect(menu).toContain("<DropdownMenuItem key={m.label} enabled={!m.disabled} onClick={choose(j)}>");
    expect(menu).toContain("(m.destructive ? colors.danger : colors.muted)");
    // A pick closes the menu, then does its thing.
    expect(menu).toMatch(/const choose = \(j: number\) => \(\) => \{\s*setOpen\(false\);\s*onPick\(j\);/);
  });
});

test("a word beside a bar's icon buttons comes before them on Android: the overflow (…) is the bar's last", () => {
  const parts = src("features/shared/parts.tsx");
  const word = body(parts, "function withWord(", "\n}\n");
  const android = word.slice(word.indexOf("const buttons = opts.headerRight;"));
  expect(android.indexOf("<Button")).toBeGreaterThan(-1);
  expect(android.indexOf("<Button")).toBeLessThan(android.indexOf("{buttons?.(props)}"));
});

describe("the bar's end on Android is Material 3's: 4 from the edge, a last glyph or word 16 in", () => {
  const parts = src("features/shared/parts.tsx");
  const header = body(parts, "function NativeHeader({", "\n}\n");

  test("react-native-screens ends the toolbar's content 4 from the edge (TrailingSpace), its start inset kept", () => {
    expect(JSON.parse(root("package.json")).patchedDependencies["react-native-screens@4.30.0"]).toBe(
      "patches/react-native-screens@4.30.0.patch",
    );
    const patch = root("patches/react-native-screens@4.30.0.patch");
    const kt = patch.slice(
      patch.indexOf("+++ b/android/src/main/java/com/swmansion/rnscreens/ScreenStackHeaderConfig.kt"),
      patch.indexOf("\ndiff --git", patch.indexOf("ScreenStackHeaderConfig.kt")),
    );
    expect(kt).toContain("\n+import kotlin.math.roundToInt\n");
    expect(kt).toMatch(
      /\n {5}val preferredContentInsetEnd\n- {8}get\(\) = defaultStartInset\n(\+ {8}\/\/ .*\n)+\+ {8}get\(\) = \(4 \* resources\.displayMetrics\.density\)\.roundToInt\(\)\n/,
    );
    // Only the end moves: the start stays the toolbar's 16 (its first content, the title, at the keyline).
    expect(kt).not.toMatch(/^[-+].*preferredContentInsetStart\b/m);
  });

  test("a word or a view of ours that ends the bar keeps 12 more, so it ends 16 in; 48-point icon buttons need none", () => {
    expect(parts).toContain("barEnd: { marginRight: 12 },");
    // The `right` view (an agent's face, a page's spinner), on Android only.
    expect(header).toContain("<View style={[styles.headerRight, !IOS && styles.barEnd]}>");
    // A word alone, Android's branch.
    expect(header).toMatch(
      /: word !== null && !IOS\s*\? \(\) => \(\s*<View style=\{\[styles\.headerRight, styles\.barEnd\]\}>/,
    );
    // A word beside icon buttons: the buttons end the bar.
    expect(body(parts, "function withWord(", "\n}\n")).not.toContain("barEnd");
  });

  test("a word that saves is the bar's button, and on Android keeps its place with its own spinner while it saves", () => {
    expect(header).toContain("const wordBusy = action?.busy ?? false;");
    expect(header).toMatch(
      /<Button\s+size="bar"\s+variant=\{wordOpens \? "secondary" : "primary"\}\s+label=\{word\}\s+disabled=\{wordOff\}\s+loading=\{wordBusy\}/,
    );
    expect(header).toMatch(/wordOpens,\s+wordBusy,\s+\],/);
    expect(body(parts, "function withWord(", "\n}\n")).toMatch(/<Button\s+size="bar"/);
    // Beside icon buttons too: the word's busy reaches its button there, with the same spinner.
    const word = body(parts, "function withWord(", "\n}\n");
    expect(word).toMatch(/opens: boolean,\s+busy: boolean,\s+onPress: \(\) => void,/);
    expect(word).toMatch(
      /<Button\s+size="bar"\s+variant=\{opens \? "secondary" : "primary"\}\s+label=\{word\}\s+disabled=\{disabled\}\s+loading=\{busy\}/,
    );
    expect(header).toContain("withWord(actionOptions, word, wordOff, wordOpens, wordBusy, () => press.current?.())");
    // A settings page: the word's button with its spinner on Android, the spinner in its place on iOS and with no word.
    const page = src("features/settings/parts.tsx");
    expect(page).toContain('const ANDROID = Platform.OS === "android";');
    expect(page).toMatch(
      /\{\.\.\.\(busy && action && ANDROID\s*\? \{ action: \{ \.\.\.action, busy: true \} \}\s*: busy\s*\? \{ right: <ActivityIndicator color=\{c\.muted\} \/> \}/,
    );
  });

  test("a title it draws with its line takes the bar's title type: Title Large over Label Medium", () => {
    const title = body(parts, "function HeaderTitle({", "\n}\n");
    expect(title).toContain("<Text variant={BAR_TITLE.variant} numberOfLines={1} style={BAR_TITLE.style}>");
    expect(title).toMatch(
      /variant=\{BAR_SUBTITLE\.variant\}\s+numberOfLines=\{1\}\s+style=\{\[BAR_SUBTITLE\.style, \{ color: lineColor \?\? c\.muted \}\]\}/,
    );
    expect(parts).toContain('import { BAR_SUBTITLE, BAR_TITLE } from "@/ui/cover";');
  });

  test("a title it draws keeps Material's 4 after it on Android: 8 from the edge alone, 4 before what is on its right", () => {
    const title = body(parts, "function HeaderTitle({", "\n}\n");
    // Inside the bar's 4 at its end (TopAppBarHorizontalPadding), as the native title and a pane's title end; iOS keeps
    // only the width that centres it.
    expect(title).toContain(
      "<View style={[styles.headerTitle, IOS ? { maxWidth: width - 2 * side } : styles.titleEnd]}>",
    );
    expect(parts).toContain("titleEnd: { marginRight: 4 },");
  });

  test("expo-router's first frame and its fix for a height without the status bar start from the 64 bar", () => {
    // The toolbar the theme gives the app is 64 tall.
    expect(readFileSync(join(import.meta.dir, "../plugins/with-android-theme.js"), "utf8")).toContain(
      '{ name: "android:minHeight", value: "64dp" },',
    );
    const patch = root("patches/expo-router@58.0.23.patch");
    expect(patch).toContain("+++ b/build/react-navigation/native-stack/views/NativeStackView.native.js\n");
    expect(patch).toContain("\n-const ANDROID_DEFAULT_HEADER_HEIGHT = 56;\n");
    expect(patch).toContain("\n+const ANDROID_DEFAULT_HEADER_HEIGHT = 64;\n");
  });
});

describe("a sheet's action row on Android is Material 3's list item", () => {
  const parts = src("features/shared/parts.tsx");
  const row = body(parts, "const ActionRow = memo(", "\n});\n");

  test("a switch row is felt as the switch lands, on or off", () => {
    expect(row).toContain("haptics.toggle(!it.checked);");
    expect(row).not.toContain("haptics.selection()");
  });

  test("56 tall (72 with a hint), 12 between the lead and the words as a page's lists, an icon's 24 column or an avatar's 40", () => {
    expect(row).toContain("ANDROID && { minHeight: it.hint ? 72 : 56 },");
    expect(row).toContain("tall && (ANDROID ? styles.actionMaterialTall : styles.actionTall),");
    // One spec with a page's lists, Material 3's list item (ListTokens): 16 at the sides, 10 above and under and 12
    // between its slots, the grouped row's numbers (`GROUPED_ROW`, Material's on Android) with no gap of its own.
    expect(parts).toMatch(
      /action: \{[^}]*gap: 12,[^}]*paddingHorizontal: GROUPED_ROW\.padX,\s*paddingVertical: GROUPED_ROW\.padY,/,
    );
    expect(parts).not.toContain("actionMaterial:");
    expect(src("ui/Grouped.tsx")).toMatch(/const M3_ROW = \{[^}]*padX: 16,\s*padY: 10,[^}]*gap: 12,\s*\} as const;/);
    expect(parts).toContain('actionMaterialTall: { alignItems: "flex-start", paddingVertical: 10 },');
    // A lead its caller marks as an avatar stands in the list's avatar column (`GROUPED_ROW.lead`, 40 on Android); an
    // icon or a small face in the 24 icon column, so their words start together (52; 68 beside an avatar).
    expect(parts).toContain("  avatar?: boolean;\n");
    expect(row).toContain("<View style={[styles.actionLead, ANDROID && !it.avatar && { width: ACTION_GLYPH }]}>");
    expect(parts).toContain("actionLead: { width: GROUPED_ROW.lead,");
    expect(parts).toContain("const ACTION_GLYPH = 24;");
  });

  test("filter suggestions use the avatar column, a 20-point face stays with the icons", () => {
    // The picker uses ActionList. Search results use ListRow, which always has the avatar column.
    const filters = src("features/search/SearchFilters.tsx");
    expect(filters).toContain("export const RESULT_LEAD = 32;");
    const leads = filters
      .split("leading: ")
      .slice(1)
      .map((rest) => rest.slice(0, rest.indexOf("label:")));
    expect(leads.length).toBeGreaterThan(0);
    for (const lead of leads) {
      expect(lead).toContain("size={RESULT_LEAD}");
      expect(lead).toContain("avatar: true,");
    }
    // A conversation's sheets: an agent's 20-point face among icon rows, in their 24 column.
    const sheets = src("features/chat/sheets.tsx");
    expect(sheets).toContain("leading: <AgentFace agentId={m.author.id} size={20} live={false} />,");
    expect(sheets).toContain("leading: <AgentFace agentId={agentId} size={20} live={false} />,");
    expect(sheets).not.toContain("avatar:");
  });

  test("its hint is Material's supporting text, and its 32-point switch sits on the label's line", () => {
    expect(parts).toMatch(
      /const ACTION_HINT = ANDROID\s*\? \(\{ variant: "subhead", tone: "muted" \} as const\)\s*: \(\{ variant: "footnote", tone: "faint" \} as const\);/,
    );
    expect(row).toContain("<Text variant={ACTION_HINT.variant} tone={ACTION_HINT.tone}");
    expect(parts).toContain("const SWITCH_HALF = ANDROID ? 16 : 14;");
    expect(row).toContain(
      "{ marginTop: line.middle - SWITCH_HALF, marginBottom: line.height - line.middle - SWITCH_HALF }",
    );
  });
});

describe("the conversation's and a computer's title on Android is Material 3's app bar title", () => {
  const pill = src("features/chat/HeaderPill.tsx");
  const title = body(pill, "function BarTitle(", "\n}\n");

  test("no glass, sky or shadow: the 32-point face, 16 of room, Title Large over Label Medium", () => {
    for (const gone of ["Glass", "Dither", "boxShadow", "PressScale"]) {
      expect({ gone, there: title.includes(gone) }).toEqual({ gone, there: false });
    }
    expect(pill).toContain("const LEAD = 32;");
    expect(pill).toContain("const BAR_GAP = 16;");
    expect(pill).toContain('bar: { flexDirection: "row", alignItems: "center", gap: BAR_GAP, minHeight: 48 },');
    expect(title).toContain(
      '<WordCutText room={words} variant="title2" maxFontSizeMultiplier={PILL_MAX} style={styles.barName}>',
    );
    expect(pill).toContain('barName: { fontWeight: "400", letterSpacing: 0 },');
    expect(title).toMatch(/variant="caption"\s+tone="muted"\s+numberOfLines=\{1\}/);
    expect(pill).toContain('barLine: { fontWeight: "500", letterSpacing: 0.5 },');
  });

  test("one ripple over the whole block; a hold ticks as the system's long press, a tap doesn't", () => {
    expect(title).toContain("android_ripple={rippleOf(colors.ripple)}");
    expect(body(title, "onLongPress: () => {", "}")).toContain("haptics.medium();");
    expect(title).not.toContain("haptics.light");
  });

  test("a group's empty tile stands off the bar and the count has its own opaque ground over the faces", () => {
    const pills = src("features/chat/screen/pills.tsx");
    const channel = body(pills, "export const ChannelPill = memo(", "\n});\n");
    expect(channel).toContain("<GroupFace agentIds={group.agentIds} count={group.count} size={32} />");
    const face = src("features/shared/GroupFace.tsx");
    expect(face).toContain('backgroundColor: Platform.OS === "android" ? c.tonal : c.sunken');
    const badge = body(face, "{badge ? (", "</Text>");
    expect(badge).toContain("backgroundColor: c.bg");
    expect(badge).toContain("StyleSheet.absoluteFill, { backgroundColor: c.tonal");
  });
});

test("outside a pane Android's bar is '⋮' alone, its menu Material's; in a pane the counts are badged buttons", () => {
  const header = src("features/chat/screen/ChatHeader.tsx");
  // The same "…" as iOS's: what had a button leads its menu (Material's `BarMenu`), no counted views beside it.
  expect(header).toContain("const menuBar = pane === null;");
  expect(header).not.toContain("const menuBar = IOS && pane === null;");
  expect(src("ui/headerActions.tsx")).toContain(
    "<BarMenu key={`${a.icon}:${a.label}`} action={a} onPick={(j) => pick(i, j)()} />",
  );
  const bar = src("ui/headerActions.tsx");
  const badge = body(bar, "export function BadgedBarButton(", "\n}\n");
  expect(badge).toContain('<View pointerEvents="none" style={[styles.badge, { backgroundColor: colors.danger }]}>');
  expect(badge).toContain("style={[styles.badgeText, { color: colors.bg }]}");
  // BadgedBox's place on a 24-point icon centred in the button: its start on the icon's middle, 2 over its top.
  expect(bar).toMatch(
    /left: "50%",\s+top: "50%",\s+marginTop: -14,\s+minWidth: 16,\s+minHeight: 16,\s+paddingHorizontal: 4,/,
  );
  expect(bar).toContain(
    'badgeText: { fontSize: 11, lineHeight: 16, fontWeight: "500", letterSpacing: 0.5, textAlign: "center" },',
  );
  const tasks = src("features/task-manager/AgentTasksButton.tsx");
  expect(tasks).toContain("<BadgedBarButton count={badge.count}>");
  // The clock the bar's 24-point icon in the bar's icon color, as the computer's beside it.
  expect(tasks).toContain("const BAR_MARK = 23;");
  expect(tasks).toContain(
    'mark={<TaskMark state={badge.mark} size={BAR_MARK} tone={scheme === "dark" ? c.ink2 : c.muted} />}',
  );
  expect(src("features/task-manager/parts.tsx")).toContain(
    '<Icon name="clock" size={size + 1} color={tone ?? c.ink2} />',
  );
  expect(src("ui/IconButton.tsx")).toContain(
    '<Icon name={icon} size={small ? 20 : 24} color={scheme === "dark" ? colors.ink2 : colors.muted} />',
  );
  const queue = src("features/queue/QueueSheet.tsx");
  expect(queue).toMatch(
    /<BadgedBarButton count=\{queue\.waiting\.length\} max=\{99\}>\s*<IconButton icon=\{icon\} label=\{label\} onPress=\{onPress\} \/>/,
  );
});

test("a docked action bar on Android: 16 at the sides, 12 above and under, on the page's gray, no hairline", () => {
  const parts = src("features/shared/parts.tsx");
  expect(parts).toContain('const BAR_ROOM = Platform.OS === "android" ? 12 : 10;');
  const bar = body(parts, "export function BottomBar(", "\n}\n");
  expect(bar).toContain("{ backgroundColor: c.grouped },");
  expect(bar).toContain("IOS ? { borderTopColor: c.line2 } : null,");
  expect(bar).toContain("{ paddingHorizontal: 16 + side, paddingBottom: bottom + BAR_ROOM },");
  expect(parts).toContain("bar: { paddingTop: BAR_ROOM, borderTopWidth: IOS ? StyleSheet.hairlineWidth : 0 },");
});

test("Android's snackbar keeps over a docked action bar while its screen is in view, a form's over the keyboard too", () => {
  const parts = src("features/shared/parts.tsx");
  const bar = body(parts, "export function BottomBar(", "\n}\n");
  expect(bar).toContain("ridesKeyboard = false,");
  expect(bar).toContain("const focused = useIsFocused();");
  // Its own height, measured on Android (iOS's toast comes from the top and reads no anchor).
  expect(bar).toContain("onLayout={IOS ? undefined : (e) => setHeight(Math.round(e.nativeEvent.layout.height))}");
  expect(bar).toContain("useToastAnchor(focused && height > 0 ? { height, ridesKeyboard } : null);");
  // A settings form's docked action rides the keyboard.
  expect(src("features/settings/parts.tsx")).toMatch(
    /<KeyboardStickyView[\s\S]*?>\s*<BottomBar bottom=\{insets\.bottom\} ridesKeyboard>/,
  );
});

describe("a copy on Android 13 and later is the system's to confirm", () => {
  const parts = src("features/shared/parts.tsx");

  test("copyText says it only where the system doesn't, and keeps a sensitive text out of its preview", () => {
    expect(parts).toContain(
      'const SYSTEM_SAYS_COPIED = Platform.OS === "android" && typeof Platform.Version === "number" && Platform.Version >= 33;',
    );
    const copy = body(parts, "export function copyText(", "\n}\n");
    expect(copy).toContain("sensitive ? { android: { isSensitive: true } } : undefined");
    expect(copy).toContain("if (copied && !SYSTEM_SAYS_COPIED) confirm?.();");
  });

  test("a message's text and link, an audit entry's id and a connector's address leave their word to copyText", () => {
    const sheets = src("features/chat/sheets.tsx");
    expect(sheets).toContain('void copyText(text, { confirm: () => toast({ title, icon: "copy" }) }).then(');
    // A refusal is still said, everywhere.
    expect(sheets).toContain('(ok) => ok || toast({ title: t("mobile.app.failed"), icon: "x" }),');
    expect(src("features/settings/AuditScreen.tsx")).toContain(
      'copyText(row.id, { confirm: () => toast({ title: t("audit.panel.copied"), icon: "check" }) });',
    );
    expect(src("features/connectors/OwnClient.tsx")).toContain(
      'copyText(redirectUri, { confirm: () => toast({ title: t("connectFlow.ownClient.copied") }) })',
    );
  });
});
