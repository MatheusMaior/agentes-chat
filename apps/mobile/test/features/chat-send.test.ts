import { describe, expect, test } from "bun:test";
import { insertRef, refQuery } from "../../src/features/chat/mentions";

describe("the @ and # being typed", () => {
  test("found by the same rules in a long draft, looking only at the words before the caret", () => {
    const long = `${"palavra ".repeat(20_000)}oi @ad`;
    expect(refQuery(long, long.length)).toEqual({ start: long.length - 3, query: "ad" });
    const channel = `${"x".repeat(5_000)} veja #en`;
    expect(refQuery(channel, channel.length)).toEqual({ start: channel.length - 3, query: "en", sigil: "#" });
    // A word glued to text far back is no token, and the window's own start is never read as the text's start.
    const glued = `${"y".repeat(500)}@${"a".repeat(30)}`;
    expect(refQuery(glued, glued.length)).toBeNull();
    const far = `@${"b".repeat(200)}`;
    expect(refQuery(far, far.length)).toBeNull();
    // A pick at the far end puts the handle where the token was.
    const token = refQuery(long, long.length);
    expect(token && insertRef(long, token, "ada").text.endsWith("oi @ada ")).toBe(true);
  });

  test("short texts read as before", () => {
    expect(refQuery("@", 1)).toEqual({ start: 0, query: "" });
    expect(refQuery("oi @ad e", 6)).toEqual({ start: 3, query: "ad" });
    expect(refQuery("#eng", 4)).toEqual({ start: 0, query: "eng", sigil: "#" });
    expect(refQuery("a#b", 3)).toBeNull();
  });
});
