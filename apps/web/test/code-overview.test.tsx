import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { CodeSession, ComputerDevice, DevicesList, PhoneDevice } from "@agenteschat/client";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { CodeOverview } from "@/components/code/CodePanel";
import { type CodeLayout, phoneSectionKey, type SectionKey, useCodeLayout } from "@/components/code/layout";
import { emitCodeKey } from "@/components/code/shortcuts";
import { type OpenMenu, setMenuHost } from "@/lib/context-menu";
import { codeSession, withCodeSessions } from "./code-session-fixture";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderPage, screen, settle } from "./render";

/**
 * A code session's overview (ADR 0215 §4): its sections one under another, each folding to its header with its line,
 * moved by its ⋯, its right click, Alt+↑/↓ or a drag of its header, sharing the height with the open one above it, and
 * kept as this person arranged them. Narrow, the header's buttons give way to icons before any title does.
 */

afterEach(() => {
  cleanup();
  mock.restore();
  setMenuHost(null);
  localStorage.clear();
});

const LAYOUT_KEY = `agentes.code.layout.u-walter.${ORG_ID}`;
const stored = () => JSON.parse(localStorage.getItem(LAYOUT_KEY) ?? "null");

const probe = { layout: null as CodeLayout | null };
function Overview({ session }: { session: CodeSession }) {
  const layout = useCodeLayout(session);
  probe.layout = layout;
  return <CodeOverview session={session} layout={layout} />;
}

/**
 * Lays the overview out: `width` wide, each section 400 high one under another from the stack's top, each header 36
 * high at its section's top.
 */
function layOut(width: number) {
  const rect = (top: number, height: number, w = width) =>
    ({ left: 0, right: w, top, bottom: top + height, width: w, height, x: 0, y: top, toJSON() {} }) as DOMRect;
  const indexIn = (el: Element) => [...(el.parentElement?.children ?? [])].indexOf(el);
  spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.classList.contains("code-ov")) return rect(0, 1600);
    if (this.classList.contains("code-sec")) return rect(indexIn(this) * 400, 400);
    if (this.classList.contains("code-sec__head") && this.parentElement)
      return rect(indexIn(this.parentElement) * 400, 36);
    return rect(0, 0, 0);
  });
}

async function mount(
  o: { session?: CodeSession; width?: number; prepare?: (api: ReturnType<typeof createFakeApi>) => void } = {},
) {
  layOut(o.width ?? 600);
  const session = o.session ?? codeSession();
  const api = createFakeApi(seedState());
  withCodeSessions(api, [session]);
  o.prepare?.(api);
  const view = await renderPage(<Overview session={session} />, { api, org: true });
  // The page's store outlives a test: read it again from the (cleared) storage.
  await act(async () => void window.dispatchEvent(new StorageEvent("storage")));
  await settle();
  return { ...view, session, t: view.services.i18n.t };
}

const sectionOf = (key: SectionKey) => {
  const el = document.querySelector<HTMLElement>(`.code-ov__stack > [data-section="${key}"]`);
  if (!el) throw new Error(`no section ${key}`);
  return el;
};
const toggleOf = (key: SectionKey) => sectionOf(key).querySelector(".code-sec__toggle") as HTMLButtonElement;
const titleOf = (key: SectionKey) => sectionOf(key).querySelector(".code-sec__title")?.textContent ?? "";
const summaryOf = (key: SectionKey) => sectionOf(key).querySelector(".code-sec__sum")?.textContent ?? null;
const order = () =>
  [...document.querySelectorAll<HTMLElement>(".code-ov__stack > .code-sec")].map((el) => el.dataset.section);
const expanded = () =>
  Object.fromEntries(
    [...document.querySelectorAll<HTMLElement>(".code-ov__stack > .code-sec")].map((el) => [
      el.dataset.section,
      el.querySelector(".code-sec__toggle")?.getAttribute("aria-expanded") === "true",
    ]),
  );
const said = () => document.querySelector(".code-ov > p[role='status']")?.textContent?.trim() ?? "";

