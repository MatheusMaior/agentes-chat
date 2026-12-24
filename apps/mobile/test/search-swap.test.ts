import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { durations } from "@agenteschat/tokens";
import { pullWhileSearching, rootOpacity, SEARCH_RISE, searchIn, searchLift, searchOut } from "../src/ui/search-swap";

const APP = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(APP, path), "utf8");

describe("the search at a tab root's foot crossfades with the root's content, in the root's own list", () => {
  test("a list scrolled down goes to its top for the search, and the root's content stays where it was on the screen", () => {
    // The content's top meets the bar's foot at -100 (the drawn title's inset).
    expect(searchIn(-100, -100)).toEqual({ to: -100, shift: 0 });
    // Within half a point of its top it is at its top: it stays.
    expect(searchIn(-99.6, -100)).toEqual({ to: -99.6, shift: 0 });
    expect(searchIn(540, -100)).toEqual({ to: -100, shift: -640 });
    // Wherever it was, a point of the root's content is where it was on the screen: shifted as far as the list moved.
    for (const offset of [-100, -60, 0, 37.5, 900, 12000]) {
      const { to, shift } = searchIn(offset, -100);
      for (const at of [0, 120, 2400]) expect(at + shift - to).toBeCloseTo(at - offset, 6);
    }
  });

  test("leaving, the list goes back to where the root was, and the search's content stays put as it fades", () => {
    expect(searchOut(-100, 540)).toEqual({ to: 540, shift: 640 });
    expect(searchOut(300, 540)).toEqual({ to: 540, shift: 240 });
    for (const offset of [-100, 0, 450]) {
      const { to, shift } = searchOut(offset, 900);
      for (const at of [0, 80, 1600]) expect(at + shift - to).toBeCloseTo(at - offset, 6);
    }
  });

  test("a short crossfade: in on the theme's arrival rising a few points, out a little faster; Reduce Motion only fades", () => {
    expect(SEARCH_RISE).toBeGreaterThan(0);
    expect(SEARCH_RISE).toBeLessThanOrEqual(8);
    expect([rootOpacity(0), rootOpacity(0.5), rootOpacity(1)]).toEqual([1, 0.5, 0]);
    expect([searchLift(0, SEARCH_RISE), searchLift(1, SEARCH_RISE)]).toEqual([SEARCH_RISE, 0]);
    // Reduce Motion: no rise, the fade alone.
    expect([searchLift(0, 0), searchLift(0.4, 0), searchLift(1, 0)]).toEqual([0, 0, 0]);
    // About 200 ms in, about 150 ms out.
    expect(durations.base).toBeGreaterThanOrEqual(160);
    expect(durations.base).toBeLessThanOrEqual(220);
    expect(durations.fast).toBeGreaterThanOrEqual(120);
    expect(durations.fast).toBeLessThan(durations.base);
    const swap = read("src/ui/SearchSwap.tsx");
    expect(swap).toContain("const SEARCH_IN = { duration: motion.base, easing: motion.easeOut };");
    expect(swap).toContain("const SEARCH_OUT = { duration: motion.fast, easing: motion.easeOut };");
    expect(swap).toContain("k.set(withTiming(1, SEARCH_IN));");
    expect(swap).toContain("k.set(withTiming(0, SEARCH_OUT));");
    expect(swap).toContain("const rise = reduced ? 0 : SEARCH_RISE;");
    expect(swap).toContain("opacity: rootOpacity(k.get()),");
    expect(swap).toContain("opacity: k.get(),");
    expect(swap).toContain("transform: [{ translateY: searchShift.get() + searchLift(k.get(), rise) }],");
  });

  test("the list keeps its refresh control while the search is on, so neither content is remounted as it comes or goes", () => {
    // React Native's ScrollView on iOS renders `{refreshControl}{contentContainer}`, or `{contentContainer}` alone with
    // no refresh control: React matches the unkeyed content by its place, so it keeps its identity (the root's list,
    // where it was scrolled, the swap itself) only while the refresh control's presence holds.
    const children = (control: unknown) => (control === undefined ? ["content"] : ["refresh control", "content"]);
    const own = { refreshing: false, onRefresh: () => {} };
    const search = { refreshing: true, onRefresh: () => {} };
    for (const root of [own, undefined]) expect(children(pullWhileSearching(root, search))).toEqual(children(root));
    // A pull while the search's content is in view asks for the search's results; a root with no pull gets none.
    expect(pullWhileSearching(own, search)).toBe(search);
    expect(pullWhileSearching(undefined, search)).toBeUndefined();
    const shell = read("src/ui/LargeTitleScreen.tsx");
    expect(shell).toContain("pull: pullWhileSearching(base.pull, slot.pull)");
    expect(shell).not.toContain("pull: undefined");
    expect(shell).not.toMatch(/const pull\b/);
    // Each screen's refresh control hangs on its pull alone, never on the search.
    const controls = [...shell.matchAll(/refreshControl=\{([\s\S]*?) : undefined\s*\}/g)].map((m) =>
      (m[1] ?? "").trim(),
    );
    expect(controls).toHaveLength(2);
    for (const control of controls) {
      expect(control.startsWith("pull ?")).toBe(true);
      expect(control).not.toMatch(/searching|slot|active/);
    }
  });
});
