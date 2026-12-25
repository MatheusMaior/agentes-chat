import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { AppProvider } from "../src/app";
import { DesktopStore } from "../src/control/store";
import { createFakeHost, type FakeHost } from "../src/host/fake";
import { createDesktopI18n } from "../src/i18n";
import { FirstRun } from "../src/layer/first-run/FirstRun";
import { ReachLead } from "../src/layer/settings/AlwaysOn";
import { Servers } from "../src/layer/settings/Servers";
import { ServerTile } from "../src/ui/here";
import { ToastProvider } from "../src/ui/Toast";
import { until } from "./until";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * App settings › Servers and accounts (or another part of App settings, `view`) on `host`, once `ready` says it shows
 * what the test looks at; what it opened in the app.
 */
async function servers(
  host: FakeHost,
  ready: (el: HTMLElement) => unknown,
  check: (el: HTMLElement, opened: string[]) => Promise<void> | void,
) {
  const opened: string[] = [];
  host.openExternal = async (url) => {
    opened.push(url);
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
              <Servers />
            </ToastProvider>
          </AppProvider>
        </I18nextProvider>,
      ),
    );
    await until(() => ready(el));
    await check(el, opened);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    stop();
    for (const runner of host.runners.values()) runner.stop();
  }
}

test("a server's tile: Tailscale's own icon for one on the Tailscale network, a glyph for the rest, all 48 px", async () => {
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  await act(async () =>
    root.render(
      <>
        <ServerTile kind="tailnet" />
        <ServerTile kind="cloud" />
        <ServerTile kind="here" />
        <ServerTile kind="own" />
      </>,
    ),
  );
  const tiles = [...el.children];
  expect(tiles.map((tile) => tile.className)).toEqual(Array(4).fill("dk-logo dk-logo--soft dk-logo--lg"));
  expect(tiles.map((tile) => tile.getAttribute("aria-hidden"))).toEqual(Array(4).fill("true"));
  // Its two layers: the full dots, then the dots at 40%, as in its press kit.
  const tailscale = tiles[0]?.querySelector("svg.dk-tailscale");
  expect(tailscale?.getAttribute("viewBox")).toBe("0 0 24 24");
  expect([...(tailscale?.querySelectorAll("path") ?? [])].map((p) => p.getAttribute("fill-opacity"))).toEqual([
    null,
    "0.4",
  ]);
  expect(
    tiles.slice(1).every((tile) => tile.querySelector("svg.ac-icon") && !tile.querySelector(".dk-tailscale")),
  ).toBe(true);
  await act(async () => root.unmount());
  el.remove();

  const css = await Bun.file(new URL("../src/styles.css", import.meta.url).pathname).text();
  const rule = (selector: string) => css.split(`\n${selector} {`)[1]?.split("}")[0] ?? "";
  // The smallest size Tailscale's brand rules allow, and its own black and white files' colors by the app's theme.
  expect(rule(".dk-logo--lg")).toContain("width: 48px");
  expect(rule(".dk-logo--lg")).toContain("height: 48px");
  // The mark in the tile as in Tailscale's own squircle: its dots (20.45 of the 24-unit drawing) 4/7 of the tile.
  expect(rule(".dk-tailscale")).toContain("width: 32px");
  expect(rule(".dk-tailscale")).toContain("height: 32px");
  expect(rule(".dk-tailscale")).toContain("fill: #1e1e1f");
  expect(rule('[data-theme="dark"] .dk-tailscale')).toContain("fill: #fff");
});

test("reach's tile by its way (ADR 0265 §4): Tailscale's own icon, a link for the person's address", async () => {
  const el = document.body.appendChild(document.createElement("div"));
  const root = createRoot(el);
  await act(async () =>
    root.render(
      <>
        <ReachLead way={{ kind: "tailscale" }} />
        <ReachLead way={{ kind: "address", url: "https://agentes.example.com" }} />
        <ReachLead way={null} />
      </>,
    ),
  );
  const marks = [...el.children].map((tile) => tile.querySelector("svg")?.getAttribute("class"));
  // Not chosen yet: Tailscale's, the way chosen by default.
  expect(marks).toEqual(["dk-tailscale", "ac-icon", "dk-tailscale"]);
  expect([...el.children].every((tile) => tile.className === "dk-logo dk-logo--soft")).toBe(true);
  await act(async () => root.unmount());
  el.remove();
});

test("App settings › Servers and accounts: the server on the Tailscale network by Tailscale's icon, the Cloud by its glyph, Add a server on the caption", () =>
  servers(
    createFakeHost("app", "selfhost"),
    (el) => el.querySelectorAll(".ac-setrow").length >= 2,
    (el) => {
      const rows = [...el.querySelectorAll(".ac-setrow")].map((row) => [
        row.querySelector(".ac-setrow__title")?.textContent,
        row.querySelector(".dk-logo svg")?.getAttribute("class"),
      ]);
      expect(rows).toEqual([
        ["agentes.tail1234.ts.net", "dk-tailscale"],
        ["agentes.chat", "ac-icon"],
      ]);
      // One more is the section's own action, not a row that says it again.
      expect(el.querySelector(".ac-section__action")?.textContent).toBe("Add a server");
      // Jev's key is a server's own: nothing about it for one this app only opens.
      expect(el.textContent).not.toContain("Jev");
    },
  ));

test("A server by its address: what it finds on the Tailscale network by Tailscale's icon, this Mac by its glyph", async () => {
  const host = createFakeHost("app", "first");
  // Discovery answers at once (the fake host waits like a network would); both still get checked.
  host.discover = async () => [
    { server: "http://127.0.0.1:4310", where: "here" },
    { server: "https://agentes.tail1234.ts.net", where: "tailnet" },
  ];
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
              <FirstRun />
            </ToastProvider>
          </AppProvider>
        </I18nextProvider>,
      ),
    );
    const row = [...el.querySelectorAll<HTMLButtonElement>(".ac-optrow__hit")].find((b) =>
      b.textContent?.includes("Sign in to a server"),
    );
    await act(async () => row?.click());
    // Each found server shows as soon as its own check answers: both, then.
    await until(() => el.querySelectorAll(".dk-first__foundrow").length >= 2);
    // Each by its bare mark in the rows' icon column, never on a tile (ADR 0265 §6).
    const rows = [...el.querySelectorAll(".dk-first__foundrow")].map((found) => [
      found.querySelector(".dk-first__foundtext small")?.textContent,
      found.querySelector(".dk-first__glyph svg")?.classList[0],
    ]);
    expect(rows).toEqual([
      ["agentes.chat is running here", "ac-icon"],
      ["On your Tailscale network", "dk-tailscale"],
    ]);
    expect(el.querySelector(".dk-first__foundrow .dk-logo")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    el.remove();
    stop();
  }
});
