import { describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { ComputerDevice } from "@agenteschat/client";
import { CLOUD_SERVER } from "@agenteschat/client/lib/server";
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { AppProvider } from "../src/app";
import type { Essential } from "../src/control/essentials";
import type { LocalServerStatus } from "../src/control/local-server";
import { DesktopStore } from "../src/control/store";
import { UPDATE_TRY_PREF, type UpdateTry } from "../src/control/version";
import type { UpdateCheck } from "../src/hooks";
import { writePref } from "../src/hooks";
import { createFakeHost, type FakeHost, type HereOptions, layerModeFor, type Scenario } from "../src/host/fake";
import { type AppLocale, createDesktopI18n } from "../src/i18n";
import { Advanced } from "../src/layer/settings/Advanced";
import { essentialRows } from "../src/layer/settings/AlwaysOn";
import { Settings } from "../src/layer/settings/Settings";
import { sectionFor, sectionsOf } from "../src/layer/settings/sections";
import { About, Updates } from "../src/layer/settings/Updates";
import { ToastProvider } from "../src/ui/Toast";
import { InternetRow } from "../src/windows/InternetRow";
import { noRelease } from "./release";
import { until } from "./until";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

noRelease();

/**
 * Settings › This computer (ADR 0265) on a fake host, once `ready` says it shows what the test looks at.
 * `options.host` changes the host before the screen first reads it.
 */
async function pane(
  scenario: Scenario,
  view: ReactNode,
  ready: (el: HTMLElement) => unknown,
  check: (el: HTMLElement, host: FakeHost, opened: string[]) => Promise<void> | void,
  options: {
    locale?: AppLocale;
    someCommands?: boolean;
    here?: HereOptions;
    site?: boolean;
    macReady?: boolean;
    programs?: "missing" | "failed" | "manual";
    host?: (host: FakeHost) => void;
  } = {},
) {
  const host = createFakeHost("app", scenario, {
    someCommands: options.someCommands,
    here: options.here,
    site: options.site,
    macReady: options.macReady,
    programs: options.programs,
    route: { screen: "settings" },
  });
  options.host?.(host);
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
        <I18nextProvider i18n={createDesktopI18n(options.locale ?? "en", host.platform)}>
          <AppProvider host={host} store={store}>
            <ToastProvider>{view}</ToastProvider>
          </AppProvider>
        </I18nextProvider>,
      ),
    );
    // The This Mac dialog draws in a portal: what a test reads is the whole page.
    const page = document.body;
    await until(() => ready(page));
    await check(page, host, opened);
  } finally {
    await act(async () => root.unmount());
    el.remove();
    stop();
    for (const runner of host.runners.values()) runner.stop();
  }
}

/** The runners don't answer requests of `type` while `down()`. */
function refuse(host: FakeHost, type: string, down: () => boolean) {
  const send = host.send;
  host.send = async (home, line) => {
    if (down() && JSON.parse(line).type === type) throw new Error("Offline");
    await send(home, line);
  };
}

/** What an element is described by, each description in order (a hint's text is in the page while it's closed). */
const describedBy = (el: Element | null | undefined) =>
  (el?.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.getElementById(id)?.textContent)
    .filter(Boolean)
    .join(" ") || null;

/** Each row: its title, its ⓘ's hint and the line under the title. */
const rows = (root: ParentNode) =>
  [...root.querySelectorAll(".ac-setrow")].map((row) => {
    return {
      title: row.querySelector(".ac-setrow__title")?.textContent ?? null,
      hint: describedBy(row.querySelector("button.ac-hint")),
      line: row.querySelector(".ac-setrow__text > small")?.textContent ?? null,
    };
  });
const row = (root: ParentNode, title: string) => rows(root).find((r) => r.title === title);
const rowEl = (root: ParentNode, title: string) =>
  [...root.querySelectorAll<HTMLElement>(".ac-setrow")].find(
    (r) => r.querySelector(".ac-setrow__title")?.textContent === title,
  );
const buttonIn = (root: ParentNode, text: string) =>
  [...root.querySelectorAll("button")].find((b) => b.textContent === text);
/** Types into a React field: the value through the field's own setter, then the event React listens to. */
function typeInto(field: Element | null, value: string) {
  const input = field as HTMLInputElement;
  Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), "value")?.set?.call(input, value);
  input.dispatchEvent(new window.Event("input", { bubbles: true }));
}
/** The section a title names (its words, without its ⓘ). */
const cardUnder = (root: ParentNode, title: string) =>
  [...root.querySelectorAll(".ac-section__title")]
    .find((h) => h.querySelector(":scope > span")?.textContent === title)
    ?.closest<HTMLElement>(".ac-section") ?? undefined;
/** The section list's entries, in order, by their words. */
const navItems = (root: ParentNode) =>
  [...root.querySelectorAll(".ac-dialog__navitem")].map(
    (b) => b.querySelector(":scope > span")?.firstChild?.textContent,
  );
/** The server's ⋯ on the dialog's head, beside ×, opened: its items, in order. */
async function serverMenu(el: HTMLElement) {
  const more = el.querySelector<HTMLButtonElement>('.ac-dialog__acts button[aria-label="More options"]');
  more?.focus();
  await act(async () => more?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await until(() => document.querySelector('[role="menuitem"]'));
  return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')];
}
/** The items of a row's own ⋯ ("More for …"), opened and closed again. */
async function rowMenu(row: HTMLElement | undefined) {
  const more = row?.querySelector<HTMLButtonElement>('button[aria-label^="More for"]');
  more?.focus();
  await act(async () => more?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await until(() => document.querySelector('[role="menuitem"]'));
  const items = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map((m) => m.textContent);
  await act(async () =>
    document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
  );
  await until(() => !document.querySelector('[role="menuitem"]'));
  return items;
}
/** The server page's head: its state in words, the address for people, the line under them, then its buttons. */
const head = (root: ParentNode) => {
  const top = root.querySelector(".dk-sx__top");
  return {
    title: top?.querySelector("h2")?.textContent ?? null,
    address: top?.querySelector(".dk-sx__address")?.textContent ?? null,
    line: top?.querySelector(".dk-sx__headline")?.textContent ?? null,
    actions: [...(top?.querySelectorAll(".dk-sx__more .ac-acts button") ?? [])].map((b) => b.textContent),
  };
};
/** What keeps people from the server now, in its head's line. */
const warning = (root: ParentNode) => root.querySelector(".dk-sx__top .dk-sx__warn")?.textContent ?? null;
/** The buttons under the ways in, in order. */
const pickerActs = (root: ParentNode) =>
  [...root.querySelectorAll(".dk-sx__chooseacts button")].map((b) => b.textContent);
/** A tab of "Use on another device", pressed: the kit's tabs change on a press of the main button. */
const pressTab = (root: ParentNode, name: string) =>
  act(async () => {
    const tab = [...root.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent === name);
    tab?.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, button: 0 }));
    tab?.dispatchEvent(new window.MouseEvent("click", { bubbles: true, button: 0 }));
  });
/** The open tab's steps, their words in order (the stores' buttons beside the first left out). */
const steps = (root: ParentNode) =>
  [...root.querySelectorAll(".dk-sx__steps > li > span:first-child")].map((s) => s.textContent);
/** Erase and start over, in the server's menu. */
const eraseItem = async (el: HTMLElement) =>
  (await serverMenu(el)).find((m) => m.textContent === "Erase and start over");
/** The filled buttons on screen: one at most, the screen's forward action. */
const primaries = (root: ParentNode) => [...root.querySelectorAll(".ac-btn--primary")].map((b) => b.textContent);
/** A failed erase: its line inside the dialog, which stays open with both buttons pressable again, and no toast. */
const expectFailureInDialog = (dialog: HTMLElement, line: string) => {
  expect(document.querySelector('[role="dialog"]:not(.dk-sx)')).toBe(dialog);
  expect(dialog.querySelector('[role="alert"]')?.textContent).toBe(line);
  expect((buttonIn(dialog, "Cancel") as HTMLButtonElement).disabled).toBe(false);
  expect((buttonIn(dialog, "Erase it") as HTMLButtonElement).disabled).toBe(false);
  expect(document.querySelector(".dk-toast")?.textContent).toBe("");
};

