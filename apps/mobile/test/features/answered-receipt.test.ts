import { expect, test } from "bun:test";
import { foldsToReceipt } from "../../src/features/chat/logic";
import { translator } from "./fixtures";

test("an answered question folds to its receipt only in a conversation", () => {
  expect(foldsToReceipt("You answered", { by: "u1" }, true)).toBe(true);
  // Still waiting, with no receipt, or in the dock or a sheet: the whole card.
  expect(foldsToReceipt("You answered", null, true)).toBe(false);
  expect(foldsToReceipt(undefined, { by: "u1" }, true)).toBe(false);
  expect(foldsToReceipt("You answered", { by: "u1" }, false)).toBe(false);
});

test("the receipt's words count the questions in each language", async () => {
  const en = await translator("en");
  expect(en("choices.receipt", { count: 3 })).toBe("You answered 3 questions");
  expect(en("choices.receiptBy", { name: "Ana", count: 2 })).toBe("Ana answered 2 questions");
  const pt = await translator("pt-BR");
  expect(pt("choices.receipt", { count: 3 })).toBe("Você respondeu 3 perguntas");
});
