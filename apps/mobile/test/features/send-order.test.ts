import { describe, expect, test } from "bun:test";
import type { Message } from "@agenteschat/client";
import { upsertMessage } from "@agenteschat/client/lib/timeline";
import { buildRows, dayInView, inTimeOrder } from "../../src/features/chat/logic";
import { datedBehind } from "../../src/features/chat/send-order";
import { message } from "./fixtures";

const ids = (list: Message[] | undefined) => (list ?? []).map((m) => m.id);
/** A copy of mine on its way, as the send writes it (`local-<clientId>`). */
const mine = (clientId: string, createdAt: string) =>
  message({ id: `local-${clientId}`, clientId, local: "pending", createdAt });
/** A copy written again: dated now, as the send's optimistic write does when its request goes. */
const redated = (list: Message[], m: Message, createdAt: string) =>
  upsertMessage(
    list.filter((x) => x.id !== m.id),
    { ...m, createdAt },
  );

describe("what I send while my files go up", () => {
  const before = message({ id: "s1", createdAt: "2026-11-16T09:59:00.000Z" });

  test("stays under them when they go, here as on the server", () => {
    const files = mine("f", "2026-11-16T10:00:00.000Z");
    const text = mine("t", "2026-11-16T10:00:02.000Z");
    let list = upsertMessage(upsertMessage([before], files), text);
    expect(ids(list)).toEqual(["s1", "local-f", "local-t"]);
    // The files are up: their copy is written again as their request goes, dated then, after the text's.
    const going = { ...files, createdAt: "2026-11-16T10:00:09.000Z" };
    list = redated(list, files, going.createdAt);
    expect(ids(list)).toEqual(["s1", "local-t", "local-f"]);
    // The text waiting behind them is dated right after them: the order it was sent in holds.
    list = datedBehind(list, going, ["t"]) ?? [];
    expect(ids(list)).toEqual(["s1", "local-f", "local-t"]);
    // Their server copy sorts before everything still on its way, whatever the two clocks say.
    const sent = message({ id: "s2", clientId: "f", createdAt: "2026-11-16T10:00:30.000Z" });
    list = upsertMessage(
      list.filter((m) => m.id !== "local-f"),
      sent,
    );
    expect(ids(list)).toEqual(["s1", "s2", "local-t"]);
  });

  test("several waiting keep the order they were sent in, and nothing else moves", () => {
    const files = mine("f", "2026-11-16T10:00:00.000Z");
    const a = mine("a", "2026-11-16T10:00:01.000Z");
    const b = mine("b", "2026-11-16T10:00:02.000Z");
    const going = { ...files, createdAt: "2026-11-16T10:00:09.000Z" };
    let list = redated(upsertMessage(upsertMessage(upsertMessage([before], files), a), b), files, going.createdAt);
    list = datedBehind(list, going, ["a", "b"]) ?? [];
    expect(ids(list)).toEqual(["s1", "local-f", "local-a", "local-b"]);
    expect(list.find((m) => m.id === "s1")).toBe(before);
    // Nothing waiting: the very same list.
    expect(datedBehind(list, going, [])).toBe(list);
  });

  test("one the server has, by its later clock, stays over mine still on their way in the rows too", () => {
    const sent = message({ id: "s2", clientId: "a", createdAt: "2026-11-16T10:00:30.000Z" });
    const waiting = mine("b", "2026-11-16T10:00:01.000Z");
    expect(ids(inTimeOrder([sent, waiting]))).toEqual(["s2", "local-b"]);
  });

  test("in every look, one on its way stands in the day and the group of what is above it", () => {
    const noon = (day: number, minute = 0) => new Date(2026, 10, day, 12, minute).toISOString();
    const old = message({ id: "old", createdAt: noon(15) });
    const today = message({ id: "today", createdAt: noon(16, 10) });
    for (const style of ["bubbles", "compact", "left", "comfortable"] as const) {
      const rows = (list: Message[]) => buildRows(list, undefined, style);
      // A recording waiting since the day before: no second line of that day under today's.
      const night = rows([old, today, mine("night", noon(15, 40))]);
      expect(night.map((r) => (r.kind === "day" ? "day" : r.message.id))).toEqual([
        "day",
        "old",
        "day",
        "today",
        "local-night",
      ]);
      expect(new Set(night.map((r) => r.key)).size).toBe(night.length);
      // Alone at the top while the list scrolls, it floats today's date too.
      expect(dayInView(night.map((item, index) => ({ index, item })).slice(-1))).toBe(noon(16, 10));
      // Two that waited: the second stands under the first, not back in the day it was said.
      const two = rows([old, today, mine("one", noon(15, 40)), mine("two", noon(15, 41))]);
      expect(two.slice(-2).map((r) => r.kind === "message" && [r.message.id, r.grouped])).toEqual([
        ["local-one", true],
        ["local-two", true],
      ]);
      // Under yesterday's last one, what I send today opens today at once.
      const next = rows([old, mine("next", noon(16))]);
      expect(next.map((r) => (r.kind === "day" ? r.iso : r.message.id))).toEqual([
        noon(15),
        "old",
        noon(16),
        "local-next",
      ]);
      // The server's clock is ahead of the phone's: two sent one after the other are one turn at once.
      const quick = rows([today, mine("quick", noon(16, 9))]);
      expect(quick.at(-1)).toMatchObject({ kind: "message", grouped: true });
    }
  });
});
