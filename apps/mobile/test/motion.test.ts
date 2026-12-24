import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const UI = join(import.meta.dir, "../src/ui");
const ui = (file: string) => readFileSync(join(UI, file), "utf8");

test("the kit keeps no copy of the curve (the composer is drawn elsewhere)", () => {
  const kit = readdirSync(UI).filter((f) => /\.tsx?$/.test(f) && f !== "Composer.tsx" && f !== "theme.tsx");
  const copies = kit.filter((f) => ui(f).includes("Easing.bezier(0.23, 1, 0.32, 1)"));
  expect(copies).toEqual([]);
  expect(ui("PressScale.tsx")).toContain("export const PRESS_IN = { duration: 120, easing: motion.easeOut };");
  expect(ui("Toggle.tsx")).toContain("const SWITCH = { duration: 160, easing: motion.easeOut };");
});
