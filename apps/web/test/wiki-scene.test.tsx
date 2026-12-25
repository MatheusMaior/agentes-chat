import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import type { WikiGraph } from "@agenteschat/client";
import { buildWikiScene } from "@agenteschat/client/lib/wiki-scene";
import { applyStyles, styleOf } from "@agenteschat/ui/testing";
import { act, cleanup, fireEvent, within } from "@testing-library/react";
import { mountWikiScene, type SceneKind } from "@/wiki-scene";
import { boundTarget, orbitZoom } from "@/wiki-scene/brain";
import { boundPan, boundZoom, KEEP_IN_VIEW, Stage } from "@/wiki-scene/core";
import { appCss } from "./app-css";
import { createFakeApi, ORG_ID, seedState } from "./fake-api";
import { renderApp, screen, settle } from "./render";

/** A 2D context that takes every call and counts what was drawn (happy-dom has no canvas). */
function fakeContext(drawn: Map<string, number>) {
  const gradient = { addColorStop() {} };
  const target: Record<string, unknown> = {
    createLinearGradient: () => gradient,
    createRadialGradient: () => gradient,
    measureText: (text: string) => ({ width: text.length * 6 }),
  };
  return new Proxy(target, {
    get(t, key: string) {
      if (key in t) return t[key];
      return (..._args: unknown[]) => drawn.set(key, (drawn.get(key) ?? 0) + 1);
    },
    set(t, key: string, value) {
      t[key] = value;
      return true;
    },
  });
}

const drawn = new Map<string, number>();
let frames = 0;
const restore: (() => void)[] = [];
beforeEach(() => {
  drawn.clear();
  const ctx = spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation((() =>
    fakeContext(drawn)) as unknown as HTMLCanvasElement["getContext"]);
  const g = globalThis as unknown as Record<string, unknown>;
  const path = g.Path2D;
  g.Path2D = class {
    rect() {}
  };
  restore.push(() => {
    ctx.mockRestore();
    g.Path2D = path;
  });
});

/** A few frames at once, then none: enough to draw, travel and fade, with nothing left running after the test. */
function stepFrames() {
  const g = globalThis as unknown as Record<string, unknown>;
  const raf = g.requestAnimationFrame;
  g.requestAnimationFrame = (cb: (t: number) => void) => {
    if (frames > 0) {
      frames--;
      cb(1000 + (40 - frames) * 50);
    }
    return 1;
  };
  restore.push(() => {
    g.requestAnimationFrame = raf;
  });
}
afterEach(() => {
  for (const f of restore.splice(0)) f();
  cleanup();
});

const FOLDERS = ["Company", "Product", "Support", "Engineering"];
const NOW = Date.parse("2026-12-15T12:00:00.000Z");
const graph = (at: string): WikiGraph => {
  const nodes = Array.from({ length: 60 }, (_, i) => ({
    slug: `p${i}`,
    title: `Page ${i}`,
    folder: i % 9 === 0 ? "" : (FOLDERS[i % FOLDERS.length] ?? ""),
    tags: [],
    updatedAt: "2026-12-15T10:00:00.000Z",
    editorAgentId: i === 4 ? "a1" : null,
  }));
  return {
    nodes,
    edges: nodes.flatMap((n, i) => [
      { from: n.slug, to: `p${i % 4}` },
      { from: n.slug, to: `p${(i + 9) % 60}` },
    ]),
    reads: [{ agentId: "a2", slug: "p7", at }],
  };
};
const agents = [
  { id: "a1", name: "Nora", color: "rose", eyes: "happy", accessory: "headphones" },
  { id: "a2", name: "Atlas", color: "#3366cc" },
];

