import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { PermissionNeed } from "@agenteschat/adapters/machine-protocol";
import type { ControlOut } from "@agenteschat/adapters/runner-control";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { AppProvider } from "../src/app";
import { allowSteps } from "../src/control/permissions";
import { DesktopStore, pairedHomes } from "../src/control/store";
import { acmeSeed, FakeRunner } from "../src/dev/fake-runner";
import { createFakeHost, type FakeHost } from "../src/host/fake";
import { createDesktopI18n } from "../src/i18n";
import { ToastProvider } from "../src/ui/Toast";
import { WindowView } from "../src/WindowView";
import { until } from "./until";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const need = (permission: PermissionNeed["permission"], trigger: string): PermissionNeed => ({
  permission,
  trigger,
  agentId: "ag_dev",
  since: "2026-11-26T18:00:00.000Z",
});

/**
 * The app layer on the permission sheet (ADR 0265), as the popover opens it for a new wait, or as the app opens it
 * again at launch on a kept one (`prepare` sets the host up before it draws).
 */
async function sheet(
  check: (el: HTMLElement, host: FakeHost, store: DesktopStore) => Promise<void>,
  prepare?: (host: FakeHost) => void,
) {
  const host = createFakeHost("app", "selfhost", { route: { screen: "permissionAsk" } });
  prepare?.(host);
  const store = new DesktopStore(host, {});
  const stop = store.start();
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  try {
    await act(async () =>
      root.render(
        <I18nextProvider i18n={createDesktopI18n("en", host.platform)}>
          <AppProvider host={host} store={store}>
            <ToastProvider>
              <WindowView name="app" />
            </ToastProvider>
          </AppProvider>
        </I18nextProvider>,
      ),
    );
    await until(() => pairedHomes(store.getSnapshot()).length > 0);
    await check(el, host, store);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    stop();
    for (const runner of host.runners.values()) runner.stop();
  }
}

const button = (el: HTMLElement, text: string) =>
  [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text);
const buttons = (el: HTMLElement) => [...el.querySelectorAll("button")].map((b) => b.textContent);
const firstRunner = (host: FakeHost) => [...host.runners.values()][0];

test("a permission event in the simulator is newer than a status reply still in flight", async () => {
  const lines: ControlOut[] = [];
  const runner = new FakeRunner(
    "home",
    acmeSeed(),
    (line) => lines.push(JSON.parse(line)),
    () => 0,
  );
  try {
    runner.handle(JSON.stringify({ type: "status", id: "initial" }));
    runner.setPermissions([need("disk", "ls ~/Desktop")]);
    await until(() => lines.length === 2);
    expect(lines.find((line) => line.type === "reply")).toMatchObject({ data: { seq: 1, permissions: [] } });
    expect(lines.find((line) => line.type === "event")).toMatchObject({
      event: { status: { seq: 2, permissions: [{ permission: "disk" }] } },
    });
  } finally {
    runner.stop();
  }
});

test("Full Disk Access an agent's command waits on: what, why, who asked, one button; on when back, the wait ends", () =>
  sheet(async (el, host) => {
    const runner = firstRunner(host);
    host.mac.disk = false;
    await act(async () => runner?.setPermissions([need("disk", "ls ~/Desktop")]));
    await act(async () => host.showLayer({ screen: "permissionAsk" }));
    await until(() => el.querySelector("h1")?.textContent === "agentes.chat needs Full Disk Access");
    // In the sheet frame, over the site there (a Mac).
    const sheet = el.querySelector('.dk-shf[data-mode="sheet"] [role="dialog"] [data-screen="permissionAsk"]');
    expect(sheet).toBeTruthy();
    // Short: why, then who asked for what (the command as it ran, in the code face), one button. The steps wait
    // behind How to allow it; the footer keeps only its buttons.
    expect([...(sheet?.querySelectorAll("p") ?? [])].map((p) => p.textContent)).toEqual([
      "Agents need it to open your files without macOS asking for each folder.",
      "Asked by Devls ~/Desktop",
    ]);
    expect(sheet?.querySelector(".dk-sh__code")?.textContent).toBe("ls ~/Desktop");
    expect(sheet?.querySelector(".dk-sh__help")).toBeNull();
    expect(sheet?.querySelector(".dk-sh__how summary")?.textContent).toBe("How to allow it");
    expect(buttons(sheet as HTMLElement)).toEqual(["Not now", "Open Settings"]);
    // macOS says whether it is on: no "I allowed it" to press. Open Settings is the one primary.
    expect(button(el, "I allowed it")).toBeUndefined();
    expect([...el.querySelectorAll(".dk-sh .ac-btn--primary")].map((b) => b.textContent)).toEqual(["Open Settings"]);
    expect(button(el, "Not now")?.classList.contains("ac-btn--ghost")).toBe(false);
    await act(async () => button(el, "Open Settings")?.click());
    expect(host.mac.panes).toEqual(["disk"]);
    // macOS quits the app to apply it: the sheet is kept to come back.
    expect(host.mac.setup).toMatchObject({ step: "permission", permission: "disk", agent: "Dev" });
    // Turned on in System Settings: back in front, the wait ends here and on the server, and the sheet goes.
    host.mac.disk = true;
    await act(async () => window.dispatchEvent(new Event("focus")));
    await until(() => runner?.permissions.length === 0);
    await until(() => el.querySelector("h1")?.textContent !== "agentes.chat needs Full Disk Access");
  }));

