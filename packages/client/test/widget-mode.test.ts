import { expect, test } from "bun:test";
import { createWidgetModes, widgetModeKey } from "../src/lib/widget-mode";

test("widget colors stay with the reader on this device, independently for neighbors on the same board", () => {
  let stored: string | null = null;
  const open = () =>
    createWidgetModes(
      () => stored,
      (value) => {
        stored = value;
      },
    );
  const key = widgetModeKey("alex", "org", "launch", "one");
  const other = widgetModeKey("alex", "org", "growth", "one");
  const first = open();
  expect(first.get(key)).toBe("clean");
  first.set(key, "colorful");
  const again = open();
  expect(again.get(key)).toBe("colorful");
  expect(again.get(other)).toBe("clean");
  expect(again.get(widgetModeKey("sam", "org", "launch", "one"))).toBe("clean");
  expect(again.get(widgetModeKey("alex", "team", "launch", "one"))).toBe("clean");
  expect(again.get(widgetModeKey("alex", "org", "launch", "two"))).toBe("clean");
  again.set(other, "colorful");
  first.set(key, "clean");
  expect(again.get(key)).toBe("clean");
  expect(open().get(other)).toBe("colorful");
  stored = null;
  expect(first.get(other)).toBe("clean");
});

test("unreadable or blocked storage keeps the choice usable until the screen is closed", () => {
  for (const stored of [null, "not json", "{}", "[42]"]) {
    const modes = createWidgetModes(
      () => stored,
      () => {},
    );
    expect(modes.get("42")).toBe("clean");
    modes.set("42", "colorful");
    expect(modes.get("42")).toBe("colorful");
    modes.set("42", "clean");
    expect(modes.get("42")).toBe("clean");
  }
});
