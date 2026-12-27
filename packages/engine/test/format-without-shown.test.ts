import { expect, test } from "bun:test";
import { quotesWhole, withoutShown } from "../src/format";

test("withoutShown drops the lines that repeat a card, and only whole words of its question", () => {
  const shown = ["Ok?", "Sim", "Não"];
  expect(withoutShown("Look at this draft.\nOk?\n- Sim\n- Não\nOk? Me diz.", shown)).toBe("Look at this draft.");
});

test("quotesWhole takes whole sentences or lines in a row, whatever their case and punctuation, and never part of one", () => {
  const text = "@ada, call me when it's ready!\nIt runs on example.com. Don't stop.";
  for (const quote of [
    "Call me when it's ready",
    "“@ada call me when it’s ready!”",
    "it runs on example.com. don't stop",
  ])
    expect(quotesWhole(text, quote)).toBe(true);
  for (const quote of ["stop", "call me", "ready! It runs", "it's", "…"]) expect(quotesWhole(text, quote)).toBe(false);
  expect(quotesWhole("@ada,don't call me", "call me")).toBe(false);
  expect(quotesWhole("完成了吗？打给我。", "打给我")).toBe(true);
  // One message can be that long, and the whole server waits for this.
  const began = performance.now();
  for (const mark of ["!", '."', "?)"]) expect(quotesWhole(`${mark.repeat(100_000)}x`, "call me")).toBe(false);
  expect(performance.now() - began).toBeLessThan(1000);
});
