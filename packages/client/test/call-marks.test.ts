import { describe, expect, test } from "bun:test";
import { fakeSfuServer, MARK_SCENARIOS } from "../src/calls/testing";
import { marksOf, NO_MARKS } from "../src/lib/call-room";

describe("a call's marks", () => {
  test.each(MARK_SCENARIOS)("$name", (s) => {
    expect(marksOf(s.sfu)).toEqual(s.shows);
  });

  test("my own raised hand reads back as when it went up", async () => {
    const at = 1_765_000_000_123;
    const server = fakeSfuServer();
    const up = await server.media({ op: "state", sessionId: "s1", mic: true, camera: false, screen: false, hand: at });
    expect(up.op === "state" && marksOf(up.marks?.[server.me]).hand).toBe(at);
    const down = await server.media({
      op: "state",
      sessionId: "s1",
      mic: true,
      camera: false,
      screen: false,
      hand: null,
    });
    expect(down.op === "state" && marksOf(down.marks?.[server.me]).hand).toBeNull();
  });
});

test("marks that make no sense are the defaults", () => {
  expect(marksOf(null)).toEqual(NO_MARKS);
  expect(marksOf("quiet")).toEqual(NO_MARKS);
  expect(marksOf({ hand: -5, quiet: "yes", screen: 1, camera: "off", scene: "../etc" })).toEqual(NO_MARKS);
});
