import { afterEach, expect, spyOn, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Activity, useState } from "react";
import { Composer } from "../src/components/Composer";

afterEach(cleanup);

/**
 * happy-dom lays nothing out. Here a line of text is 20px under 16px of padding, "auto" is the box's one row (36px),
 * and the box's parent is as tall as the box, or as its own min-height when that is taller: what WebKit lays out when
 * the box is read mid-measure. Every height the parent had while the box was read is kept.
 */
function laidOut() {
  const ONE_ROW = 36;
  const lines = (el: HTMLTextAreaElement) => el.value.split("\n").length;
  const box = (el: HTMLTextAreaElement) =>
    el.style.height.endsWith("px") ? Number.parseFloat(el.style.height) : ONE_ROW;
  const room = (parent: HTMLElement, el: HTMLTextAreaElement) =>
    Math.max(Number.parseFloat(parent.style.minHeight) || 0, box(el));
  const read: number[] = [];
  const area = HTMLTextAreaElement.prototype;
  Object.defineProperty(area, "scrollHeight", {
    configurable: true,
    get(this: HTMLTextAreaElement) {
      if (this.parentElement) read.push(room(this.parentElement, this));
      return Math.max(16 + 20 * lines(this), box(this));
    },
  });
  for (const key of ["clientHeight", "offsetHeight"])
    Object.defineProperty(area, key, {
      configurable: true,
      get(this: HTMLTextAreaElement) {
        return box(this);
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
