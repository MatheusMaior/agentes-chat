import { expect, test } from "bun:test";
import { chatScreenSource } from "./chat-screen-source";

/** The text from `from` up to `to`. */
const between = (text: string, from: string, to: string) => {
  const at = text.indexOf(from);
  expect(at).toBeGreaterThanOrEqual(0);
  return text.slice(at, text.indexOf(to, at + from.length));
};

test("the '+' asks whether a picture is copied before it opens, so its tiles never move under the thumb", () => {
  const open = between(chatScreenSource(), "const openPlus = async () => {", "const onPlus");
  expect(open.indexOf("await Clipboard.hasImageAsync()")).toBeLessThan(open.indexOf("sheet.open("));
  expect(open).toContain("paste={paste}");
  // Only whether there is one: reading the picture is what makes iOS ask, and that waits for the tap on Paste.
  expect(open).not.toContain("getImageAsync");
});
