import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { createFakeApi, ENG_ID, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/**
 * The hint at the sidebar list's edges while an unread conversation is wholly out of view. No layout here: the list is
 * 200 tall at the window's top, every row 32 tall one after another in the list's order, moved by its scroll.
 */

const VIEW = 200;
const ROW = 32;
let scrolled = 0;
let reduced = false;
const scrolls: ScrollToOptions[] = [];

beforeEach(() => {
  scrolled = 0;
  reduced = false;
  scrolls.length = 0;
  spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const box = (top: number, height: number) =>
      ({ x: 0, y: top, left: 0, right: 240, width: 240, top, bottom: top + height, height }) as DOMRect;
    if (this.classList.contains("sidebar__scroll")) return box(0, VIEW);
    const list = this.closest(".sidebar__scroll");
    if (!list || !this.classList.contains("sidebar__item")) return box(0, 0);
    const i = [...list.querySelectorAll(".sidebar__item")].indexOf(this);
    return box(i * ROW - scrolled, ROW);
  });
  spyOn(HTMLElement.prototype, "scrollBy").mockImplementation(function (
    this: HTMLElement,
    o?: ScrollToOptions | number,
  ) {
    if (typeof o !== "object") return;
    scrolls.push(o);
    scrolled += o.top ?? 0;
    this.dispatchEvent(new Event("scroll"));
  });
  spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: reduced && query.includes("reduce"),
        media: query,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      }) as unknown as MediaQueryList,
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const id = (n: number) => `00000000-0000-4000-8000-0000000001${String(n).padStart(2, "0")}`;
/** Acme with #eng, #general and twelve more channels (#c01…#c12) after them; `unread` names the ones with news. */
function acme(unread: string[], mentions: Record<string, number> = {}) {
  const state = seedState();
  const eng = state.channels.find((c) => c.id === ENG_ID);
  if (!eng) throw new Error("no #eng");
  for (let n = 1; n <= 12; n++) {
    const name = `c${String(n).padStart(2, "0")}`;
    state.channels.push({ ...eng, id: id(n), name, topic: "" });
  }
  for (const c of state.channels) {
    if (unread.includes(c.name)) c.unreadCount = 2;
    if (mentions[c.name]) c.mentionCount = mentions[c.name];
  }
  return state;
}
const go = async (state: ReturnType<typeof seedState>) => {
  await renderApp(`/org/${ORG_ID}/c/${ENG_ID}`, { api: createFakeApi(state) });
  await settle(8);
};
const nav = () => screen().getByRole("navigation", { name: "Navegação do workspace" });
const list = () => nav().querySelector(".sidebar__scroll") as HTMLElement;
const hint = (edge: "above" | "below") => nav().querySelector(`.sidebar__hint[data-edge="${edge}"]`) as HTMLElement;
const on = (edge: "above" | "below") => hint(edge).hasAttribute("data-on");
const row = (name: string) => {
  const r = nav().querySelector(`a.sidebar__item [data-tip-whole="#${name}"]`)?.closest("a");
  if (!r) throw new Error(`no #${name}`);
  return r as HTMLElement;
};
const rect = (el: HTMLElement) => el.getBoundingClientRect();
const scrollList = async (by: number) => {
  scrolled += by;
  await act(async () => {
    list().dispatchEvent(new Event("scroll"));
  });
  await settle(3);
};

