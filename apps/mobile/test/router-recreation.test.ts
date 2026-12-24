import { expect, mock, test } from "bun:test";

// Recreating an Android activity (for example on a font size change) can mount the next
// React root before the previous root's layout effects have been cleaned up.
let release: () => void;
mock.module("expo-router/build/react-navigation/core/useClientLayoutEffect", () => ({
  useClientLayoutEffect(effect: () => () => void) {
    release = effect();
  },
}));

const { ImperativeRoutingQueueBridge } = await import("expo-router/build/global-state/routingQueueContext");
const { router, unboundRouter } = await import("expo-router/build/global-state/router");

function mount(enqueue: (intent: unknown) => void) {
  ImperativeRoutingQueueBridge({ enqueue, setTransitionMode() {} });
  return release;
}

test("a widget opens through the current activity after Android recreates the screen", () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "__DEV__");
  Object.defineProperty(globalThis, "__DEV__", { configurable: true, value: false });
  const oldQueue = mock();
  const currentQueue = mock();
  try {
    const unmountOld = mount(oldQueue);
    const unmountCurrent = mount(currentQueue);
    unmountOld();
    try {
      router.push("/widget/inbox");
      expect(oldQueue).not.toHaveBeenCalled();
      expect(currentQueue).toHaveBeenCalledTimes(1);
      expect(currentQueue.mock.calls[0][0].payload.href).toBe("/widget/inbox");
    } finally {
      unmountCurrent();
    }
    expect(router.push).toBe(unboundRouter.push);
  } finally {
    if (previous) Object.defineProperty(globalThis, "__DEV__", previous);
    else Reflect.deleteProperty(globalThis, "__DEV__");
  }
});
