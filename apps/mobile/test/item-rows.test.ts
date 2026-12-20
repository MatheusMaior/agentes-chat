import { describe, expect, test } from "bun:test";
import { itemRowEdges } from "../src/ui/item-rows";

describe("an item list's rows", () => {
  test("a hairline over every row but the first, 8 around the words inside the list, none at its ends", () => {
    const edges = [0, 1, 2].map((i) => itemRowEdges(i, 3, "line", 0.5));
    expect(edges).toEqual([
      { paddingTop: 0, paddingBottom: 8 },
      { paddingTop: 8, paddingBottom: 8, borderTopWidth: 0.5, borderTopColor: "line" },
      { paddingTop: 8, paddingBottom: 0, borderTopWidth: 0.5, borderTopColor: "line" },
    ]);
    expect(itemRowEdges(0, 1, "line", 0.5)).toEqual({ paddingTop: 0, paddingBottom: 0 });
  });
});
