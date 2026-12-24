import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { CONNECTORS, connectorsHref } from "../../src/features/connectors/nav";
import {
  CONVERSATION_ROUTE,
  DOCK_HREF,
  DOCK_LABEL,
  DOCK_SECTIONS,
  hrefConversation,
  isGroupedSection,
  isSheetSection,
  MENU_SECTIONS,
  placeOf,
  routeConversation,
  SECTION_TITLE,
  SHEET_SECTIONS,
  sectionLanding,
  sectionSheetHref,
  withPath,
} from "../../src/features/dock/logic";
import {
  afterSheets,
  holdDocked,
  holdSectionSheet,
  isDocked,
  leaveSectionSheet,
  noteBaseStack,
  openSectionLink,
  placeNow,
  type SheetOpen,
  sectionSheetUp,
} from "../../src/features/dock/sheets";
import { landsOnRoot } from "../../src/features/links/landing";

const APP = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(APP, path), "utf8");
const root = (path: string) => readFileSync(join(APP, "../..", path), "utf8");
const SHARED = "app/(app)/(main,sheet)";

/** The app's source files under a folder of it, as paths from the app's own. */
const sourcesIn = (dir: string): string[] =>
  readdirSync(join(APP, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? sourcesIn(join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [join(dir, e.name)] : [],
  );
const SOURCES = [...sourcesIn("src"), ...sourcesIn("app")];

/** Text to match as it is, in a pattern. */
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The values a file imports by name from a module (its types left out), under their own names. */
const valuesFrom = (text: string, module: string) =>
  [...text.matchAll(new RegExp(`import (?:\\w+, )?\\{([^}]*)\\} from "${literal(module)}";`, "g"))]
    .flatMap((m) => (m[1] ?? "").split(","))
    .map((s) => s.trim())
    .filter((s) => s !== "" && !s.startsWith("type "))
    .map((s) => s.split(" as ")[0]?.trim());

/** The modules a file imports a value from by name, each with the names it takes there (as `valuesFrom` reads them). */
const importsOf = (text: string) =>
  [...new Set([...text.matchAll(/import (?:\w+, )?\{[^}]*\} from "([^"]+)";/g)].map((m) => m[1] ?? ""))].map(
    (module) => ({ module, names: valuesFrom(text, module) }),
  );

/** A JSX element's opening tag: its name, its props at the tag's own level, and the spreads on it whole. */
interface OpeningTag {
  name: string;
  props: string;
  spreads: string[];
}

/**
 * The opening tags in a file (`<Name …>`), read by braces, so neither an arrow's `>` in a prop nor an element passed as
 * one ends a tag: a value in braces is cut to `{}` (an element in it is a tag of its own), a comment is left out.
 */
function openingTags(text: string): OpeningTag[] {
  return [...text.matchAll(/<([A-Z][\w.]*)(?=[\s/>])/g)].map((m) => {
    let props = "";
    const spreads: string[] = [];
    let depth = 0;
    let from = 0;
    for (let i = (m.index ?? 0) + m[0].length; i < text.length; i++) {
      const c = text[i];
      if (depth > 0) {
        if (c === "{") depth += 1;
        else if (c === "}") depth -= 1;
        if (depth === 0) {
          const value = text.slice(from, i).trim();
          if (value.startsWith("...")) spreads.push(value);
          props += "{}";
        }
        continue;
      }
      if (c === ">") break;
      if (c === "{") {
        depth = 1;
        from = i + 1;
      } else if (c === '"' || c === "'") {
        const end = text.indexOf(c, i + 1);
        if (end < 0) break;
        props += text.slice(i, end + 1);
        i = end;
      } else if (text.startsWith("//", i)) {
        const end = text.indexOf("\n", i);
        if (end < 0) break;
        i = end - 1;
      } else if (text.startsWith("/*", i)) {
        const end = text.indexOf("*/", i + 2);
        if (end < 0) break;
        props += " ";
        i = end + 1;
      } else props += c;
    }
    return { name: m[1] ?? "", props, spreads };
  });
}

/** Whether an element is given `onRefresh`: as a prop, or in an object spread on it. */
const takesRefresh = ({ props, spreads }: OpeningTag) =>
  /(?:^|\s)onRefresh\s*=/.test(props) || spreads.some((s) => /(?<![\w$.])onRefresh\s*[:,}]/.test(s));

/**
 * Whether a file reaches React Native's own RefreshControl past a named import: on a namespace import of React Native
 * (`RN.RefreshControl`), or through `require("react-native")`.
 */
function reachesSystemRefresh(text: string): boolean {
  const required = String.raw`require\(\s*["']react-native["']\s*\)`;
  const whole = [
    required,
    ...[...text.matchAll(/import \* as (\w+) from ["']react-native["']/g)].map((m) => String.raw`\b${m[1]}\b`),
    ...[...text.matchAll(new RegExp(String.raw`\b(\w+)\s*=\s*${required}`, "g"))].map((m) => String.raw`\b${m[1]}\b`),
  ];
  return whole.some((rn) =>
    new RegExp(String.raw`${rn}\s*\.\s*RefreshControl\b|\{[^}]*\bRefreshControl\b[^}]*\}\s*=\s*${rn}`).test(text),
  );
}

/** What the router was asked to do, in order. */
function recorder() {
  const calls: string[] = [];
  const text = (href: unknown) => (typeof href === "string" ? href : JSON.stringify(href));
  const router: SheetOpen = {
    push: (href) => calls.push(`push ${text(href)}`),
    navigate: (href) => calls.push(`navigate ${text(href)}`),
    dismissTo: (href) => calls.push(`dismissTo ${text(href)}`),
  };
  return { calls, router };
}

describe("the iPhone's bar: the system's bottom toolbar at each tab root's foot", () => {
  test("its menu: Drive, Agents and Inbox by the tabs' names, the app store, then Members, each in a sheet", () => {
    expect([...DOCK_SECTIONS]).toEqual(["chats", "drive", "agents", "activity"]);
    // Chats is the base under every sheet: not in the menu.
    expect([...MENU_SECTIONS]).toEqual(["drive", "agents", "activity"]);
    expect([...SHEET_SECTIONS]).toEqual(["drive", "agents", "activity", "members", "connectors", "store"]);
    expect(DOCK_HREF).toEqual({ drive: "/drive", agents: "/agents", activity: "/activity" });
    expect(DOCK_LABEL).toEqual({
      drive: "mobile.drive.title",
      agents: "mobile.tabs.agents",
      activity: "mobile.tabs.activity",
    });
    // The sheet's bar says what its tab root's bar says (the screen sets it too), Members', Apps' and the store's for
    // theirs.
    expect(SECTION_TITLE).toEqual({
      drive: "mobile.drive.title",
      agents: "mobile.agents.title",
      activity: "mobile.activity.title",
      members: "members.title",
      connectors: "mobile.connectors.title",
      store: "appStore.title",
    });
    // Members, Apps and the app store are grouped lists: their sheet takes the grouped gray.
    expect(isGroupedSection("members")).toBe(true);
    expect(isGroupedSection("connectors")).toBe(true);
    expect(isGroupedSection("store")).toBe(true);
    expect(isGroupedSection("drive")).toBe(false);
    expect(isGroupedSection(null)).toBe(false);
    expect(sectionSheetHref("agents")).toBe("/(sheet)/section/agents");
    expect(sectionSheetHref("drive", "", "artifact=f1")).toBe("/(sheet)/section/drive?artifact=f1");
    // A measuring build's preview has its own sheets under its base.
    expect(sectionSheetHref("connectors", "/preview")).toBe("/preview/section/connectors");
    expect(isSheetSection("connectors")).toBe(true);
    expect(isSheetSection("chats")).toBe(false);
    expect(isSheetSection(undefined)).toBe(false);
  });

  test("react-native-screens reports the system's search closing on iOS (`onClose`), which a blur cannot tell", () => {
    const patch = root("patches/react-native-screens@4.30.0.patch");
    const from = patch.indexOf("+++ b/ios/RNSSearchBar.mm");
    expect(from).toBeGreaterThan(0);
    const mm = patch.slice(from, patch.indexOf("\ndiff --git", from));
    // The search bar is its search controller's delegate, only to hear it close: the presentation stays the default.
    expect(mm).toContain("\n+@interface RNSSearchBar () <UISearchControllerDelegate>\n");
    expect(mm).toContain("\n+  _controller.delegate = self;\n");
    expect(mm).not.toContain("presentSearchController:(");
    // Its dismissal, as it starts, is reported as onClose: the spec's event (Android's), which iOS never sent.
    expect(mm).toMatch(
      /\n\+- \(void\)willDismissSearchController:\(UISearchController \*\)searchController\n\+\{\n\+ {2}\[self emitOnCloseEvent\];\n\+\}\n/,
    );
    expect(mm).toContain("\n+        ->onClose(react::RNSSearchBarEventEmitter::OnClose{});\n");
    // A close that doesn't reach the delegate still ends the field's editing: once that turn is over, a search
    // controller no longer active is reported as onClose too. A drag leaves it active, so its blur sends nothing more.
    expect(mm).toMatch(
      /\n {3}\[self emitOnBlurEvent\];\n {3}\[self hideCancelButton\];\n(?:\+ {2}\/\/ .*\n)+\+ {2}__weak auto weakSelf = self;\n\+ {2}dispatch_async\(dispatch_get_main_queue\(\), \^\{\n\+ {4}auto strongSelf = weakSelf;\n\+ {4}if \(strongSelf && !strongSelf->_controller\.active\) \{\n\+ {6}\[strongSelf emitOnCloseEvent\];\n\+ {4}\}\n\+ {2}\}\);\n \}\n/,
    );
    // Those two, and nothing else, send it.
    expect(mm.match(/\[(?:self|strongSelf) emitOnCloseEvent\]/g)).toHaveLength(2);
    // It only adds: the blur, the cancel and the text are reported as before.
    expect(mm).not.toMatch(/^-/m);
  });
});

describe("the app's screens twice: under the sheets, and inside a section sheet", () => {
  test("the sheet's copy: Android lands under the sheets, the router knows it is up, its color follows the screen", () => {
    const layout = read(`${SHARED}/_layout.tsx`);
    expect(layout).toContain('if (Platform.OS === "android") return <LandOn href={androidPlace(name)} />;');
    expect(layout).toMatch(
      /const androidPlace = \(name: string \| undefined\) => `\/\$\{BASE_GROUP\}\$\{sectionLanding\(name\)\}`;/,
    );
    expect([...SHEET_SECTIONS].map((name) => [name, sectionLanding(name)])).toEqual([
      ["drive", "/drive"],
      ["agents", "/agents"],
      ["activity", "/activity"],
      ["members", ""],
      ["connectors", "/connectors"],
      ["store", "/connectors/store"],
    ]);
    expect(sectionLanding(undefined)).toBe("");
    const sheet = read("src/features/dock/SectionSheet.tsx");
    // Held from the first frame (a layout effect, before any screen in it follows a link) until it is gone, with how
    // it closes: back down to its navigator's base route, every sheet over it closing.
    expect(sheet).toMatch(/useLayoutEffect\(\s*\(\) =>\s*holdSectionSheet\(\(go\) =>/);
    expect(sheet).toContain('if (base) latest.current.dispatch({ type: "POP_TO", payload: { name: base } });');
    expect(sheet).toContain("sheet.setOptions({ backgroundColor: background } as never);");
    expect(sheet).toContain("follow(backgroundOf(screenOptions({ route: props.route })));");
    expect(sheet).toContain("<InSectionSheet.Provider value>");
  });

  test("a drag down from the top of a section sheet's list is the sheet's: no list in it has a pull to refresh", () => {
    // iOS hands a pull at the list's top to the scroll view's refresh control before the sheet (React Native sets it as
    // the scroll view's `refreshControl`): with one, the list reloaded and the sheet moved only from its bar. Every list
    // takes the app's control, which draws none inside a section sheet and is the system's everywhere else.
    const control = read("src/ui/RefreshControl.tsx");
    expect(control).toContain(
      'import { type RefreshControlProps, RefreshControl as SystemRefreshControl } from "react-native";',
    );
    expect(control).toContain("const inSheet = useContext(InSectionSheet);");
    expect(control).toContain("if (inSheet) return props.children ?? null;");
    expect(control).toContain("return <SystemRefreshControl {...props} />;");
    expect(read("src/ui/index.ts")).toContain('export { RefreshControl } from "./RefreshControl";');
    // The sheet's stack tells every screen in it, the ones pushed inside it too; the context is a leaf of the kit.
    expect(read("src/ui/inSectionSheet.ts")).toContain("export const InSectionSheet = createContext(false);");
    const sheet = read("src/features/dock/SectionSheet.tsx");
    expect(sheet).toContain('import { InSectionSheet } from "@/ui/inSectionSheet";');
    expect(sheet).toMatch(/<InSectionSheet\.Provider value>\s*<Stack screenOptions=\{screenOptions\}/);
    // No list takes React Native's own: not the sections' first screens (the tab roots' large title for Drive, Agents
    // and Inbox, Connectors' pushed one), nor any screen a sheet pushes.
    const lists = SOURCES.filter((file) => /<RefreshControl\b/.test(read(file)));
    expect(lists).toContain("src/ui/LargeTitleScreen.tsx");
    expect(lists).toContain("src/features/connectors/ConnectorsScreen.tsx");
    expect(lists).toContain("src/features/drive/DriveScreen.tsx");
    expect(lists.length).toBeGreaterThan(30);
    for (const file of lists.filter((f) => f !== "src/ui/RefreshControl.tsx")) {
      const kit = file.startsWith("src/ui/") ? "./RefreshControl" : "@/ui";
      expect({ file, ours: valuesFrom(read(file), kit).includes("RefreshControl") }).toEqual({ file, ours: true });
    }
    // A refresh control is imported from the kit alone: React Native's own only into the kit's, and none from another
    // library (the gesture library's RefreshControl and LegacyRefreshControl wrap React Native's).
    const kitModules = ["@/ui", "@/ui/RefreshControl", "./RefreshControl"];
    const controls = SOURCES.flatMap((file) =>
      importsOf(read(file))
        .filter(({ module, names }) => !kitModules.includes(module) && names.some((n) => n?.endsWith("RefreshControl")))
        .map(({ module }) => `${file} from ${module}`),
    );
    expect(controls).toEqual(["src/ui/RefreshControl.tsx from react-native"]);
    // Nor is React Native's own reached past a named import: on a namespace import of it, or through `require`.
    expect(SOURCES.filter((file) => reachesSystemRefresh(read(file)))).toEqual([]);
    expect(reachesSystemRefresh('import * as RN from "react-native";\nconst pull = <RN.RefreshControl />;')).toBe(true);
    expect(reachesSystemRefresh('const { RefreshControl } = require("react-native");')).toBe(true);
    // Nor does a list make React Native's own from `onRefresh`: a FlatList, SectionList or LegendList given it puts one
    // on its scroll view (unless it is passed a `refreshControl`). Only the kit's control is given `onRefresh`, and the
    // pages that hand it on to it (`SettingsPage`, the You pages' `Page`); a list takes `refreshControl` with the kit's.
    const given = SOURCES.flatMap((file) =>
      openingTags(read(file))
        .filter(takesRefresh)
        .map((tag) => `${file}: ${tag.name}`),
    );
    expect(given.filter((tag) => !/: (?:RefreshControl|SettingsPage|Page)$/.test(tag))).toEqual([]);
    expect(given).toContain("src/ui/LargeTitleScreen.tsx: RefreshControl");
    expect(given).toContain("src/features/members/MembersPage.tsx: Page");
    expect(given).toContain("src/features/settings/AuditScreen.tsx: SettingsPage");
    expect(read("src/features/settings/parts.tsx")).toContain(
      "return onRefresh ? <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} /> : undefined;",
    );
    expect(read("src/features/me/parts.tsx")).toContain(
      "? { refreshControl: <RefreshControl refreshing={pull.refreshing} onRefresh={pull.onRefresh} /> }",
    );
    // How a tag is read: an arrow's `>`, a comment, an element passed as a prop and a spread neither end nor hide one.
    const sample = [
      "<FlatList renderItem={({ item }) => <Row item={item} />} // the list's rows",
      "  onRefresh={read} refreshing={busy} />",
      "<FlatList refreshControl={<RefreshControl refreshing={busy} onRefresh={read} />} />",
      "<Animated.FlatList {...(more ? { onRefresh: read, refreshing: busy } : {})} />",
    ].join("\n");
    expect(openingTags(sample).map((tag) => `${tag.name} ${takesRefresh(tag)}`)).toEqual([
      "FlatList true",
      "Row false",
      "FlatList false",
      "RefreshControl true",
      "Animated.FlatList true",
    ]);
  });

  test("Connectors keeps its plain links: inside the sheet they land in the sheet's copy", () => {
    expect(CONNECTORS).toBe("/connectors");
    expect(connectorsHref("/category", { c: "dev", personal: undefined })).toBe("/connectors/category?c=dev");
    expect(connectorsHref("/a b")).toBe("/connectors/a b");
    expect(connectorsHref("/tools", { id: "c 1" })).toBe("/connectors/tools?id=c%201");
    expect(read("src/features/connectors/nav.ts")).not.toContain("connectors-sheet");
    // Pushed over the app's screens from You, an agent's page or a card, as always.
    expect(placeOf("/connectors", { docked: true, sheetUp: false })).toEqual({ kind: "as-is" });
    expect(placeOf("/connectors/tools", { docked: true, sheetUp: true })).toEqual({ kind: "as-is" });
  });
});

describe("the router follows a link where it lives on this phone", () => {
  test("docked, a section's tab root opens its sheet; elsewhere its tab", () => {
    for (const section of MENU_SECTIONS) {
      expect(placeOf(DOCK_HREF[section], { docked: true, sheetUp: false })).toEqual({ kind: "sheet", section });
      expect(placeOf(DOCK_HREF[section], { docked: true, sheetUp: true })).toEqual({ kind: "sheet", section });
      expect(placeOf(DOCK_HREF[section], { docked: false, sheetUp: false })).toEqual({ kind: "as-is" });
    }
    // Only the exact root: a page under it is a screen of its own.
    expect(placeOf("/drive/x", { docked: true, sheetUp: false })).toEqual({ kind: "as-is" });
  });

  test("while a section sheet is up, a conversation opens under it, named with its group; a tab's root leaves it", () => {
    const up = { docked: true, sheetUp: true };
    expect(placeOf("/chat/c1", up)).toEqual({ kind: "base", path: "/(main)/chat/c1" });
    // A tab's root leaves the sheet: it closes, and the link is followed from the screens under it once it is gone.
    expect(placeOf("/", up)).toEqual({ kind: "leave", path: "/(main)" });
    expect(placeOf("/search", up)).toEqual({ kind: "leave", path: "/(main)/search" });
    // Unfolded with a sheet up (not docked), a section's root is its tab again, under the sheet.
    expect(placeOf("/agents", { docked: false, sheetUp: true })).toEqual({ kind: "leave", path: "/(main)/agents" });
    // Everything else stays in the sheet: expo-router ranks the sheet's copy of the route first there.
    for (const path of ["/agent/a1", "/file/f1", "/approval/p1", "/mission/m1", "/conversations/threads", "/me"])
      expect(placeOf(path, up)).toEqual({ kind: "as-is" });
    // With no sheet up, nothing moves; a group named in the link is where it goes.
    expect(placeOf("/chat/c1", { docked: true, sheetUp: false })).toEqual({ kind: "as-is" });
    expect(placeOf("/(main)/chat/c1", up)).toEqual({ kind: "as-is" });
    expect(placeOf("/(sheet)/section/drive", up)).toEqual({ kind: "as-is" });
    // The link keeps its query, and its params when it is expo-router's object.
    expect(withPath("/chat/c1?thread=t1", "/(main)/chat/c1")).toBe("/(main)/chat/c1?thread=t1");
    expect(withPath({ pathname: "/drive", params: { artifact: "f1" } }, "/(sheet)/section/drive")).toEqual({
      pathname: "/(sheet)/section/drive",
      params: { artifact: "f1" },
    });
    // A tab's root named with its group is still one: a screen leaving for it goes down to it.
    expect(landsOnRoot("/(main)")).toBe(true);
    expect(landsOnRoot("/(main)/drive")).toBe(true);
    expect(landsOnRoot({ pathname: "/(main)/search" })).toBe(true);
    expect(landsOnRoot("/(sheet)/section/drive")).toBe(false);
  });

  test("a browser request's bare link opens where it is followed; from a sheet, its way on is placed from inside it", () => {
    const up = { docked: true, sheetUp: true };
    // No conversation of its own: from a sheet it opens in the sheet's copy. Sent under the sheet, it mounted while
    // the sheet was still sliding away, and its way on was placed as if from inside the sheet.
    expect(placeOf("/handoff/h1", up)).toEqual({ kind: "as-is" });
    expect(placeOf("/handoff/h1", { docked: true, sheetUp: false })).toEqual({ kind: "as-is" });
    expect(existsSync(join(APP, SHARED, "handoff/[id].tsx"))).toBe(true);
    const release = holdSectionSheet();
    expect(placeNow("/handoff/h1")).toEqual({ kind: "as-is" });
    // Its way on (`landOn`): to its conversation, replacing it, which leaves the sheet (the bare screen goes with the
    // sheet), in one action unless another conversation is in front under the sheet; with nothing waiting any more,
    // down to Inbox: the sheet's own first screen.
    const route = read(`${SHARED}/handoff/[id].tsx`);
    expect(route).toContain('landOn(href && !href.startsWith("/handoff/") ? href : "/activity");');
    expect(placeNow("/chat/c1?handoff=h1")).toEqual({ kind: "base", path: "/(main)/chat/c1" });
    noteBaseStack({
      index: 1,
      routes: [{ name: "(tabs)" }, { name: CONVERSATION_ROUTE, params: { channelId: "c2" } }],
    });
    expect(placeNow("/chat/c1?handoff=h1")).toEqual({ kind: "leave", path: "/(main)/chat/c1", push: true });
    noteBaseStack(undefined);
    const run = recorder();
    openSectionLink("/activity", "activity", "dismissTo", run.router);
    expect(run.calls).toEqual(["dismissTo /(sheet)/section/activity"]);
    release();
  });

  test("a conversation followed from a sheet over another one leaves the sheet and is pushed over it", () => {
    const up = { docked: true, sheetUp: true };
    const c1 = { channelId: "c1", threadId: null };
    const t1 = { channelId: "c1", threadId: "t1" };
    const pushed = (path: string) => ({ kind: "leave" as const, path, push: true as const });
    expect(CONVERSATION_ROUTE).toBe("chat/[channelId]");
    expect(existsSync(join(APP, SHARED, `${CONVERSATION_ROUTE}.tsx`))).toBe(true);
    // In one action only TrueSheet's navigator gets the link's push: expo-router reaches the stack under it with a
    // navigation without pop, and a conversation in front there (no id of its own) took the new one's params in its
    // place. So over another conversation the sheet closes and the link is pushed from the screens under it, as it
    // asked or not: what it would replace (a bare link's own screen) went with the sheet.
    expect(placeOf("/chat/c2", { ...up, under: c1 })).toEqual(pushed("/(main)/chat/c2"));
    // A thread and its channel are two conversations: a thread of the one in front is pushed over it, and so are its
    // channel and another of its threads over a thread in front.
    expect(placeOf("/chat/c1?thread=t1", { ...up, under: c1 })).toEqual(pushed("/(main)/chat/c1"));
    expect(placeOf("/chat/c1", { ...up, under: t1 })).toEqual(pushed("/(main)/chat/c1"));
    expect(placeOf("/chat/c1?thread=t2", { ...up, under: t1 })).toEqual(pushed("/(main)/chat/c1"));
    // Over the tabs or any other screen (no conversation in front) a conversation still opens in one action; a tab's
    // root leaves as it asked.
    for (const under of [null, undefined])
      expect(placeOf("/chat/c2", { ...up, under })).toEqual({ kind: "base", path: "/(main)/chat/c2" });
    expect(placeOf("/", { ...up, under: c1 })).toEqual({ kind: "leave", path: "/(main)" });
    expect(placeOf("/agent/a1", { ...up, under: c1 })).toEqual({ kind: "as-is" });
    // No sheet up: nothing moves.
    expect(placeOf("/chat/c2", { docked: true, sheetUp: false, under: c1 })).toEqual({ kind: "as-is" });
  });

  test("a link to the conversation in front under the sheet goes back to it in one action, never a second copy", () => {
    const up = { docked: true, sheetUp: true };
    const c1 = { channelId: "c1", threadId: null };
    const t1 = { channelId: "c1", threadId: "t1" };
    const back = (path: string) => ({ kind: "base" as const, path });
    // The same channel and thread: the sheet closes as it lands there, the conversation taking the link's params (a
    // message to open at, a request's card); a thread that is the channel's own id is the channel, as `chatHref` says.
    for (const href of ["/chat/c1", "/chat/c1?m=x", "/chat/c1?handoff=h1", "/chat/c1?thread=c1"])
      expect(placeOf(href, { ...up, under: c1 })).toEqual(back("/(main)/chat/c1"));
    expect(placeOf("/chat/c1?thread=t1&m=x", { ...up, under: t1 })).toEqual(back("/(main)/chat/c1"));
    // expo-router's object form: the thread among its params, the channel in its path or among its params.
    expect(placeOf({ pathname: "/chat/c1", params: { thread: "t1" } }, { ...up, under: t1 })).toEqual(
      back("/(main)/chat/c1"),
    );
    const byParams = (channelId: string) => ({ pathname: "/chat/[channelId]", params: { channelId } });
    expect(placeOf(byParams("c1"), { ...up, under: c1 })).toEqual(back("/(main)/chat/[channelId]"));
    expect(placeOf(byParams("c2"), { ...up, under: c1 })).toEqual({
      kind: "leave",
      path: "/(main)/chat/[channelId]",
      push: true,
    });
    // How the router reads the conversation a link opens, and the one a route in front shows.
    expect(hrefConversation("/chat/c1?thread=t1&m=x")).toEqual(t1);
    expect(hrefConversation("/chat/c1?m=x#top")).toEqual(c1);
    expect(hrefConversation("/chat/c1?thread=c1")).toEqual(c1);
    expect(hrefConversation("/agent/a1")).toBeNull();
    expect(hrefConversation({ pathname: "/chat/[channelId]" })).toBeNull();
    expect(routeConversation({ name: CONVERSATION_ROUTE, params: { channelId: "c1", thread: "t1", m: "x" } })).toEqual(
      t1,
    );
    expect(routeConversation({ name: CONVERSATION_ROUTE, params: { channelId: "c1", m: "t1" } })).toEqual(c1);
    expect(routeConversation({ name: "file/[id]", params: { id: "f1" } })).toBeNull();
    expect(routeConversation({ name: "(tabs)" })).toBeNull();
  });

  test("the router reads what is in front under the sheets from their stack's every state", () => {
    const release = holdSectionSheet();
    const chat = (params: object) => ({ name: CONVERSATION_ROUTE, params });
    // A section sheet opened over a conversation (a card in it opened Inbox, View in Drive from a file opened there).
    noteBaseStack({ index: 1, routes: [{ name: "(tabs)" }, chat({ channelId: "c1" })] });
    expect(placeNow("/chat/c2?m=x")).toEqual({ kind: "leave", path: "/(main)/chat/c2", push: true });
    expect(placeNow("/chat/c1?thread=t1")).toEqual({ kind: "leave", path: "/(main)/chat/c1", push: true });
    // A link to that same conversation goes back to it in one action, as before: never a second copy of it.
    expect(placeNow("/chat/c1")).toEqual({ kind: "base", path: "/(main)/chat/c1" });
    expect(placeNow("/chat/c1?m=x")).toEqual({ kind: "base", path: "/(main)/chat/c1" });
    // A thread in front, its conversation under it: its own link goes back to it, its channel's is pushed over it.
    noteBaseStack({
      index: 2,
      routes: [{ name: "(tabs)" }, chat({ channelId: "c1", m: "t1" }), chat({ channelId: "c1", thread: "t1" })],
    });
    expect(placeNow("/chat/c1?thread=t1&m=x")).toEqual({ kind: "base", path: "/(main)/chat/c1" });
    expect(placeNow("/chat/c1")).toEqual({ kind: "leave", path: "/(main)/chat/c1", push: true });
    // Over the tabs, or a file opened from a conversation: in one action.
    noteBaseStack({ index: 0, routes: [{ name: "(tabs)" }] });
    expect(placeNow("/chat/c2")).toEqual({ kind: "base", path: "/(main)/chat/c2" });
    noteBaseStack({ index: 2, routes: [{ name: "(tabs)" }, chat({ channelId: "c1" }), { name: "file/[id]" }] });
    expect(placeNow("/chat/c2")).toEqual({ kind: "base", path: "/(main)/chat/c2" });
    noteBaseStack(undefined);
    expect(placeNow("/chat/c2")).toEqual({ kind: "base", path: "/(main)/chat/c2" });
    release();
    // Told by the screens under the sheets on each new state of their stack, whatever changed it; the sheet's own
    // stack tells nothing.
    const layout = read(`${SHARED}/_layout.tsx`);
    expect(layout).toContain("state: (e: { data?: { state?: StackState } }) => noteBaseStack(e.data?.state),");
    expect(layout.match(/noteBaseStack\(/g)).toHaveLength(1);
    const sheets = read("src/features/dock/sheets.ts");
    expect(sheets).toContain("under = route ? routeConversation(route) : null;");
    expect(sheets).toContain("placeOf(href, { docked: isDocked(), sheetUp: sectionSheetUp(), under });");
    // The link is followed once the sheet is gone, pushed whatever it asked.
    const nav = read("src/ui/navigation.tsx");
    expect(nav).toMatch(
      /const then = place\.push \? "push" : how;\s*leaveSectionSheet\(\(close\) => \{\s*afterSheets\(\(\) => FOLLOW\[then\]\(href, options\)\);/,
    );
  });

  test("a section's root opens its sheet as the link asked: pushed, gone to, or gone down to", () => {
    const drive = { pathname: "/drive", params: { artifact: "f1" } };
    // From the screens under the sheets: over the screen in front; a screen leaving for it goes down to Chats.
    let run = recorder();
    openSectionLink("/agents", "agents", "navigate", run.router);
    openSectionLink(drive, "drive", "dismissTo", run.router);
    expect(run.calls).toEqual([
      "push /(sheet)/section/agents",
      "dismissTo /(main)",
      `push ${JSON.stringify({ pathname: "/(sheet)/section/drive", params: { artifact: "f1" } })}`,
    ]);
    // Inside a sheet: pushed in it, gone to in it, or down to its first screen.
    const release = holdSectionSheet();
    run = recorder();
    openSectionLink("/drive?artifact=f1", "drive", "push", run.router);
    openSectionLink("/drive?artifact=f1", "drive", "navigate", run.router);
    openSectionLink("/agents", "agents", "replace", run.router);
    expect(run.calls).toEqual([
      "push /(sheet)/section/drive?artifact=f1",
      "navigate /(sheet)/section/drive?artifact=f1",
      "dismissTo /(sheet)/section/agents",
    ]);
    release();
  });

  test("what the router reads: a sheet up while its stack is mounted, the toolbar while a root carries it", () => {
    expect(sectionSheetUp()).toBe(false);
    expect(isDocked()).toBe(false);
    const docked = holdDocked();
    expect(isDocked()).toBe(true);
    expect(placeNow("/drive")).toEqual({ kind: "sheet", section: "drive" });
    expect(placeNow("/chat/c1")).toEqual({ kind: "as-is" });
    const first = holdSectionSheet();
    const second = holdSectionSheet();
    expect(placeNow("/chat/c1?m=x")).toEqual({ kind: "base", path: "/(main)/chat/c1" });
    // What waits for the sheets runs once the last one is gone, in order; given back twice, a hold counts once.
    const ran: string[] = [];
    afterSheets(() => ran.push("a"));
    afterSheets(() => ran.push("b"));
    first();
    first();
    expect(ran).toEqual([]);
    expect(sectionSheetUp()).toBe(true);
    second();
    expect(ran).toEqual(["a", "b"]);
    expect(sectionSheetUp()).toBe(false);
    afterSheets(() => ran.push("now"));
    expect(ran).toEqual(["a", "b", "now"]);
    docked();
    expect(isDocked()).toBe(false);
  });

  test("a link that leaves the sheet closes the latest one up", () => {
    const closed: string[] = [];
    const first = holdSectionSheet((go) => go(() => closed.push("first")));
    const second = holdSectionSheet((go) => go(() => closed.push("second")));
    const leave = () => leaveSectionSheet((close) => close());
    leave();
    expect(closed).toEqual(["second"]);
    second();
    leave();
    expect(closed).toEqual(["second", "first"]);
    first();
    leave();
    expect(closed).toEqual(["second", "first"]);
    expect(sectionSheetUp()).toBe(false);
  });
});
