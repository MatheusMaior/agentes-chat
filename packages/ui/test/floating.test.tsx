import { describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, fireEvent, render, renderHook, within } from "@testing-library/react";
import { useRef, useState } from "react";
import {
  Dialog,
  DialogBody,
  Field,
  MenuAt,
  MenuItem,
  Message,
  MessageText,
  monthGrid,
  normalizeTime,
  Popover,
  Select,
  TimeSelect,
  Token,
  timeOptions,
  useSideWithRoom,
} from "../src";
import { TIP_OPEN_MS } from "../src/components/Tip";
import { EDGE_ROOM, fitsBeside, flipToFit, placeList, placeTip, pullToFit, TIP_GAP } from "../src/floating";
import { HOVER_CLOSE_MS } from "../src/hooks/useHoverCard";
import { usePullToFit } from "../src/hooks/usePullToFit";

const body = () => within(document.body);
const key = async (el: Element, k: string) => {
  await act(async () => {
    fireEvent.keyDown(el, { key: k });
    fireEvent.keyUp(el, { key: k });
  });
  await act(() => new Promise((r) => setTimeout(r, 0)));
};
const click = (el: Element) => act(async () => fireEvent.click(el));
const css = (file: string) => Bun.file(new URL(`../src/styles/${file}`, import.meta.url).pathname).text();

