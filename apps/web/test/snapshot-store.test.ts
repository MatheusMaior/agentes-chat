import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { desktopCache } from "@/lib/desktop";
import { snapshotStore } from "@/lib/snapshot-store";

const bridge = () =>
  window as {
    __agentesDesktop?: { cache: boolean };
    __agentesDesktopCache?: Record<string, string>;
    __TAURI_INTERNALS__?: {
      invoke: (cmd: string, args: { request: { key?: string; kind: string } }) => Promise<unknown>;
    };
  };

afterEach(() => {
  delete bridge().__agentesDesktop;
  delete bridge().__agentesDesktopCache;
  delete bridge().__TAURI_INTERNALS__;
});

test("the injected dictionary is consumed without mutating it", () => {
  bridge().__agentesDesktop = { cache: true };
  const frozen = Object.freeze({ shell: "first" });
  bridge().__agentesDesktopCache = frozen;
  expect(desktopCache.takePreload()).toBe(frozen);
  expect(desktopCache.takePreload()).toBeNull();
  expect(frozen.shell).toBe("first");
});

test("switching account before the first read drops preloaded chats and ignores a late answer", async () => {
  bridge().__agentesDesktop = { cache: true };
  bridge().__agentesDesktopCache = Object.freeze({ shell: "old", "chat:o/c": "old message" });
  const captured: string[] = [];
  const pending: (() => void)[] = [];
  bridge().__TAURI_INTERNALS__ = {
    invoke: async (_, { request }) => {
      if (request.kind !== "cacheGet") return {};
      captured.push(request.key ?? "");
      return new Promise((resolve) => pending.push(() => resolve({ value: "old" })));
    },
  };
  await snapshotStore.remove();
  expect(snapshotStore.readNow?.()).toBeNull();
  expect(snapshotStore.chats?.readNow("o/c")).toBeNull();
  const shell = snapshotStore.read();
  const chat = snapshotStore.chats?.read?.("o/c");
  expect(captured).toEqual(["shell", "chat:o/c"]);
  await snapshotStore.remove();
  for (const release of pending) release();
  expect(await shell).toBeNull();
  expect(await chat).toBeNull();
  expect(snapshotStore.readNow?.()).toBeNull();
});
