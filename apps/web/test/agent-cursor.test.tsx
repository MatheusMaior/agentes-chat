import { afterEach, expect, jest, mock, test } from "bun:test";
import path from "node:path";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

// The face is the avatar kit's own (tested there): here only where the cursor is and how it looks.
mock.module("@/components/AgentAvatar", () => ({ AgentAvatar: () => <i className="face" /> }));

import { type CountedPointer, CURSOR_IDLE_MS, CURSOR_REST_OPACITY } from "@agenteschat/client";
import { act, cleanup, render } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import { AgentCursor } from "@/components/browser/AgentCursor";
import { createI18n } from "@/i18n";
import { declarations } from "./built-css";

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

const at = (x: number, y: number, when: number, n = 1, act: CountedPointer["act"] = "click"): CountedPointer => ({
  x,
  y,
  width: 1000,
  height: 500,
  act,
  n,
  at: when,
});
const cursor = () => document.querySelector(".brw-cur") as HTMLElement | null;
const rings = () => document.querySelectorAll(".brw-cur-ring").length;
const mark = () => document.querySelector(".brw-cur__mark") as HTMLElement | null;
const said = () => document.querySelector(".brw-cur__who b")?.textContent;
/** The frame laid out `width`×`height` while `run` draws (the test DOM lays nothing out). */
function laidOut(width: number, height: number, run: () => void) {
  const sizes = { clientWidth: width, clientHeight: height };
  const was = Object.keys(sizes).map((k) => [k, Object.getOwnPropertyDescriptor(HTMLElement.prototype, k)] as const);
  for (const [k, v] of Object.entries(sizes)) {
    Object.defineProperty(HTMLElement.prototype, k, { configurable: true, get: () => v });
  }
  try {
    run();
  } finally {
    for (const [k, d] of was) {
      if (d) Object.defineProperty(HTMLElement.prototype, k, d);
      else Reflect.deleteProperty(HTMLElement.prototype, k);
    }
  }
}
const wait = (ms: number) => act(() => void jest.advanceTimersByTime(ms));
const i18n = createI18n("pt-BR");
const draw = (pointer: CountedPointer | null, solving: number | null = null) => (
  <I18nextProvider i18n={i18n}>
    <AgentCursor agentId="a1" name="Atlas Example" color="sky" pointer={pointer} solving={solving} />
  </I18nextProvider>
);

test("after the idle time it stays where it was in the quiet look, never gone", async () => {
  jest.useFakeTimers();
  const view = render(draw(at(500, 250, Date.now())));
  await wait(1000);
  expect(cursor()?.classList.contains("is-idle")).toBe(false);
  await wait(CURSOR_IDLE_MS);
  expect(cursor()?.classList.contains("is-idle")).toBe(true);
  expect(cursor()?.style.left).toBe("50%");
  expect(cursor()?.style.top).toBe("50%");
  // The next gesture brings it back to full strength.
  view.rerender(draw(at(100, 100, Date.now(), 2)));
  expect(cursor()?.classList.contains("is-idle")).toBe(false);
});

test("the resting look is dimmed, not hidden", async () => {
  const css = await Bun.file(path.join(import.meta.dir, "../src/components/browser/agent-cursor.css")).text();
  const opacity = declarations(css, ".brw-cur.is-idle").find(([p]) => p === "opacity")?.[1];
  expect(Number(opacity)).toBe(CURSOR_REST_OPACITY);
});

test("an old pointer shown again (a card remounted, control handed back) is placed at rest: no glide, no ring", async () => {
  jest.useFakeTimers();
  const old = at(900, 100, Date.now() - CURSOR_IDLE_MS - 1);
  laidOut(1000, 500, () => void render(draw(old)));
  expect(cursor()?.style.left).toBe("90%");
  expect(cursor()?.style.top).toBe("20%");
  expect(cursor()?.classList.contains("is-idle")).toBe(true);
  // Measuring its frame computes its style at full strength first: it never fades down from there.
  expect(cursor()?.classList.contains("is-placed")).toBe(true);
  await wait(1000);
  expect(rings()).toBe(0);
  // Its name still turns left near the right edge, and says no gesture: it's over.
  expect(cursor()?.classList.contains("is-flip")).toBe(true);
  expect(said()).toBe("Atlas Example");
});

test("placed at rest it is there at once, with no fade; the next gesture fades back in as before", async () => {
  const css = await Bun.file(path.join(import.meta.dir, "../src/components/browser/agent-cursor.css")).text();
  expect(declarations(css, ".brw-cur.is-placed")).toContainEqual(["transition", "none"]);
  jest.useFakeTimers();
  const view = render(draw(at(800, 100, Date.now() - CURSOR_IDLE_MS - 1)));
  view.rerender(draw(at(100, 100, Date.now(), 2)));
  expect(cursor()?.classList.contains("is-placed")).toBe(false);
  // Resting after a gesture it saw, it fades down.
  await wait(1000);
  await wait(CURSOR_IDLE_MS);
  expect(cursor()?.classList.contains("is-idle")).toBe(true);
  expect(cursor()?.classList.contains("is-placed")).toBe(false);
});

