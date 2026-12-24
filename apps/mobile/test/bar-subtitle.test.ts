import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/*
 * A pushed screen's title and its line (the step, the board, the plan, who sent a file) stand together in the bar,
 * centred: the navigator's bar has no subtitle, so `PushedHeader` draws both as its title (the navigator's own
 * `headerTitle`), kept clear of the wider side so the bar never pushes them against the back button.
 */
const APP = join(import.meta.dir, "..");
const read = (path: string) => readFileSync(join(APP, path), "utf8");

test("PushedHeader puts nothing in the screen, only its options", () => {
  // The navigator finds a screen's list through the screen's first children (to fold a large title, to turn the bar
  // to glass as the list scrolls under it): a view of the header placed there hid the list from it, and large titles
  // stayed open over the lists.
  const parts = read("src/features/shared/parts.tsx");
  const header = parts.slice(parts.indexOf("function NativeHeader({"), parts.indexOf("const titleSide ="));
  expect(header).toContain("  return <Stack.Screen options={options} />;\n}");
  expect(header.match(/return /g)?.length).toBe(1);
  // In a pane (ADR 0212) the bar is the pane's own, set the same way: still nothing in the screen.
  expect(parts).toContain("return usePane() ? <PaneHeader {...props} /> : <NativeHeader {...props} />;");
  const pane = parts.slice(parts.indexOf("function PaneHeader({"), parts.indexOf("function NativeHeader({"));
  expect(pane).toContain("usePaneHeader({");
  expect(pane).toContain("  return null;\n}");
  expect(pane).not.toContain("Stack.Screen");
});
