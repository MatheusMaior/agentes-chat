import { expect, test } from "bun:test";
import { plainLines, stripInvisible } from "../src/email/inert";

/** The words of an email as the person who approves it sees them, and as they then leave. */

test("nothing hidden stays in it", () => {
  const tag = "\u{e0041}";
  for (const [typed, seen] of [
    [`We open${tag} at\u200b nine\u202e.\u2069`, "We open at nine."],
    ["中\u200d文\u200c字", "中文字"],
    ["か\u200dな", "かな"],
    ["a\u200db", "ab"],
    ["one\u0007two\ue000\u{10ffff}\ud800", "onetwo"],
    ["see\ufe0f this", "see this"],
    [`Z${"\u0336".repeat(50)}`, `Z${"\u0336".repeat(4)}`],
  ] as const)
    expect(plainLines(typed), JSON.stringify(typed)).toBe(seen);
});

test("nothing is pushed out of sight by spaces or empty lines, and its lines stay", () => {
  expect(plainLines("Hello,\r\n\r\nWe open\rat nine.\u2028Ada\u2029\v!")).toBe("Hello,\n\nWe open\nat nine.\nAda\n\n!");
  expect(plainLines(`Hello.${"\n \u00a0".repeat(60)}\nSent.`)).toBe("Hello.\n\n\nSent.");
  expect(plainLines(`One${" ".repeat(400)}two\u2800\u2800\u3000\ufffcthree \t`)).toBe("One two three");
  expect(plainLines(`- one\n  - two\n${" ".repeat(90)}three`)).toBe(`- one\n  - two\n${" ".repeat(16)}three`);
});

test("what writing needs stays as it was typed", () => {
  for (const text of [
    "می\u200cخواهم",
    "क्\u200dष",
    "\u{1f468}\u200d\u{1f469}\u200d\u{1f467}",
    "\u2764\ufe0f",
    "Olá, João.\n\n  1. Pão\n  2. Café\n\n\nAté já",
  ])
    expect(plainLines(text), text).toBe(text);
});

test("it changes nothing the second time", () => {
  const text = `\u00a0\u00a0A\u200d\u200c \ufe0f\u200d\u{1f469}\u200d${"\u0301".repeat(9)}\u200d क\u200d\n\n\t\n\n\nB\u0085\u2800C`;
  expect(plainLines(plainLines(text))).toBe(plainLines(text));
  expect(stripInvisible("ada\u200d@example.com")).toBe("ada@example.com");
});