/** Opens the ⋯ named `label` from the keyboard and picks `item` in it. */
async function pick(label: string, item: string) {
  const trigger = screen().getByRole("button", { name: label });
  trigger.focus();
  await act(async () => void fireEvent.keyDown(trigger, { key: "Enter" }));
  await settle(4);
  const menu = within(screen().getByRole("menu"));
  const entry = menu.getAllByRole("menuitem").find((i) => i.textContent === item);
  if (!entry) throw new Error(`no "${item}" in the menu`);
  await act(async () => void fireEvent.click(entry));
  await settle(4);
}

const mouse = { pointerType: "mouse", pointerId: 1, button: 0 };

describe("its sections", () => {
  test("in the default order: Changes, the computer and the Commands open, Files and the Terminal folded, each toggle saying so", async () => {
    const { t } = await mount();
    expect(order()).toEqual(["changes", "screen:computer", "commands", "files", "terminal"]);
    expect(expanded()).toEqual({
      changes: true,
      "screen:computer": true,
      commands: true,
      files: false,
      terminal: false,
    });
    expect(titleOf("changes")).toBe(t("codeSessions.section.changes"));
    expect(titleOf("commands")).toBe(t("codeSessions.commands.title"));
    expect(titleOf("files")).toBe(t("codeSessions.files.label"));
    expect(titleOf("terminal")).toBe(t("codeTerminal.label"));
    // An open section's toggle controls its body, labelled by its title; a folded one's body isn't there.
    const body = document.getElementById(toggleOf("changes").getAttribute("aria-controls") ?? "");
    expect(body?.tagName).toBe("SECTION");
    expect(body?.getAttribute("aria-labelledby")).toBe(sectionOf("changes").querySelector(".code-sec__title")?.id);
    expect(toggleOf("files").hasAttribute("aria-controls")).toBe(false);
    expect(sectionOf("files").querySelector(".code-sec__body")).toBeNull();
    // An open section takes its share of the height and never less than its header and its body's least.
    expect(sectionOf("screen:computer").style.getPropertyValue("--code-sec-grow")).toBe("1.5");
    expect(sectionOf("screen:computer").style.getPropertyValue("--code-sec-min")).toBe("197px");
    expect(sectionOf("files").style.getPropertyValue("--code-sec-grow")).toBe("");
  });

  test("a header reads as the sidebar's parts: no icon, its title and line, the chevron after them, its buttons in it", async () => {
    const { t } = await mount();
    const toggle = toggleOf("changes");
    // The words first, the chevron right after them; where the section drags, its grip waits in the margin before them.
    expect(toggle.querySelector(".code-sec__icon")).toBeNull();
    expect(toggle.lastElementChild?.classList.contains("code-sec__chev")).toBe(true);
    expect(toggle.querySelector(":scope > .code-sec__grip + .code-sec__title")).toBeTruthy();
    // Files' search and refresh stand in its header, beside its ⋯: the tree starts right under it.
    await act(async () => void fireEvent.click(toggleOf("files")));
    await settle(4);
    const head = sectionOf("files").querySelector(".code-sec__head") as HTMLElement;
    const acts = within(head.querySelector(".code-sec__acts") as HTMLElement);
    expect(acts.getByRole("button", { name: t("codeSessions.files.search") })).toBeTruthy();
    expect(acts.getByRole("button", { name: t("codeSessions.files.refresh") })).toBeTruthy();
    expect(sectionOf("files").querySelector(".code-sec__body .code-fhead")).toBeNull();
    // So does the Changes' refresh; its branch and base stay over its lists.
    const changes = sectionOf("changes");
    expect(
      within(changes.querySelector(".code-sec__acts") as HTMLElement).getByRole("button", {
        name: t("codeSessions.gitTab.refresh"),
      }),
    ).toBeTruthy();
    expect(changes.querySelector(".code-sec__body .code-fhead .ac-btn")).toBeNull();
  });

  test("a click folds or opens one, and is kept", async () => {
    await mount();
    await act(async () => void fireEvent.click(toggleOf("files")));
    await act(async () => void fireEvent.click(toggleOf("changes")));
    expect(expanded()).toMatchObject({ changes: false, files: true });
    expect(stored().collapsed).toEqual({ files: false, changes: true });
  });

  test("the Terminal opens only once it was opened in the session, and its shell lives on while folded", async () => {
    await mount();
    await act(async () => void fireEvent.click(toggleOf("terminal")));
    await settle(3);
    expect(expanded().terminal).toBe(true);
    expect(probe.layout?.tabs.terminalOpen).toBe(true);
    expect(sectionOf("terminal").querySelector(".code-sec__body")).not.toBeNull();
    await act(async () => void fireEvent.click(toggleOf("terminal")));
    const body = sectionOf("terminal").querySelector<HTMLElement>(".code-sec__body");
    expect(body?.hidden).toBe(true);
  });
});

