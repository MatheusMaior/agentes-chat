import { describe, expect, test } from "bun:test";
import { replyWidgetsOf } from "../src/lib/reply-widgets";

describe("a reply's widgets (ADR 0324 §6)", () => {
  test("each keeps the size it was made at, the room the reply holds while it loads", () => {
    const refs = replyWidgetsOf({
      widgets: [
        { id: "w1", dashboardId: "d1", w: 4, h: 3 },
        { id: "w2", dashboardId: "d1", w: 2, h: 2 },
        { id: "w3", dashboardId: "d1", w: 8, h: 4 },
      ],
    });
    expect(refs.map((r) => [r.id, r.w, r.h])).toEqual([
      ["w1", 4, 3],
      ["w2", 2, 2],
      ["w3", 8, 4],
    ]);
  });

  test("a reply that says no size, or one off the board's, reads as a size the board has", () => {
    const refs = replyWidgetsOf({
      widgets: [
        { id: "old", dashboardId: "d1" },
        { id: "odd", dashboardId: "d1", w: 3, h: 9 },
        { id: "words", dashboardId: "d1", w: "4", h: "3" },
      ],
    });
    expect(refs.map((r) => [r.id, r.w, r.h])).toEqual([
      ["old", 4, 2],
      ["odd", 4, 4],
      ["words", 4, 2],
    ]);
  });

  test("ids only once, the ones without both ids left out, at most four", () => {
    const refs = replyWidgetsOf({
      widgets: [
        { id: "a", dashboardId: "d" },
        { id: "a", dashboardId: "d" },
        { id: "b" },
        null,
        "c",
        { id: "c", dashboardId: "d" },
        { id: "d", dashboardId: "d" },
        { id: "e", dashboardId: "d" },
        { id: "f", dashboardId: "d" },
      ],
    });
    expect(refs.map((r) => r.id)).toEqual(["a", "c", "d", "e"]);
    expect(replyWidgetsOf(null)).toEqual([]);
    expect(replyWidgetsOf({ widgets: "w1" })).toEqual([]);
  });
});
