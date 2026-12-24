import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { composerLift } from "../src/features/chat/dock-height";
import { appColors } from "../src/ui/palette";
import { onAnchors, publishAnchor, publishedAnchors, snackbarFloor, type ToastAnchor } from "../src/ui/toast-anchors";

const src = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");
/** A piece of a file, from where `start` is to where `end` is after it. */
const between = (source: string, start: string, end: string) => {
  const from = source.indexOf(start);
  expect(from).toBeGreaterThan(-1);
  const to = source.indexOf(end, from + start.length);
  expect(to).toBeGreaterThan(from);
  return source.slice(from, to);
};

/** WCAG contrast of two "#rrggbb". */
function contrast(a: string, b: string) {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    }) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

describe("Android's toast is Material 3's snackbar", () => {
  const toast = src("ui/Toast.tsx");

  test("the bottom's chrome publishes itself and each takes its own back; the list read stays the same until one comes or goes", () => {
    const anchor = between(toast, "export function useToastAnchor(", "\n}\n");
    expect(anchor).toContain("if (!ANDROID || height === undefined) return;");
    expect(anchor).toContain("return publishAnchor({ height, ridesKeyboard: rides, keyboardLift: lift });");
    expect(anchor).toContain("}, [height, rides, lift]);");
    expect(toast).not.toContain("latestAnchor");
    expect(toast).not.toContain("topAnchor");
    const anchors = src("ui/toast-anchors.ts");
    expect(anchors).toMatch(
      /export interface ToastAnchor \{\s*height: number;\s*ridesKeyboard\?: boolean;\s*keyboardLift\?: number;\s*\}/,
    );

    let heard = 0;
    const stop = onAnchors(() => {
      heard += 1;
    });
    const before = publishedAnchors();
    // Read twice with nothing new: the same list, so `useSyncExternalStore` keeps its snapshot.
    expect(publishedAnchors()).toBe(before);
    const tab: ToastAnchor = { height: 128 };
    const takeTabBack = publishAnchor(tab);
    // Two alike are two publishes: each takes only its own back.
    const takeTwinBack = publishAnchor(tab);
    const both = publishedAnchors();
    expect(both).not.toBe(before);
    expect(publishedAnchors()).toBe(both);
    expect(both.length).toBe(before.length + 2);
    expect(heard).toBe(2);
    takeTwinBack();
    expect(publishedAnchors().length).toBe(before.length + 1);
    expect(publishedAnchors()).toContainEqual(tab);
    // Taken back twice, the second time changes nothing and tells no one.
    takeTwinBack();
    expect(heard).toBe(3);
    takeTabBack();
    expect(publishedAnchors()).toEqual(before);
    expect(heard).toBe(4);
    stop();
    publishAnchor(tab)();
    expect(heard).toBe(4);
  });

  test("with the keyboard up the snackbar keeps over the keyboard itself: edge to edge its height reaches from the window's edge", () => {
    const navigation = 48;
    // Nothing published: over the system's navigation, then over the keyboard (whose height has the navigation under
    // it already), not the navigation's height over the keyboard's.
    expect(snackbarFloor([], 0, 0, navigation)).toBe(48);
    expect(snackbarFloor([], -330, 1, navigation)).toBe(330);
    // The create action lives in the top bar. The tab strip alone leaves 80 above navigation.
    const tabs: ToastAnchor = { height: 80 + navigation };
    expect(snackbarFloor([tabs], 0, 0, navigation)).toBe(128);
    const panel: ToastAnchor = { height: tabs.height + 72 };
    expect(snackbarFloor([tabs, panel], 0, 0, navigation)).toBe(200);
    expect(snackbarFloor([tabs, panel], -330, 1, navigation)).toBe(330);
    // A short keyboard still leaves the top of a fixed panel visible.
    expect(snackbarFloor([tabs, panel], -150, 0.5, navigation)).toBe(200);
  });

  test("a riding bar's snackbar rises as the bar does: the keyboard's height less its sticky view's offset", () => {
    const navigation = 48;
    // A phone's conversation over three-button navigation: the box (its 6, the field's 49, its bottom padding of 48),
    // its sticky view's `lift` that bottom padding less the 8 kept over the keys.
    const box: ToastAnchor = { height: 6 + 49 + 48, ridesKeyboard: true, keyboardLift: 48 - 8 };
    expect(snackbarFloor([box], 0, 0, navigation)).toBe(103);
    expect(snackbarFloor([box], -330, 1, navigation)).toBe(103 + 330 - 40);
    // On its way in, as the conversation reads its own dock's rise.
    for (const [keyboard, progress] of [
      [-165, 0.5],
      [-33, 0.1],
      [-330, 1],
    ] as const)
      expect(snackbarFloor([box], keyboard, progress, navigation)).toBe(
        box.height + composerLift(keyboard, progress, 40),
      );
    // A bar a keyboard's padding raises (no offset) rises by the keyboard's whole height.
    const padded: ToastAnchor = { height: 112, ridesKeyboard: true };
    expect(snackbarFloor([padded], -330, 1, navigation)).toBe(112 + 330);
    // An offset is a riding bar's alone: one that doesn't ride stays where the keyboard covers it.
    expect(snackbarFloor([{ height: 112, keyboardLift: 48 }], -330, 1, navigation)).toBe(330);
  });

  test("a composer rises above a taller fixed panel as the keyboard comes up", () => {
    // In a wide window, both panes publish above the tab bar. Only the composer follows the keyboard.
    const navigation = 48;
    const below = 80 + navigation;
    const panel: ToastAnchor = { height: below + 72 };
    const composer: ToastAnchor = { height: 65 + below, ridesKeyboard: true, keyboardLift: 2 + below };
    expect(snackbarFloor([panel, composer], 0, 0, navigation)).toBe(200);
    expect(snackbarFloor([panel, composer], -330, 1, navigation)).toBe(65 + below + 330 - (2 + below));
    // Whichever came first.
    expect(snackbarFloor([composer, panel], -330, 1, navigation)).toBe(
      snackbarFloor([panel, composer], -330, 1, navigation),
    );
    expect(snackbarFloor([composer, panel], 0, 0, navigation)).toBe(200);
  });

  test("its colors are the inverse roles: the ink, the page's color, the accent that reads on it (4.5:1 at least)", () => {
    const colors = between(toast, "function useSnackbarColors(", "\n}\n");
    expect(colors).toContain('surface: scheme === "dark" ? colors.ink : colors.ink2,');
    expect(colors).toContain("words: colors.bg,");
    expect(colors).toContain('action: scheme === "dark" ? inside.agent : colors.agent2,');
    expect(colors).toContain("const inside = withAccent(appColors(other), other, skyAccent());");
    const light = appColors("light");
    const dark = appColors("dark");
    expect(contrast(light.agent2, light.ink2)).toBeGreaterThan(4.5);
    expect(contrast(light.agent, dark.ink)).toBeGreaterThan(4.5);
    expect(contrast(light.bg, light.ink2)).toBeGreaterThan(4.5);
    expect(contrast(dark.bg, dark.ink)).toBeGreaterThan(4.5);
  });
});

describe("Android's bot check rises as a modal bottom sheet", () => {
  const check = src("features/auth/HumanCheck.tsx");
  const android = between(check, "function AndroidCheckSheet(", "\nconst ACTIVATE");

  test("one WebView hidden or open on both systems: only styles change, never a new page", () => {
    expect(check).toMatch(
      /<AndroidCheckSheet open=\{open\} onCancel=\{stop\}>\s*\{turnstile\}\s*<\/AndroidCheckSheet>/,
    );
    expect(check.match(/\{turnstile\}/g)?.length).toBe(2);
    expect(check.match(/<WebView\s/g)?.length).toBe(1);
    expect(android).toMatch(/\{children\}\s*\{open \? <Button variant="secondary" wide/);
    // Hidden, the one-pixel view isn't moved, and it is drawn only once it is below the edge.
    expect(android).toContain(
      "const slide = useAnimatedStyle(() => ({ opacity: shown.get(), transform: [{ translateY: y.get() }] }));",
    );
    expect(android).toMatch(/if \(!open\) \{\s*shown\.set\(0\);\s*y\.set\(0\);/);
  });
});