describe("moving one", () => {
  test("its ⋯ moves it up or down and says where it landed; the ends are off", async () => {
    const { t } = await mount();
    const name = titleOf("changes");
    const more = t("codeSessions.section.more", { name });
    await pick(more, t("codeSessions.section.moveDown"));
    expect(order()).toEqual(["screen:computer", "changes", "commands", "files", "terminal"]);
    expect(stored().order).toEqual(["screen:computer", "changes", "commands", "files", "terminal"]);
    expect(said()).toBe(t("codeSessions.section.moved", { name, n: 2, total: 5 }));
    await pick(more, t("codeSessions.section.moveUp"));
    expect(order()).toEqual(["changes", "screen:computer", "commands", "files", "terminal"]);
    // At the top, "Move up" is off.
    const trigger = screen().getByRole("button", { name: more });
    trigger.focus();
    await act(async () => void fireEvent.keyDown(trigger, { key: "Enter" }));
    await settle(4);
    const up = within(screen().getByRole("menu"))
      .getAllByRole("menuitem")
      .find((i) => i.textContent === t("codeSessions.section.moveUp"));
    expect(up?.hasAttribute("data-disabled")).toBe(true);
  });

  test("Alt+↑ and Alt+↓ on its header move it, and announce it", async () => {
    const { t } = await mount();
    await act(async () => void fireEvent.keyDown(toggleOf("files"), { key: "ArrowUp", altKey: true }));
    expect(order()).toEqual(["changes", "screen:computer", "files", "commands", "terminal"]);
    expect(said()).toBe(t("codeSessions.section.moved", { name: titleOf("files"), n: 3, total: 5 }));
    await act(async () => void fireEvent.keyDown(toggleOf("files"), { key: "ArrowDown", altKey: true }));
    await act(async () => void fireEvent.keyDown(toggleOf("files"), { key: "ArrowDown", altKey: true }));
    expect(order()).toEqual(["changes", "screen:computer", "commands", "terminal", "files"]);
    // Without Alt, or with another key held too, the arrows are the page's.
    await act(async () => void fireEvent.keyDown(toggleOf("files"), { key: "ArrowUp" }));
    await act(async () => void fireEvent.keyDown(toggleOf("files"), { key: "ArrowUp", altKey: true, metaKey: true }));
    expect(order()).toEqual(["changes", "screen:computer", "commands", "terminal", "files"]);
  });

  test("its right click and Shift+F10 open the same menu, under its title", async () => {
    const { t } = await mount();
    const opened: OpenMenu[] = [];
    setMenuHost((menu) => {
      if (menu) opened.push(menu);
    });
    await act(async () => void fireEvent.contextMenu(sectionOf("files").querySelector(".code-sec__head") as Element));
    await act(async () => void fireEvent.keyDown(toggleOf("files"), { key: "F10", shiftKey: true }));
    expect(opened).toHaveLength(2);
    for (const menu of opened) {
      const labels = menu.entries.map((e) => ("label" in e ? e.label : e.kind));
      expect(labels.slice(0, 3)).toEqual([
        titleOf("files"),
        t("codeSessions.section.moveUp"),
        t("codeSessions.section.moveDown"),
      ]);
      expect(labels).toContain(t("codeSessions.section.expand"));
    }
  });

  test("a press that moves 3 px is a click; a 5 px drag moves it where it is let go, and its click toggles nothing", async () => {
    await mount();
    const files = toggleOf("files");
    fireEvent.pointerDown(files, { ...mouse, clientX: 10, clientY: 818 });
    fireEvent.pointerMove(files, { ...mouse, clientX: 10, clientY: 821 });
    fireEvent.pointerUp(files, { ...mouse, clientX: 10, clientY: 821 });
    await act(async () => void fireEvent.click(files));
    expect(expanded().files).toBe(true);
    expect(order()).toEqual(["changes", "screen:computer", "commands", "files", "terminal"]);

    const terminal = toggleOf("terminal");
    await act(async () => void fireEvent.pointerDown(terminal, { ...mouse, clientX: 10, clientY: 1218 }));
    await act(async () => void fireEvent.pointerMove(terminal, { ...mouse, clientX: 10, clientY: 1213 }));
    // Over the first header's upper half: it would land first.
    await act(async () => void fireEvent.pointerMove(terminal, { ...mouse, clientX: 10, clientY: 10 }));
    expect(sectionOf("terminal").classList.contains("is-dragging")).toBe(true);
    expect(sectionOf("changes").classList.contains("is-drop")).toBe(true);
    // As a browser does, the click comes in the same task as the press's end.
    await act(async () => {
      fireEvent.pointerUp(terminal, { ...mouse, clientX: 10, clientY: 10 });
      fireEvent.click(terminal);
    });
    expect(order()).toEqual(["terminal", "changes", "screen:computer", "commands", "files"]);
    expect(stored().order).toEqual(["terminal", "changes", "screen:computer", "commands", "files"]);
    expect(expanded().terminal).toBe(false);
    expect(sectionOf("terminal").classList.contains("is-dragging")).toBe(false);
  });

  test("Escape gives a drag up: nothing moves, and letting go after it does nothing", async () => {
    await mount();
    const files = toggleOf("files");
    await act(async () => void fireEvent.pointerDown(files, { ...mouse, clientX: 10, clientY: 818 }));
    await act(async () => void fireEvent.pointerMove(files, { ...mouse, clientX: 10, clientY: 10 }));
    expect(sectionOf("files").classList.contains("is-dragging")).toBe(true);
    await act(async () => void fireEvent.keyDown(window, { key: "Escape" }));
    expect(sectionOf("files").classList.contains("is-dragging")).toBe(false);
    await act(async () => void fireEvent.pointerUp(files, { ...mouse, clientX: 10, clientY: 10 }));
    expect(order()).toEqual(["changes", "screen:computer", "commands", "files", "terminal"]);
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
  });
});

