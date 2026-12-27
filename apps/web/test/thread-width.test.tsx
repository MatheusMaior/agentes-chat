import { afterEach, beforeEach, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { type ComponentProps, useState } from "react";
import { SidePanel } from "@/components/SidePanel";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, renderPage, screen, settle } from "./render";

/** The width the person left on <body>, or null for the stylesheet's own. */
const kept = () => document.body.style.getPropertyValue("--thread-w") || null;
const pane = () => document.querySelector("aside.thread-panel:not([data-leaving])") as HTMLElement;
const width = () => pane().getBoundingClientRect().width;

/** The panes' real stylesheet. happy-dom knows no `min()`: the pane's own width stands for it, the narrower here. */
const CSS = (await Bun.file(new URL("../src/components/threads/threads.css", import.meta.url)).text()).replaceAll(
  /min\((var\([^()]*\)), calc\([^()]*\)\)/g,
  "$1",
);

let sheet: HTMLStyleElement;
/** A pane nobody sizes. A browser gives a pane never dragged the same width; happy-dom resolves its unset one to none. */
let plain: HTMLElement;
let nativeRect: HTMLElement["getBoundingClientRect"];
let nativeObserver: typeof ResizeObserver;
let nativeWindow: number;
const resizeTo = (value: number) =>
  Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value });

beforeEach(() => {
  nativeRect = HTMLElement.prototype.getBoundingClientRect;
  nativeObserver = globalThis.ResizeObserver;
  nativeWindow = window.innerWidth;
  localStorage.clear();
  resizeTo(1600);
  sheet = document.createElement("style");
  sheet.textContent = CSS;
  plain = document.createElement("div");
  plain.className = "thread-panel";
  document.head.append(sheet);
  document.body.append(plain);
  // happy-dom lays out nothing: a pane is as wide as the stylesheet says.
  HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
    const styled = this.matches(".thread-panel") ? getComputedStyle(kept() ? this : plain).width : "0";
    const w = this.matches(".sidebar") ? 320 : Number.parseFloat(styled);
    return { x: 0, y: 0, left: 0, right: w, top: 0, bottom: 0, width: w, height: 0 } as DOMRect;
  };
  // happy-dom's never reports: this one gives each element its first size, as a browser does.
  globalThis.ResizeObserver = class {
    constructor(private readonly report: ResizeObserverCallback) {}
    observe(target: Element) {
      this.report([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  cleanup();
  sheet.remove();
  plain.remove();
  localStorage.clear();
  resizeTo(nativeWindow);
  HTMLElement.prototype.getBoundingClientRect = nativeRect;
  globalThis.ResizeObserver = nativeObserver;
});

let close = () => {};
function Pane(props: Partial<ComponentProps<typeof SidePanel>>) {
  const [open, setOpen] = useState(true);
  close = () => setOpen(false);
  return open ? (
    <SidePanel label="Thread" onClose={close} {...props}>
      <div />
    </SidePanel>
  ) : null;
}
const mount = (props: Partial<ComponentProps<typeof SidePanel>> = { resizable: true }) =>
  renderPage(<Pane {...props} />, { api: createFakeApi(seedState()), org: true });
const grip = () => screen().getByRole("separator", { name: "Largura da coluna" });
/** Drags the pane's left edge `by` px to the left, rightwards when negative. */
function drag(by: number) {
  fireEvent.pointerDown(grip(), { button: 0, pointerId: 1, clientX: 900 });
  fireEvent.pointerMove(grip(), { pointerId: 1, clientX: 900 - by });
  fireEvent.pointerUp(grip(), { pointerId: 1, clientX: 900 - by });
}

test("dragging the left edge widens the pane, and it opens at that width again", async () => {
  const page = await mount();
  expect(width()).toBe(640);
  expect(kept()).toBeNull();
  drag(120);
  expect(width()).toBe(760);
  page.unmount();
  expect(kept()).toBeNull();
  await mount();
  expect(width()).toBe(760);
});

test("a drag stops at the narrowest and at what leaves some of the page", async () => {
  await mount();
  drag(-1000);
  expect(width()).toBe(360);
  drag(5000);
  expect(width()).toBe(1600 - 8 - 200);
});

test.each([
  [1000, 560],
  [1150, 640],
])("a %i px window with no room beside the sidebar: the widest is the %i it opens at", async (win, opens) => {
  resizeTo(win);
  await renderPage(
    <>
      <div className="sidebar" />
      <Pane resizable />
    </>,
    { api: createFakeApi(seedState()), org: true },
  );
  expect(width()).toBe(opens);
  drag(-10);
  expect(width()).toBe(opens - 10);
  drag(500);
  expect(width()).toBe(opens);
});

test("the keys size it and a double click gives back the default", async () => {
  await mount();
  fireEvent.keyDown(grip(), { key: "ArrowLeft" });
  expect(width()).toBe(656);
  fireEvent.doubleClick(grip());
  await settle();
  expect(width()).toBe(640);
  expect(kept()).toBeNull();
});

test("the copy that plays the exit keeps the dragged width, and the pane itself is left as it was", async () => {
  await mount();
  drag(120);
  const el = pane();
  Object.defineProperty(el, "offsetWidth", { value: 760 });
  const cloned: number[] = [];
  const clone = el.cloneNode.bind(el);
  el.cloneNode = (deep) => {
    cloned.push(Number.parseFloat(el.style.width));
    return clone(deep);
  };
  await act(async () => close());
  expect(cloned).toEqual([760]);
  expect(el.style.width).toBe("");
  expect(kept()).toBeNull();
});

test("a pane that isn't resizable has no handle and takes no kept width", async () => {
  const page = await mount();
  drag(120);
  page.unmount();
  await mount({});
  expect(screen().queryByRole("separator")).toBeNull();
  expect(kept()).toBeNull();
});

test.each([
  ["a channel's thread", `/org/${ORG_ID}/c/${ENG_ID}?thread=m-1`],
  ["the Threads page's", `/org/${ORG_ID}/threads?open=m-1`],
])("%s has the handle", async (_, address) => {
  await renderApp(address, { api: createFakeApi(seedState()) });
  await settle(12);
  expect(pane().querySelector(":scope > .thread-panel__grip")).toBeTruthy();
});

test("a pane that isn't resizable, opened over one that is, keeps its own width", async () => {
  await renderPage(
    <>
      <Pane resizable />
      <Pane className="other" />
    </>,
    { api: createFakeApi(seedState()), org: true },
  );
  drag(120);
  expect(width()).toBe(760);
  expect(document.querySelector(".other")?.getBoundingClientRect().width).toBe(640);
});

test.each([
  ["shows", 861, 0],
  ["hides where the pane is the whole screen", 860, 0],
  ["hides under a finger", 1600, 5],
])("the handle %s (%i px)", async (what, win, touches) => {
  resizeTo(win);
  Object.defineProperty(navigator, "maxTouchPoints", { configurable: true, value: touches });
  try {
    await mount();
    const handle = pane().querySelector(".thread-panel__grip") as HTMLElement;
    expect(getComputedStyle(handle).display === "none").toBe(what !== "shows");
  } finally {
    Reflect.deleteProperty(navigator, "maxTouchPoints");
  }
});