test("a fresh click still glides there and rings", async () => {
  jest.useFakeTimers();
  render(draw(at(500, 250, Date.now())));
  // Off the point at first, on its way.
  expect(cursor()?.style.left).not.toBe("50%");
  await wait(1000);
  await wait(10);
  expect(cursor()?.style.left).toBe("50%");
  expect(rings()).toBe(1);
});

test("near the picture's bottom its name opens above the arrow, as on the phone, so the edge never cuts it", async () => {
  const tall = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientHeight");
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 400 });
  try {
    const old = Date.now() - CURSOR_IDLE_MS - 1;
    const view = render(draw(at(100, 480, old)));
    expect(cursor()?.classList.contains("is-lift")).toBe(true);
    view.rerender(draw(at(100, 100, old, 2)));
    expect(cursor()?.classList.contains("is-lift")).toBe(false);
  } finally {
    if (tall) Object.defineProperty(HTMLElement.prototype, "clientHeight", tall);
  }
});

test("each gesture has its shape beside the arrow and its few words in the bubble, then the name once it rests", async () => {
  jest.useFakeTimers();
  const now = Date.now();
  const view = render(draw(at(500, 250, now, 1, "scroll-up")));
  expect(mark()?.className).toBe("brw-cur__mark is-scroll");
  expect(said()).toBe("Rolando");
  view.rerender(draw(at(500, 250, now, 2, "type")));
  expect(mark()?.className).toBe("brw-cur__mark is-caret");
  expect(said()).toBe("Digitando");
  view.rerender(draw(at(500, 250, now, 3, "wait")));
  expect(mark()?.className).toBe("brw-cur__mark is-spin");
  view.rerender(draw(at(500, 250, now, 4, "open")));
  expect(mark()?.className).toBe("brw-cur__mark is-open");
  expect(said()).toBe("Abrindo site");
  // A drag holds the arrow down the whole way.
  view.rerender(draw(at(500, 250, now, 5, "drag")));
  expect(mark()).toBeNull();
  expect(cursor()?.classList.contains("is-press")).toBe(true);
  expect(said()).toBe("Arrastando");
  await wait(1000);
  expect(cursor()?.classList.contains("is-press")).toBe(true);
  // At rest: the plain arrow and the name.
  await wait(CURSOR_IDLE_MS);
  expect(cursor()?.classList.contains("is-press")).toBe(false);
  expect(said()).toBe("Atlas Example");
  // A plain move says only who it is.
  view.rerender(draw(at(100, 100, Date.now(), 6, "move")));
  expect(mark()).toBeNull();
  expect(said()).toBe("Atlas Example");
});

test("near the right edge the bubble and the mark open to the arrow's left, by the room left in pixels", () => {
  laidOut(1000, 500, () => {
    const view = render(draw(at(840, 100, Date.now(), 1, "type")));
    expect(cursor()?.classList.contains("is-flip")).toBe(false);
    view.rerender(draw(at(860, 100, Date.now(), 2, "type")));
    expect(cursor()?.classList.contains("is-flip")).toBe(true);
  });
});

test("while a verification solves: a shield, its words at full strength, the widget outlined until the form goes", async () => {
  jest.useFakeTimers();
  const start = Date.now();
  const solve = { ...at(450, 250, start, 1, "solve"), box: { x: 300, y: 220, width: 300, height: 60 } };
  const view = render(draw(solve, start));
  await wait(1000);
  await wait(CURSOR_IDLE_MS);
  expect(cursor()?.classList.contains("is-idle")).toBe(false);
  expect(cursor()?.classList.contains("is-solving")).toBe(true);
  expect(mark()?.classList.contains("is-shield")).toBe(true);
  expect(said()).toBe("Verificando");
  const outline = document.querySelector(".brw-cur-solve") as HTMLElement | null;
  expect([outline?.style.left, outline?.style.top, outline?.style.width, outline?.style.height]).toEqual([
    "30%",
    "44%",
    "30%",
    "12%",
  ]);
  // The form went: a plain resting point with the agent's name, nothing outlined.
  view.rerender(draw(solve, null));
  expect(document.querySelector(".brw-cur-solve")).toBeNull();
  expect(mark()).toBeNull();
  expect(said()).toBe("Atlas Example");
  expect(cursor()?.classList.contains("is-idle")).toBe(true);
});

test("an older computer points nowhere: the cursor solves where it rested, and a later gesture is work again", () => {
  const start = Date.now();
  const view = render(draw(at(100, 100, start - 10_000, 3, "click"), start));
  expect(said()).toBe("Verificando");
  expect(document.querySelector(".brw-cur-solve")).toBeNull();
  view.rerender(draw(at(200, 100, start + 5, 4, "type"), start));
  expect(said()).toBe("Digitando");
});