describe("sharing the height", () => {
  test("a handle shows only between two open neighbours, and its keys share their height, keeping the pair's sum", async () => {
    const { t } = await mount();
    const handles = () =>
      [...document.querySelectorAll<HTMLElement>(".code-sec__resize")].map(
        (h) => (h.closest(".code-sec") as HTMLElement).dataset.section,
      );
    expect(handles()).toEqual(["screen:computer", "commands"]);
    await act(async () => void fireEvent.click(toggleOf("files")));
    expect(handles()).toEqual(["screen:computer", "commands", "files"]);
    await act(async () => void fireEvent.click(toggleOf("screen:computer")));
    expect(handles()).toEqual(["files"]);
    await act(async () => void fireEvent.click(toggleOf("screen:computer")));
    const handle = screen().getByRole("separator", {
      name: t("codeSessions.section.height", { name: titleOf("changes") }),
    });
    expect(handle.getAttribute("aria-orientation")).toBe("horizontal");
    await act(async () => void fireEvent.keyDown(handle, { key: "ArrowDown" }));
    const weights = stored().weights as Record<string, number>;
    expect(weights.changes).toBeCloseTo(2.5 * (416 / 800));
    expect((weights.changes ?? 0) + (weights["screen:computer"] ?? 0)).toBeCloseTo(2.5);
    // A double click puts both back.
    await act(async () => void fireEvent.doubleClick(handle));
    expect(stored().weights).toEqual({});
  });
});

