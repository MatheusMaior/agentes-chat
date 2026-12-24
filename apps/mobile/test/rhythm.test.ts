import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
// React Native as the tests run it (iOS), mocked before the rhythm loads: `TOUCH` is the running system's.
import "./app-state";

const { SPACE, TOUCH_OF } = await import("../src/ui/rhythm");
const { MATERIAL_PANE_BAR } = await import("../src/ui/pane-bar");

const SRC = join(import.meta.dir, "../src");
const source = (file: string) => readFileSync(new URL(`../src/ui/${file}`, import.meta.url), "utf8");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.tsx?$/.test(name) ? [path] : [];
  });

test("nothing sizes a button of its own past the kit's sizes", () => {
  const sized = files(SRC).filter((f) => /<(Button|HoldButton)\b[^>]*\bminHeight/.test(readFileSync(f, "utf8")));
  expect(sized.map((f) => relative(SRC, f))).toEqual([]);
});

test("Android's pane bar sizes its title by its icon buttons' real width: the finger's target they are laid out in", () => {
  // pane-bar.ts stays pure (no React Native), so its 48 is a number of its own: held to Android's target, which
  // `IconButton` lays a bar's buttons out in there (`ICON_BUTTON_SIZE`). If either moved, the pane's title math would
  // drift from the buttons beside it.
  expect<number>(MATERIAL_PANE_BAR.button).toBe(TOUCH_OF.android);
  expect(source("IconButton.tsx")).toContain("export const ICON_BUTTON_SIZE = ANDROID ? TOUCH : CIRCLE;");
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