test("Automation, which macOS never tells: its pane, and I allowed it ends the wait", () =>
  sheet(async (el, host) => {
    const runner = firstRunner(host);
    await act(async () => runner?.setPermissions([need("automation", "osascript -e 'tell app \"Finder\" to quit'")]));
    await act(async () => host.showLayer({ screen: "permissionAsk" }));
    await until(() => el.querySelector("h1")?.textContent === "agentes.chat needs Automation");
    expect(el.querySelector(".dk-sh__lead")?.textContent).toBe("Agents need it to control other apps on this Mac.");
    expect(el.textContent).not.toContain("Quit & Reopen");
    expect(el.querySelector(".dk-sh__help")).toBeNull();
    expect(el.querySelector(".dk-sh__code")?.textContent).toBe("osascript -e 'tell app \"Finder\" to quit'");
    expect(button(el, "I allowed it")).toBeUndefined();
    // Its pane didn't open: the sheet says so, and Open Settings is there to press again.
    const open = host.openPrivacy;
    host.openPrivacy = async () => {
      throw new Error("no pane");
    };
    await act(async () => button(el, "Open Settings")?.click());
    await until(() => document.querySelector(".dk-toast")?.textContent === "Something went wrong. Try again.");
    expect(button(el, "I allowed it")).toBeUndefined();
    host.openPrivacy = open;
    await act(async () => button(el, "Open Settings")?.click());
    expect(host.mac.panes).toEqual(["automation"]);
    // Only the person knows: the one button is now I allowed it, and nothing is kept for a reopening.
    expect(button(el, "Open Settings")).toBeUndefined();
    expect(host.mac.setup).toBeNull();
    // The answer couldn't be recorded: the sheet says so, and the button is there to press again.
    const send = host.send;
    host.send = async () => {
      throw new Error("Offline");
    };
    await act(async () => button(el, "I allowed it")?.click());
    await until(() => document.querySelector(".dk-toast")?.textContent === "Something went wrong. Try again.");
    host.send = send;
    await until(() => button(el, "I allowed it")?.disabled === false);
    await act(async () => button(el, "I allowed it")?.click());
    await until(() => runner?.permissions.length === 0);
  }));

test("Screen Recording: the app asks before macOS, and its one button raises macOS's prompt, with the steps for this macOS", () =>
  sheet(async (el, host) => {
    const runner = firstRunner(host);
    await act(async () => runner?.setPermissions([need("screen", "screencapture -x a.png")]));
    await act(async () => host.showLayer({ screen: "permissionAsk" }));
    await until(() => el.querySelector("h1")?.textContent === "agentes.chat needs Screen Recording");
    expect(el.textContent).toContain("Agents need it to take screenshots of this Mac.");
    expect(buttons(el.querySelector(".dk-sh") as HTMLElement)).toEqual(["Not now", "Allow"]);
    // macOS 15: the pane's new name, + for an app not in the list, then Quit & Reopen.
    expect([...el.querySelectorAll(".dk-sh__how li")].map((li) => li.textContent)).toEqual([
      "Open System Settings\u00a0›\u00a0Privacy & Security\u00a0›\u00a0Screen & System Audio Recording.",
      "Turn on agentes.chat. Not in the list? Click +, then choose agentes.chat in Applications.",
      "When macOS asks, choose Quit & Reopen: agentes.chat opens again here, and the agent goes on by itself.",
    ]);
    expect(host.mac.screenAsks).toBe(0);
    await act(async () => button(el, "Allow")?.click());
    await until(() => host.mac.screenAsks === 1);
    expect(host.mac.panes).toEqual([]);
    expect(host.mac.setup).toMatchObject({ step: "permission", permission: "screen", agent: "Dev" });
  }));

test("reopened by macOS with it on: the sheet says so and that the agent goes on, and closing forgets it", () =>
  sheet(
    async (el, host) => {
      await until(() => el.querySelector("h1")?.textContent === "Screen Recording is on");
      expect(el.textContent).toContain("Dev goes on with what it was doing.");
      await act(async () => button(el, "Done")?.click());
      expect(host.mac.setup).toBeNull();
      expect(host.mac.screenAsks).toBe(0);
    },
    (host) => {
      host.mac.screen = true;
      host.mac.setup = { step: "permission", permission: "screen", agent: "Dev", resumed: true };
    },
  ));

test(
  "reopened with it still off and nothing waiting: the sheet goes, never left empty",
  () =>
    sheet(
      async (_el, host) => {
        await until(() => host.mac.setup === null, 8000);
      },
      (host) => {
        host.mac.setup = { step: "permission", permission: "screen", agent: "Dev", resumed: true };
      },
    ),
  15_000,
);

test("How to allow follows the Mac's version: System Preferences before 13, Screen Recording's old name before 15", () => {
  expect(allowSteps("screen", "12.7")).toEqual([
    { step: "prefs", pane: "screen" },
    { step: "turnOnAdd" },
    { step: "reopen" },
  ]);
  expect(allowSteps("screen", "14.6")[0]).toEqual({ step: "settings", pane: "screen" });
  expect(allowSteps("screen", null)[0]).toEqual({ step: "settings", pane: "screen15" });
  expect(allowSteps("automation", "15.5")).toEqual([
    { step: "settings", pane: "automation" },
    { step: "automation" },
    { step: "back" },
  ]);
  expect(allowSteps("camera", "15.5")[1]).toEqual({ step: "turnOn" });
});
