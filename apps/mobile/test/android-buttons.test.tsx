import { expect, test } from "bun:test";
import { given } from "./native";

// Before anything of the app loads: its kit asks once which phone it is on.
const { Platform } = await import("react-native");
Object.assign(Platform, { OS: "android" });
const { on, show } = await import("./render");
const { Button, HoldButton } = await import("../src/ui");
const { BUTTON_SIZES } = await import("../src/ui/Button");

test("a small button takes a finger's 48 dp on Android, held or pressed", async () => {
  await show(
    <>
      <Button label="Small" variant="primary" size="sm" onPress={() => {}} />
      <HoldButton label="Held" size="sm" onConfirm={() => {}} />
    </>,
  );
  const reach = on()
    .getAllByRole("button")
    .map((el) => given.get(el)?.hitSlop)
    .map(({ top, bottom }) => top + BUTTON_SIZES.sm.height + bottom);
  expect(reach).toEqual([48, 48]);
});
