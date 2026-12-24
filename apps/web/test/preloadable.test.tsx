import { afterEach, expect, jest, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { cleanup, render } from "@testing-library/react";
import { Suspense } from "react";
import { preloadable, scheduleWorkspacePreloads } from "@/lib/lazy-dialog";

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

test("a warmed page draws in the first commit without a loading shell or a second import", async () => {
  let fetches = 0;
  let shells = 0;
  const Page = preloadable(async () => {
    fetches++;
    return ({ id }: { id: string }) => <main>{id}</main>;
  });
  const Shell = () => {
    shells++;
    return null;
  };
  await Promise.all([Page.load(), Page.load()]);
  const view = render(
    <Suspense fallback={<Shell />}>
      <Page id="eng" />
    </Suspense>,
  );
  expect(view.container.textContent).toBe("eng");
  expect(shells).toBe(0);
  expect(fetches).toBe(1);
});

test("a failed preload does not pin a rejected promise for future visits", async () => {
  let fetches = 0;
  const Page = preloadable(async () => {
    if (++fetches === 1) throw new Error("offline");
    return () => <main>eng</main>;
  });
  await expect(Page.load()).rejects.toThrow("offline");
  await Page.load();
  expect(render(<Page />).container.textContent).toBe("eng");
  expect(fetches).toBe(2);
});

test("chat and dialogs share a quiet batch, but an explicit open does not wait", async () => {
  jest.useFakeTimers();
  const loads: number[] = [];
  const chunks = Array.from({ length: 6 }, (_, i) =>
    preloadable(async () => {
      loads.push(i);
      return () => null;
    }),
  );
  const loadsByChunk = chunks.map((chunk) => chunk.load);
  const stop = scheduleWorkspacePreloads(loadsByChunk.slice(0, 2), loadsByChunk.slice(2));
  try {
    jest.advanceTimersByTime(3500);
    document.body.dispatchEvent(new Event("focusin"));
    jest.advanceTimersByTime(1000);
    expect(loads).toEqual([]);
    await chunks[5]?.load();
    expect(loads).toEqual([5]);
    for (const type of ["input", "keydown", "scroll", "pointerdown", "click"]) {
      document.body.dispatchEvent(new Event(type));
      jest.advanceTimersByTime(3000);
      expect(loads).toEqual([5]);
    }
    jest.advanceTimersByTime(1100);
    expect(loads).toEqual([5, 0, 1, 2, 3]);
    document.body.dispatchEvent(new Event("input"));
    jest.advanceTimersByTime(1000);
    expect(loads).toEqual([5, 0, 1, 2, 3]);
    jest.advanceTimersByTime(4000);
    expect(loads).toEqual([5, 0, 1, 2, 3, 4]);
  } finally {
    stop();
  }
});

test("a conversation requested during the delay never waits or loads twice", async () => {
  jest.useFakeTimers();
  let imports = 0;
  const page = preloadable(async () => {
    imports++;
    return () => <main>eng</main>;
  });
  const stop = scheduleWorkspacePreloads([page.load], []);
  try {
    jest.advanceTimersByTime(3500);
    document.body.click();
    jest.advanceTimersByTime(1000);
    expect(imports).toBe(0);
    await page.load();
    expect(imports).toBe(1);
    jest.advanceTimersByTime(4000);
    expect(imports).toBe(1);
  } finally {
    stop();
  }
});

test("the chat warmup respects data saving, slow links and a window hidden before the batch starts", () => {
  jest.useFakeTimers();
  const connection = Object.getOwnPropertyDescriptor(navigator, "connection");
  const visibility = Object.getOwnPropertyDescriptor(document, "visibilityState");
  try {
    for (const network of [{ saveData: true }, { effectiveType: "2g" }, { effectiveType: "slow-2g" }, null]) {
      Object.defineProperty(navigator, "connection", { configurable: true, value: network });
      let imports = 0;
      const stop = scheduleWorkspacePreloads([async () => ++imports], []);
      try {
        if (!network) Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
        jest.advanceTimersByTime(4500);
        expect(imports).toBe(0);
      } finally {
        stop();
      }
    }
  } finally {
    if (connection) Object.defineProperty(navigator, "connection", connection);
    else Reflect.deleteProperty(navigator, "connection");
    if (visibility) Object.defineProperty(document, "visibilityState", visibility);
    else Reflect.deleteProperty(document, "visibilityState");
  }
});

test("offline the chunks wait for the connection instead of all failing", () => {
  jest.useFakeTimers();
  const online = (value: boolean) => Object.defineProperty(navigator, "onLine", { configurable: true, value });
  let imports = 0;
  online(false);
  const stop = scheduleWorkspacePreloads([], [async () => ++imports]);
  try {
    jest.advanceTimersByTime(20_000);
    expect(imports).toBe(0);
    online(true);
    jest.advanceTimersByTime(9_000);
    expect(imports).toBe(1);
  } finally {
    stop();
    Reflect.deleteProperty(navigator, "onLine");
  }
});

test("a queued idle callback respects later input and stops when the workspace closes", () => {
  jest.useFakeTimers();
  const pending: (() => void)[] = [];
  const cancelled: number[] = [];
  const request = Object.getOwnPropertyDescriptor(window, "requestIdleCallback");
  const cancel = Object.getOwnPropertyDescriptor(window, "cancelIdleCallback");
  Object.defineProperties(window, {
    requestIdleCallback: { configurable: true, value: (cb: () => void) => pending.push(cb) - 1 },
    cancelIdleCallback: { configurable: true, value: (id: number) => cancelled.push(id) },
  });
  let loads = 0;
  const stop = scheduleWorkspacePreloads([async () => ++loads], []);
  try {
    jest.advanceTimersByTime(4000);
    expect(pending).toHaveLength(1);
    document.body.dispatchEvent(new Event("input"));
    pending[0]?.();
    expect(loads).toBe(0);
    jest.advanceTimersByTime(4100);
    expect(pending).toHaveLength(2);
    stop();
    expect(cancelled).toEqual([1]);
    pending[1]?.();
    expect(loads).toBe(0);
  } finally {
    stop();
    if (request) Object.defineProperty(window, "requestIdleCallback", request);
    else Reflect.deleteProperty(window, "requestIdleCallback");
    if (cancel) Object.defineProperty(window, "cancelIdleCallback", cancel);
    else Reflect.deleteProperty(window, "cancelIdleCallback");
  }
});
