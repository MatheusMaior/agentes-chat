import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { latestFirst } from "../../src/features/chats/logic";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src/features", path), "utf8");

describe("a long home stays light", () => {
  test("the server's times sort as plain text, the latest first, in the order a collation gives them", () => {
    const times = [
      "2026-11-27T09:00:00.000Z",
      "2026-11-28T12:30:00.000Z",
      "2025-12-31T23:59:59.999Z",
      "2026-11-28T12:30:00.000Z",
      "2026-11-28T08:05:10.120Z",
    ];
    expect([...times].sort(latestFirst)).toEqual([...times].sort((a, b) => b.localeCompare(a)));
    expect(latestFirst("2026-11-28T12:30:00.000Z", "2026-11-28T12:30:00.000Z")).toBe(0);
    // Home rows and the inbox: no collation on every change.
    expect(src("chats/logic.ts")).toContain("if (a.at && b.at) return latestFirst(a.at, b.at);");
    const inbox = src("activity/logic.ts");
    expect(inbox).toContain("latestFirst(a.updatedAt, b.updatedAt)");
    expect(inbox).toContain("[...list].sort((a, b) => latestFirst(at(a), at(b)))");
    expect(inbox).not.toContain("localeCompare");
  });
});
