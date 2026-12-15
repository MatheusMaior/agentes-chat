import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "../testing/dom";

setupDom();

import { cleanup, fireEvent, render } from "@testing-library/react";
import type { ComponentProps } from "react";
import { agentTones, NightGround, type SkyOptions, spriteTone } from "../src";
import * as burst from "../src/sky/burst";
import * as sky from "../src/sky/engine";
import { NIGHT_AT_WORDS, nightTones } from "../src/sky/night";

afterEach(() => cleanup());

/** A full screen's room: the night, the screen it holds on its stage, the line of words under it, the dock. */
function Room(props: Partial<ComponentProps<typeof NightGround>>) {
  return (
    <div className="room">
      <NightGround
        color="rose"
        mode="working"
        words={(host) => host.querySelector(".words")}
        clear={(host) => [...host.querySelectorAll(".screen, .words, .dock")]}
        {...props}
      />
      <div className="stage">
        <div className="screen" />
      </div>
      <p className="words" />
      <div className="dock">
        <button type="button" className="back" />
      </div>
    </div>
  );
}

const box = (top: number, bottom: number) =>
  ({ x: 0, y: top, left: 0, top, right: 1000, bottom, width: 1000, height: bottom - top }) as DOMRect;

describe("NightGround", () => {
  test("a decorative canvas, behind everything else its parent holds", () => {
    const view = render(<Room />);
    const canvas = view.container.querySelector("canvas");
    expect(canvas?.classList.contains("ac-sky")).toBe(true);
    expect(canvas?.classList.contains("ac-night")).toBe(true);
    expect(canvas?.textContent).toBe("");
    expect(canvas?.parentElement?.className).toBe("room");
  });

  test("a click on the night bursts the agent's pixels there: never on what it holds, a control, or while held", () => {
    const pixels = spyOn(burst, "pixelBurst").mockImplementation(() => {});
    try {
      const view = render(<Room />);
      const at = (selector: string) => view.container.querySelector(selector) as Element;
      fireEvent.click(at(".stage"), { clientX: 30, clientY: 40 });
      expect(pixels).toHaveBeenCalledTimes(1);
      expect(pixels.mock.calls[0]).toEqual([{ x: 30, y: 40 }, agentTones("rose"), spriteTone("rose")]);
      fireEvent.click(at(".screen"));
      fireEvent.click(at(".words"));
      fireEvent.click(at(".back"));
      expect(pixels).toHaveBeenCalledTimes(1);
      view.rerender(<Room mode="held" />);
      fireEvent.click(at(".stage"));
      expect(pixels).toHaveBeenCalledTimes(1);
      view.rerender(<Room mode="idle" color="teal" />);
      fireEvent.click(at(".room"));
      expect(pixels).toHaveBeenCalledTimes(2);
      expect(pixels.mock.calls[1]?.[2]).toBe(spriteTone("teal"));
    } finally {
      pixels.mockRestore();
    }
  });

  test("its sky reads the agent's color and mode as they change, and stays dark at the words wherever they are", () => {
    const engine = spyOn(sky, "startSky").mockImplementation(() => () => {});
    try {
      const view = render(<Room />);
      expect(engine).toHaveBeenCalledTimes(1);
      const get = engine.mock.calls[0]?.[1] as () => SkyOptions;
      expect(get().palette).toEqual(nightTones("rose"));
      expect(get().still).toBe(false);
      view.rerender(<Room mode="held" />);
      expect(get().palette).toEqual(nightTones("graphite"));
      expect(get().still).toBe(true);
      expect(engine).toHaveBeenCalledTimes(1);
      view.unmount();

      const room = render(<Room />);
      const host = room.container.querySelector(".room") as HTMLElement;
      const words = room.container.querySelector(".words") as HTMLElement;
      host.getBoundingClientRect = () => box(0, 1000);
      words.getBoundingClientRect = () => box(600, 620);
      const read = engine.mock.calls[1]?.[1] as () => SkyOptions;
      // The words' middle, 61% down: the night there is the words' own value, give or take its slow wave.
      expect(Math.abs(read().base(0.5, 0.61, 0) - NIGHT_AT_WORDS)).toBeLessThanOrEqual(0.031);
    } finally {
      engine.mockRestore();
    }
  });
});
