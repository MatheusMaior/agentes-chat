import { afterEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { createTauriHost } from "../src/host/tauri";

setupDom();
afterEach(clearMocks);

test("each runner listener subscribes to its own view and its own reply stream, including the app layer", async () => {
  const listening: unknown[] = [];
  const removed: unknown[] = [];
  mockIPC((cmd, payload) => {
    if (cmd === "plugin:event|listen") return listening.push(payload);
    if (cmd === "plugin:event|unlisten") removed.push(payload);
  });
  for (const label of ["main-app", "popover", "notch"]) {
    mockWindows(label);
    const host = createTauriHost();
    const stop = host.onLine(() => {});
    // Closing before listen resolves must unsubscribe both handlers.
    stop();
    const target = { kind: "Webview", label };
    expect(listening.splice(0)).toMatchObject([
      { event: "runner://line", target },
      { event: `runner://reply/${label === "main-app" ? "app" : label}`, target },
    ]);
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(removed).toHaveLength(6);
});
