import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Message } from "@agenteschat/client";
import { buildRows, inTimeOrder, keepSameRows, mergeTimeline, replyingKeyOf } from "../../src/features/chat/logic";
import { message } from "./fixtures";

const src = (path: string) => readFileSync(join(import.meta.dir, "../../src", path), "utf8");

const at = (id: string, createdAt: string) => ({ id, createdAt }) as Pick<Message, "id" | "createdAt">;

describe("a conversation's rows are drawn again only for what changed in them", () => {
  test("a prepend or reorder preserves old rows by key, but differently named fields invalidate them", () => {
    const a = { key: "a", above: undefined };
    const b = { key: "b", above: undefined };
    const c = { key: "c", above: undefined };
    const prev = [a, b];
    const moved = keepSameRows(prev, [c, { ...b }, { ...a }]);
    expect(moved[0]).toBe(c);
    expect(moved[1]).toBe(b);
    expect(moved[2]).toBe(a);
    const different = { key: "a", continued: undefined };
    expect(keepSameRows<{ key: string }>(prev, [different, b])[0]).toBe(different);
  });

  test("a thread update replaces its earlier copy and keeps local midnight and grouping boundaries", () => {
    const stamp = (day: number, hour: number, minute: number) => new Date(2026, 10, day, hour, minute).toISOString();
    const a = message({ id: "a", createdAt: stamp(2, 23, 59) });
    const b = message({ id: "b", createdAt: stamp(3, 0, 1) });
    const c = message({ id: "c", createdAt: stamp(3, 0, 4) });
    const d = message({ id: "d", createdAt: stamp(3, 0, 9) });
    const edited = { ...b, body: "updated" };
    const top = [d, b, a];
    const list = mergeTimeline(top, [[c, edited]]);
    expect(list).toEqual([a, edited, c, d]);
    expect(top).toEqual([d, b, a]);
    const rows = buildRows(list);
    expect(rows.map((r) => (r.kind === "day" ? "day" : r.grouped))).toEqual(["day", false, "day", false, true, false]);
    expect(buildRows([...list].reverse())).toEqual(rows);
  });

  test("who replies under which message is one key: an agent's step leaves the map, and the rows, as they were", () => {
    const a = new Map([
      ["m1", ["ada"]],
      ["m2", ["ada", "theo"]],
    ]);
    const b = new Map([
      ["m1", ["ada"]],
      ["m2", ["ada", "theo"]],
    ]);
    expect(replyingKeyOf(a)).toBe(replyingKeyOf(b));
    expect(replyingKeyOf(new Map([["m1", ["ada"]]]))).not.toBe(replyingKeyOf(a));
    expect(replyingKeyOf(new Map())).toBe("");
    const data = src("features/chat/screen/useChatData.ts");
    expect(data).toContain("const NO_REPLYING = new Map<string, string[]>();");
    expect(data).toContain("(isThread ? NO_REPLYING : replyingUnder(live.runs, topIds, linkThreads))");
    expect(data).toContain("const replying = useMemo(() => replyingNow, [replyingKey]);");
    // The list redraws its mounted rows on a version of what they are handed, not on each new `renderItem`.
    const list = src("features/chat/screen/ChatList.tsx");
    expect(list).toContain("const rowsVersion = useVersionOf(renderItem);");
    expect(list).toContain("extraData={rowsVersion}");
    expect(list).not.toContain("extraData={renderItem}");
  });

  test("the messages are put in time order with plain comparisons, and not copied when they already are", () => {
    const sorted = [
      at("a", "2026-11-01T10:00:00.000Z"),
      at("b", "2026-11-01T10:00:00.000Z"),
      at("c", "2026-11-02T09:00:00.000Z"),
    ];
    expect(inTimeOrder(sorted)).toBe(sorted);
    const mixed = [
      at("c", "2026-11-02T09:00:00.000Z"),
      at("b", "2026-11-01T10:00:00.000Z"),
      at("a", "2026-11-01T10:00:00.000Z"),
    ];
    const byLocale = [...mixed].sort((x, y) => x.createdAt.localeCompare(y.createdAt) || x.id.localeCompare(y.id));
    expect(inTimeOrder(mixed).map((m) => m.id)).toEqual(byLocale.map((m) => m.id));
    expect(mixed.map((m) => m.id)).toEqual(["c", "b", "a"]);
    expect(src("features/chat/screen/useChatRows.ts")).not.toContain("localeCompare");
  });
});
