import { expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, fireEvent, render } from "@testing-library/react";
import { PictureCarousel } from "../src";

test("a new width keeps the slide shown: the track goes back to it, and the resize's own scroll moves nothing", () => {
  const callbacks: (() => void)[] = [];
  const was = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class {
    constructor(callback: () => void) {
      callbacks.push(callback);
    }
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
  let width = 554;
  const placed: number[] = [];
  const picked: number[] = [];
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  const clientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
  const scrollTo = proto.scrollTo;
  Object.defineProperty(HTMLElement.prototype, "clientWidth", { configurable: true, get: () => width });
  proto.scrollTo = function (this: HTMLElement, o: { left: number }) {
    placed.push(o.left);
    this.scrollLeft = o.left;
  };
  try {
    const { container } = render(
      <PictureCarousel
        label="Rooms"
        previousLabel="Previous"
        nextLabel="Next"
        count={91}
        index={7}
        onIndex={(i) => picked.push(i)}
        slide={(i) => <span>{i}</span>}
      />,
    );
    const track = container.querySelector(".ac-pics__track") as HTMLElement;
    track.scrollLeft = 7 * 554;
    // Narrower: the old offset now reads as slide 12, and a snap may settle it on a whole slide that isn't 8.
    width = 317;
    track.scrollLeft = 12 * 317;
    fireEvent.scroll(track);
    act(() => {
      for (const callback of callbacks) callback();
    });
    expect(placed.at(-1)).toBe(7 * 317);
    fireEvent.scroll(track);
    expect(picked).toEqual([]);
  } finally {
    globalThis.ResizeObserver = was;
    proto.scrollTo = scrollTo;
    if (clientWidth) Object.defineProperty(HTMLElement.prototype, "clientWidth", clientWidth);
  }
});