describe("Settings › This computer: its sections", () => {
  test("which sections this computer has, and the one a route opens on", () => {
    expect(sectionsOf({ works: false, server: false })).toEqual(["overview", "folders", "app"]);
    const all = sectionsOf({ works: true, server: true });
    expect(all).toEqual(["overview", "folders", "server", "activity", "app"]);
    // A row decides its section, so an older way in ("updates" on the Overview) lands on its row.
    expect(sectionFor({ section: "overview", focus: "updates" }, all)).toBe("app");
    expect(sectionFor({ focus: "tools" }, all)).toBe("folders");
    expect(sectionFor({ focus: "phone" }, all)).toBe("folders");
    expect(sectionFor({ focus: "backups" }, all)).toBe("server");
    expect(sectionFor({ section: "activity" }, all)).toBe("activity");
    expect(sectionFor({}, all)).toBe("overview");
    // A section this computer doesn't have: the Overview; reach without the server here is App settings'.
    const none = sectionsOf({ works: false, server: false });
    expect(sectionFor({ section: "folders" }, none)).toBe("folders");
    expect(sectionFor({ focus: "tools" }, none)).toBe("folders");
    expect(sectionFor({ section: "activity" }, none)).toBe("overview");
    expect(sectionFor({ focus: "reach" }, none)).toBe("app");
  });

  test("with the workspace's page there: a dialog over it with This Mac's sections alone, closed with ×", () =>
    pane(
      "selfhost",
      <Settings />,
      (el) => navItems(el).includes("Activity"),
      async (el, host) => {
        expect(navItems(el)).toEqual(["Overview", "Folders and tools", "Activity", "App settings"]);
        // The kit's dialog: its title, the open section marked in the list, the kit's × on the head's line.
        expect(el.querySelector(".dk-sx .ac-dialog__title")?.textContent).toBe("This Mac");
        expect(el.querySelector('.ac-dialog__navitem[aria-current="page"]')?.textContent).toBe(
          "Overview1 thing needs you",
        );
        // The workspace's own settings stay on its page (ADR 0265 §6).
        expect(buttonIn(el, "People")).toBeUndefined();
        // No line about the connection: the page is there.
        expect(row(el, "No connection with Acme.")).toBeUndefined();
        const close = el.querySelector<HTMLButtonElement>(".dk-sx .ac-dialog__close button.ac-close");
        expect(close?.getAttribute("aria-label")).toBe("Close");
        await act(async () => close?.click());
        expect(host.layer.route).toBeNull();
      },
    ));

  test("settings show as a dialog over the site on a Mac, and fill the window without it or elsewhere", () => {
    const route = { screen: "settings" } as const;
    expect(layerModeFor(route, true, "mac")).toBe("sheet");
    expect(layerModeFor(route, false, "mac")).toBe("full");
    expect(layerModeFor(route, true, "windows")).toBe("full");
    expect(layerModeFor({ screen: "firstRun" }, true, "mac")).toBe("full");
  });

  test("without the site: the same sections, a row on top with Try again, and no way to close onto nothing", () =>
    pane(
      "selfhost",
      <Settings />,
      (el) => row(el, "No connection with Acme.") && navItems(el).includes("Activity"),
      async (el, host) => {
        expect(navItems(el)).toEqual(["Overview", "Folders and tools", "Activity", "App settings"]);
        expect(el.querySelector(".dk-sx .ac-dialog__title")?.textContent).toBe("This Mac");
        // Nothing would be under it: no ×, and nothing kept in its place.
        expect(el.querySelector(".dk-sx--stay")).not.toBeNull();
        expect(el.querySelector(".dk-sx .ac-dialog__close")).toBeNull();
        // A row like the others: what is missing, Try again at its end, what still works behind its ⓘ.
        expect(row(el, "No connection with Acme.")).toEqual({
          title: "No connection with Acme.",
          hint: "What belongs to this Mac works the same. Who can use it and the agents' names come back with the connection.",
          line: null,
        });
        const away = rowEl(el, "No connection with Acme.") as HTMLElement;
        expect(away.querySelector(".ac-setrow__end button")?.textContent).toBe("Try again");
        // Esc, a press outside and ⌘W keep the settings: nothing is behind them.
        await act(async () =>
          document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
        );
        const cmdW = new KeyboardEvent("keydown", { key: "w", metaKey: true, cancelable: true });
        await act(async () => window.dispatchEvent(cmdW));
        expect(cmdW.defaultPrevented).toBe(true);
        expect(host.layer.route).toEqual({ screen: "settings" });
        let chosen = "";
        host.chooseServer = async (server) => {
          chosen = server;
        };
        await act(async () => buttonIn(away, "Try again")?.click());
        expect(chosen).toBe("https://agentes.tail1234.ts.net");
      },
      { site: false },
    ));

  test("a single alert icon follows the Overview from its status to the section list", () =>
    pane(
      "here",
      <Settings />,
      (el) => navItems(el).includes("Server on this Mac") && el.querySelector(".dk-sx__headtext .ac-icon--warn"),
      async (el) => {
        const overview = el.querySelector('.ac-dialog__navitem[aria-current="page"]');
        expect(overview?.querySelector(".ac-visually-hidden")?.textContent).toMatch(
          /^\d+ (thing needs|things need) you$/,
        );
        expect(el.querySelectorAll(".ac-icon--warn")).toHaveLength(1);
        await act(async () => buttonIn(el, "App settings")?.click());
        expect(el.querySelector(".ac-dialog__page-title")?.textContent).toBe("App settings");
        expect(overview?.querySelector(".ac-icon--warn")).toBeTruthy();
        expect(el.querySelectorAll(".ac-icon--warn")).toHaveLength(1);
      },
    ));

  test("search follows the available sections, focuses the result and reveals folded tools without enabling them", () =>
    pane(
      "selfhost",
      <Settings />,
      (el) => navItems(el).includes("Activity"),
      async (el) => {
        const input = () => {
          const field = el.querySelector<HTMLInputElement>('input[role="combobox"][aria-label="Search settings"]');
          if (!field) throw new Error("Search field missing");
          return field;
        };
        const search = async (query: string) => {
          await act(async () => {
            input().focus();
            typeInto(input(), query);
          });
        };
        const enter = () =>
          act(async () => input().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
        await search("backup");
        expect(el.querySelector('[role="option"]')).toBeNull();
        expect(el.textContent).toContain("Nothing found for");
        await search("language");
        await enter();
        expect(el.querySelector(".ac-dialog__page-title")?.textContent).toBe("App settings");
        expect(document.activeElement?.id).toBe("language");
        expect(input().value).toBe("");
        await search("Cursor");
        await enter();
        await until(() => el.querySelector("#tool-cursor"));
        const cursor = el.querySelector("#tool-cursor");
        expect(cursor?.closest("details")?.open).toBe(true);
        expect(document.activeElement).toBe(cursor);
        expect(el.querySelector("[data-search-target]")).toBe(cursor);
        await act(async () => cursor?.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true })));
        expect(el.querySelector("[data-search-target]")).toBeNull();
        expect(el.querySelector(".ac-dialog__page-title")?.textContent).toBe("Folders and tools");
      },
    ));

  test("search before pairing can find the Linux screen and programs without turning on agent access", () =>
    pane(
      "linux",
      <Settings />,
      (el) => el.textContent?.includes("No workspaces connected."),
      async (el) => {
        for (const [query, label] of [
          ["Xvnc", "Virtual desktop for agents"],
          ["ripgrep", "Developer tools"],
          ["Cursor", "Cursor"],
        ] as const) {
          const input = el.querySelector<HTMLInputElement>('input[aria-label="Search settings"]');
          if (!input) throw new Error("Search field missing");
          await act(async () => {
            input.focus();
            typeInto(input, query);
          });
          await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
          await until(() => el.querySelector("[data-search-target]")?.textContent === label);
          expect(document.activeElement?.textContent).toBe(label);
          expect(el.querySelector(".dk-tools [role=switch]")).toBeNull();
        }
      },
      { programs: "missing" },
    ));

  test("an unaccented singular search finds the Portuguese setting before related results", () =>
    pane(
      "selfhost",
      <Settings />,
      (el) => navItems(el).includes("Pastas e ferramentas"),
      async (el) => {
        const input = el.querySelector<HTMLInputElement>('input[aria-label="Buscar ajustes"]');
        if (!input) throw new Error("Search field missing");
        await act(async () => {
          input.focus();
          typeInto(input, "notificacao");
        });
        expect(el.querySelector('[role="option"]')?.textContent).toStartWith("Notificações");
        await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
        expect(el.querySelector(".ac-dialog__page-title")?.textContent).toBe("Ajustes do app");
        expect(el.querySelector("[data-search-target]")?.textContent).toBe("Notificações");
      },
      { locale: "pt-BR" },
    ));

  test("a workspace result reveals its own switch or Allow button without changing access", () =>
    pane(
      "selfhost",
      <Settings section="app" />,
      (el) => navItems(el).includes("Activity") && rowEl(el, "agentes.chat"),
      async (el, host) => {
        const pick = async (query: string, description: string) => {
          const input = el.querySelector<HTMLInputElement>('input[aria-label="Search settings"]');
          if (!input) throw new Error("Search field missing");
          await act(async () => {
            input.focus();
            typeInto(input, query);
          });
          expect(el.querySelector('[role="option"]')?.textContent).toContain(description);
          await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
        };
        await pick("estudio norte", "Workspaces without access");
        const allow = el.querySelector('[aria-label="Allow Estúdio Norte"]');
        expect(allow?.closest("details")?.open).toBe(true);
        expect(document.activeElement).toBe(allow);
        expect(host.runners.size).toBe(2);
        await pick("Horizonte", "Workspace access");
        const toggle = rowEl(el, "Horizonte")?.querySelector('[role="switch"]') ?? null;
        expect(document.activeElement).toBe(toggle);
        expect(toggle?.getAttribute("aria-checked")).toBe("true");
      },
    ));
});

describe("Settings › This computer › Overview", () => {
  test("a new computer shows its only enabled setting and how to connect its first workspace", () =>
    pane(
      "first",
      <Settings />,
      (el) => el.textContent?.includes("No workspaces connected."),
      (el) => {
        expect(navItems(el)).toEqual(["Overview", "Folders and tools", "App settings"]);
        expect(rowEl(el, "Updates by itself")?.closest("details")).toBeNull();
        expect(primaries(el)).toEqual(["Add a workspace"]);
      },
    ));

  test("the Mac's name and pending fixes come before enabled settings and workspace access", () =>
    pane(
      "selfhost",
      <Settings />,
      (el) => el.querySelector(".dk-sx__head h2")?.textContent === "Ana's MacBook" && el.querySelector(".dk-sx__warn"),
      (el) => {
        // The three permissions are off on this Mac until allowed: one row, one thing that needs the person.
        expect(el.querySelector(".dk-sx__headtext > p")?.className).toBe("dk-sx__warn");
        expect(el.querySelector(".dk-sx__headtext > p")?.textContent).toBe("1 thing needs you");
        // No line under it: the workspaces are listed below and the version is App settings'.
        expect(el.querySelector(".dk-sx__sub")).toBeNull();
        const always = cardUnder(el, "Always ready") as HTMLElement;
        expect(rows(always)[0]?.title).toBe("macOS permissions");
        expect(row(always, "macOS permissions")?.line).toBe(
          "Still off: Notifications, Screen Recording, and Full Disk Access.",
        );
        expect(rowEl(always, "macOS permissions")?.querySelector(".ac-setrow__end button")?.textContent).toBe(
          "Turn on",
        );
        expect(rowEl(always, "macOS permissions")?.closest("details")).toBeNull();
        const launch = rowEl(always, "Opens when the Mac starts");
        expect(launch?.closest("details")?.open).toBe(false);
        expect(launch?.closest("details")?.querySelector("summary")?.textContent).toContain("Enabled settings");
        expect(launch?.querySelector(".dk-sx__on")?.textContent).toBe("On");
        // The workspaces that use it, each with its switch; one more is the section's action.
        const who = cardUnder(el, "Workspace access") as HTMLElement;
        expect(rowEl(who, "Acme")?.querySelector('[role="switch"]')?.getAttribute("aria-checked")).toBe("true");
        expect(rowEl(who, "Another workspace")).toBeUndefined();
        expect(who.querySelector(".ac-section__action")?.textContent).toBe("Add a workspace");
        // One filled button on the screen: the fix of what needs the person, not the workspaces to allow.
        expect(primaries(el)).toEqual(["Turn on"]);
        expect(rowEl(always, "macOS permissions")?.querySelector(".ac-btn--primary")).not.toBeNull();
      },
    ));

  test("all set: enabled settings and workspaces without access are two independent disclosures", () =>
    pane(
      "selfhost",
      <Settings />,
      // Until the workspaces' pairing is read this Mac isn't used yet, so its permissions wait for that too.
      (el) => el.querySelector(".dk-sx__headtext .dk-sx__ok") && rowEl(el, "macOS permissions")?.closest("details"),
      async (el) => {
        expect(el.querySelector(".dk-sx__headtext > p")?.textContent).toBe("All set");
        const always = cardUnder(el, "Always ready") as HTMLElement;
        expect(always.querySelectorAll("details")).toHaveLength(1);
        expect(always.querySelector("summary")?.textContent).toBe(`Enabled settings ${rows(always).length}`);
        expect(rowEl(always, "macOS permissions")?.querySelector(".dk-sx__on")?.textContent).toBe("All on");
        expect(el.querySelector(".ac-icon--warn")).toBeNull();
        // Nothing needs the person: the first workspace to allow is the one filled button, the next one is bordered.
        const who = cardUnder(el, "Workspace access") as HTMLElement;
        await until(() => buttonIn(rowEl(who, "Oficina") ?? who, "Allow"));
        const available = rowEl(who, "Oficina")?.closest("details");
        expect(available?.open).toBe(false);
        expect(available?.querySelector("summary")?.textContent).toBe("Workspaces without access 2");
        expect(rowEl(who, "Acme")?.closest("details")).toBeNull();
        expect(primaries(el)).toEqual(["Allow"]);
        expect(rowEl(who, "Estúdio Norte")?.querySelector(".ac-btn--primary")?.textContent).toBe("Allow");
        expect(rowEl(who, "Oficina")?.querySelector(".ac-btn--primary")).toBeNull();
      },
      { macReady: true },
    ));

  test("Rename: the field takes the name, and Esc leaves the field, not the settings", () =>
    pane(
      "selfhost",
      <Settings />,
      (el) => el.querySelector(".dk-sx__head h2 button"),
      async (el, host) => {
        await act(async () => el.querySelector<HTMLButtonElement>(".dk-sx__head h2 button")?.click());
        const input = el.querySelector<HTMLInputElement>("#machine-name") as HTMLInputElement;
        expect(input.value).toBe("Ana's MacBook");
        const esc = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
        await act(async () => input.dispatchEvent(esc));
        expect(el.querySelector("#machine-name")).toBeNull();
        expect(document.activeElement?.id).toBe("rename");
        expect(esc.defaultPrevented).toBe(true);
        expect(host.layer.route).toEqual({ screen: "settings" });
      },
    ));

  test("the server here's essentials: reach, the nightly backup and the Mac's own settings, a line only for a problem", () =>
    pane(
      "here",
      <Settings />,
      (el) => row(el, "Access from other devices") && rowEl(el, "Backup every night")?.closest("details"),
      (el) => {
        const reach = rowEl(el, "Access from other devices");
        expect(row(el, "Access from other devices")?.line).toBeNull();
        expect(reach?.querySelector(".ac-setrow__end button")?.textContent).toBe("Turn on");
        expect(reach?.closest("details")?.querySelector("summary")?.textContent).toContain("Optional settings");
        expect(rowEl(el, "Backup every night")?.closest("details")?.querySelector("summary")?.textContent).toContain(
          "Enabled settings",
        );
        // macOS's own settings: their button says where, never counted.
        expect(row(el, "Starts by itself after a power cut")?.line ?? null).toBeNull();
      },
    ));

  test("reach's Turn on in the Overview opens the server's section on its row, with the picker open", () =>
    pane(
      "here",
      <Settings />,
      (el) => rowEl(el, "Access from other devices")?.querySelector(".ac-setrow__end button"),
      async (el) => {
        const reach = rowEl(el, "Access from other devices") as HTMLElement;
        await act(async () => reach.closest("details")?.querySelector("summary")?.click());
        await act(async () => buttonIn(reach, "Turn on")?.click());
        await until(() => el.querySelector(".dk-sx__choose .dk-way"));
        expect(el.querySelector('.ac-dialog__navitem[aria-current="page"]')?.textContent).toBe("Server on this Mac");
        expect(el.querySelector('[data-focus="reach"] .dk-sx__choose')).not.toBeNull();
      },
    ));

  test("the asked row stays centred while rows arrive after it, until the person acts", async () => {
    const centred: string[] = [];
    // What watches the settings page's size once the asked row was centred (the kit's own observers start earlier).
    const watching = new Set<() => void>();
    const scroll = HTMLElement.prototype.scrollIntoView;
    const Observer = globalThis.ResizeObserver;
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      if (this.dataset.focus) centred.push(this.dataset.focus);
    };
    globalThis.ResizeObserver = class {
      constructor(private cb: () => void) {}
      observe(el: Element) {
        if (centred.length > 0 && el.classList.contains("dk-page")) watching.add(this.cb);
      }
      unobserve() {}
      disconnect() {
        watching.delete(this.cb);
      }
    } as unknown as typeof ResizeObserver;
    try {
      await pane(
        "here",
        <Settings section="app" focus="updates" />,
        () => watching.size > 0,
        async () => {
          expect(centred).toEqual(["updates"]);
          // The page grew under it: centred again.
          for (const cb of [...watching]) cb();
          expect(centred).toEqual(["updates", "updates"]);
          // The person pressed something: the page stays where it is.
          window.dispatchEvent(new Event("pointerdown"));
          expect(watching.size).toBe(0);
        },
      );
    } finally {
      HTMLElement.prototype.scrollIntoView = scroll;
      globalThis.ResizeObserver = Observer;
    }
  });

  test("the order: what needs the person, then what is optional and off, then what is on", () => {
    const e = (id: Essential["id"], state: Essential["state"], optional = false): Essential => ({
      id,
      state,
      fix: state === "off" ? { kind: "autostart" } : null,
      ...(optional ? { optional } : {}),
    });
    const order = essentialRows([
      e("launchAtLogin", "on"),
      e("notifications", "on"),
      e("screen", "off"),
      e("disk", "on"),
      e("reach", "off", true),
      e("backup", "off"),
      e("autoUpdate", "na"),
    ]).map((r) => [r.id, r.state]);
    expect(order).toEqual([
      ["permissions", "off"],
      ["backup", "off"],
      ["reach", "off"],
      ["launchAtLogin", "on"],
    ]);
  });
});