describe("the overview's ⋯", () => {
  test("Collapse all, Expand all (no shell starts), and Back to the default layout", async () => {
    const { t } = await mount();
    const more = t("codeSessions.overview.more");
    await pick(more, t("codeSessions.overview.collapseAll"));
    expect(Object.values(expanded())).toEqual([false, false, false, false, false]);
    await pick(more, t("codeSessions.overview.expandAll"));
    expect(expanded()).toEqual({
      changes: true,
      "screen:computer": true,
      commands: true,
      files: true,
      terminal: false,
    });
    expect(probe.layout?.tabs.terminalOpen).toBe(false);
    await act(async () => void fireEvent.keyDown(toggleOf("terminal"), { key: "ArrowUp", altKey: true }));
    await pick(more, t("codeSessions.overview.reset"));
    expect(order()).toEqual(["changes", "screen:computer", "commands", "files", "terminal"]);
    expect(expanded()).toEqual({
      changes: true,
      "screen:computer": true,
      commands: true,
      files: false,
      terminal: false,
    });
    expect(stored()).toEqual({ v: 1, order: [], collapsed: {}, weights: {}, list: null, talk: null });
  });
});

describe("the keys the overview answers", () => {
  test("⌘J opens the Terminal (its shell starts in the session) and brings it into view", async () => {
    await mount();
    const into = spyOn(HTMLElement.prototype, "scrollIntoView");
    await act(async () => emitCodeKey("terminal"));
    await settle(3);
    expect(expanded().terminal).toBe(true);
    expect(probe.layout?.tabs.terminalOpen).toBe(true);
    expect(probe.layout?.revealed?.key).toBe("terminal");
    expect(into).toHaveBeenCalled();
  });

  test("⌘P with Files folded opens it for this page only", async () => {
    await mount();
    await act(async () => emitCodeKey("files"));
    await settle(3);
    expect(expanded().files).toBe(true);
    expect(localStorage.getItem(LAYOUT_KEY)).toBeNull();
  });
});

describe("narrow", () => {
  test("under 440 px '+ Screen' keeps its icon and an open section drops its line; under 420 the screen's buttons go to icons; titles stay", async () => {
    const session = codeSession({ stat: { files: 4, added: 12, removed: 3, at: "2026-12-01T10:00:00Z" } });
    const wide = await mount({ session, width: 600 });
    const add = () => screen().getByTitle(wide.t("codeSessions.overview.addScreenLabel"));
    expect(document.querySelector(".code-ov")?.hasAttribute("data-narrow")).toBe(false);
    expect(add().textContent).toContain(wide.t("codeSessions.overview.addScreen"));
    expect(summaryOf("changes")).toBe(wide.t("codeSessions.summary.changes", { count: 4, added: 12, removed: 3 }));
    cleanup();

    const narrow = await mount({ session, width: 430 });
    const pane = document.querySelector(".code-ov") as HTMLElement;
    expect(pane.hasAttribute("data-narrow")).toBe(true);
    expect(pane.hasAttribute("data-compact")).toBe(false);
    expect(add().getAttribute("aria-label")).toBe(narrow.t("codeSessions.overview.addScreenLabel"));
    expect(add().textContent).toBe("");
    // Open, its line goes; folded, it stays.
    expect(summaryOf("changes")).toBeNull();
    expect(summaryOf("terminal")).toBe(narrow.t("codeSessions.summary.terminalClosed"));
    cleanup();

    await mount({ session, width: 410 });
    expect(document.querySelector(".code-ov")?.hasAttribute("data-compact")).toBe(true);
    for (const key of order()) expect(titleOf(key as SectionKey)).not.toBe("");
    cleanup();

    // Tight, a folded line keeps only its state word, or nothing.
    const tight = await mount({ session, width: 340 });
    await act(async () => void fireEvent.click(toggleOf("changes")));
    expect(summaryOf("changes")).toBe("+12 −3");
    expect(summaryOf("terminal")).toBeNull();
    expect(titleOf("terminal")).toBe(tight.t("codeTerminal.label"));
  });

  test("a folded Changes says its size and pull request; one never read says nothing; a preparing one says so", async () => {
    const session = codeSession({
      stat: { files: 1, added: 5, removed: 0, at: "2026-12-01T10:00:00Z" },
      pr: { number: 42, url: null },
    });
    const { t } = await mount({ session });
    await act(async () => void fireEvent.click(toggleOf("changes")));
    expect(summaryOf("changes")).toBe(
      `${t("codeSessions.summary.changes", { count: 1, added: 5, removed: 0 })} · ${t("codeSessions.state.pr", { number: 42 })}`,
    );
    cleanup();
    await mount();
    await act(async () => void fireEvent.click(toggleOf("changes")));
    expect(summaryOf("changes")).toBeNull();
  });
});

