import { expect, test } from "bun:test";
import { ARGUMENT_MAX_BYTES, splitInstructions, withRestOfInstructions } from "../src/argument-limit";

const quoted = (text: string) => Buffer.byteLength(JSON.stringify(text));

test("instructions that fit in one argument stay whole, and the prompt is only the prompt", () => {
  expect(splitInstructions("  You are Dev.\n")).toEqual({ head: "You are Dev.", rest: "" });
  expect(withRestOfInstructions("", "hi")).toBe("hi");
  const most = "x".repeat(ARGUMENT_MAX_BYTES - 2);
  expect(splitInstructions(most)).toEqual({ head: most, rest: "" });
  expect(splitInstructions(`${most}x`).rest).toBe("x");
});

test("longer ones are cut by the bytes they take quoted, where a paragraph or a line ends, with nothing lost", () => {
  // A line break and a quote take two bytes quoted, an accent two, an emoji four.
  for (const unit of ["Olá, você: não.\n", 'say "yes"\n', "🙂🙂🙂\n", "word word\n\n"]) {
    const text = unit.repeat(20_000).trim();
    const { head, rest } = splitInstructions(text);
    expect(quoted(head)).toBeLessThanOrEqual(ARGUMENT_MAX_BYTES);
    expect(quoted(head)).toBeGreaterThan(ARGUMENT_MAX_BYTES - 100);
    const gap = unit.slice(unit.trimEnd().length);
    expect(`${head}${gap}${rest}`).toBe(text);
  }
});

test("a single endless line is cut between characters, never through one", () => {
  const text = "🙂".repeat(60_000);
  const { head, rest } = splitInstructions(text);
  expect(quoted(head)).toBeLessThanOrEqual(ARGUMENT_MAX_BYTES);
  expect(head + rest).toBe(text);
  // Half an emoji would come back from UTF-8 as another character.
  for (const part of [head, rest]) expect(Buffer.from(part).toString()).toBe(part);
});