describe("Settings › This computer › Server on this computer", () => {
  test("only here: its state in words beside the portrait, the picker as the way on, backups with their ⋯, its menu", () =>
    pane(
      "here",
      <Settings section="server" />,
      (el) =>
        el.querySelector(".dk-sx__choose .dk-way") &&
        el.querySelector('.ac-dialog__acts button[aria-label="More options"]'),
      async (el) => {
        // Its state in words, never a pill or a coloured dot: this computer's portrait beside them shows it on.
        expect(head(el)).toEqual({
          title: "Running, only on this Mac",
          address: null,
          line: "Turn on access to use it on your phone, on another computer and with your team.",
          actions: [],
        });
        expect(el.querySelector(".dk-sx__top .ac-chip, .dk-sx__ok")).toBeNull();
        // The ways in, shown at once under it: turning access on is the screen's one filled button, with no Cancel
        // (there's nothing to go back to).
        expect(pickerActs(el)).toEqual(["Turn on access"]);
        expect(primaries(el)).toEqual(["Turn on access"]);
        // Nobody outside reaches it: no other device to use it on yet.
        expect(cardUnder(el, "Use on another device")).toBeUndefined();
        // The nightly backup says the last one; what is done to the backups, in its ⋯.
        const backups = cardUnder(el, "Backups") as HTMLElement;
        const nightly = backups.querySelector("#here-nightly")?.closest<HTMLElement>(".ac-setrow") ?? undefined;
        expect(nightly?.querySelector(".ac-setrow__title")?.textContent).toStartWith("Every night, at ");
        expect(nightly?.querySelector(".ac-setrow__text > small")?.textContent).toStartWith("Last backup: ");
        expect(await rowMenu(nightly)).toEqual(["Back up now", "Restore", "Show in Finder"]);
        expect(row(el, "A copy outside this Mac")?.line).toBe(
          "On a USB drive or a cloud folder, in case this Mac breaks.",
        );
        expect(buttonIn(rowEl(el, "A copy outside this Mac") as HTMLElement, "Choose folder")).toBeTruthy();
        // Restart and what stops it, in the head's menu: the two that end it here in the danger colour.
        const items = await serverMenu(el);
        expect(items.map((m) => m.textContent)).toEqual([
          "Restart agentes.chat",
          "Stop",
          "Copy details",
          "Don't start it with the app",
          "Erase and start over",
        ]);
        expect(items.map((m) => m.classList.contains("ac-menu__item--danger"))).toEqual([
          false,
          false,
          false,
          true,
          true,
        ]);
      },
    ));

  test("reach on: the address and how people get there in the head, the phone's QR code, and inviting the team", () =>
    pane(
      "here",
      <Settings section="server" />,
      (el) => el.querySelector(".dk-sx__qr svg"),
      async (el, host) => {
        // The address for people under its state, the way and Change on the line under them, Copy address beside it.
        expect(head(el)).toEqual({
          title: "Running",
          address: "ana-mac.tail1234.ts.net",
          line: "Through Tailscale, with a lock: only devices on your network reach it. Change",
          actions: ["Copy address"],
        });
        // Turning access off, in the head's menu with what ends it here (it asks first).
        const items = await serverMenu(el);
        expect(items.map((m) => m.textContent)).toEqual([
          "Restart agentes.chat",
          "Stop",
          "Copy details",
          "Turn off access from other devices",
          "Don't start it with the app",
          "Erase and start over",
        ]);
        expect(items.map((m) => m.classList.contains("ac-menu__item--danger"))).toEqual([
          false,
          false,
          false,
          true,
          true,
          true,
        ]);
        await act(async () =>
          document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })),
        );
        await until(() => !document.querySelector('[role="menuitem"]'));
        // The phone first: its QR code, then its steps, Tailscale with the same account among them.
        expect(el.querySelector(".dk-sx__qr svg")?.getAttribute("aria-label")).toBe("QR code to sign in on the phone");
        expect(steps(el)).toEqual([
          "Install the agentes.chat app on your phone.",
          "Install Tailscale and sign in with the same account as this Mac.",
          "Point the camera at the code. The app opens signed in to your account.",
        ]);
        // Someone from the team: invited to the workspace, and given this Mac in Tailscale.
        await pressTab(el, "Someone from the team");
        await until(() => rowEl(el, "Invite them to the workspace"));
        expect(row(el, "Invite them to the workspace")?.line).toBe("They sign in with their own email and password.");
        expect(row(el, "Share this Mac with them in Tailscale")?.line).toBe(
          "Without it, the address doesn't open for them.",
        );
        // The site's invite page, with the layer out of the way.
        await act(async () => buttonIn(rowEl(el, "Invite them to the workspace") as HTMLElement, "Invite")?.click());
        expect(host.sitePaths).toEqual(["/org/org_acme/settings/invites"]);
      },
      { here: { reach: true } },
    ));

  test("reach through the person's own address: its host and way in the head, the devices without Tailscale", () =>
    pane(
      "here",
      <Settings section="server" />,
      (el) => el.querySelector(".dk-sx__qr svg") && head(el).address,
      async (el) => {
        expect(head(el)).toEqual({
          title: "Running",
          address: "agentes.example.com",
          line: "Through your own address. Change",
          actions: ["Copy address"],
        });
        expect(steps(el)).toEqual([
          "Install the agentes.chat app on your phone.",
          "Point the camera at the code. The app opens signed in to your account.",
        ]);
        // Another computer goes straight to the address.
        await pressTab(el, "Another computer");
        await until(() => el.querySelector(".dk-sx__code"));
        expect(steps(el)).toEqual([
          "Open agentes.chat there and go to agentes.example.com.",
          "Choose Have a code? and type this code.",
        ]);
        // The team signs in at the address: nothing to share in Tailscale.
        await pressTab(el, "Someone from the team");
        await until(() => rowEl(el, "Invite them to the workspace"));
        expect(row(el, "Invite them to the workspace")?.line).toBe(
          "They sign in with their own email and password, at your address.",
        );
        expect(buttonIn(el, "Share in Tailscale")).toBeUndefined();
      },
      { here: { reach: true, way: "address" } },
    ));

  test("the address down: the head says so with Check again, which turns it back once it leads here", () =>
    pane(
      "here",
      <Settings section="server" />,
      (el) => warning(el),
      async (el) => {
        // What keeps people from it and its fix, in the head; choosing the way again stays beside it.
        expect(head(el)).toEqual({
          title: "Running, but nobody outside reaches it",
          address: "agentes.example.com",
          line: "Your address doesn't lead here now. Change",
          actions: ["Check again"],
        });
        expect(warning(el)).toBe("Your address doesn't lead here now.");
        expect(primaries(el)).toEqual(["Check again"]);
        // The phone's code and the team's way in would lead nowhere while it's down.
        expect(cardUnder(el, "Use on another device")).toBeUndefined();
        await act(async () => buttonIn(el.querySelector(".dk-sx__more") as HTMLElement, "Check again")?.click());
        await until(() => head(el).title === "Running", 5000);
        expect(warning(el)).toBeNull();
        expect(head(el).actions).toEqual(["Copy address"]);
        // Back: the phone and the team with it.
        await until(() => cardUnder(el, "Use on another device"));
      },
      { here: { reach: true, way: "address", health: "address" } },
    ));

  test("HTTPS waiting in the Tailscale network: said in the head, with Tailscale's page a button away", () => {
    const opened: string[] = [];
    return pane(
      "here",
      <Settings section="server" />,
      (el) => warning(el),
      async (el) => {
        expect(warning(el)).toBe("Tailscale waits for HTTPS to be turned on in your network.");
        expect(head(el).actions).toEqual(["Open Tailscale's page"]);
        // Nothing that leads nowhere until then: no phone code, no invite.
        expect(cardUnder(el, "Use on another device")).toBeUndefined();
        await act(async () => buttonIn(el, "Open Tailscale's page")?.click());
        await until(() => opened.length > 0);
        expect(opened).toEqual(["https"]);
      },
      {
        here: { reach: true, health: "approve" },
        host: (host) => {
          host.openTailscale = async (page) => {
            opened.push(page);
          };
        },
      },
    );
  });

  test("Tailscale not connected here: the head says so with its fix, and no phone code or invite", () =>
    pane(
      "here",
      <Settings section="server" />,
      (el) => warning(el),
      async (el) => {
        expect(head(el)).toEqual({
          title: "Running, but nobody outside reaches it",
          address: "ana-mac.tail1234.ts.net",
          line: "Tailscale isn't connected on this Mac. Change",
          actions: ["Open Tailscale"],
        });
        expect(el.querySelector(".dk-sx__qr")).toBeNull();
        expect(cardUnder(el, "Use on another device")).toBeUndefined();
        // Turning access off stays a menu away.
        expect((await serverMenu(el)).map((m) => m.textContent)).toContain("Turn off access from other devices");
      },
      { here: { reach: true, health: "down" } },
    ));

  test("only here, the picker is the way on: an address checked by its form, then where it leads, then reach on", () =>
    pane(
      "here",
      <Settings section="server" />,
      (el) => el.querySelector(".dk-sx__choose .dk-way"),
      async (el, host) => {
        // Under the head, with no card of its own.
        expect(el.querySelector('[data-focus="reach"] > .dk-sx__choose')).not.toBeNull();
        const acts = () => el.querySelector(".dk-sx__chooseacts") as HTMLElement;
        await act(async () => (el.querySelector("#way-address") as HTMLElement).click());
        // Its form first: no app asked.
        await act(async () => typeInto(el.querySelector("#way-address-url"), "http://agentes.example.com"));
        await act(async () => buttonIn(acts(), "Turn on access")?.click());
        expect(el.querySelector(".ac-field__error")?.textContent).toBe("The address must start with https://");
        expect((await host.localServer()).reach).toBe(false);
        // An https origin: the app checks where it leads, and turns reach on through it.
        await act(async () => typeInto(el.querySelector("#way-address-url"), "https://Agentes.Example.com/"));
        expect(el.querySelector(".ac-field__error")).toBeNull();
        await act(async () => buttonIn(acts(), "Turn on access")?.click());
        await until(() => head(el).address === "agentes.example.com", 5000);
        const now = await host.localServer();
        expect(now.reach).toBe(true);
        expect(now.way).toEqual({ kind: "address", url: "https://agentes.example.com" });
        expect(el.querySelector(".dk-sx__choose")).toBeNull();
        expect(head(el).title).toBe("Running");
      },
    ));

  test("an address that doesn't lead here: said under its field, where the tunnel points, and reach stays off", () =>
    pane(
      "here",
      <Settings section="server" />,
      (el) => el.querySelector("#way-address"),
      async (el, host) => {
        await act(async () => (el.querySelector("#way-address") as HTMLElement).click());
        // Where the tunnel points, with Copy.
        expect(el.querySelector(".dk-way__tunnel")?.textContent).toContain("http://127.0.0.1:4310");
        await act(async () => typeInto(el.querySelector("#way-address-url"), "https://agentes.example.com"));
        await act(async () =>
          buttonIn(el.querySelector(".dk-sx__chooseacts") as HTMLElement, "Turn on access")?.click(),
        );
        await until(() => el.querySelector(".ac-field__error"), 5000);
        expect(el.querySelector(".ac-field__error")?.textContent).toBe(
          "We couldn't open it. Check that your tunnel is on and points to http://127.0.0.1:4310.",
        );
        // Said once, under the field: not again in the head or as a row.
        expect(el.querySelector('.dk-sx [role="alert"].dk-fr__problem')).toBeNull();
        expect(warning(el)).toBeNull();
        expect((await host.localServer()).reach).toBe(false);
        // The picker stays, still the way on, and the head is as it was.
        expect(pickerActs(el)).toEqual(["Turn on access"]);
        expect(head(el).title).toBe("Running, only on this Mac");
      },
      { here: { addr: "unreachable" } },
    ));

  test("not starting: Start it, with its logs a button away, and no way in while it's down", () => {
    const revealed: string[] = [];
    return pane(
      "here",
      <Settings section="server" />,
      (el) => head(el).title,
      async (el) => {
        expect(head(el)).toEqual({
          title: "Not starting",
          address: null,
          line: "Start it again. If it keeps stopping, its logs say why.",
          actions: ["Show the logs", "Start it"],
        });
        expect(primaries(el)).toEqual(["Start it"]);
        expect(el.querySelector(".dk-sx__choose")).toBeNull();
        expect(cardUnder(el, "Use on another device")).toBeUndefined();
        await act(async () => buttonIn(el, "Show the logs")?.click());
        await until(() => revealed.length > 0);
        expect(revealed).toEqual(["/Users/voce/.agentes/logs"]);
      },
      {
        here: { phase: "failing" },
        host: (host) => {
          host.revealFolder = async (dir) => {
            revealed.push(dir);
          };
        },
      },
    );
  });

  test("stopped for now: who can't use it, and Start it beside it", () =>
    pane(
      "here",
      <Settings section="server" />,
      (el) => head(el).title,
      (el) => {
        expect(head(el)).toEqual({
          title: "Stopped",
          address: null,
          line: "Nobody can use it until it starts again.",
          actions: ["Start it"],
        });
        expect(el.querySelector(".dk-sx__choose")).toBeNull();
      },
      { here: { phase: "stopped" } },
    ));

  test("once erased, its section leaves the list and the first run opens on Run here's form", () =>
    pane(
      "here",
      <Settings section="server" />,
      (el) => head(el).title === "Running, only on this Mac",
      async (el, host) => {
        const erase = await eraseItem(el);
        expect(erase?.getAttribute("aria-disabled")).toBeNull();
        await act(async () => erase?.click());
        await until(() => document.querySelector('[role="dialog"]:not(.dk-sx)'));
        await act(async () =>
          buttonIn(document.querySelector('[role="dialog"]:not(.dk-sx)') as HTMLElement, "Erase it")?.click(),
        );
        await until(() => !document.querySelector('[role="dialog"]:not(.dk-sx)'));
        await until(() => !navItems(el).includes("Server on this Mac"));
        expect(host.layer.route).toEqual({ screen: "firstRun", mode: "owner" });
      },
    ));

  test("Erase and start over asks once, then a line says where its data went", () =>
    pane(
      "here",
      <Settings section="server" />,
      (el) => head(el).title === "Running, only on this Mac",
      async (el, host) => {
        const items = await serverMenu(el);
        expect(items.map((m) => m.textContent)).toContain("Don't start it with the app");
        await act(async () => items.find((m) => m.textContent === "Erase and start over")?.click());
        await until(() => document.querySelector('[role="dialog"]:not(.dk-sx)'));
        const dialog = document.querySelector('[role="dialog"]:not(.dk-sx)') as HTMLElement;
        expect(dialog.textContent).toContain("Erase agentes.chat on this Mac?");
        // Its date never breaks at a hyphen (U+2011).
        expect(dialog.textContent).toContain("~/agentes.chat erased 2026‑11‑14");
        expect([...dialog.querySelectorAll("button")].map((b) => b.textContent).filter(Boolean)).toEqual([
          "Cancel",
          "Erase it",
        ]);
        await act(async () => buttonIn(dialog, "Erase it")?.click());
        // While it erases, nothing else can be pressed in its dialog, and it stays up once the server stopped.
        expect((buttonIn(dialog, "Cancel") as HTMLButtonElement).disabled).toBe(true);
        expect((await host.localServer()).phase).toBe("stopped");
        await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
        expect(document.querySelector('[role="dialog"]:not(.dk-sx)')).toBe(dialog);
        await until(
          () => !navItems(el).includes("Server on this Mac") && !document.querySelector('[role="dialog"]:not(.dk-sx)'),
        );
        expect(document.querySelector(".dk-toast")?.textContent).toContain(
          "Erased. Its old data is in ~/agentes.chat erased 2026-11-14.",
        );
        expect(host.layer.route).toEqual({ screen: "firstRun", mode: "owner" });
        expect(await host.localServer()).toMatchObject({ installed: "none", run: false });
      },
    ));

  test("stopped running here: Start it, and a folder that couldn't move says so in its dialog", () =>
    pane(
      "here",
      <Settings section="server" />,
      (el) => el.querySelector('.ac-dialog__acts button[aria-label="More options"]') && head(el).title,
      async (el) => {
        // Where its data is, Start it beside it; its menu holding what is left: erasing it.
        expect(head(el)).toEqual({
          title: "Stopped",
          address: null,
          line: "Not running here. Its data is still in ~/.agentes.",
          actions: ["Start it"],
        });
        expect(primaries(el)).toEqual(["Start it"]);
        const items = await serverMenu(el);
        expect(items.map((m) => m.textContent)).toEqual(["Erase and start over"]);
        await act(async () => items[0]?.click());
        await until(() => document.querySelector('[role="dialog"]:not(.dk-sx)'));
        const dialog = document.querySelector('[role="dialog"]:not(.dk-sx)') as HTMLElement;
        await act(async () => buttonIn(dialog, "Erase it")?.click());
        await until(() => dialog.querySelector('[role="alert"]'));
        expectFailureInDialog(
          dialog,
          "Its data couldn't be moved, so nothing was erased and it stays in ~/.agentes. It's stopped until you start it again.",
        );
        // Opened again later, it starts clean.
        await act(async () => buttonIn(dialog, "Cancel")?.click());
        await until(() => !document.querySelector('[role="dialog"]:not(.dk-sx)'));
        const again = await eraseItem(el);
        await act(async () => again?.click());
        await until(() => document.querySelector('[role="dialog"]:not(.dk-sx)'));
        expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull();
      },
      {
        here: { run: false },
        host: (host) => {
          host.eraseLocalServer = () => Promise.reject("move");
        },
      },
    ));

  test("another server holding its folder: its dialog says to stop it first, and a second try erases", () =>
    pane(
      "here",
      <Settings section="server" />,
      (el) => head(el).title === "Running, only on this Mac",
      async (el) => {
        const erase = await eraseItem(el);
        await act(async () => erase?.click());
        await until(() => document.querySelector('[role="dialog"]:not(.dk-sx)'));
        const dialog = document.querySelector('[role="dialog"]:not(.dk-sx)') as HTMLElement;
        // Everything that goes and everything that stays, in that order.
        expect(dialog.textContent).toContain(
          "Its workspaces go for everyone who uses them, on every device. Its data moves to ~/agentes.chat erased 2026‑11‑14 and stays there. What its agents kept on this Mac, such as their browsers and sign-ins, is deleted. The agents' files in ~/agentes are yours and stay where they are. Then you set it up again with a new owner.",
        );
        await act(async () => buttonIn(dialog, "Erase it")?.click());
        await until(() => dialog.querySelector('[role="alert"]'));
        expectFailureInDialog(
          dialog,
          "Another agentes.chat server is using its folder, so nothing was erased. Stop that server, then try again.",
        );
        await act(async () => buttonIn(dialog, "Erase it")?.click());
        await until(() => !document.querySelector('[role="dialog"]:not(.dk-sx)'));
        expect(document.querySelector(".dk-toast")?.textContent).toContain("Erased. Its old data is in");
      },
      {
        host: (host) => {
          const erase = host.eraseLocalServer;
          let tries = 0;
          host.eraseLocalServer = () => (tries++ === 0 ? Promise.reject("held") : erase());
        },
      },
    ));

  test("Erase and start over waits while it starts, updates or restarts, since its files are being copied", () =>
    pane(
      "here",
      <Settings section="server" />,
      (el) => el.querySelector('.ac-dialog__acts button[aria-label="More options"]'),
      async (el) => {
        // Its phase alone in the head meanwhile: nothing to press, no way in to choose.
        expect(head(el)).toEqual({ title: "Updating", address: null, line: null, actions: [] });
        expect(el.querySelector(".dk-sx__choose")).toBeNull();
        expect((await eraseItem(el))?.getAttribute("aria-disabled")).toBe("true");
      },
      { here: { phase: "updating" } },
    ));
});

