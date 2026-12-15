import { expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { act, cleanup, fireEvent } from "@testing-library/react";
import { PanelGrip, SIDE_COLUMN_DOCK } from "@/components/PanelGrip";
import { createFakeApi, seedState } from "./fake-api";
import { renderPage, screen } from "./render";

test("a dock reads the visible panel after layout and keeps the chosen width across work area resizes", async () => {
  const native = globalThis.ResizeObserver;
  const observed = new Map<Element, ResizeObserverCallback>();
  globalThis.ResizeObserver = class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(el: Element) {
      observed.set(el, this.callback);
    }
    disconnect() {
      for (const [el, callback] of observed) if (callback === this.callback) observed.delete(el);
    }
  } as unknown as typeof ResizeObserver;
  const work = document.createElement("div");
  const other = document.createElement("aside");
  other.className = "members-side";
  const panel = other.cloneNode() as HTMLElement;
  other.style.display = "none";
  work.append(other, panel);
  let width = 840;
  let reads = 0;
  Object.defineProperty(work, "clientWidth", {
    get: () => {
      reads++;
      return width;
    },
  });
  const send = (target: Element, inlineSize: number) =>
    act(async () => {
      observed.get(target)?.(
        [{ target, borderBoxSize: [{ inlineSize }] } as unknown as ResizeObserverEntry],
        {} as ResizeObserver,
      );
    });
  try {
    await renderPage(<PanelGrip work={work} dock={SIDE_COLUMN_DOCK} label="Largura" hint="Arraste" />, {
      api: createFakeApi(seedState()),
      org: true,
    });
    expect(reads).toBe(0);
    expect(observed.has(other)).toBe(false);
    await send(work, width);
    await send(panel, 300);
    const grip = screen().getByRole("separator", { name: "Largura" });
    expect(grip.getAttribute("aria-valuenow")).toBe("300");
    expect(grip.getAttribute("aria-valuemax")).toBe("420");
    await act(async () => fireEvent.keyDown(grip, { key: "End" }));
    expect(work.style.getPropertyValue("--side-col-w")).toBe("420px");
    width = 720;
    await send(work, width);
    expect(work.style.getPropertyValue("--side-col-w")).toBe("300px");
    width = 1000;
    await send(work, width);
    expect(work.style.getPropertyValue("--side-col-w")).toBe("420px");
    cleanup();
    expect(work.style.getPropertyValue("--side-col-w")).toBe("");
    expect(observed.has(panel)).toBe(false);
  } finally {
    cleanup();
    localStorage.clear();
    globalThis.ResizeObserver = native;
  }
});
