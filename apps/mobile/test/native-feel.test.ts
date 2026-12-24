import { describe, expect, test } from "bun:test";
import { sfSymbolOf } from "../src/ui/icons.sf";

describe("the system's symbols", () => {
  test("a tile takes the filled symbol where the system has one, the line one where it doesn't", () => {
    expect(sfSymbolOf("bell")).toBe("bell");
    expect(sfSymbolOf("bell", true)).toBe("bell.fill");
    expect(sfSymbolOf("globe", true)).toBe("globe");
    expect(sfSymbolOf("agent", true)).toBeNull();
  });
});