describe("Settings › This computer › Folders and tools", () => {
  const download = (el: HTMLElement, name: string, action = "Install") => {
    const target = rowEl(el, name);
    return target && buttonIn(target, action);
  };
  /** What stands where Install would, in words: never a button that can't be pressed. */
  const installState = (el: HTMLElement, name: string) => rowEl(el, name)?.querySelector(".dk-tool-state")?.textContent;
  const permission = (el: HTMLElement, name: string) =>
    rowEl(el, name)?.querySelector(":scope > .ac-setrow__end > .ac-setrow__value")?.textContent;

  test("before pairing a PC, Codex and Claude Code both have a direct download without granting access", () =>
    pane(
      "windows",
      <Settings section="folders" />,
      (el) => download(el, "Codex"),
      async (el) => {
        const card = cardUnder(el, "Tools") as HTMLElement;
        expect(card.querySelector('[role="switch"]')).toBeNull();
        expect(card.textContent).toContain("Connect a workspace to choose what agents can use.");
        expect(card.textContent).not.toContain("Agent access");
        expect(permission(card, "Codex")).toBeUndefined();
        expect(row(card, "Commands")).toBeUndefined();
        expect(download(el, "Claude Code")?.closest("details")).toBeNull();
        expect(download(el, "Codex")?.closest("details")).toBeNull();
        expect(download(el, "Browser")).toBeDefined();
        expect(download(el, "Developer tools")).toBeDefined();
        expect(row(card, "Virtual desktop for agents")).toBeUndefined();
        await act(async () => download(el, "Codex")?.click());
        await until(() => installState(card, "Codex") === "Installed");
        expect(el.querySelector(".dk-toast")?.textContent).toBe("Installed Codex.");
        expect(download(el, "Codex")).toBeUndefined();
        expect(installState(el, "Codex")).toBe("Installed");
        expect(download(el, "Claude Code")).toBeDefined();
      },
      { programs: "missing", here: { pace: 1 } },
    ));

  test("on Linux the install actions share a column and installing the desktop leaves its switch off", () =>
    pane(
      "here",
      <Settings section="folders" />,
      (el) => el.querySelector("#tool-desktop") && download(el, "Codex"),
      async (el) => {
        const card = cardUnder(el, "Tools") as HTMLElement;
        expect(card.classList.contains("ac-section--aligned")).toBe(true);
        expect(card.textContent).toContain("Installing a tool doesn't change permissions.");
        expect(card.querySelector(".dk-tool-columns")?.textContent).toContain("Agent access");
        expect(installState(card, "Commands")).toBe("Built in");
        expect(permission(card, "Commands")).toBe("Allowed");
        expect(permission(card, "Developer tools")).toBe("Not applicable");
        expect(row(card, "Developer tools")?.hint).toContain("no separate permission");
        expect(row(card, "Virtual desktop for agents")?.hint).toContain("Controlling it also requires Commands");
        expect(row(card, "Virtual desktop for agents")?.hint).toContain("also requires Browser");
        expect(permission(card, "Browser")).toBe("Blocked");
        expect(permission(card, "Claude Code")).toBe("Allowed");
        expect(permission(card, "Codex")).toBe("Blocked");
        expect(card.querySelector("#tool-codex")?.getAttribute("aria-label")).toBe("Allow agents to use Codex");
        expect(download(card, "Codex")?.getAttribute("aria-label")).toContain("Codex");
        const visible = [...card.querySelectorAll(":scope > .ac-setrow")];
        expect(visible.map((r) => r.querySelector(".ac-setrow__title")?.textContent)).toEqual([
          "Browser",
          "Commands",
          "Developer tools",
          "Virtual desktop for agents",
          "Claude Code",
          "Codex",
        ]);
        for (const r of visible) {
          expect(r.querySelector(".ac-setrow__lead")).toBeTruthy();
          const sw = r.querySelector(":scope > .ac-setrow__end > .ac-switch");
          if (sw) expect(r.querySelector("label")?.htmlFor).toBe(sw.id);
        }
        expect(card.querySelector("details .ac-section--aligned .ac-setrow")).toBeTruthy();
        const desktop = card.querySelector<HTMLButtonElement>("#tool-desktop");
        expect(desktop?.disabled).toBe(true);
        expect(permission(card, "Virtual desktop for agents")).toBe("Install first");
        await act(async () => download(card, "Virtual desktop for agents")?.click());
        await until(() => desktop?.disabled === false);
        expect(desktop?.getAttribute("aria-checked")).toBe("false");
        expect(permission(card, "Virtual desktop for agents")).toBe("Blocked");
        expect(installState(card, "Virtual desktop for agents")).toBe("Installed");
        expect(download(card, "Virtual desktop for agents")).toBeUndefined();
        expect(download(card, "Developer tools")).toBeDefined();
      },
      { programs: "missing", here: { pace: 1 }, host: (host) => Object.assign(host, { platform: "linux" }) },
    ));

  test("a downloaded program reaches both workspaces, but the person's switches stay as they were", () =>
    pane(
      "selfhost",
      <Settings section="folders" />,
      (el) => el.querySelector("#tool-codex") && download(el, "Codex"),
      async (el, host) => {
        const state = () =>
          [...el.querySelectorAll('[role="switch"]')].map((s) => [s.id, s.getAttribute("aria-checked")]);
        const before = state();
        expect(before).toContainEqual(["tool-codex", "false"]);
        await act(async () => download(el, "Codex")?.click());
        await until(() => row(el, "Codex")?.line === "Not signed in");
        expect(host.runners.size).toBe(2);
        for (const runner of host.runners.values()) expect(runner.executors.codex).toMatchObject({ loggedIn: false });
        expect(state()).toEqual(before);
        expect(download(el, "Codex")).toBeUndefined();
      },
      { programs: "missing", someCommands: true, here: { pace: 1 } },
    ));

  test("a missing Windows package manager opens its official instructions, and Check again discovers it", () =>
    pane(
      "windows",
      <Settings section="folders" />,
      (el) => buttonIn(el, "WinGet"),
      async (el, host, opened) => {
        await act(async () => buttonIn(el, "WinGet")?.click());
        expect(opened).toEqual(["https://learn.microsoft.com/windows/package-manager/winget/"]);
        host.appPrograms = async () => [{ id: "tools", state: "winget", missing: ["rg"] }];
        await act(async () => buttonIn(el, "Check again")?.click());
        await until(() => download(el, "Developer tools"));
        expect(row(el, "Developer tools")?.line).toBe("ripgrep");
      },
      { programs: "manual" },
    ));

  test("Windows can prepare Git Bash even when Claude Code is already installed, with a manual fallback", () =>
    pane(
      "selfhost",
      <Settings section="folders" />,
      (el) => el.querySelector("#tool-claude") && download(el, "Claude Code"),
      async (el, host, opened) => {
        expect(row(el, "Claude Code")?.line).toContain("Git for Windows");
        await act(async () => download(el, "Claude Code")?.click());
        await until(() => buttonIn(el, "Download Git for Windows"));
        await act(async () => buttonIn(el, "Download Git for Windows")?.click());
        expect(opened).toEqual(["https://git-scm.com/downloads/win"]);
        host.appPrograms = async () => [{ id: "claude", state: "ready" }];
        await act(async () => download(el, "Claude Code", "Try again")?.click());
        await until(() => !buttonIn(el, "Download Git for Windows"));
        expect(download(el, "Claude Code")).toBeUndefined();
        expect(row(el, "Claude Code")?.line ?? "").not.toContain("Git for Windows");
      },
      {
        host: (host) => {
          Object.assign(host, { platform: "windows" });
          host.appPrograms = async () => [{ id: "claude", state: "download", needsGitBash: true }];
        },
      },
    ));

  test("without graphical authorization the Linux install command can be copied, never run by a check", () =>
    pane(
      "linux",
      <Settings section="folders" />,
      (el) => buttonIn(el, "Copy install command"),
      async (el) => {
        const button = buttonIn(el, "Copy install command");
        expect(button?.title).toBe("sudo apt-get install ripgrep");
        expect(download(el, "Developer tools")).toBeUndefined();
        expect(installState(el, "Virtual desktop for agents")).toBe("Manual setup");
      },
      {
        host: (host) => {
          host.appPrograms = async (install) => {
            expect(install).toHaveLength(0);
            return [
              { id: "tools", state: "manual", missing: ["rg"], aptCommand: "sudo apt-get install ripgrep" },
              { id: "desktop", state: "manual" },
            ];
          };
        },
      },
    ));

  test("an installation that didn't make a program usable offers a retry in that row", () =>
    pane(
      "linux",
      <Settings section="folders" />,
      (el) => download(el, "Codex"),
      async (el, host) => {
        expect(download(el, "Virtual desktop for agents")).toBeDefined();
        await act(async () => download(el, "Codex")?.click());
        await until(() => download(el, "Codex", "Try again"));
        expect(installState(el, "Codex")).toBeUndefined();
        expect(row(el, "Codex")?.line).toContain("still unavailable");
        expect(el.querySelector(".dk-toast")?.textContent).toBe("");
        await act(async () => download(el, "Claude Code")?.click());
        await until(() => el.querySelector(".dk-toast")?.textContent === "Installed Claude Code.");
        expect(download(el, "Codex", "Try again")).toBeDefined();
        const read = host.appPrograms;
        host.appPrograms = async (install) => (install.length ? [{ id: "codex", state: "ready" }] : read([]));
        await act(async () => download(el, "Codex", "Try again")?.click());
        await until(() => installState(el, "Codex") === "Installed");
        expect(el.querySelector(".dk-toast")?.textContent).toBe("Installed Codex.");
      },
      { programs: "failed", here: { pace: 1 } },
    ));

  test("every workspace's folders in one list, each with its workspace; the note links to how folders work", () =>
    pane(
      "selfhost",
      <Settings section="folders" />,
      (el) => rowEl(el, "loja-v5") && rowEl(el, "site"),
      async (el, _host, opened) => {
        // No lead restating the section: the list is the page.
        expect(el.querySelector(".dk-pagelead")).toBeNull();
        expect(rowEl(el, "loja-v5")?.querySelector("small")?.textContent).toContain("Acme");
        expect(rowEl(el, "site")?.querySelector("small")?.textContent).toContain("Horizonte");
        // Allowing one more is the section's own action, not a row.
        const folders = cardUnder(el, "Allowed folders") as HTMLElement;
        expect(folders.querySelector(".ac-section__action")?.textContent).toBe("Allow another folder");
        const link = [...el.querySelectorAll("button")].find((b) => b.textContent === "How folders work");
        expect(link?.className).toBe("ac-link ac-link--muted dk-link");
        await act(async () => link?.click());
        expect(opened).toEqual(["https://agentes.chat/docs/computers#folders"]);
      },
    ));

  test("Tools: the browser, Commands with what they reach in sight, then each program with its state in words", () =>
    pane(
      "selfhost",
      <Settings section="folders" />,
      (el) => el.querySelector('#tool-claude[aria-checked="true"]'),
      async (el) => {
        const card = cardUnder(el, "Tools") as HTMLElement;
        for (const image of card.querySelectorAll('.ac-brand img[src^="/brands/"]')) {
          const url = new URL(`../public${image.getAttribute("src")}`, import.meta.url);
          expect({ path: url.pathname, bundled: await Bun.file(url).exists() }).toMatchObject({ bundled: true });
        }
        const tools = [...card.querySelectorAll(":scope > .ac-setrow, :scope > .ac-disclosure .ac-setrow")].map(
          (r) => ({
            title: r.querySelector(".ac-setrow__title")?.textContent ?? null,
            hint: describedBy(r.querySelector("button.ac-hint")),
          }),
        );
        expect(tools.map((tool) => tool.title)).toEqual([
          "Browser",
          "Commands",
          "Developer tools",
          "Claude Code",
          "Codex",
          "Cursor",
          "OpenCode",
          "Grok Build",
          "Antigravity CLI",
          "Devin CLI",
        ]);
        expect(tools[1]?.hint).toBe(
          "Tests, builds and other Terminal commands. Each one shows in Activity. Commands run as you. They can read anything you can on this Mac, agentes.chat's database and keys included. Turn them on only for workspaces you trust with all of it.",
        );
        expect(row(card, "Browser")?.line).toBe("Opens sites in a separate profile.");
        expect(row(card, "Commands")?.line).toBe("Runs commands with your permissions.");
        expect(permission(card, "Commands")).toBe("Per workspace");
        // A working program or one under the fold needs no extra line.
        expect(row(card, "Claude Code")?.line).toBeNull();
        expect(row(card, "Cursor")?.line).toBeNull();
        // The programs not here fold into one closed line, with one Check again for them all; none on Claude Code.
        const away = card.querySelector(".ac-disclosure") as HTMLDetailsElement;
        expect(away.open).toBe(false);
        expect(away.querySelector("summary")?.textContent).toBe("Not on this Mac yet 5");
        expect([...away.querySelectorAll(".ac-setrow__title")].map((t) => t.textContent)).toEqual([
          "Cursor",
          "OpenCode",
          "Grok Build",
          "Antigravity CLI",
          "Devin CLI",
        ]);
        expect([...el.querySelectorAll("button")].filter((b) => b.textContent === "Check again")).toHaveLength(1);
        expect(buttonIn(rowEl(card, "Claude Code") as HTMLElement, "Check again")).toBeUndefined();
        // No pills: states are words.
        expect(card.querySelector(".ac-chip")).toBeNull();
        // One switch per workspace under Commands, named after it.
        const orgs = [...card.querySelectorAll(".ac-setrow__under .ac-setrow")].map((r) => [
          r.querySelector(".ac-setrow__title")?.textContent,
          r.querySelector('[role="switch"]')?.getAttribute("aria-checked"),
        ]);
        expect(orgs).toEqual([
          ["Acme", "true"],
          ["Horizonte", "true"],
        ]);
      },
    ));

  test("Tools: every coding program has a switch of its own, on or off whether or not it is installed", () =>
    pane(
      "selfhost",
      <Settings section="folders" />,
      (el) => el.querySelector('#tool-claude[aria-checked="true"]'),
      async (el) => {
        const state = (id: string) => el.querySelector(`#tool-${id}`)?.getAttribute("aria-checked");
        const programs = ["claude", "codex", "cursor", "opencode", "grok", "antigravity"];
        expect(programs.map(state)).toEqual(["true", "false", "false", "false", "false", "false"]);
        await act(async () => (el.querySelector("#tool-opencode") as HTMLElement).click());
        await until(() => state("opencode") === "true");
        expect(permission(el, "OpenCode")).toBe("Allowed");
        expect(download(el, "OpenCode")).toBeDefined();
      },
    ));

  test("Tools: turning Commands on for one workspace asks first, and only that workspace changes", () =>
    pane(
      "selfhost",
      <Settings section="folders" />,
      (el) =>
        [...el.querySelectorAll('.ac-setrow__under [role="switch"]')].some((s) => !(s as HTMLButtonElement).disabled),
      async (el) => {
        const switchOf = (org: string) =>
          [...el.querySelectorAll(".ac-setrow__under .ac-setrow")]
            .find((r) => r.querySelector(".ac-setrow__title")?.textContent === org)
            ?.querySelector('[role="switch"]') as HTMLButtonElement;
        expect(switchOf("Horizonte").getAttribute("aria-checked")).toBe("false");
        await act(async () => switchOf("Horizonte").click());
        await until(() => document.querySelector('[role="dialog"]:not(.dk-sx)'));
        const dialog = document.querySelector('[role="dialog"]:not(.dk-sx)') as HTMLElement;
        expect(dialog.textContent).toContain("Turn on Commands for Horizonte?");
        const turnOn = [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Turn on");
        await act(async () => turnOn?.click());
        await until(() => switchOf("Horizonte").getAttribute("aria-checked") === "true");
        expect(switchOf("Acme").getAttribute("aria-checked")).toBe("true");
      },
      { someCommands: true },
    ));

  test("Tools on Windows: Devin's row says why it doesn't run there, in place of its install line", () =>
    pane(
      "selfhost",
      <Settings section="folders" />,
      (el) => el.querySelector("#tool-devin"),
      (el) => {
        const devin = el.querySelector("#tool-devin")?.closest(".ac-setrow") as HTMLElement;
        expect(devin.querySelector(".dk-tool-state")?.textContent).toBe("Unavailable");
        expect(devin.textContent).toContain(
          "Devin doesn't run on Windows yet: here its CLI can't keep each account's sign-in apart.",
        );
      },
      { host: (h) => Object.assign(h, { platform: "windows" }) },
    ));

  test("accounts: what the card is for behind its title's ⓘ", () =>
    pane(
      "selfhost",
      <Settings section="folders" />,
      (el) => [...el.querySelectorAll("button")].some((b) => b.textContent === "Add account" && !b.disabled),
      (el) => {
        const title = [...el.querySelectorAll(".ac-section__title")].find((t) =>
          t.textContent?.includes("Claude accounts"),
        );
        expect(title?.querySelector(":scope > button.ac-hint")?.getAttribute("aria-label")).toBe(
          "About Claude accounts",
        );
        expect(describedBy(title?.querySelector(":scope > button.ac-hint"))).toBe(
          "Each Acme agent picks its account on its own page. Accounts stay on this Mac only.",
        );
      },
    ));

  test("accounts that couldn't be read say so, and Try again brings them back", () => {
    let down = true;
    return pane(
      "selfhost",
      <Settings section="folders" />,
      (el) => rowEl(el, "Couldn't load the accounts."),
      async (el) => {
        // The cards stay, with nothing to add to until the list is known.
        expect(cardUnder(el, "Claude accounts")).toBeTruthy();
        expect((buttonIn(el, "Add account") as HTMLButtonElement).disabled).toBe(true);
        down = false;
        await act(async () => buttonIn(rowEl(el, "Couldn't load the accounts.") as HTMLElement, "Try again")?.click());
        await until(() => !(buttonIn(el, "Add account") as HTMLButtonElement).disabled);
        expect(rowEl(el, "Couldn't load the accounts.")).toBeUndefined();
      },
      { host: (h) => refuse(h, "accounts.list", () => down) },
    );
  });

  test("another workspace picked after a failed read isn't said to have failed before it answers", () => {
    let hang = false;
    return pane(
      "selfhost",
      <Settings section="folders" />,
      (el) => rowEl(el, "Couldn't load the accounts."),
      async (el) => {
        hang = true;
        const other = [...el.querySelectorAll<HTMLElement>('.dk-orgpick [role="radio"]')].find(
          (r) => r.getAttribute("aria-checked") === "false",
        );
        expect(other).toBeTruthy();
        await act(async () => other?.click());
        expect(!!rowEl(el, "Couldn't load the accounts.")).toBe(false);
        expect(cardUnder(el, "Claude accounts")).toBeTruthy();
      },
      {
        host: (h) => {
          const send = h.send;
          h.send = async (home, line) => {
            if (JSON.parse(line).type !== "accounts.list") return send(home, line);
            if (!hang) throw new Error("Offline");
          };
        },
      },
    );
  });
});

describe("Settings › This computer › Activity", () => {
  test("a failed read offers a retry instead of claiming there is no history", () => {
    let offline = true;
    return pane(
      "here",
      <Settings section="activity" />,
      (el) => rowEl(el, "Some activity could not be loaded."),
      async (el) => {
        expect(el.textContent).not.toContain("Nothing here yet.");
        offline = false;
        await act(async () => buttonIn(el, "Try again")?.click());
        await until(() => el.querySelector(".dk-act__day h3"));
        expect(el.textContent).not.toContain("Some activity could not be loaded.");
        expect(el.querySelectorAll(".dk-ev").length).toBeGreaterThan(0);
      },
      {
        host: (host) => {
          const send = host.send;
          host.send = async (home, line) => {
            if (offline && JSON.parse(line).type === "activity") throw new Error("Offline");
            await send(home, line);
          };
        },
      },
    );
  });

  test("another organization: the lines shown read as loading, and Show more can't page the one just left", () => {
    let arrive = () => {};
    let gate: Promise<void> | null = null;
    const pages: { before?: string }[] = [];
    const busy = (el: HTMLElement) => el.querySelector('[aria-busy="true"]');
    return pane(
      "selfhost",
      <Settings section="activity" />,
      (el) => buttonIn(el, "Show more"),
      async (el) => {
        gate = new Promise((done) => {
          arrive = done;
        });
        pages.length = 0;
        await act(async () =>
          [...el.querySelectorAll<HTMLElement>('[role="radio"]')].find((r) => r.textContent === "Horizonte")?.click(),
        );
        await until(() => pages.length > 0);
        expect(busy(el)?.textContent).toContain("bun test · loja-v5");
        const more = buttonIn(el, "Show more") as HTMLButtonElement;
        expect(more.disabled).toBe(true);
        await act(async () => more.click());
        expect(pages.map((p) => p.before)).toEqual([undefined]);
        await act(async () => arrive());
        await until(() => !busy(el));
        expect(el.textContent).toContain("bun run build · site");
        expect(el.textContent).not.toContain("loja-v5");
        expect(buttonIn(el, "Show more")?.disabled).toBe(false);
      },
      {
        host: (host) => {
          const send = host.send;
          host.send = async (home, line) => {
            const asked = JSON.parse(line);
            if (asked.type !== "activity") return send(home, line);
            pages.push(asked);
            await gate;
            // One line a page: there is always more to show.
            await send(home, JSON.stringify({ ...asked, limit: 1 }));
          };
        },
      },
    );
  });
});

describe("Settings › This computer › App settings", () => {
  const jev = (el: HTMLElement) => rowEl(el, "Fast model (Jev)");
  const openOf = (el: HTMLElement) => jev(el)?.querySelector<HTMLButtonElement>(".ac-setrow__end button");

  test("the server here leads to Jev's key in its Settings, with no state of its own", () =>
    pane(
      "here",
      <Settings section="app" />,
      (el) => openOf(el)?.disabled === false,
      async (el, _host, opened) => {
        // Its title's ⓘ says what it is and where its key goes, no line under it, and only Open at the end.
        expect(jev(el)?.querySelector("button.ac-hint")?.getAttribute("aria-label")).toBe("About Fast model (Jev)");
        expect(jev(el)?.querySelector(".ac-setrow__text > small")).toBeNull();
        expect(jev(el)?.querySelector(".ac-chip")).toBeNull();
        expect(openOf(el)?.textContent).toBe("Open");
        await act(async () => openOf(el)?.click());
        // Its card on the server here, at the address people use, in the main window.
        expect(opened).toEqual(["https://ana-mac.tail1234.ts.net/?open=jev"]);
      },
      { here: { reach: true } },
    ));

  test("Jev's key while the server here doesn't run: nothing answers there yet, so Open waits", () =>
    pane("here", <Settings section="app" />, jev, (el) => expect(openOf(el)?.disabled).toBe(true), {
      here: { phase: "stopped" },
    }));

  test("a server that no longer runs here: nothing about Jev's key", () =>
    pane(
      "here",
      <Settings section="app" />,
      (el) => el.textContent?.includes("Based on agentes.chat"),
      (el) => expect(jev(el)).toBeUndefined(),
      { here: { run: false } },
    ));

  test("notifications, then the app's own choices, each on one line, its ⓘ where it has something to say", () =>
    pane(
      "selfhost",
      <Settings section="app" />,
      (el) =>
        row(el, "Let me know when an agent asks for a folder") &&
        row(el, "Open at login")?.hint &&
        row(cardUnder(el, "Servers and accounts") ?? el, "agentes.chat"),
      (el) => {
        expect(rows(cardUnder(el, "Notifications") as HTMLElement)).toEqual([
          {
            title: "Let me know about messages and requests",
            hint: "Mentions, direct messages and what waits for you, while the app is in the background.",
            line: null,
          },
          { title: "Let me know when an agent asks for a folder", hint: null, line: null },
          {
            title: "Let me know when an agent needs me in its browser",
            hint: "The request already reaches your phone and the site. This tells you here too.",
            line: null,
          },
        ]);
        expect(rows(cardUnder(el, "This app") as HTMLElement)).toEqual([
          { title: "Language", hint: null, line: null },
          {
            title: "Open at login",
            hint: "Agents work only while the app is open.",
            line: null,
          },
          { title: "Show in the menu bar", hint: null, line: null },
          {
            title: "Show the agents in the notch",
            hint: "On MacBooks with a notch: who is working shows around the camera.",
            line: null,
          },
        ]);
        // The servers this app opens; Updates and About after them; the advanced limits last, folded and closed.
        const captions = [...el.querySelectorAll(".ac-section__title")].map(
          (h) => h.querySelector(":scope > span")?.textContent,
        );
        expect(captions.indexOf("Updates")).toBeGreaterThan(captions.indexOf("Servers and accounts"));
        const advanced = el.querySelector(".ac-disclosure") as HTMLDetailsElement;
        expect(advanced.querySelector("summary")?.textContent).toBe("Advanced");
        expect(advanced.open).toBe(false);
      },
    ));

  test("the server here: what the usage switch sends and that changing it restarts agentes.chat sit behind its ⓘ", () =>
    pane(
      "here",
      <Settings section="app" />,
      (el) =>
        row(el, "Send anonymous usage statistics to agentes.chat") &&
        row(el, "Access from other devices")?.line === null,
      (el) => {
        expect(row(el, "Send anonymous usage statistics to agentes.chat")).toEqual({
          title: "Send anonymous usage statistics to agentes.chat",
          hint: "Counts such as people, agents, machine sizes, AI tokens used, how much data the agents' browsers send and receive, and how fast the apps open and run. Never messages, files, names or sites. Changing it restarts agentes.chat for a moment.",
          line: null,
        });
        // The server here has its own section: never in the servers' list.
        expect(cardUnder(el, "Servers and accounts")?.textContent ?? "").not.toContain("127.0.0.1");
      },
    ));

  test("reach's switch turns on through the picker under it, and says the way once on (ADR 0265 §4)", () =>
    pane(
      "here",
      <Settings section="app" />,
      (el) => el.querySelector("#here-reach"),
      async (el) => {
        const reach = () => row(el, "Access from other devices");
        const toggle = () => el.querySelector("#here-reach") as HTMLElement;
        expect(reach()?.hint).toBe(
          "Through Tailscale, a free private network for your devices, or through an address of your own: your phone and the people you invite open agentes.chat from anywhere.",
        );
        // On: the picker opens, the switch stays off until reach is on.
        await act(async () => toggle().click());
        await until(() => el.querySelector(".dk-sx__choose .dk-way"));
        expect(toggle().getAttribute("aria-checked")).toBe("false");
        // Tailscale is connected here: its row says so, and Turn on applies it.
        await until(() => el.querySelector(".dk-way__line--ok"));
        const acts = el.querySelector(".dk-sx__chooseacts") as HTMLElement;
        await until(() => !(buttonIn(acts, "Turn on") as HTMLButtonElement | undefined)?.disabled);
        await act(async () => buttonIn(acts, "Turn on")?.click());
        await until(() => reach()?.line === "Through Tailscale, with a lock", 5000);
        expect(toggle().getAttribute("aria-checked")).toBe("true");
        expect(el.querySelector(".dk-sx__choose")).toBeNull();
      },
    ));

  test("About: only the license's attribution and legal notices, no version rows (they are in Copy details)", () =>
    pane(
      "here",
      <About />,
      (el) => el.textContent?.includes("Based on agentes.chat"),
      (el) => {
        expect(rows(el)).toEqual([]);
        expect(el.textContent).toContain("Based on agentes.chat by AGENTESCHAT, LLC");
        expect(el.textContent).toContain("Copyright © 2026 AGENTESCHAT, LLC and contributors");
      },
    ));
});

describe("App settings › Updates", () => {
  const update = (over: Partial<UpdateCheck["state"]> = {}): UpdateCheck => ({
    state: { latest: null, available: false, required: false, ...over },
    checkedAt: null,
    checking: false,
    failed: false,
    check: async () => null,
    version: "0.6.0",
  });
  const latest = { version: "9.9.9", url: "https://app.agentes.chat/api/desktop/download/9.9.9/agentes.dmg" };

  test("the version's row: its state in words, Update and reopen at its end, and the manual way keeps what stays", () =>
    pane(
      "selfhost",
      <Updates update={update({ latest, available: true })} />,
      (el) => rowEl(el, "Version 0.6.0")?.querySelector(".ac-setrow__end button"),
      async (el, host) => {
        const version = rowEl(el, "Version 0.6.0") as HTMLElement;
        expect(row(el, "Version 0.6.0")?.line).toBe("Version 9.9.9 is available");
        // Good news in the line's own ink, never the waiting colour: its button is the call.
        expect(version.querySelector(".ac-setrow__text > small .dk-sx__warn")).toBeNull();
        expect(el.querySelector(".ac-chip")).toBeNull();
        // Update and reopen alone at the row's end, the screen's one filled button.
        const end = version.querySelector(".ac-setrow__end") as HTMLElement;
        expect(end.textContent).toBe("Update and reopen");
        expect(primaries(el)).toEqual(["Update and reopen"]);
        host.installUpdate = async () => false;
        await act(async () => (end.querySelector("button") as HTMLButtonElement).click());
        await until(() => el.textContent?.includes("Download version 9.9.9"));
        expect(el.querySelector(".dk-ver__acts .dk-help")).toBeNull();
        // The row goes back to Check now: the download is the way now.
        expect(rowEl(el, "Version 0.6.0")?.querySelector(".ac-setrow__end")?.textContent).toBe("Check now");
        expect(primaries(el)).toEqual(["Download version 9.9.9"]);
      },
    ));

  test("a version this computer refused when the app tried by itself: the way by hand is there with nothing pressed", async () => {
    const tried = (over: Partial<UpdateTry>) =>
      writePref(UPDATE_TRY_PREF, { version: "9.9.9", next: Date.now() + 60_000, ...over });
    const shows = (filled: string) =>
      pane(
        "selfhost",
        <Updates update={update({ latest, available: true })} />,
        (el) => primaries(el).length > 0,
        (el) => expect(primaries(el)).toEqual([filled]),
      );
    try {
      tried({ installed: true });
      await shows("Download version 9.9.9");
      // Dropped before the install, or another version's: the usual button.
      tried({});
      await shows("Update and reopen");
      tried({ installed: true, version: "9.9.8" });
      await shows("Update and reopen");
    } finally {
      writePref(UPDATE_TRY_PREF, null);
    }
  });

  test("the settings look for a newer version as they open: its button is there with nothing pressed", async () => {
    const offline = globalThis.fetch;
    globalThis.fetch = (async () => Response.json(latest)) as unknown as typeof fetch;
    try {
      await pane(
        "selfhost",
        <Settings section="app" />,
        (el) => row(el, "Version 0.6.0")?.line === "Version 9.9.9 is available",
        (el) =>
          expect(rowEl(el, "Version 0.6.0")?.querySelector(".ac-setrow__end button")?.textContent).toBe(
            "Update and reopen",
          ),
      );
    } finally {
      globalThis.fetch = offline;
    }
  });

  test("up to date: said in the ok colour on the version's row, with Check now at its end", () =>
    pane(
      "selfhost",
      <Updates update={update()} />,
      (el) => rowEl(el, "Version 0.6.0")?.querySelector('button[aria-label="More options"]'),
      (el) => {
        // Before any check nothing is known: that alone, never "Up to date".
        expect(row(el, "Version 0.6.0")?.line).toBe("Not checked yet");
        expect(rowEl(el, "Version 0.6.0")?.querySelector(".dk-sx__ok")).toBeNull();
        expect(rowEl(el, "Version 0.6.0")?.querySelector(".ac-setrow__end")?.textContent).toBe("Check now");
        // One group: the version (the system details in its ⋯) and installing by itself.
        expect(cardUnder(el, "Updates")?.querySelectorAll(".ac-setrow").length).toBe(2);
        expect(primaries(el)).toEqual([]);
      },
    ));

  test("installing by itself: on by default, and a change reaches this computer's essentials", () =>
    pane(
      "selfhost",
      <Updates update={update()} />,
      (el) => el.querySelector("#auto-update"),
      async (el) => {
        const sw = el.querySelector<HTMLButtonElement>("#auto-update") as HTMLButtonElement;
        expect(sw.getAttribute("aria-checked")).toBe("true");
        const told: (string | null)[] = [];
        const listen = (e: StorageEvent) => told.push(e.key);
        window.addEventListener("storage", listen);
        try {
          await act(async () => sw.click());
          expect(sw.getAttribute("aria-checked")).toBe("false");
          expect(told).toEqual(["agentes.desktop.autoUpdate"]);
        } finally {
          window.removeEventListener("storage", listen);
          // Back on for the files after this one.
          await act(async () => sw.click());
        }
      },
    ));

  test("the switch says when the app updates itself: with the server here, only at night", async () => {
    for (const [scenario, title] of [
      ["selfhost", "Install updates by itself, when nobody is using the computer"],
      ["here", "Install updates by itself, at night"],
    ] as const) {
      await pane(
        scenario,
        <Updates update={update()} />,
        (el) => rowEl(el, title),
        (el) => expect(rowEl(el, title)?.querySelector("#auto-update")).toBeTruthy(),
      );
    }
  });

  test("the system details to copy, on every system", async () => {
    const copied: string[] = [];
    const clipboard = navigator.clipboard;
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: async (text: string) => void copied.push(text) },
    });
    try {
      await pane(
        "linux",
        <Updates update={update()} />,
        (el) => rowEl(el, "Version 0.6.0")?.querySelector('button[aria-label="More options"]'),
        async (el) => {
          const line =
            "agentes.chat 0.6.0 · Linux · Ubuntu 26.04 LTS · wayland (GNOME) · WebKitGTK 2.50.4 · Intel (i915) · CPU (chosen) · AppImage";
          // In the version row's ⋯, not a row of its own.
          const more = rowEl(el, "Version 0.6.0")?.querySelector<HTMLButtonElement>(
            'button[aria-label="More options"]',
          );
          more?.focus();
          await act(async () => more?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
          await until(() => document.querySelector('[role="menuitem"]'));
          const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
            (m) => m.textContent === "Copy system details",
          );
          await act(async () => item?.click());
          await until(() => copied.length > 0);
          expect(copied).toEqual([line]);
        },
      );
    } finally {
      Object.defineProperty(navigator, "clipboard", { configurable: true, value: clipboard });
    }
  });

  test("the download with its bar and Cancel, which drops it; once whole, Installing… with no Cancel", () =>
    pane(
      "selfhost",
      <Updates update={update({ latest, available: true })} />,
      (el) => rowEl(el, "Version 0.6.0")?.querySelector(".ac-setrow__end button"),
      async (el) => {
        const end = () => rowEl(el, "Version 0.6.0")?.querySelector(".ac-setrow__end");
        const install = () => act(async () => end()?.querySelector("button")?.click());
        // The download under the version's row, on its words' line.
        const bar = () => rowEl(el, "Version 0.6.0")?.querySelector('.ac-setrow__under .dk-upd [role="progressbar"]');
        await install();
        await until(() => Number(bar()?.getAttribute("aria-valuenow")) > 0);
        expect(el.querySelector(".dk-upd__label")?.textContent).toBe("Downloading…");
        await act(async () => (el.querySelector(".dk-upd button") as HTMLButtonElement).click());
        await until(() => end()?.textContent === "Update and reopen");
        expect(el.textContent).not.toContain("Update by hand");
        await install();
        await until(() => el.querySelector(".dk-upd__label")?.textContent === "Installing…");
        expect(el.querySelector(".dk-upd button")).toBeNull();
        // The fake ends the install a moment later: wait for it, or its state lands after the DOM is gone.
        await until(() => el.textContent?.includes("Download version 9.9.9"));
      },
    ));
});

