import { expect, test } from "bun:test";
import { diffWords } from "../src/diff";

const marked = (before: string, after: string) =>
  diffWords(before, after)
    .map((l) => (l.kind === "add" ? `[+${l.text}]` : l.kind === "del" ? `[-${l.text}]` : l.text))
    .join("");

test("marks the words that changed, a rewritten phrase as one run", () => {
  expect(marked("We start on Monday.", "We start on Tuesday.")).toBe("We start on [-Monday][+Tuesday].");
  expect(marked("send the old draft now", "send a new version now")).toBe("send [-the old draft][+a new version] now");
  expect(marked("Tell Ana", "Tell Ana and João")).toBe("Tell Ana [+and João]");
  expect(marked("Tell Ana and João", "Tell Ana")).toBe("Tell Ana[- and João]");
  expect(marked("same", "same")).toBe("same");
  expect(marked("", "new")).toBe("[+new]");
});

test("a line break alone marks nothing, and the text after a change is always whole", () => {
  expect(marked("one two", "one\n\ntwo")).toBe("one\n\ntwo");
  for (const [before, after] of [
    ["a b c d", "a x c y d"],
    ["one  two three", "three two  one"],
    ["第一版は月曜日です", "第一版は火曜日です"],
  ] as const)
    expect(
      diffWords(before, after)
        .filter((l) => l.kind !== "del")
        .map((l) => l.text)
        .join(""),
    ).toBe(after);
});

test("two long texts with nothing in common come back at once, whole", () => {
  const before = Array.from({ length: 4000 }, (_, i) => `a${i}`).join(" ");
  const after = Array.from({ length: 4000 }, (_, i) => `b${i}`).join(" ");
  const started = performance.now();
  expect(diffWords(before, after).map((l) => l.kind)).toEqual(["del", "add"]);
  expect(performance.now() - started).toBeLessThan(1000);
});
