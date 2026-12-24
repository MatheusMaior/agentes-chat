import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

describe("the keyboard comes up only for a tap", () => {
  test.each([
    "features/wiki/WikiWrite.tsx",
    "features/new/NewChannelForm.tsx",
    "features/new/NewScreen.tsx",
    "features/new/NewChatPicker.tsx",
    "features/new/ChatTargets.tsx",
  ])("%s focuses no field as it opens", (file) => {
    const code = src(file);
    expect(code).not.toContain("autoFocus");
    expect(code).not.toMatch(/\.focus\(\);?\s*\}, \[\]\)/);
  });
});