describe("App settings › Advanced", () => {
  test("limits that couldn't be read never show the defaults as the saved ones", () => {
    let down = true;
    return pane(
      "selfhost",
      <Advanced />,
      (el) => rowEl(el, "Couldn't load these limits."),
      async (el) => {
        expect(el.querySelector('[role="radiogroup"], .dk-stepper')).toBeNull();
        expect((buttonIn(el, "Back to defaults") as HTMLButtonElement).disabled).toBe(true);
        down = false;
        await act(async () => buttonIn(el, "Try again")?.click());
        await until(() => rowEl(el, "At the same time"));
        expect(rowEl(el, "Couldn't load these limits.")).toBeUndefined();
      },
      { host: (h) => refuse(h, "config.get", () => down) },
    );
  });

  test("workspaces at different limits: the row says each one's number until a change sets all", () =>
    pane(
      "selfhost",
      <Advanced />,
      (el) => el.textContent?.includes("Not the same everywhere"),
      async (el) => {
        const limit = () =>
          [...el.querySelectorAll(".ac-setrow")].find((r) => r.textContent?.includes("At the same time"));
        expect(limit()?.textContent).toMatch(/Not the same everywhere: .+ 3, .+ 12\. A change here sets all of them\./);
        expect(el.textContent?.match(/Not the same everywhere/g)).toHaveLength(1);
        await act(async () => limit()?.querySelector<HTMLButtonElement>('button[aria-label="Less"]')?.click());
        await until(() => !el.textContent?.includes("Not the same everywhere"));
      },
      {
        host: (h) => {
          const [first, second] = [...h.runners.values()];
          (second as unknown as { config: { maxConcurrentTasks?: number } }).config.maxConcurrentTasks = 12;
          (first as unknown as { config: { maxConcurrentTasks?: number } }).config.maxConcurrentTasks = 3;
        },
      },
    ));

  test("on Linux: back to defaults keeps eight conversations open for 60 minutes, as the runner does", () =>
    pane(
      "selfhost",
      <Advanced />,
      (el) =>
        el.querySelectorAll(".ac-disclosure .ac-section").length === 2 &&
        !(buttonIn(el, "Back to defaults") as HTMLButtonElement | undefined)?.disabled,
      async (el) => {
        // Folded and closed, Back to defaults the last thing inside.
        const advanced = el.querySelector(".ac-disclosure") as HTMLDetailsElement;
        expect(advanced.open).toBe(false);
        const defaults = advanced.querySelector<HTMLButtonElement>(".ac-disclosure__reset button");
        expect(defaults?.textContent).toBe("Back to defaults");
        await act(async () => defaults?.click());
        const idle = () =>
          [...el.querySelectorAll('[role="radiogroup"]')]
            .find((g) => g.textContent?.includes("min"))
            ?.querySelector('[aria-checked="true"]')?.textContent;
        await until(() => idle() === "60 min");
        expect(el.querySelector('[aria-label="Open conversations"] output')?.textContent).toBe("8");
      },
      {
        host: (h) => {
          (h as { platform: string }).platform = "linux";
        },
      },
    ));
});