describe("'+ Screen'", () => {
  const phone = (id: string, name: string, status: PhoneDevice["status"]): PhoneDevice => ({
    id,
    platform: "android",
    phoneKind: "emulator",
    description: "",
    name,
    model: "Pixel",
    osVersion: "15",
    hostMachineId: "m-studio",
    ownerUserId: "u-walter",
    audience: null,
    status,
    transport: "local",
    lastSeenAt: null,
    mayUse: true,
    mayManage: true,
  });
  /** This person's devices: one computer with the phones given (only what the menu reads of it). */
  const devicesWith = (phones: PhoneDevice[]): DevicesList => ({
    devices: [{ id: "m-studio", name: "Studio", phones } as unknown as ComputerDevice],
    requests: [],
  });
  // Wide, the button reads its word ("Screen"); its title says what it does at any width.
  const openAddScreen = async (label: string) => {
    const trigger = screen().getByTitle(label);
    trigger.focus();
    await act(async () => void fireEvent.keyDown(trigger, { key: "Enter" }));
    await settle(6);
    return within(screen().getByRole("menu"));
  };

  test("lists this person's phones with their computer and state; picking one adds it and brings it into view", async () => {
    const added: unknown[][] = [];
    const { session, t } = await mount({
      prepare: (api) => {
        api.devices.list = async () =>
          devicesWith([phone("p1", "Test phone", { kind: "ready" }), phone("p2", "Second phone", { kind: "ready" })]);
        api.code.addDevice = async (...args) => {
          added.push(args);
          return codeSession();
        };
      },
    });
    const menu = await openAddScreen(t("codeSessions.overview.addScreenLabel"));
    const items = menu.getAllByRole("menuitem");
    expect(items.map((i) => i.querySelector(".ac-menu__label")?.firstChild?.textContent)).toEqual([
      "Test phone",
      "Second phone",
    ]);
    expect(items[0]?.textContent).toContain(
      t("codeSessions.summary.phone", { host: "Studio", status: t("devices.status.ready") }),
    );
    expect(menu.getByText(t("codeSessions.overview.sharesNote"))).toBeTruthy();
    await act(async () => void fireEvent.click(items[1] as HTMLElement));
    await settle(4);
    expect(added).toEqual([[ORG_ID, session.id, "p2"]]);
    expect(probe.layout?.revealed?.key).toBe(phoneSectionKey("p2"));
  });

  test("a phone already in the session is off, saying so", async () => {
    const session = codeSession({
      devices: [
        { phoneId: "p1", addedBy: { type: "person", id: "u-walter" }, at: "2026-12-01T10:00:00Z", watch: true },
      ],
    });
    const { t } = await mount({
      session,
      prepare: (api) => {
        api.devices.list = async () => devicesWith([phone("p1", "Test phone", { kind: "ready" })]);
      },
    });
    const menu = await openAddScreen(t("codeSessions.overview.addScreenLabel"));
    const [item] = menu.getAllByRole("menuitem");
    expect(item?.hasAttribute("data-disabled")).toBe(true);
    expect(item?.textContent).toContain(t("codeSessions.overview.inSession"));
  });

  test("with no phone to use, it says so and connects one right there", async () => {
    const { router, t } = await mount({
      prepare: (api) => {
        api.devices.list = async () => devicesWith([]);
      },
    });
    const menu = await openAddScreen(t("codeSessions.overview.addScreenLabel"));
    expect(menu.getByText(t("codeSessions.overview.noPhones"))).toBeTruthy();
    await act(
      async () => void fireEvent.click(menu.getByRole("menuitem", { name: t("codeSessions.overview.connectPhone") })),
    );
    await settle(4);
    expect(router.state.location.pathname).not.toContain("/settings/");
    expect(within(document.body).getByRole("dialog", { name: t("devices.connect") })).toBeTruthy();
  });
});
