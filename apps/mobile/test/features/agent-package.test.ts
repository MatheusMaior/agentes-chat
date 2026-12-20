import { expect, test } from "bun:test";
import { ALL_IN } from "@agenteschat/client/lib/package-choices";
import { fitStep } from "../../src/features/ai/logic";
import { packageChoiceOf, setPackageChoice } from "../../src/features/ai/package-choice";

test("a name on a package's card keeps one line in the largest step it fits, and wraps its words only in the last", () => {
  // The card's two steps, measured off screen on one line: 92 wide in the first, 80 in the second.
  const widths = [92, 80];
  expect(fitStep(100, widths, 2)).toBe(0);
  expect(fitStep(92, widths, 2)).toBe(0);
  expect(fitStep(85, widths, 2)).toBe(1);
  // Wider than the card in every step: the last, where its words wrap.
  expect(fitStep(60, widths, 2)).toBe(1);
  // Before the card has a width, or before a step is measured, the step is tried as it is.
  expect(fitStep(0, widths, 2)).toBe(0);
  expect(fitStep(85, [], 2)).toBe(0);
  expect(fitStep(85, [92], 2)).toBe(1);
});

test("the card and its review's sheets share one package's choices, and two quick changes both count", () => {
  expect(packageChoiceOf("m-1")).toEqual(ALL_IN);
  setPackageChoice("m-1", (was) => ({ ...was, skip: ["cadu"] }));
  setPackageChoice("m-1", (was) => ({ ...was, edits: { luma: { name: "Lia" } } }));
  expect(packageChoiceOf("m-1")).toEqual({ ...ALL_IN, skip: ["cadu"], edits: { luma: { name: "Lia" } } });
  // Another card's package starts with everything in.
  expect(packageChoiceOf("m-2")).toEqual(ALL_IN);
});