describe("the wiki's map views", () => {
  beforeEach(stepFrames);
  for (const kind of ["brain", "town", "lines", "shelves"] as SceneKind[]) {
    test(`${kind}: draws a wiki, lights a page and its links, and sends an agent to the page it just opened`, () => {
      const canvas = document.createElement("canvas");
      document.body.append(canvas);
      const focused: (string | null)[] = [];
      frames = 20;
      const scene = buildWikiScene(graph("2026-12-15T11:00:00.000Z"), agents, { otherLabel: "Other", now: NOW });
      const view = mountWikiScene(kind, canvas, scene, {
        reduced: false,
        phone: false,
        onFocus: (s) => focused.push(s),
      });
      expect(drawn.size).toBeGreaterThan(0);
      frames = 20;
      view.setFocus("p1");
      view.setIsolate(1);
      view.setPaused(true);
      view.setPaused(false);
      // Atlas opens another page a minute later: it travels there.
      frames = 40;
      view.setScene(buildWikiScene(graph("2026-12-15T11:01:00.000Z"), agents, { otherLabel: "Other", now: NOW }));
      view.resize();
      // A tap on the canvas focuses what is under it (or nothing) and says so.
      const before = focused.length;
      fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 5, clientY: 5 });
      fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 5, clientY: 5 });
      expect(focused.length).toBe(before + 1);
      const tapped = focused.at(-1);
      expect(tapped === null || scene.pages.some((p) => p.slug === tapped)).toBe(true);
      view.destroy();
      expect((drawn.get("fillRect") ?? 0) + (drawn.get("drawImage") ?? 0)).toBeGreaterThan(0);
    });
  }

  for (const kind of ["brain", "town"] as SceneKind[]) {
    test(`${kind}: a press picks a page only as a main-button click; a drag, a right click or a pinch never does`, () => {
      const canvas = document.createElement("canvas");
      document.body.append(canvas);
      const focused: (string | null)[] = [];
      frames = 10;
      const scene = buildWikiScene(graph("2026-12-15T11:00:00.000Z"), agents, { otherLabel: "Other", now: NOW });
      const view = mountWikiScene(kind, canvas, scene, {
        reduced: false,
        phone: false,
        onFocus: (s) => focused.push(s),
      });
      const press = (moves: [number, number][], button = 0) => {
        const [first, ...rest] = moves as [[number, number], ...[number, number][]];
        fireEvent.pointerDown(canvas, { pointerId: 1, button, clientX: first[0], clientY: first[1] });
        for (const [x, y] of rest) fireEvent.pointerMove(canvas, { pointerId: 1, button, clientX: x, clientY: y });
        const [x, y] = rest.at(-1) ?? first;
        fireEvent.pointerUp(canvas, { pointerId: 1, button, clientX: x, clientY: y });
      };
      // A hand's wobble within the slop is still a click.
      press([
        [5, 5],
        [7, 7],
      ]);
      expect(focused.length).toBe(1);
      // Out past the slop and back is a drag.
      press([
        [5, 5],
        [40, 5],
        [5, 5],
      ]);
      press(
        [
          [5, 5],
          [5, 30],
        ],
        1,
      );
      press([[5, 5]], 2);
      expect(focused.length).toBe(1);
      // Two fingers pinch and move: no pick when they lift.
      fireEvent.pointerDown(canvas, { pointerId: 1, clientX: 10, clientY: 10 });
      fireEvent.pointerDown(canvas, { pointerId: 2, clientX: 50, clientY: 50 });
      fireEvent.pointerMove(canvas, { pointerId: 2, clientX: 80, clientY: 70 });
      fireEvent.pointerUp(canvas, { pointerId: 2, clientX: 80, clientY: 70 });
      fireEvent.pointerUp(canvas, { pointerId: 1, clientX: 10, clientY: 10 });
      expect(focused.length).toBe(1);
      // The wheel, a pinch and two fingers on a trackpad all move the map without picking.
      fireEvent.wheel(canvas, { deltaY: 100, clientX: 5, clientY: 5 });
      fireEvent.wheel(canvas, { deltaY: -4, ctrlKey: true, clientX: 5, clientY: 5 });
      fireEvent.wheel(canvas, { deltaX: 3.5, deltaY: 7.25, clientX: 5, clientY: 5 });
      expect(focused.length).toBe(1);
      view.destroy();
    });
  }

  test("a double click or tap on the empty map, or the 0 key, goes back to the start view", () => {
    const reset = spyOn(Stage.prototype, "reset");
    restore.push(() => reset.mockRestore());
    const canvas = document.createElement("canvas");
    document.body.append(canvas);
    frames = 10;
    const scene = buildWikiScene(graph("2026-12-15T11:00:00.000Z"), agents, { otherLabel: "Other", now: NOW });
    const view = mountWikiScene("brain", canvas, scene, { reduced: true, phone: false });
    const tap = (x: number) => {
      fireEvent.pointerDown(canvas, { pointerId: 1, clientX: x, clientY: 5000 });
      fireEvent.pointerUp(canvas, { pointerId: 1, clientX: x, clientY: 5000 });
    };
    tap(5000);
    expect(reset).not.toHaveBeenCalled();
    tap(5004);
    expect(reset).toHaveBeenCalledTimes(1);
    // Taps far apart are two single taps.
    tap(5000);
    tap(5200);
    expect(reset).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(canvas, { key: "0" });
    expect(reset).toHaveBeenCalledTimes(2);
    // The arrows and + and − are taken by the map; Ctrl+0 stays the browser's.
    for (const key of ["ArrowLeft", "ArrowUp", "+", "-"]) expect(fireEvent.keyDown(canvas, { key })).toBe(false);
    expect(fireEvent.keyDown(canvas, { key: "0", ctrlKey: true })).toBe(true);
    expect(reset).toHaveBeenCalledTimes(2);
    view.destroy();
  });

  test("zoom and pan stay where the map can't be lost", () => {
    // 2D: from a little under the fitted size to the view's closest.
    expect(boundZoom(0.1, 1, 6)).toBe(0.6);
    expect(boundZoom(3, 1, 6)).toBe(3);
    expect(boundZoom(40, 1, 6)).toBe(6);
    // 2D: the camera's centre can leave the drawing's box only as far as keeps KEEP_IN_VIEW px of it on screen.
    const box = { x0: 0, x1: 1000, y0: 0, y1: 500 };
    expect(boundPan(500, 250, box, 800, 600, 1)).toEqual([500, 250]);
    const [x, y] = boundPan(-5000, 9000, box, 800, 600, 1);
    expect(x).toBe(-(400 - KEEP_IN_VIEW));
    expect(y).toBe(500 + 300 - KEEP_IN_VIEW);
    // Zoomed in twice, the same screen room is half as far in the world.
    expect(boundPan(-5000, 250, box, 800, 600, 2)[0]).toBe(-(400 - KEEP_IN_VIEW) / 2);
    // The brain: the camera between its nearest and farthest, the point it turns round never far from the middle.
    expect(orbitZoom(5, 100)).toBe(1.4);
    expect(orbitZoom(5, 0.01)).toBe(14);
    expect(orbitZoom(5, 2)).toBe(2.5);
    expect(boundTarget([9, -9, 0.3])).toEqual([1.2, -1.2, 0.3]);
  });

  test("an empty wiki, reduced motion and a phone draw without a page", () => {
    const canvas = document.createElement("canvas");
    for (const kind of ["brain", "town", "lines", "shelves"] as SceneKind[]) {
      frames = 5;
      const scene = buildWikiScene({ nodes: [], edges: [] }, [], { otherLabel: "Other", now: NOW });
      mountWikiScene(kind, canvas, scene, { reduced: true, phone: true }).destroy();
    }
    expect(drawn.get("fillRect")).toBeGreaterThan(0);
  });
});