describe("the unread hint at the sidebar list's edges", () => {
  test("shows below while an unread row is wholly out of view below, says only its words, and scrolls to it", async () => {
    await go(acme(["c12"], { c12: 3 }));
    expect(rect(row("c12")).top).toBeGreaterThanOrEqual(VIEW);
    expect(on("below")).toBe(true);
    expect(on("above")).toBe(false);
    // Its words and the arrow, never a number: the rows carry their counts.
    expect(hint("below").textContent).toBe("Não lidas");
    expect(hint("below").getAttribute("aria-label")).toBe("Ir para a próxima conversa não lida");
    expect(hint("below").getAttribute("aria-keyshortcuts")).toBe("Alt+ArrowDown");

    const target = rect(row("c12"));
    await act(async () => fireEvent.click(hint("below")));
    await settle(3);
    // Smoothly, until the row stands a row's height in from the bottom edge; nothing opens.
    expect(scrolls).toEqual([{ top: target.bottom + ROW - VIEW, behavior: "smooth" }]);
    const now = rect(row("c12"));
    expect(now.top).toBeGreaterThanOrEqual(0);
    expect(now.bottom).toBe(VIEW - ROW);
    expect(row("c12").getAttribute("aria-current")).toBeNull();
    // In view now, nothing else out of it: gone.
    expect(on("below")).toBe(false);
  });

  test("shows above for an unread row scrolled out over the top, and goes to the closest first", async () => {
    await go(acme(["c01", "c04"]));
    expect(on("above")).toBe(false);
    expect(on("below")).toBe(false);
    await scrollList(rect(row("c08")).top);
    expect(rect(row("c04")).bottom).toBeLessThanOrEqual(0);
    expect(on("above")).toBe(true);
    expect(on("below")).toBe(false);
    expect(hint("above").textContent).toBe("Não lidas");
    await act(async () => fireEvent.click(hint("above")));
    await settle(3);
    // #c04, the closer of the two, a row's height in from the top; #c01, further up, is still out of view.
    expect(rect(row("c04")).top).toBe(ROW);
    expect(rect(row("c01")).bottom).toBeLessThanOrEqual(0);
    expect(on("above")).toBe(true);
  });

  test("a row partly in view counts as in view: no hint", async () => {
    await go(acme(["c03"]));
    const top = rect(row("c03")).top;
    await scrollList(top - VIEW + ROW / 2);
    expect(rect(row("c03")).top).toBeLessThan(VIEW);
    expect(on("below")).toBe(false);
  });

  test("a row still under the edge's fade is not seen yet: the hint stays, and goes clear of the fade", async () => {
    await go(acme(["c03"]));
    const fade = 40;
    list().style.setProperty("--sidebar-fade-bottom", `${fade}px`);
    await scrollList(rect(row("c03")).top - VIEW + ROW / 2);
    expect(rect(row("c03")).top).toBeLessThan(VIEW);
    expect(rect(row("c03")).top).toBeGreaterThan(VIEW - fade);
    expect(on("below")).toBe(true);
    await act(async () => fireEvent.click(hint("below")));
    await settle(3);
    expect(rect(row("c03")).bottom).toBe(VIEW - fade - ROW);
    expect(on("below")).toBe(false);
  });

  test("with reduced motion, the list jumps there at once", async () => {
    reduced = true;
    await go(acme(["c12"]));
    await act(async () => fireEvent.click(hint("below")));
    await settle(3);
    expect(scrolls[0]?.behavior).toBe("auto");
  });

  test("Alt+↓ opens the next unread conversation after the open one, Alt+↑ the one before", async () => {
    await go(acme(["c04", "c10"]));
    await act(async () => fireEvent.keyDown(document.body, { key: "ArrowDown", altKey: true }));
    await settle(8);
    expect(row("c04").getAttribute("aria-current")).toBe("page");
    await act(async () => fireEvent.keyDown(document.body, { key: "ArrowDown", altKey: true }));
    await settle(8);
    expect(row("c10").getAttribute("aria-current")).toBe("page");
    await act(async () => fireEvent.keyDown(document.body, { key: "ArrowUp", altKey: true }));
    await settle(8);
    expect(row("c04").getAttribute("aria-current")).toBe("page");
    // Alt+Shift+↓ is a row's move, not this.
    await act(async () => fireEvent.keyDown(document.body, { key: "ArrowDown", altKey: true, shiftKey: true }));
    await settle(8);
    expect(row("c04").getAttribute("aria-current")).toBe("page");
  });

  test("Alt+↓ opens nothing behind an open dialog", async () => {
    await go(acme(["c04", "c10"]));
    const layer = document.body.appendChild(document.createElement("div"));
    layer.setAttribute("role", "dialog");
    await act(async () => fireEvent.keyDown(document.body, { key: "ArrowDown", altKey: true }));
    await settle(8);
    layer.remove();
    expect(row("c04").getAttribute("aria-current")).toBeNull();
  });
});
