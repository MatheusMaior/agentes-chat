import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");
/** A function's text, from its signature to the next top-level declaration. */
const body = (source: string, start: string, end: string) => {
  const from = source.indexOf(start);
  expect(from).toBeGreaterThan(-1);
  return source.slice(from, source.indexOf(end, from + start.length));
};

describe("the kit on Android and iOS alike", () => {
  test("a leading bar button on Android stands where the system's back does, and its whole 48 takes the finger", () => {
    const bar = src("ui/headerActions.tsx");
    expect(bar).toContain("navigation: { marginStart: -12 },");
    // Pulled 12 out of the bar's leading view: React Native drops a touch outside a group that clips its children, so
    // the view the native header holds it in must not.
    const screens = src("../../../patches/react-native-screens@4.30.0.patch");
    const subview = body(screens, "rnscreens/ScreenStackHeaderSubview.kt b/", "diff --git");
    expect(subview).toContain("+        clipChildren = false");
  });
});
