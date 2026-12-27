import { describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { AppProvider } from "../src/app";
import { DesktopStore } from "../src/control/store";
import { createFakeHost, type FakeHost, type HereOptions } from "../src/host/fake";
import { createDesktopI18n } from "../src/i18n";
import { Settings } from "../src/layer/settings/Settings";
import { ToastProvider } from "../src/ui/Toast";
import { noRelease } from "./release";
import { until } from "./until";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

noRelease();

/** Settings › Server on this Mac, on a fake host where agentes.chat runs here; how many sign-ins it made. */
async function serverPage(here: HereOptions, check: (made: () => number) => Promise<void>) {
  const host: FakeHost = createFakeHost("app", "here", {
    macReady: true,
    here: { pace: 10, ...here },
    route: { screen: "settings", section: "server" },
  });
  let made = 0;
  const mint = host.phoneLink.bind(host);
  host.phoneLink = () => {
    made++;
    return mint();
  };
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
              <Settings section="server" />
            </ToastProvider>
          </AppProvider>
        </I18nextProvider>,
      ),
    );
    await until(() => document.querySelector(".dk-sx__top h2"));
    await check(() => made);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    stop();
    for (const runner of host.runners.values()) runner.stop();
  }
}

const buttonNamed = (name: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent?.trim() === name);

/** Radix's tabs change on a press of the main button. */
const pressTab = (name: string) =>
  act(async () => {
    const tab = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent?.trim() === name);
    if (!tab) throw new Error(`no tab ${name}`);
    tab.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, button: 0 }));
    tab.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
  });

const press = (name: string) =>
  act(async () => {
    const button = buttonNamed(name);
    if (!button) throw new Error(`no button ${name}`);
    button.click();
  });

const text = (selector: string) => document.querySelector(selector)?.textContent?.trim() ?? null;

describe("Settings › Server on this Mac", () => {
  test("another computer: the code its sign-in page asks for under Have a code?, one made per tab", () =>
    serverPage({ reach: true }, async (made) => {
      await until(() => document.querySelector('.dk-sx__qr[data-state="ready"]'));
      expect(made()).toBe(1);

      await pressTab("Another computer");
      await until(() => document.querySelector(".dk-sx__code"));
      const code = text(".dk-sx__code > span");
      expect(code).toMatch(/^[A-Z0-9]{4}-[A-Z0-9]{4}$/);
      expect([...document.querySelectorAll(".dk-sx__steps b")].map((b) => b.textContent)).toContain("Have a code?");
      expect(buttonNamed("Copy the sign-in link")).toBeDefined();
      expect(made()).toBe(2);

      // Each tab keeps its own: back and forth makes none, which the server's hourly limit would count.
      await pressTab("Phone");
      await until(() => document.querySelector('.dk-sx__qr[data-state="ready"]'));
      await pressTab("Another computer");
      await until(() => document.querySelector(".dk-sx__code"));
      expect(text(".dk-sx__code > span")).toBe(code);
      expect(made()).toBe(2);
    }));

  test("reach on: the address under its state, and Change opens the ways again with Cancel", () =>
    serverPage({ reach: true }, async () => {
      await until(() => document.querySelector(".dk-sx__address"));
      expect(text(".dk-sx__address")).toBe("ana-mac.tail1234.ts.net");
      expect(text(".dk-sx__headline")).toStartWith("Through Tailscale, with a lock");
      expect(buttonNamed("Copy address")).toBeDefined();

      await press("Change");
      await until(() => buttonNamed("Use this"));
      expect(buttonNamed("Cancel")).toBeDefined();
      await press("Cancel");
      await until(() => !buttonNamed("Use this"));
    }));

  test("reach off: no address, the way on shown at once and nothing to cancel, no devices yet", () =>
    serverPage({ reach: false }, async (made) => {
      await until(() => buttonNamed("Turn on access"));
      expect(text(".dk-sx__top h2")).toBe("Running, only on this Mac");
      expect(document.querySelector(".dk-sx__address")).toBeNull();
      expect(buttonNamed("Cancel")).toBeUndefined();
      // Nobody outside reaches it: no tab offers a code that leads nowhere.
      expect(document.querySelector('[role="tab"]')).toBeNull();
      expect(made()).toBe(0);
    }));

  test("a processor too old for it: why, and another server instead of Start it", () =>
    serverPage({ phase: "failing", oldProcessor: true }, async () => {
      await until(() => buttonNamed("Use another server"));
      expect(text(".dk-sx__top h2")).toBe("This Mac's processor is too old");
      expect(text(".dk-sx__headline")).toStartWith("The local server can't run on it.");
      expect(buttonNamed("Start it")).toBeUndefined();
    }));

  test("another app's data in its folder: the same choice the cover gives, and nothing that opens that folder", () =>
    serverPage({ phase: "foreign", keepable: true }, async () => {
      await until(() => buttonNamed("Start with a new database"));
      expect(buttonNamed("Start")).toBeUndefined();
      expect(buttonNamed("Back up now")).toBeUndefined();
      await press("Use this data");
      await until(() => text(".dk-sx__top h2") === "Running, only on this Mac");
    }));
});
