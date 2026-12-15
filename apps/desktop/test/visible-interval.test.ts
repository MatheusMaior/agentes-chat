import { expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";
import { visibleInterval } from "../src/control/visible-interval";

setupDom();

test("a screen poll has no timer out of sight and catches up just once on return", () => {
  const timers = new Map<number, () => void>();
  let next = 0;
  const start = spyOn(globalThis, "setInterval").mockImplementation(((read: () => void) => {
    timers.set(++next, read);
    return next;
  }) as unknown as typeof setInterval);
  const clear = spyOn(globalThis, "clearInterval").mockImplementation((id) => void timers.delete(Number(id)));
  const hide = (hidden: boolean) => {
    Object.defineProperty(document, "hidden", { configurable: true, value: hidden });
    document.dispatchEvent(new Event("visibilitychange"));
  };
  let reads = 0;
  hide(true);
  const stop = visibleInterval(() => reads++, 1000);
  try {
    expect(timers.size).toBe(0);
    hide(false);
    hide(false);
    expect(timers.size).toBe(1);
    expect(reads).toBe(1);
    for (const tick of timers.values()) tick();
    expect(reads).toBe(2);
    hide(true);
    expect(timers.size).toBe(0);
    hide(false);
    expect(reads).toBe(3);
    stop();
    hide(true);
    hide(false);
    expect(timers.size).toBe(0);
    expect(reads).toBe(3);
  } finally {
    stop();
    start.mockRestore();
    clear.mockRestore();
    Reflect.deleteProperty(document, "hidden");
  }
});
