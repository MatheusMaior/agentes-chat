import { afterEach, beforeAll, expect, spyOn, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { lastInputAt, onSight, outOfSight, type Sight, setWindowSeen, sight, watchSight } from "../src";

let hidden = false;
let focused = true;
let focusAsked = 0;
// After setupDom's own beforeAll: the document exists from there.
beforeAll(() => {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  spyOn(document, "hasFocus").mockImplementation(() => {
    focusAsked++;
    return focused;
  });
});

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  hidden = false;
  focused = true;
  setWindowSeen(true);
});

const attr = () => document.documentElement.dataset.sight;

test("present while the window has the focus; another window in front is away, until the pointer comes over it", () => {
  stop = watchSight(60_000);
  expect(sight()).toBe("present");
  expect(attr()).toBeUndefined();
  focused = false;
  window.dispatchEvent(new Event("blur"));
  expect(sight()).toBe("away");
  expect(attr()).toBe("away");
  document.body.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  expect(sight()).toBe("present");
  document.body.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: null }));
  expect(sight()).toBe("away");
  focused = true;
  window.dispatchEvent(new Event("focus"));
  expect(sight()).toBe("present");
  expect(focusAsked).toBeGreaterThan(0);
});

test("hidden beats everything, and coming back into view is present again", () => {
  stop = watchSight(60_000);
  hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(sight()).toBe("hidden");
  expect(attr()).toBe("hidden");
  hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(sight()).toBe("present");
});

test("the tab hidden while its picture-in-picture window is open is still seen, until that window closes", async () => {
  const pip = Object.assign(new EventTarget(), { window: null as EventTarget | null });
  Object.defineProperty(window, "documentPictureInPicture", { configurable: true, value: pip });
  try {
    stop = watchSight(60_000);
    focused = false;
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
    expect(outOfSight()).toBe(true);
    // Opened by the switch to another tab: the page was hidden first.
    const popped = new EventTarget();
    pip.window = popped;
    pip.dispatchEvent(Object.assign(new Event("enter"), { window: popped }));
    expect(sight()).toBe("away");
    expect(outOfSight()).toBe(false);
    popped.dispatchEvent(new Event("pagehide"));
    pip.window = null;
    await new Promise((r) => setTimeout(r, 5));
    expect(sight()).toBe("hidden");
  } finally {
    Reflect.deleteProperty(window, "documentPictureInPicture");
  }
});

test("a window that can't be seen is hidden, unless it has the focus or the pointer", () => {
  stop = watchSight(60_000);
  setWindowSeen(false);
  expect(sight()).toBe("present");
  focused = false;
  window.dispatchEvent(new Event("blur"));
  expect(sight()).toBe("hidden");
  document.body.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
  expect(sight()).toBe("present");
  document.body.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, relatedTarget: null }));
  expect(sight()).toBe("hidden");
  expect(outOfSight()).toBe(true);
  setWindowSeen(true);
  expect(sight()).toBe("away");
  expect(outOfSight()).toBe(false);
});

test("no input for a while is idle, and the first input is present again", async () => {
  stop = watchSight(40);
  await new Promise((r) => setTimeout(r, 120));
  expect(sight()).toBe("idle");
  expect(attr()).toBe("idle");
  window.dispatchEvent(new Event("keydown"));
  expect(sight()).toBe("present");
  expect(attr()).toBeUndefined();
});

test("coming back to the page after the idle wait passed is present before any input, whether its tab or its window came forward", async () => {
  stop = watchSight(40);
  hidden = true;
  document.dispatchEvent(new Event("visibilitychange"));
  await new Promise((r) => setTimeout(r, 120));
  const before = lastInputAt();
  // Told again that it is out of sight, as when it leaves: nobody came.
  document.dispatchEvent(new Event("visibilitychange"));
  expect(lastInputAt()).toBe(before);
  hidden = false;
  document.dispatchEvent(new Event("visibilitychange"));
  expect(sight()).toBe("present");
  expect(lastInputAt()).toBeGreaterThan(before);

  focused = false;
  window.dispatchEvent(new Event("blur"));
  await new Promise((r) => setTimeout(r, 120));
  focused = true;
  window.dispatchEvent(new Event("focus"));
  expect(sight()).toBe("present");
  // And nobody at it again: idle as before.
  await new Promise((r) => setTimeout(r, 120));
  expect(sight()).toBe("idle");
});

test("listeners hear each change once; stopping puts it back to present", () => {
  const heard: Sight[] = [];
  const off = onSight((s) => heard.push(s));
  try {
    stop = watchSight(60_000);
    focused = false;
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("blur"));
    stop();
    stop = null;
    expect(heard).toEqual(["away", "present"]);
    expect(attr()).toBeUndefined();
  } finally {
    off();
  }
});