/** A scene that is not in sight, from the map's ⋯. */
const moreScene = async (region: HTMLElement, name: string) => {
  const more = within(region).getByRole("button", { name: "Vista do mapa" });
  more.focus();
  await act(async () => fireEvent.keyDown(more, { key: "Enter" }));
  await act(async () => fireEvent.click(within(screen().getByRole("menu")).getByRole("menuitem", { name })));
};

describe("the map's view toggle", () => {
  test("Grafo opens on the brain; the person's choice is kept and comes back next time", async () => {
    const state = seedState();
    const api = createFakeApi(state);
    const first = await renderApp(`/org/${ORG_ID}/wiki`, { api });
    await settle(8);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /^Grafo/ })));
    await settle(6);
    const region = screen().getByRole("region", { name: "Grafo" });
    const views = within(region).getByRole("radiogroup", { name: "Vista do mapa" });
    expect(within(views).getByRole("radio", { name: "Cérebro" }).getAttribute("aria-checked")).toBe("true");
    const brain = within(region).getByRole("img", { name: /^Cérebro com \d+ páginas$/ });
    // The map takes the keys' focus and says which keys move it; the reset button takes it home.
    expect(brain.getAttribute("tabindex")).toBe("0");
    expect(brain.getAttribute("aria-description")).toMatch(/^Arraste ou use as setas para girar/);
    const reset = spyOn(Stage.prototype, "reset");
    await act(async () => fireEvent.click(within(region).getByRole("button", { name: "Voltar à vista inicial" })));
    expect(reset).toHaveBeenCalledTimes(1);
    reset.mockRestore();
    // The graph and one scene in sight, the others in the ⋯.
    expect(within(views).getAllByRole("radio")).toHaveLength(2);
    await moreScene(region, "Cidade");
    await settle(6);
    expect(state.calls.filter((c) => c.method === "orgs.setChatPrefs").map((c) => c.args[1])).toEqual([
      { wikiView: "town" },
    ]);
    expect(within(region).getByRole("img", { name: /^Cidade com/ })).toBeTruthy();
    // The plain graph is one of them, with its filters.
    await act(async () => fireEvent.click(within(views).getByRole("radio", { name: "Grafo" })));
    await settle(6);
    expect(screen().getByRole("img", { name: /^Grafo com/ })).toBeTruthy();
    expect(within(views).getByRole("radio", { name: "Cidade" })).toBeTruthy();
    await moreScene(region, "Estantes");
    await settle(4);
    first.unmount?.();
    cleanup();

    // Another visit, the same person: the bookshelves.
    await renderApp(`/org/${ORG_ID}/wiki`, { api: createFakeApi(state) });
    await settle(8);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /^Grafo/ })));
    await settle(6);
    const again = screen().getByRole("radiogroup", { name: "Vista do mapa" });
    expect(within(again).getByRole("radio", { name: "Estantes" }).getAttribute("aria-checked")).toBe("true");
    expect(screen().getByRole("img", { name: /^Estantes com/ })).toBeTruthy();
  });
});