describe("App settings: Compatibility mode (Linux)", () => {
  const compatRow = (el: HTMLElement) => row(el, "Compatibility mode");
  const toast = () => document.querySelector(".dk-toast");
  const app = <Settings section="app" />;

  test("only on Linux, on by default, its explanation behind ⓘ; a change says it takes effect on reopening", () =>
    pane(
      "linux",
      app,
      (el) => compatRow(el) && !el.querySelector<HTMLButtonElement>("#compat")?.disabled,
      async (el, host) => {
        expect(compatRow(el)).toEqual({
          title: "Compatibility mode",
          hint: "Draws the window without the graphics card. It's slower but works on any computer. Use it if the window goes black, gets cut off or freezes.",
          line: null,
        });
        const chosen: boolean[] = [];
        let reopened = 0;
        let save = () => {};
        host.setCompatMode = (on) =>
          new Promise<void>((done) => {
            chosen.push(on);
            save = done;
          });
        host.reopen = async () => {
          reopened++;
        };
        const sw = el.querySelector<HTMLButtonElement>("#compat") as HTMLButtonElement;
        expect(sw.getAttribute("aria-checked")).toBe("true");
        await act(async () => sw.click());
        expect(chosen).toEqual([false]);
        expect(sw.disabled).toBe(true);
        await act(async () => save());
        await until(() => !sw.disabled);
        expect(sw.getAttribute("aria-checked")).toBe("false");
        expect(toast()?.textContent).toBe("Takes effect when the app reopens.Reopen now");
        await act(async () => buttonIn(toast() as HTMLElement, "Reopen now")?.click());
        expect(reopened).toBe(1);
      },
    ));

  test("a switch that couldn't be saved goes back, and says so", () =>
    pane(
      "linux",
      app,
      (el) => compatRow(el) && !el.querySelector<HTMLButtonElement>("#compat")?.disabled,
      async (el, host) => {
        host.setCompatMode = async () => {
          throw new Error("read-only");
        };
        const sw = el.querySelector<HTMLButtonElement>("#compat") as HTMLButtonElement;
        await act(async () => sw.click());
        await until(() => !sw.disabled);
        expect(sw.getAttribute("aria-checked")).toBe("true");
        expect(toast()?.textContent).toBe("Something went wrong. Try again.");
      },
    ));

  test("after an opening with the graphics card that never painted: on again, said once, with the way back", () =>
    pane(
      "linux",
      app,
      () => toast()?.textContent?.includes("compatibility mode"),
      async (el, host) => {
        expect(el.querySelector("#compat")?.getAttribute("aria-checked")).toBe("true");
        expect(toast()?.textContent).toBe(
          "The window didn't open with the graphics card, so it opened in compatibility mode.Try the graphics card again",
        );
        const chosen: boolean[] = [];
        let reopened = 0;
        host.setCompatMode = async (on) => void chosen.push(on);
        host.reopen = async () => {
          reopened++;
        };
        await act(async () => buttonIn(toast() as HTMLElement, "Try the graphics card again")?.click());
        await until(() => reopened === 1);
        expect(chosen).toEqual([false]);
      },
      { host: (h) => (h.compat = { on: true, fellBack: true, own: false }) },
    ));

  test("the fallback's way back asks first when agentes.chat starts running here after the window opened", () => {
    const listeners: ((status: LocalServerStatus) => void)[] = [];
    return pane(
      "linux",
      app,
      () => toast()?.textContent?.includes("compatibility mode"),
      async (_el, host) => {
        let reopened = 0;
        host.setCompatMode = async () => {};
        host.reopen = async () => {
          reopened++;
        };
        const status = await host.localServer();
        await act(async () => {
          for (const said of listeners) said({ ...status, run: true });
        });
        await act(async () => buttonIn(toast() as HTMLElement, "Try the graphics card again")?.click());
        await until(() => document.querySelector('[role="dialog"]:not(.dk-sx)'));
        const dialog = document.querySelector('[role="dialog"]:not(.dk-sx)')?.textContent;
        expect(dialog).toContain("Reopen agentes.chat?");
        expect(dialog).toContain("agentes.chat stops on this computer for everyone");
        expect(reopened).toBe(0);
      },
      {
        host: (h) => {
          h.compat = { on: true, fellBack: true, own: false };
          h.onLocalServer = (cb) => {
            listeners.push(cb);
            return () => {};
          };
        },
      },
    );
  });

  test("Reopen now asks first while agents work here, and waits while the app reopens", () =>
    pane(
      "selfhost",
      app,
      // Agents work here once their notifications show.
      (el) =>
        row(el, "Let me know when an agent asks for a folder") &&
        compatRow(el) &&
        !el.querySelector<HTMLButtonElement>("#compat")?.disabled,
      async (el, host) => {
        let reopened = 0;
        host.reopen = () => {
          reopened++;
          return new Promise<void>(() => {});
        };
        await act(async () => el.querySelector<HTMLButtonElement>("#compat")?.click());
        await until(() => buttonIn(toast() as HTMLElement, "Reopen now"));
        await act(async () => buttonIn(toast() as HTMLElement, "Reopen now")?.click());
        await until(() => document.querySelector('[role="dialog"]:not(.dk-sx)'));
        const dialog = document.querySelector('[role="dialog"]:not(.dk-sx)') as HTMLElement;
        expect(dialog.textContent).toContain("Reopen agentes.chat?");
        expect(dialog.textContent).toContain("Agents can't use this computer until the app opens again.");
        expect(reopened).toBe(0);
        await act(async () => buttonIn(dialog, "Reopen now")?.click());
        expect(reopened).toBe(1);
        expect((buttonIn(dialog, "Cancel") as HTMLButtonElement).disabled).toBe(true);
        expect((buttonIn(dialog, "Reopen now") as HTMLButtonElement).disabled).toBe(true);
      },
      { host: (h) => Object.assign(h, { platform: "linux" }) },
    ));

  test("the system's own WEBKIT_DISABLE_DMABUF_RENDERER decides: the switch shows it, can't change it, and its ⓘ says why", () =>
    pane(
      "linux",
      app,
      (el) => compatRow(el)?.hint?.includes("decides this now"),
      (el) => {
        const desc =
          "Draws the window without the graphics card. It's slower but works on any computer. Use it if the window goes black, gets cut off or freezes.";
        expect(compatRow(el)?.hint).toBe(
          `${desc} WEBKIT_DISABLE_DMABUF_RENDERER decides this now. To choose here, quit the app and open it without that variable.`,
        );
        const sw = el.querySelector<HTMLButtonElement>("#compat") as HTMLButtonElement;
        expect(sw.getAttribute("aria-checked")).toBe("false");
        expect(sw.disabled).toBe(true);
      },
      { host: (h) => (h.compat = { on: false, fellBack: false, own: true }) },
    ));

  test("not on a Mac or Windows", async () => {
    for (const scenario of ["selfhost", "windows"] as const)
      await pane(
        scenario,
        app,
        (el) => row(el, "Language"),
        (el) => {
          expect(compatRow(el)).toBeUndefined();
        },
      );
  });
});

