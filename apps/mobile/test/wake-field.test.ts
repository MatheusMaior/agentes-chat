import { expect, test } from "bun:test";
import { wakeField } from "../src/ui/wake-field";

/** A field that says whether it has the focus, and what was asked of it. */
function field(focused: boolean) {
  const asked: string[] = [];
  return { asked, isFocused: () => focused, focus: () => void asked.push("focus") };
}

test("a field without the focus takes it, on both systems", () => {
  for (const system of ["android", "ios"]) {
    const it = field(false);
    wakeField(it, system === "android" ? () => void it.asked.push("keyboard") : null);
    expect(it.asked).toEqual(["focus"]);
  }
});

test("Android: a field whose keyboard was hidden by Back still has the focus, and gets the keyboard back", () => {
  const it = field(true);
  wakeField(it, () => void it.asked.push("keyboard"));
  expect(it.asked).toEqual(["keyboard"]);
});

test("no field on screen, nothing asked", () => {
  let asked = 0;
  wakeField(null, () => {
    asked += 1;
  });
  expect(asked).toBe(0);
});