describe("floating layers", () => {
  test("one layering scale: dialogs, sheets and what floats share one layer, so what opens later stacks above", async () => {
    const layers = await css("layers.css");
    const z = (name: string) => Number(layers.match(new RegExp(`--z-${name}:\\s*(\\d+)`))?.[1]);
    expect(z("floating")).toBe(z("dialog"));
    expect(z("scrim")).toBe(z("dialog"));
    expect(z("toast")).toBeGreaterThan(z("floating"));
    // A bar that sticks covers what scrolls under it, raised or lifted parts too (a segmented choice's items).
    expect(z("sticky")).toBeGreaterThan(Math.max(z("raised"), z("lifted")));
    const components = await css("components.css");
    // No raw z-index numbers: everything uses the scale.
    for (const m of components.matchAll(/z-index:\s*([^;]+);/g)) expect(m[1]).toMatch(/^var\(--z-/);
    const rule = (selector: string) => components.split(`${selector} {`)[1]?.split("}")[0] ?? "";
    expect(rule(".ac-menu")).toContain("z-index: var(--z-floating)");
    expect(rule(".ac-dialog")).toContain("z-index: var(--z-dialog)");
    expect(rule(".ac-details")).toContain("z-index: var(--z-dialog)");
    expect(await css("index.css")).toContain('@import "./layers.css"');
  });

  test("a dialog opened from a popover comes after it in the page, so on their one layer it paints above it", async () => {
    function Card() {
      const [asking, setAsking] = useState(false);
      return (
        <Popover open label="Bento" trigger={<button type="button">Bento</button>}>
          <button type="button" onClick={() => setAsking(true)}>
            Salvar
          </button>
          <Dialog open={asking} onOpenChange={setAsking} title="Usar o plano de Wagner?" closeLabel="Fechar">
            <p>O Bento passa a pensar com ele.</p>
          </Dialog>
        </Popover>
      );
    }
    render(<Card />);
    const card = body().getByRole("dialog", { name: "Bento" });
    await click(within(card).getByRole("button", { name: "Salvar" }));
    const ask = body().getByRole("dialog", { name: "Usar o plano de Wagner?" });
    expect(card.contains(ask)).toBe(false);
    expect(card.compareDocumentPosition(ask) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test("a popover placed by another box opens beside that box, not beside its trigger inside it", async () => {
    // The tests' DOM lays nothing out: a day 200px tall whose "+2" sits at its foot.
    const native = HTMLElement.prototype.getBoundingClientRect;
    const box = (top: number, height: number) =>
      ({ top, bottom: top + height, left: 0, right: 150, width: 150, height, x: 0, y: top }) as DOMRect;
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.hasAttribute("data-day")) return box(100, 200);
      if (this.textContent === "+2") return box(270, 20);
      return box(0, 0);
    };
    try {
      function Day() {
        const day = useRef<HTMLDivElement>(null);
        return (
          <div data-day="" ref={day}>
            <Popover open label="Terça" side="bottom" placeBy={day} trigger={<button type="button">+2</button>}>
              Cinco eventos
            </Popover>
          </div>
        );
      }
      render(<Day />);
      await act(() => new Promise((r) => setTimeout(r, 20)));
      const wrapper = document.querySelector("[data-radix-popper-content-wrapper]") as HTMLElement;
      // 6 past the whole day, under it (300) or, where the room says, over it (100): never 6 past "+2" (296, 264),
      // which covers part of the day.
      const y = Number(/translate\([^,]+, (-?[\d.]+)px\)/.exec(wrapper.style.transform)?.[1]);
      expect([94, 306]).toContain(y);
    } finally {
      HTMLElement.prototype.getBoundingClientRect = native;
    }
  });

  test("every anchored layer keeps room from the viewport's edges", async () => {
    const dir = new URL("../src/components/", import.meta.url).pathname;
    // `=>` inside an attribute (an arrow function) doesn't end the tag.
    const anchored =
      /<(?:RPopover|DropdownMenu|RSelect|Tooltip|HoverCard|ContextMenu)\.(?:Sub)?Content\b(?:=>|[^>])*?>/gs;
    let seen = 0;
    for await (const name of new Bun.Glob("**/*.tsx").scan(dir)) {
      for (const [tag] of (await Bun.file(dir + name).text()).matchAll(anchored)) {
        seen++;
        const pad = /collisionPadding=\{(EDGE_ROOM|\d+)\}/.exec(tag)?.[1];
        const room = pad === "EDGE_ROOM" ? EDGE_ROOM : Number(pad ?? 0);
        expect({ name, room: room >= EDGE_ROOM }).toEqual({ name, room: true });
      }
    }
    expect(seen).toBeGreaterThanOrEqual(12);
    expect(EDGE_ROOM).toBeGreaterThanOrEqual(8);
    expect(await css("components.css")).toContain(`max-width: calc(100vw - ${2 * EDGE_ROOM}px)`);
  });

  test("a Select inside an open Dialog opens and picks an option", async () => {
    function Harness() {
      const [value, setValue] = useState("none");
      return (
        <Dialog open onOpenChange={() => {}} title="Novo evento" closeLabel="Fechar">
          <DialogBody>
            <Field label="Repetir" id="rep">
              <Select
                value={value}
                onValueChange={setValue}
                options={[
                  { value: "none", label: "Não repete" },
                  { value: "weekly", label: "Toda semana" },
                ]}
              />
            </Field>
          </DialogBody>
        </Dialog>
      );
    }
    const watched: Element[] = [];
    const Real = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      observe(el: Element) {
        watched.push(el);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    render(<Harness />);
    const dialog = body().getByRole("dialog", { name: "Novo evento" });
    const trigger = within(dialog).getByRole("combobox", { name: "Repetir" });
    trigger.focus();
    try {
      await key(trigger, "Enter");
    } finally {
      globalThis.ResizeObserver = Real;
    }
    const listbox = body().getByRole("listbox");
    // The list portals out of the dialog, onto the floating layer.
    expect(dialog.contains(listbox)).toBe(false);
    // Whole where the window holds it, as a menu: its size watched, its trigger found to open on the other side.
    expect(watched).toContain(listbox);
    expect(trigger.getAttribute("aria-controls")).toBe(listbox.id);
    await click(within(listbox).getByRole("option", { name: "Toda semana" }));
    await act(() => new Promise((r) => setTimeout(r, 0)));
    expect(within(dialog).getByRole("combobox", { name: "Repetir" }).textContent).toContain("Toda semana");
  }, 10_000);

  test("a card asked to open beside its trigger fits on either side, or on neither (a trigger as wide as a phone)", () => {
    // A calendar event spanning a phone's day column: 67 px on its left, 18 on its right, for a 320 px card.
    expect(fitsBeside({ left: 67, right: 372 }, 320, 6, 390)).toBe(false);
    // The same event in a week's narrow column on a laptop: room on its right.
    expect(fitsBeside({ left: 400, right: 520 }, 320, 6, 1280)).toBe(true);
    // A trigger at the window's right edge: room on its left only.
    expect(fitsBeside({ left: 1200, right: 1270 }, 320, 6, 1280)).toBe(true);
    // Exactly the room it needs, gap and edge room included.
    expect(fitsBeside({ left: 0, right: 40 }, 320, 6, 40 + 320 + 6 + EDGE_ROOM)).toBe(true);
    expect(fitsBeside({ left: 0, right: 40 }, 320, 6, 40 + 320 + 6 + EDGE_ROOM - 1)).toBe(false);
  });

  test("on a phone, a card asked to open beside a trigger as wide as the screen opens under it", async () => {
    const proto = HTMLElement.prototype;
    const was = {
      width: Object.getOwnPropertyDescriptor(proto, "offsetWidth"),
      window: Object.getOwnPropertyDescriptor(window, "innerWidth"),
    };
    Object.defineProperty(window, "innerWidth", { configurable: true, writable: true, value: 390 });
    Object.defineProperty(proto, "offsetWidth", {
      configurable: true,
      get(this: HTMLElement) {
        return this.classList.contains("ac-popover") ? 320 : 0;
      },
    });
    const trigger = (
      <button
        type="button"
        ref={(el) => {
          if (el)
            el.getBoundingClientRect = () =>
              ({ left: 67, right: 372, top: 200, bottom: 240, width: 305, height: 40, x: 67, y: 200 }) as DOMRect;
        }}
      >
        Daily standup
      </button>
    );
    try {
      const { unmount } = render(
        <Popover open side="right" label="Evento" trigger={trigger}>
          <p>Edit</p>
        </Popover>,
      );
      await act(() => new Promise((r) => setTimeout(r, 0)));
      // Asked under it (this DOM has no layout, so the placer may flip it over the trigger): never beside it.
      expect(["bottom", "top"]).toContain(
        body().getByRole("dialog", { name: "Evento" }).getAttribute("data-side") ?? "",
      );
      unmount();
    } finally {
      if (was.width) Object.defineProperty(proto, "offsetWidth", was.width);
      else delete (proto as { offsetWidth?: number }).offsetWidth;
      if (was.window) Object.defineProperty(window, "innerWidth", was.window);
    }
  });

  test("a card the room on its side cuts moves over its trigger by what it lacks, never past the window's edges", () => {
    const card = { scroll: 473, client: 420, height: 420, room: 420, base: 420, window: 900 };
    expect(pullToFit(card)).toBe(53);
    // Placed again: it fits, nothing more to gain.
    expect(pullToFit({ ...card, scroll: 473, client: 473, height: 473, room: 473 })).toBe(0);
    expect(pullToFit({ ...card, window: 460 })).toBe(460 - 2 * EDGE_ROOM - 420);
    expect(pullToFit({ ...card, room: 876, base: 876 })).toBe(0);
    expect(pullToFit({ ...card, scroll: 420 })).toBe(0);
    // A menu at its own 280px cap scrolls where it is.
    expect(pullToFit({ ...card, client: 280, height: 280 })).toBe(0);
    expect(pullToFit({ ...card, room: Number.NaN })).toBe(0);
  });

  test("a menu the room under its trigger cuts opens over it when that holds it whole, never covering its trigger", () => {
    // A ⋯ low in a 900px window: 148 under it, 680 over it, for 312 of rows.
    const trigger = { top: 700, bottom: 732 };
    const menu = { scroll: 312, client: 148, height: 148, room: 148 };
    expect(flipToFit(menu, "bottom", trigger, 900)).toBe("top");
    // Too tall for either side: it stays, and moves over its trigger (`pullToFit`).
    expect(flipToFit({ ...menu, scroll: 860 }, "bottom", trigger, 900)).toBeNull();
    // High in the window, the room over it cut: under it.
    expect(flipToFit({ ...menu, room: 60, client: 60, height: 60 }, "top", { top: 92, bottom: 124 }, 900)).toBe(
      "bottom",
    );
    // Whole where it is, or at its own cap (a search list's): it stays.
    expect(flipToFit({ ...menu, client: 312, height: 312 }, "bottom", trigger, 900)).toBeNull();
    expect(flipToFit({ ...menu, height: 100 }, "bottom", trigger, 900)).toBeNull();
    // Beside its trigger: never across it.
    expect(flipToFit(menu, "right", trigger, 900)).toBeNull();
  });

  test("the layer flips first and moves over its trigger only when neither side holds it", async () => {
    const callbacks: (() => void)[] = [];
    const Real = globalThis.ResizeObserver;
    const height = Object.getOwnPropertyDescriptor(window, "innerHeight");
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 900 });
    try {
      const trigger = document.body.appendChild(document.createElement("button"));
      trigger.setAttribute("aria-controls", "menu-1");
      trigger.getBoundingClientRect = () => ({ top: 700, bottom: 732, left: 0, right: 32 }) as DOMRect;
      const open = (scroll: number) => {
        const el = document.body.appendChild(document.createElement("div"));
        el.id = "menu-1";
        el.setAttribute("data-side", "bottom");
        el.style.setProperty("--room", "148px");
        for (const [key, value] of [
          ["scrollHeight", scroll],
          ["clientHeight", 148],
          ["offsetHeight", 148],
        ] as const)
          Object.defineProperty(el, key, { configurable: true, value });
        return el;
      };
      const { result } = renderHook(() => usePullToFit("--room"));
      const placed = async (el: HTMLElement) => {
        callbacks.length = 0;
        act(() => result.current.ref(el));
        await act(async () => {
          for (const callback of callbacks) callback();
        });
        return { side: result.current.side, pull: result.current.pull };
      };
      const fits = open(312);
      expect(await placed(fits)).toEqual({ side: "top", pull: 0 });
      act(() => result.current.ref(null));
      fits.remove();
      const tall = open(860);
      expect(await placed(tall)).toEqual({ side: undefined, pull: 860 - 148 });
      act(() => result.current.ref(null));
      tall.remove();
      trigger.remove();
    } finally {
      globalThis.ResizeObserver = Real;
      if (height) Object.defineProperty(window, "innerHeight", height);
    }
  });

  test("a right click's menu watches its size: one the room beside its point cuts moves over by what it lacks", async () => {
    const callbacks: (() => void)[] = [];
    const watched: Element[] = [];
    const Real = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(callback: () => void) {
        callbacks.push(callback);
      }
      observe(el: Element) {
        watched.push(el);
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
    try {
      // Opened low in the window: 420 of room for 473 of rows.
      const el = document.body.appendChild(document.createElement("div"));
      el.style.setProperty("--room", "420px");
      for (const [key, value] of [
        ["scrollHeight", 473],
        ["clientHeight", 420],
        ["offsetHeight", 420],
      ] as const)
        Object.defineProperty(el, key, { configurable: true, value });
      const { result } = renderHook(() => usePullToFit("--room"));
      act(() => result.current.ref(el));
      await act(async () => {
        for (const callback of callbacks) callback();
      });
      expect(result.current.pull).toBe(53);
      act(() => result.current.ref(null));
      expect(result.current.pull).toBe(0);
      el.remove();

      watched.length = 0;
      const { unmount } = render(
        <MenuAt at={{ x: 30, y: 40 }} onClose={() => {}} label="Ações">
          <MenuItem>Marcar como não lida</MenuItem>
        </MenuAt>,
      );
      await act(() => new Promise((r) => setTimeout(r, 0)));
      expect(watched).toContain(body().getByRole("menu", { name: "Ações" }));
      unmount();
    } finally {
      globalThis.ResizeObserver = Real;
    }
  });

  test("a menu at a point stays open while a box elsewhere scrolls; scrolling what it was opened on closes it", async () => {
    const boxAt = (el: HTMLElement, r: { left: number; top: number; right: number; bottom: number }) => {
      el.getBoundingClientRect = () =>
        ({ ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON() {} }) as DOMRect;
      document.body.append(el);
      return el;
    };
    // Captions under a call's tiles, following their newest line; the tiles, where the right click was.
    const captions = boxAt(document.createElement("section"), { left: 0, top: 500, right: 800, bottom: 600 });
    const tiles = boxAt(document.createElement("div"), { left: 0, top: 0, right: 800, bottom: 480 });
    let closed = 0;
    const { unmount } = render(
      <MenuAt at={{ x: 30, y: 40 }} onClose={() => closed++} label="Ações">
        <MenuItem>Silenciar para mim</MenuItem>
      </MenuAt>,
    );
    await act(() => new Promise((r) => setTimeout(r, 0)));
    act(() => void captions.dispatchEvent(new Event("scroll")));
    expect(closed).toBe(0);
    act(() => void tiles.dispatchEvent(new Event("scroll")));
    expect(closed).toBe(1);
    act(() => void document.dispatchEvent(new Event("scroll")));
    expect(closed).toBe(2);
    unmount();
    captions.remove();
    tiles.remove();
  });

  test("a message's time details open on the floating layer: in <body>, over the row's bar, never cut by a pane", async () => {
    // The longest they get: a full date, a custom provider's model id, a million tokens.
    const meta =
      "quarta-feira, 30 de setembro de 2026 às 23:59 · accounts/fireworks/models/qwen3-coder-480b-a35b-instruct · 1.048.576 tokens";
    const { container, unmount } = render(
      // A side pane's column: narrower than the details, and it clips.
      <div style={{ width: 360, overflow: "hidden" }}>
        <Message author="Ada" time="23:59" meta={meta} agent>
          <MessageText>Rodei a suíte inteira de novo.</MessageText>
          <div className="ac-msg__actions" role="toolbar" aria-label="Ações" />
        </Message>
      </div>,
    );
    const time = container.querySelector(".ac-msg__time--details") as HTMLElement;
    // Closed, the time is still described by its details.
    expect(document.getElementById(time.getAttribute("aria-describedby") ?? "")?.textContent).toBe(meta);
    expect(document.querySelector(".ac-tip")).toBeNull();
    await act(async () => fireEvent.pointerEnter(time, { pointerType: "mouse" }));
    await act(() => new Promise((r) => setTimeout(r, TIP_OPEN_MS + 10)));
    const tip = document.querySelector<HTMLElement>(".ac-tip.ac-msg__tip");
    expect(tip?.textContent).toBe(meta);
    expect(tip?.parentElement).toBe(document.body);
    expect(container.contains(tip)).toBe(false);
    const rule = (await css("components.css")).split(".ac-tip {")[1]?.split("}")[0] ?? "";
    expect(rule).toContain("position: fixed");
    expect(rule).toContain("z-index: var(--z-floating)");
    // As wide as the window allows, and a word longer than that (a mailbox in a connector's tip) breaks inside it.
    expect(rule).toContain(`max-width: calc(100vw - ${2 * EDGE_ROOM}px)`);
    expect(rule).toContain("overflow-wrap: anywhere");
    // Wider than a phone, a time's details stop at a reading width; a phone keeps the window's.
    expect(await css("components.css")).toMatch(
      /@media \(min-width: 641px\) \{\s*\.ac-msg__tip \{\s*max-width: 420px;/,
    );
    // Left for elsewhere, it goes after the grace that lets the pointer reach it (`useHoverCard`).
    await act(async () => fireEvent.pointerLeave(time, { pointerType: "mouse" }));
    await act(() => new Promise((r) => setTimeout(r, HOVER_CLOSE_MS + 10)));
    expect(document.querySelector(".ac-tip")).toBeNull();
    unmount();
  });

  test("the keys' focus in my row opens its time's details, its head being hidden", async () => {
    const { unmount } = render(
      <Message own author="João" time="23:40" meta="sábado, 7 de novembro de 2026 às 23:40">
        <MessageText>Fizemos um ajuste na conexão.</MessageText>
        <div className="ac-msg__actions">
          <button type="button">Reagir</button>
        </div>
      </Message>,
    );
    const react = body().getByRole("button", { name: "Reagir" });
    await act(async () => {
      fireEvent.keyDown(document.body, { key: "Tab" });
      react.focus();
    });
    expect(document.querySelector(".ac-tip")?.textContent).toBe("sábado, 7 de novembro de 2026 às 23:40");
    await act(async () => react.blur());
    expect(document.querySelector(".ac-tip")).toBeNull();
    unmount();
  });

  test("on a touch screen a tap shows the time's details, which stay as the finger leaves, until the focus goes", async () => {
    const was = window.matchMedia;
    window.matchMedia = ((query: string) => ({ matches: query === "(hover: none)" })) as typeof window.matchMedia;
    try {
      const { container, unmount } = render(
        <Message author="Ada" time="23:59" meta="quarta-feira, 30 de setembro de 2026 às 23:59" agent>
          <MessageText>Pronto.</MessageText>
        </Message>,
      );
      const time = container.querySelector(".ac-msg__time--details") as HTMLElement;
      // A finger: no hover, and not the keys.
      await act(async () => {
        fireEvent.pointerDown(document.body, { pointerType: "touch" });
        fireEvent.pointerEnter(time, { pointerType: "touch" });
        time.focus();
        fireEvent.pointerLeave(time, { pointerType: "touch" });
      });
      expect(document.querySelector(".ac-tip")?.textContent).toBe("quarta-feira, 30 de setembro de 2026 às 23:59");
      await act(async () => time.blur());
      expect(document.querySelector(".ac-tip")).toBeNull();
      unmount();
    } finally {
      window.matchMedia = was;
    }
  });

  test("only a menu meant beside its trigger watches the phone breakpoint", () => {
    const was = window.matchMedia;
    let watching = 0;
    try {
      window.matchMedia = (() => ({
        matches: true,
        addEventListener: () => watching++,
        removeEventListener: () => watching--,
      })) as unknown as typeof window.matchMedia;
      type Side = "top" | "bottom" | "left";
      const menu = renderHook<Side, Side>((side) => useSideWithRoom(side), { initialProps: "bottom" });
      expect(watching).toBe(0);
      menu.rerender("left");
      expect(watching).toBe(1);
      expect(menu.result.current).toBe("bottom");
      menu.rerender("top");
      expect(watching).toBe(0);
      expect(menu.result.current).toBe("top");
    } finally {
      window.matchMedia = was;
    }
  });

  test("a menu or a card meant beside its trigger opens under it on a phone, where no side has its room", () => {
    const was = window.matchMedia;
    const sides = ["left", "right", "top", "bottom"] as const;
    try {
      window.matchMedia = ((query: string) => ({
        matches: query === "(max-width: 640px)",
      })) as typeof window.matchMedia;
      expect(sides.map((side) => renderHook(() => useSideWithRoom(side)).result.current)).toEqual([
        "bottom",
        "bottom",
        "top",
        "bottom",
      ]);
      window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia;
      expect(sides.map((side) => renderHook(() => useSideWithRoom(side)).result.current)).toEqual([...sides]);
    } finally {
      window.matchMedia = was;
    }
  });

  test("a tip stands over its element, under it with no room over it, and moves along only to stay inside the window", () => {
    const time = { left: 894, top: 520, right: 925, bottom: 536 };
    // Wider than the room right of the time: moved left, `EDGE_ROOM` inside the window.
    expect(placeTip(time, { width: 394, height: 26 }, "start", 1280)).toEqual({
      left: 1280 - EDGE_ROOM - 394,
      top: 520 - TIP_GAP - 26,
    });
    expect(placeTip(time, { width: 200, height: 26 }, "start", 1280).left).toBe(894);
    // At the window's top: under it.
    expect(placeTip({ ...time, top: 20, bottom: 36 }, { width: 200, height: 26 }, "start", 1280).top).toBe(
      36 + TIP_GAP,
    );
    // A bubble's time ends it: the tip's end on the time's, moved right when a short bubble on the left has no room.
    expect(placeTip(time, { width: 300, height: 26 }, "end", 1280).left).toBe(925 - 300);
    expect(placeTip({ ...time, left: 40, right: 70 }, { width: 300, height: 26 }, "end", 390).left).toBe(EDGE_ROOM);
    // A note's reason: centered on it.
    expect(placeTip({ ...time, left: 100, right: 160 }, { width: 100, height: 20 }, "center", 1280).left).toBe(80);
  });
});

describe("DatePicker", () => {
  test("month grid starts on Monday and has 6 weeks", () => {
    const days = monthGrid(new Date(2026, 9, 1));
    expect(days).toHaveLength(42);
    expect(days[0]?.getDay()).toBe(1);
    expect(days[0]?.getDate()).toBe(28); // Mon 28 Sep 2026
  });
});

describe("TimeSelect", () => {
  test("parses what people type", () => {
    expect(normalizeTime("9")).toBe("09:00");
    expect(normalizeTime("930")).toBe("09:30");
    expect(normalizeTime("9h15")).toBe("09:15");
    expect(normalizeTime("14:05")).toBe("14:05");
    expect(normalizeTime("25:00")).toBeNull();
    expect(normalizeTime("abc")).toBeNull();
    expect(timeOptions(15)).toHaveLength(96);
  });

  test("opens on its value, marked and in the list's middle; typing moves both, the keys scroll, the pointer never", async () => {
    // A list that scrolls (happy-dom lays nothing out): every scroll asked of a row, by which row and how.
    const proto = HTMLElement.prototype;
    const was = {
      scrollHeight: Object.getOwnPropertyDescriptor(proto, "scrollHeight"),
      clientHeight: Object.getOwnPropertyDescriptor(proto, "clientHeight"),
      scrollIntoView: proto.scrollIntoView,
    };
    const scrolled: [string | null, ScrollLogicalPosition | undefined][] = [];
    Object.defineProperty(proto, "scrollHeight", { configurable: true, get: () => 3000 });
    Object.defineProperty(proto, "clientHeight", { configurable: true, get: () => 240 });
    proto.scrollIntoView = function (this: HTMLElement, arg?: boolean | ScrollIntoViewOptions) {
      scrolled.push([this.textContent, typeof arg === "object" ? arg.block : undefined]);
    };
    try {
      render(<TimeSelect value="09:30" onChange={() => {}} aria-label="Horário" />);
      const box = body().getByRole("combobox", { name: "Horário" });
      await click(box);
      const marked = () => document.querySelectorAll('[role="option"][data-active]');
      expect([...marked()].map((o) => o.textContent)).toEqual(["09:30"]);
      expect(scrolled.at(-1)).toEqual(["09:30", "center"]);
      await act(async () => fireEvent.change(box, { target: { value: "14" } }));
      expect([...marked()].map((o) => o.textContent)).toEqual(["14:00"]);
      expect(scrolled.at(-1)).toEqual(["14:00", "center"]);
      // A row half in view under the pointer takes the plate and leaves the list where it is.
      const asked = scrolled.length;
      const row = [...document.querySelectorAll('[role="option"]')].find((o) => o.textContent === "14:15");
      await act(async () => fireEvent.pointerMove(row as Element));
      expect([...marked()].map((o) => o.textContent)).toEqual(["14:15"]);
      expect(scrolled).toHaveLength(asked);
      await act(async () => fireEvent.keyDown(box, { key: "ArrowDown" }));
      expect([...marked()].map((o) => o.textContent)).toEqual(["14:30"]);
      expect(scrolled.at(-1)).toEqual(["14:30", "nearest"]);
    } finally {
      for (const k of ["scrollHeight", "clientHeight"] as const) {
        const d = was[k];
        if (d) Object.defineProperty(proto, k, d);
        else delete (proto as unknown as Record<string, unknown>)[k];
      }
      proto.scrollIntoView = was.scrollIntoView;
    }
  });
});

describe("Token", () => {
  test("shows the item and a labelled remove button", async () => {
    const removed: string[] = [];
    render(
      <Token removeLabel="Remover Ada" onRemove={() => removed.push("ada")}>
        Ada
      </Token>,
    );
    await click(body().getByRole("button", { name: "Remover Ada" }));
    expect(removed).toEqual(["ada"]);
  });
});

describe("a list opened by typing (placeList)", () => {
  const caret = { left: 100, top: 400, bottom: 420 };
  const win = { width: 1280, height: 900 };
  const list = (height: number) => ({ width: 300, height });
  test("under the caret, as tall as the room under it, not a fixed cap", () => {
    expect(placeList(caret, list(300), win)).toEqual({
      left: 100,
      top: 420 + TIP_GAP,
      maxHeight: 900 - EDGE_ROOM - 420 - TIP_GAP,
    });
  });
  test("over the caret when it doesn't fit under and over has more room, its foot on the caret", () => {
    const low = { left: 100, top: 700, bottom: 720 };
    expect(placeList(low, list(300), win)).toEqual({
      left: 100,
      top: 700 - TIP_GAP - 300,
      maxHeight: 700 - TIP_GAP - EDGE_ROOM,
    });
  });
  test("taller than the window: on the roomier side, held to its room, so it scrolls only then", () => {
    const low = { left: 100, top: 700, bottom: 720 };
    expect(placeList(low, list(2000), win)).toEqual({
      left: 100,
      top: EDGE_ROOM,
      maxHeight: 700 - TIP_GAP - EDGE_ROOM,
    });
    expect(placeList(caret, list(2000), win).top).toBe(420 + TIP_GAP);
  });
  test("a caret at either side of a phone: the list moves along to stay EDGE_ROOM inside the window", () => {
    const phone = { width: 320, height: 700 };
    const narrow = { width: 200, height: 200 };
    expect(placeList({ ...caret, left: 0 }, narrow, phone).left).toBe(EDGE_ROOM);
    expect(placeList({ ...caret, left: 250 }, narrow, phone).left).toBe(320 - EDGE_ROOM - 200);
  });
});