describe("Agents use this computer's internet: what goes through it, by server", () => {
  const computer = {
    id: "m-desk",
    mayManage: true,
    shareInternet: { on: true, inUse: false },
  } as unknown as ComputerDevice;
  test("all TCP on agentes.chat; what follows proxy settings on a self-hosted server", async () => {
    for (const [server, has] of [
      [CLOUD_SERVER, "websites, git, SSH, databases and other TCP connections"],
      ["https://agents.example.com", "ignore proxy settings use their usual connection"],
    ] as const)
      await pane(
        "selfhost",
        <InternetRow server={server} orgId="o-1" computer={computer} />,
        (el) => row(el, "Agents use this computer's internet"),
        (el) => {
          expect(row(el, "Agents use this computer's internet")?.hint).toContain(has);
          expect(row(el, "Agents use this computer's internet")?.hint).toContain("port 25");
        },
      );
  });

  test("use only this computer's internet: nested under the switch while it lends, none from an older server", async () => {
    const lent = { ...computer, shareInternet: { on: true, inUse: false, only: false } } as ComputerDevice;
    await pane(
      "selfhost",
      <InternetRow server={CLOUD_SERVER} orgId="o-1" computer={lent} />,
      (el) => row(el, "Use only this computer's internet"),
      (el) => {
        const only = row(el, "Use only this computer's internet");
        expect(only?.hint).toContain("their AI included");
        // Under the lending row, from its edge.
        expect(el.querySelector("#internet-m-desk-only")?.closest(".ac-setrow__under")).not.toBeNull();
      },
    );
    await pane(
      "selfhost",
      <InternetRow server={CLOUD_SERVER} orgId="o-1" computer={computer} />,
      (el) => row(el, "Agents use this computer's internet"),
      (el) => {
        expect(row(el, "Use only this computer's internet")).toBeUndefined();
      },
    );
  });
});
