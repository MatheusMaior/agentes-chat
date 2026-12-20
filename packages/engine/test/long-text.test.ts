import { expect, test } from "bun:test";
import { hasContact, unaskedDestination } from "../src/outside";
import { isSentinelOnly } from "../src/reply-policy";
import { readDecision } from "../src/right-hand-approvals";
import { cliWords } from "../src/runs";
import { appendToSection } from "../src/wiki";

const blank = "\t".repeat(100_000);

test("a wiki section under a very long heading line is found in linear time", () => {
  const body = `# Notes\nfirst\n# a${blank}a\nsecond`;
  const started = performance.now();
  expect(appendToSection(body, "more", "Notes")).toBe(`# Notes\nfirst\n\nmore\n\n# a${blank}a\nsecond`);
  expect(performance.now() - started).toBeLessThan(1000);
});

test("long texts without an address, a sentinel or an answer are read in linear time", () => {
  const started = performance.now();
  expect(hasContact("%".repeat(100_000))).toBe(false);
  expect(hasContact(`x@${"a.".repeat(50_000)}1`)).toBe(false);
  expect(unaskedDestination(`x@${"a.".repeat(50_000)}1`, "%".repeat(100_000))).toBeNull();
  expect(isSentinelOnly(`a${blank}a`)).toBe(false);
  expect(readDecision("{{".repeat(50_000)).decision).toBe("pass");
  const ended = "Claude Code ended without an answer (exit ";
  cliWords({ code: "claude_failed", message: ended.repeat(3_000) });
  expect(performance.now() - started).toBeLessThan(1000);
});

test("addresses still read as before", () => {
  expect(hasContact("write to ana@example.com")).toBe(true);
  expect(unaskedDestination("send it to ana@example.com", "my address is ana@example.com")).toBeNull();
  expect(readDecision('Sure! {"decision":"approve","reason":"ok"} done')).toEqual({
    decision: "approve",
    reason: "ok",
  });
});
