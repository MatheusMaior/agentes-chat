import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const APP = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(APP, path), "utf8");

/** Every source file under `dir` whose name matches `kind`, recursively. */
function sources(dir: string, kind = /\.tsx?$/): string[] {
  return readdirSync(join(APP, dir)).flatMap((name) => {
    const path = `${dir}/${name}`;
    if (statSync(join(APP, path)).isDirectory()) return sources(path, kind);
    return kind.test(name) ? [path] : [];
  });
}

const ALL = [...sources("src"), ...sources("app")];
/** The app's own native views on iOS. */
const NATIVE = sources("modules", /\.(swift|mm?)$/);

describe("a list gives its edges back: the next screen's bar keeps the system's scroll edge effect", () => {
  test("the sheets' shared look asks TrueSheet for UIKit's own edges on iOS, never its hidden default", () => {
    const sheet = read("src/ui/Sheet.tsx");
    expect(sheet).toContain(
      'export const SHEET_LIST_EDGES = { topScrollEdgeEffect: "automatic", bottomScrollEdgeEffect: "automatic" } as const;',
    );
    const look = sheet.slice(
      sheet.indexOf("function useSheetLook()"),
      sheet.indexOf("export function useRouteSheetOptions"),
    );
    expect(look).toContain(": { scrollableOptions: SHEET_LIST_EDGES }),");
    // Both kinds of sheet take that look: the ones a screen opens and the ones that are routes.
    expect(sheet).toMatch(/return \{\s*\.\.\.look,\s*detents,/);
    expect(sheet).toMatch(/\(detents: SheetDetent\[\]\) => \(\{\s*\.\.\.look,\s*detents,/);
    // No sheet or screen sets a list's edges through its options, a sheet's or the navigator's (`scrollEdgeEffects`):
    // each hid them on the list it was handed and never gave them back, and React Native mounts that list again in the
    // next screen that needs one.
    for (const path of ALL) {
      if (path === "src/ui/Sheet.tsx") continue;
      const src = read(path);
      expect({ path, sets: src.includes("scrollableOptions") || /scrollEdgeEffect/i.test(src) }).toEqual({
        path,
        sets: false,
      });
    }
  });

  test("a native view that turns a list's edge off turns it back on", () => {
    // React Native's recycling resets a list's offset and insets, never its edges: the conversation's list, its top edge
    // left off, went as it was to You and Settings, and their rows passed sharp under the title and the clock.
    const hiders = NATIVE.filter((path) => /EdgeEffect\.isHidden = true/.test(read(path)));
    expect(hiders).toEqual(["modules/chat-edge/ios/ChatEdgeModule.swift"]);
    for (const path of hiders) {
      const src = read(path);
      const count = (set: RegExp) => src.match(set)?.length ?? 0;
      expect(count(/EdgeEffect\.isHidden = false/g)).toBeGreaterThanOrEqual(count(/EdgeEffect\.isHidden = true/g));
      // A style of its own (the soft edge under the dock) is given back the same way.
      const styled = count(/EdgeEffect\.style = \.(soft|hard)/g);
      expect(count(/EdgeEffect\.style = \.automatic/g)).toBeGreaterThanOrEqual(styled);
    }
  });

  test("every sheet handed a list is drawn with that look", () => {
    // The sheets a screen opens: each spreads `useSheetProps`, which carries the look.
    const handed = ALL.filter((path) => read(path).includes("scrollableRef={"));
    expect(handed.sort()).toEqual(
      ["src/features/me/AccountPage.tsx", "src/features/shared/SheetHost.tsx", "src/ui/Sheet.tsx"].sort(),
    );
    for (const path of handed) {
      const src = read(path);
      expect(src).toContain("useSheetProps(");
      expect(src).toMatch(/<TrueSheet\s+ref=\{ref\}\s+\{\.\.\.props\}/);
    }
    // The sheets that are routes: their navigators' options are `useRouteSheetOptions`, and their lists are handed
    // through the route's options (`useRouteSheetScrollable`).
    for (const path of ["app/(app)/_layout.tsx", "app/(auth)/_layout.tsx"]) {
      expect(read(path)).toContain("const sheet = useRouteSheetOptions();");
    }
    expect(read("src/ui/Sheet.tsx")).toContain("navigation.setOptions({ scrollableRef: ref } as never);");
  });
});

describe("the covers' bars over their pages", () => {
  test("You opens from your photo at the tab roots' end", () => {
    const pushesYou = ALL.filter((path) => read(path).includes('router.push("/me")'));
    expect(pushesYou).toEqual(["src/features/shared/tabHeader.tsx"]);
  });
});

describe("a screen's own sheets", () => {
  test("a screen that opens sheets holds their host: a route has none above it, and it threw as it opened", () => {
    const screens = ALL.filter((path) => /Screen\.tsx$/.test(path) && read(path).includes("useSheet()"));
    expect(screens).toContain("src/features/channel-sectors/PickSectorScreen.tsx");
    for (const path of screens)
      expect({ path, host: read(path).includes("<SheetHostProvider>") }).toEqual({ path, host: true });
  });
});
