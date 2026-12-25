import { afterEach, expect, test } from "bun:test";
import { setupDom } from "../testing/dom";
import { canvasPage } from "../testing/frames";

setupDom();

import { addLiveAgent, agentMotion } from "../src/agent/live";
import { addLiveSticker } from "../src/agent/sticker-live";
import { holdSkies } from "../src/sky/engine";

let stop = () => {};
let page: ReturnType<typeof canvasPage> | undefined;
afterEach(() => {
  stop();
  holdSkies(false);
  page?.close();
  page = undefined;
});

/** A canvas that draws nothing: these tests follow the loops, not the pixels. */
const blank = () => {
  const canvas = document.createElement("canvas");
  canvas.getContext = (() => null) as unknown as typeof canvas.getContext;
  return canvas;
};

const at = { sight: "present" as const, reduced: false, reacting: false, gazing: false, hovered: false };

test("painted in software, an agent at work stands still; a face being made and a voice in a call still show", () => {
  for (const state of ["thinking", "writing", "waiting"] as const)
    expect(agentMotion(state, { ...at, hovered: true, held: true })).toBe("still");
  expect(agentMotion("idle", { ...at, reacting: true, held: true })).toBe("full");
  expect(agentMotion("idle", { ...at, live: true, held: true })).toBe("rest");
});

test("painted in software, agents at work and stickers ask for no more frames, and move again once let go", () => {
  page = canvasPage({ width: 40, height: 40 });
  // No observers: everything counts as on screen (the page puts both back as it closes).
  Object.assign(globalThis, { IntersectionObserver: undefined, ResizeObserver: undefined });
  holdSkies();
  const stops = [
    addLiveAgent({
      canvas: blank(),
      box: document.createElement("div"),
      look: () => ({ state: "thinking", seed: 1 }),
    }),
    addLiveSticker({
      canvas: blank(),
      spec: () => ({ look: {} as never, mood: "happy" as never, size: 32, seed: 0 }),
    }),
  ];
  stop = () => {
    for (const s of stops) s();
  };
  page.frames(500);
  expect(page.pending()).toBe(0);
  holdSkies(false);
  expect(page.pending()).toBeGreaterThan(0);
});