test("the map ends where the page does, whatever stands over it: it takes the room left, never a share of the window", async () => {
  await renderApp(`/org/${ORG_ID}/wiki`, { api: createFakeApi(seedState()) });
  await settle(8);
  await act(async () => fireEvent.click(screen().getByRole("button", { name: /^Grafo/ })));
  await settle(6);
  const undo = applyStyles(await appCss("pages/wiki.css"), { width: 880 });
  try {
    const center = document.querySelector(".wiki__center") as HTMLElement;
    // The Pages button over the map's head at this width.
    expect(styleOf(center.querySelector(":scope > .wiki__navbtn") as Element, "display")).not.toBe("none");
    let box = center.querySelector(".wiki-scene") as HTMLElement;
    expect(styleOf(box, "height")).not.toContain("vh");
    while (box !== center) {
      let parent = box.parentElement as HTMLElement;
      while (styleOf(parent, "display") === "contents") parent = parent.parentElement as HTMLElement;
      expect([box.className, styleOf(box, "flex-grow")]).toEqual([box.className, "1"]);
      expect([parent.className, styleOf(parent, "flex-direction")]).toEqual([parent.className, "column"]);
      box = parent;
    }
  } finally {
    undo();
  }
});

describe("the map in full screen", () => {
  test("the button shows the map alone over the window; views, filters and Esc work there; leaving keeps the filter", async () => {
    const view = await renderApp(`/org/${ORG_ID}/wiki`, { api: createFakeApi(seedState()) });
    // The app's root, as index.html names it: what goes inert under the full screen.
    view.container.id = "root";
    await settle(8);
    await act(async () => fireEvent.click(screen().getByRole("button", { name: /^Grafo/ })));
    await settle(6);
    const region = () => screen().getByRole("region", { name: "Grafo" });
    const inApp = () => view.container.contains(region());
    expect(inApp()).toBe(true);

    // From the keys: the button keeps the focus as the map moves over the window.
    const enter = within(region()).getByRole("button", { name: "Tela cheia" });
    enter.focus();
    await act(async () => fireEvent.click(enter));
    // Over everything, the rest of the app out of reach: no sidebar, no wiki navigation in sight of the keys.
    expect(inApp()).toBe(false);
    expect(region().closest(".window-focus")?.hasAttribute("data-on")).toBe(true);
    expect(view.container.inert).toBe(true);
    expect(within(region()).queryByText(/Cada ponto é uma página/)).toBeNull();
    const exit = within(region()).getByRole("button", { name: "Sair da tela cheia" });
    expect(exit.getAttribute("aria-pressed")).toBe("true");
    expect(exit).toBe(enter);
    expect(document.activeElement).toBe(exit);

    // Another view stays in full screen; the plain graph's filter works there.
    await act(async () => fireEvent.click(within(region()).getByRole("radio", { name: "Grafo" })));
    await settle(6);
    expect(inApp()).toBe(false);
    const filter = () => within(region()).getByRole("radiogroup", { name: "Filtrar o grafo" });
    await act(async () => fireEvent.click(within(filter()).getByRole("radio", { name: "Processos" })));

    // The button leaves: the page as it was, the filter still picked.
    await act(async () => fireEvent.click(within(region()).getByRole("button", { name: "Sair da tela cheia" })));
    expect(inApp()).toBe(true);
    expect(view.container.inert).toBe(false);
    expect(within(filter()).getByRole("radio", { name: "Processos" }).getAttribute("aria-checked")).toBe("true");
    expect(region().textContent).toContain("Cada ponto é uma página");

    // Esc leaves too.
    await act(async () => fireEvent.click(within(region()).getByRole("button", { name: "Tela cheia" })));
    expect(inApp()).toBe(false);
    await act(async () => fireEvent.keyDown(window, { key: "Escape" }));
    expect(inApp()).toBe(true);
    expect(view.container.inert).toBe(false);
  });
});
