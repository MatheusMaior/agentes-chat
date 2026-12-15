import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { AppProvider } from "../src/app";
import { type LocalServerStatus, NO_SERVER } from "../src/control/local-server";
import { DesktopStore } from "../src/control/store";
import { readAppInfo, useLocalServer } from "../src/hooks";
import { createFakeHost } from "../src/host/fake";
import { preloadWindow, WindowView } from "../src/WindowView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

test("app information is shared across simultaneous reads and retried after failure", async () => {
  const host = createFakeHost("app", "first");
  const info = await host.appInfo();
  let reads = 0;
  host.appInfo = async () => {
    if (++reads === 1) throw new Error("not yet");
    return info;
  };
  await expect(readAppInfo(host)).rejects.toThrow("not yet");
  const next = readAppInfo(host);
  expect(readAppInfo(host)).toBe(next);
  expect(await next).toEqual(info);
  expect(await readAppInfo(host)).toEqual(info);
  expect(reads).toBe(2);
});

function Server() {
  return <span>{useLocalServer().phase}</span>;
}

test("several sections share a server read, and an older reply cannot roll back a live change", async () => {
  const host = createFakeHost("app", "first");
  const store = new DesktopStore(host);
  let emit!: (status: LocalServerStatus) => void;
  let listeners = 0;
  host.onLocalServer = (notify) => {
    emit = notify;
    listeners++;
    return () => {
      listeners--;
    };
  };
  const reads: ((status: LocalServerStatus) => void)[] = [];
  host.localServer = () => new Promise((resolve) => reads.push(resolve));
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  const screens = (
    <AppProvider host={host} store={store}>
      <Server />
      <Server />
    </AppProvider>
  );
  try {
    await act(async () => root.render(screens));
    expect(reads).toHaveLength(1);
    expect(listeners).toBe(1);
    await act(async () => emit({ ...NO_SERVER, phase: "starting" }));
    expect(el.textContent).toBe("startingstarting");
    await act(async () => root.render(null));
    expect(listeners).toBe(0);
    await act(async () => root.render(screens));
    expect(reads).toHaveLength(2);
    await act(async () => emit({ ...NO_SERVER, phase: "running" }));
    await act(async () => {
      for (const answer of reads) answer(NO_SERVER);
    });
    expect(el.textContent).toBe("runningrunning");
  } finally {
    await act(async () => root.unmount());
    el.remove();
  }
  expect(listeners).toBe(0);
});

test("the preloaded app layer subscribes in its first commit without a blank suspense frame", async () => {
  const host = createFakeHost("app", "first");
  const store = new DesktopStore(host);
  let reads = 0;
  host.layerState = async () => {
    reads++;
    return { ...host.layer, mode: "hidden", route: null };
  };
  const ready = await preloadWindow("app");
  expect(ready).toBeDefined();
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  try {
    await act(async () => {
      flushSync(() =>
        root.render(
          <AppProvider host={host} store={store}>
            <WindowView name="app" ready={ready} />
          </AppProvider>,
        ),
      );
      expect(el.querySelector(".dk-layer")).toBeTruthy();
      expect(reads).toBe(1);
    });
  } finally {
    await act(async () => root.unmount());
    el.remove();
  }
});
