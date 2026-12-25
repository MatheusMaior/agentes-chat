import { afterEach, expect, spyOn, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Activity, useState } from "react";
import { Composer } from "../src/components/Composer";
import { Textarea } from "../src/components/Field";

afterEach(cleanup);

/**
 * happy-dom lays nothing out. Here a line of text is 20px under 16px of padding, "auto" is the box's one row (36px),
 * and the box's parent is as tall as the box, or as its own min-height when that is taller: what WebKit lays out when
 * the box is read mid-measure. Every height the parent had while the box was read is kept.
 * `zoomed`: the box has a border that isn't a whole number of pixels, as WebKit gives it on a page at 125%: the same
 * border reads 1px at one height and 2px at the next.
 */
function laidOut({ zoomed = false } = {}) {
  const ONE_ROW = 36;
  const lines = (el: HTMLTextAreaElement) => el.value.split("\n").length;
  const box = (el: HTMLTextAreaElement) =>
    el.style.height.endsWith("px") ? Number.parseFloat(el.style.height) : ONE_ROW;
  const inside = (el: HTMLTextAreaElement) => box(el) - (zoomed ? 1 + (box(el) % 2) : 0);
  const room = (parent: HTMLElement, el: HTMLTextAreaElement) =>
    Math.max(Number.parseFloat(parent.style.minHeight) || 0, box(el));
  const read: number[] = [];
  const area = HTMLTextAreaElement.prototype;
  Object.defineProperty(area, "scrollHeight", {
    configurable: true,
    get(this: HTMLTextAreaElement) {
      if (this.parentElement) read.push(room(this.parentElement, this));
      return Math.max(16 + 20 * lines(this), inside(this));
    },
  });
  for (const [key, height] of [
    ["clientHeight", inside],
    ["offsetHeight", box],
  ] as const)
    Object.defineProperty(area, key, {
      configurable: true,
      get(this: HTMLTextAreaElement) {
        return height(this);
      },
    });
  const computed = globalThis.getComputedStyle.bind(globalThis);
  const style = spyOn(globalThis, "getComputedStyle").mockImplementation(((el: Element) => {
    const inner = el.querySelector?.(":scope > textarea");
    return el instanceof HTMLElement && inner instanceof HTMLTextAreaElement
      ? ({ height: `${room(el, inner)}px` } as never)
      : computed(el);
  }) as typeof getComputedStyle);
  return {
    read,
    restore() {
      style.mockRestore();
      for (const key of ["scrollHeight", "clientHeight", "offsetHeight"]) Reflect.deleteProperty(area, key);
    },
  };
}

function Chat() {
  const [value, setValue] = useState("");
  return (
    <Composer
      value={value}
      onChange={setValue}
      onSend={() => setValue("")}
      label="Mensagem para #geral"
      sendLabel="Enviar"
      attachLabel="Anexar arquivo"
    />
  );
}

test("opening, revisiting and clearing an empty chat never measures the text height", async () => {
  const layout = laidOut();
  try {
    const pane = (visible: boolean) => (
      <Activity mode={visible ? "visible" : "hidden"}>
        <Chat />
      </Activity>
    );
    const { rerender } = render(pane(true));
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    rerender(pane(false));
    rerender(pane(true));
    expect(layout.read).toHaveLength(0);
    await act(async () => fireEvent.change(box, { target: { value: "a\nb" } }));
    expect(box.style.height).toBe("56px");
    layout.read.length = 0;
    await act(async () => fireEvent.change(box, { target: { value: "" } }));
    expect(box.style.height).toBe("");
    expect(layout.read).toHaveLength(0);
  } finally {
    layout.restore();
  }
});

test("a key that takes text away never gives the box's room back while it is measured: what stands beside it stays", async () => {
  const layout = laidOut();
  try {
    render(<Chat />);
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    const type = (value: string) => act(async () => fireEvent.change(box, { target: { value } }));
    const six = ["um", "dois", "três", "quatro", "cinco", "seis"];
    await type(six.join("\n"));
    expect(box.style.height).toBe("136px");
    layout.read.length = 0;
    // The last line taken away (Backspace, or a dead key's accent replacing what it typed): measured from "auto".
    await type(six.slice(0, 5).join("\n"));
    expect(layout.read.length).toBeGreaterThan(0);
    // The parent held the six lines' room while the box was read, so the conversation beside it was never clamped.
    expect(Math.min(...layout.read)).toBe(136);
    expect(box.style.height).toBe("116px");
    expect(box.parentElement?.style.minHeight).toBe("");
  } finally {
    layout.restore();
  }
});

function Answer() {
  const [value, setValue] = useState("");
  return <Textarea autoGrow aria-label="Resposta" value={value} onChange={(e) => setValue(e.target.value)} />;
}

test("typing on one line of a zoomed page keeps the field's height, and a new line still grows it", async () => {
  const layout = laidOut({ zoomed: true });
  try {
    render(<Answer />);
    const box = screen.getByRole("textbox") as HTMLTextAreaElement;
    const type = async (value: string) => {
      await act(async () => fireEvent.change(box, { target: { value } }));
      return Number.parseFloat(box.style.height);
    };
    const one = await type("ㅎ");
    // An input method replaces the last character on most keys, so the field is measured from "auto" again.
    for (const value of ["하", "한", "한ㄱ", "한그", "한글"]) expect(await type(value)).toBe(one);
    const two = await type("한글\n입력");
    expect(two - one).toBeGreaterThan(15);
    expect(two - (await type("한글"))).toBeGreaterThan(15);
  } finally {
    layout.restore();
  }
});
