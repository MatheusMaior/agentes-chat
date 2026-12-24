import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createRef } from "react";
import { DialogBody, ScrollArea } from "../src";

afterEach(cleanup);

/** How tall its content is and how much of it shows: happy-dom lays nothing out. */
function size(el: HTMLElement, scrollHeight: number, clientHeight = 400) {
  Object.defineProperty(el, "scrollHeight", { value: scrollHeight, configurable: true });
  Object.defineProperty(el, "clientHeight", { value: clientHeight, configurable: true });
}

function scrollTo(el: HTMLElement, top: number) {
  el.scrollTop = top;
  fireEvent.scroll(el);
}

describe("a column that scrolls under a fixed head and over a fixed foot", () => {
  test("it fades at the bottom while more is under it, at the top once it has scrolled, and at neither when it fits", () => {
    const view = render(
      <ScrollArea data-testid="area">
        <p>First row</p>
      </ScrollArea>,
    );
    const area = view.getByTestId("area");
    expect(area.hasAttribute("data-scrollfade")).toBe(true);
    expect(area.dataset.fadeTop).toBe("false");
    expect(area.dataset.fadeBottom).toBe("false");

    size(area, 1000);
    scrollTo(area, 0);
    expect(area.dataset.fadeTop).toBe("false");
    expect(area.dataset.fadeBottom).toBe("true");

    scrollTo(area, 300);
    expect(area.dataset.fadeTop).toBe("true");
    expect(area.dataset.fadeBottom).toBe("true");

    scrollTo(area, 600);
    expect(area.dataset.fadeTop).toBe("true");
    expect(area.dataset.fadeBottom).toBe("false");
  });

  test("a row that comes without resizing anything is enough to look again", async () => {
    const view = render(
      <ScrollArea data-testid="area">
        <p>First row</p>
      </ScrollArea>,
    );
    const area = view.getByTestId("area");
    expect(area.dataset.fadeBottom).toBe("false");
    size(area, 900);
    await act(async () => {
      view.rerender(
        <ScrollArea data-testid="area">
          <p>First row</p>
          <p>Second row</p>
        </ScrollArea>,
      );
      await new Promise((r) => setTimeout(r, 0));
    });
    expect(area.dataset.fadeBottom).toBe("true");
  });

  test("it is the element asked for, keeps its class alone (the fade is an attribute) and hands its node to a ref", () => {
    const ref = createRef<HTMLElement>();
    const view = render(<ScrollArea as="main" ref={ref} className="page__body" data-testid="area" />);
    const area = view.getByTestId("area");
    expect(area.tagName).toBe("MAIN");
    expect(area.className).toBe("page__body");
    expect(area.hasAttribute("data-scrollfade")).toBe(true);
    expect(ref.current).toBe(area);
  });

  test("a dialog's body is one: it fades under the head and over the footer", () => {
    const view = render(<DialogBody data-testid="body">Rows</DialogBody>);
    const body = view.getByTestId("body");
    expect(body.classList.contains("ac-dialog__body")).toBe(true);
    expect(body.className).toBe("ac-dialog__body");
    expect(body.hasAttribute("data-scrollfade")).toBe(true);
  });
});
