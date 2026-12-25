import { describe, expect, test } from "bun:test";
import type { CodingFile, CodingStep, SentNote } from "@agenteschat/client";
import { parsePatch } from "@agenteschat/client/lib/artifacts";
import { codingChangeHref, codingSessionHref } from "../../src/features/coding/logic";
import { changeRows, nextFile, shownFiles } from "../../src/features/coding/session/flow";
import { stretchAt, TRACE_STEP, tracePlan } from "../../src/features/coding/session/trace-cells";

const step = (position: number, over: Partial<CodingStep> = {}): CodingStep => ({
  position,
  kind: "read",
  status: "done",
  label: "",
  change: null,
  body: null,
  additions: 0,
  deletions: 0,
  at: new Date(Date.UTC(2026, 11, 24, 9, 0, position)).toISOString(),
  ...over,
});
const steps = (n: number) => Array.from({ length: n }, (_, i) => step(i + 1));

describe("a session's trace on the phone", () => {
  test("work of days still fits the card, and every step stays within a finger's reach", () => {
    const { columns, squares } = tracePlan(steps(3000), 320);
    expect(columns.length * TRACE_STEP).toBeLessThanOrEqual(320 + TRACE_STEP);
    expect(Math.max(...squares.map((s) => s.x))).toBeLessThan(320);
    expect(columns.flatMap((c) => c?.steps ?? [])).toHaveLength(3000);
  });

  test("only the moment at work moves, and a question takes a column after it", () => {
    const working = tracePlan(steps(4), 320, { live: true });
    expect(working.now?.x).toBe((working.columns.length - 1) * TRACE_STEP);
    expect(working.squares.some((s) => s.x === working.now?.x)).toBe(false);
    const asking = tracePlan(steps(4), 320, { asking: true });
    expect(asking.now).toMatchObject({ x: asking.columns.length * TRACE_STEP, key: "ask" });
    expect(tracePlan(steps(4), 320).now).toBeNull();
  });

  test("a finger past the end or before the start still finds the nearest moment", () => {
    const { columns } = tracePlan(steps(4), 320);
    expect(stretchAt(columns, -40)?.steps[0]?.position).toBe(1);
    expect(stretchAt(columns, 900)?.steps.at(-1)?.position).toBe(4);
    expect(stretchAt([], 10)).toBeNull();
  });
});

describe("what a session changed", () => {
  const file = (path: string): CodingFile => ({ path, change: "edit", additions: 1, deletions: 0 });
  const many = Array.from({ length: 24 }, (_, i) => file(`src/${i}.ts`));

  test("a long list shows its first files and counts the rest, a short one shows whole", () => {
    expect(shownFiles(many.slice(0, 8), 8, false)).toMatchObject({ more: 0, shown: { length: 8 } });
    expect(shownFiles(many, 30, false)).toMatchObject({ more: 24, shown: { length: 6 } });
    expect(shownFiles(many, 30, true).shown).toHaveLength(24);
  });

  test("the last file leads nowhere, and one that left the list doesn't lead to the first", () => {
    expect(nextFile(many, "src/0.ts")?.path).toBe("src/1.ts");
    expect(nextFile(many, "src/23.ts")).toBeNull();
    expect(nextFile(many, "src/gone.ts")).toBeNull();
  });

  test("a comment stays under its line, and one whose line is gone is kept at the end", () => {
    const lines = parsePatch("@@ -1,2 +1,2 @@\n a\n-b\n+c\n@@ -9,1 +9,1 @@\n z");
    const note = (key: string, line: number): SentNote => ({ key, path: "a.ts", line, text: key, done: true });
    const rows = changeRows(lines, [note("away", 40), note("here", 2)]);
    expect(rows.map((r) => (r.kind === "note" ? `${r.note.key}:${r.away}` : r.kind))).toEqual([
      "line",
      "line",
      "line",
      "here:false",
      "gap",
      "line",
      "away:true",
    ]);
  });
});

test("a session opened from a closed conversation stays to look at only, down to its files", () => {
  const thread = { channelId: "eng", rootId: "m1" };
  expect(codingSessionHref("s1")).toBe("/session/s1");
  expect(codingSessionHref("s1", { at: 0, readOnly: true, thread })).toBe(
    "/session/s1?at=0&still=1&channel=eng&thread=m1",
  );
  expect(codingChangeHref("s1", "src/a b&c.ts", true)).toBe("/session/s1/file?path=src%2Fa%20b%26c.ts&still=1");
});
