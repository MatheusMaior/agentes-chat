/**
 * The cover's title bar on Windows, where the window has none of the system's (ADR 0306): a strip along its top that
 * drags the window (a double click maximizes it), and the window's minimize, maximize and close in its top right
 * corner, the kit's `WindowButtons` drawn without React (the cover is a page of its own): white on the sky, with the
 * kit's marks. How the window is comes on `<html>` from the app (title_bar.rs: `data-maximized`,
 * `data-window-inactive`, `data-system-bar`; snap.rs: `data-snap`), and neither shows under the system's own title bar
 * (cover.css). A press on a button never moves the focus, as on Windows' own, and asks the app (`window_button`).
 */

import { windowMarks } from "@agenteschat/ui/icons/window";
import { invoke } from "@tauri-apps/api/core";

type Mark = keyof typeof windowMarks;
type Button = "minimize" | "maximize" | "close";

export interface WindowButtonWords {
  minimize: string;
  maximize: string;
  /** The middle button's name while the window is maximized. */
  restore: string;
  close: string;
}

const SVG = "http://www.w3.org/2000/svg";

/** One of the kit's marks, as its `Icon` draws it (20 grid, 1.6 stroke, the words' colour; its size in cover.css). */
function mark(name: Mark) {
  const svg = document.createElementNS(SVG, "svg");
  for (const [key, value] of Object.entries({ viewBox: "0 0 20 20", "aria-hidden": "true", focusable: "false" }))
    svg.setAttribute(key, value);
  for (const [tag, attrs] of windowMarks[name]) {
    const shape = document.createElementNS(SVG, tag);
    for (const [key, value] of Object.entries(attrs)) shape.setAttribute(key, value);
    svg.append(shape);
  }
  return svg;
}

/**
 * Draws the strip and the three buttons over `root`: the strip over the sky and under what opens later (a report's
 * panel), the buttons over everything. Returns their removal.
 */
export function mountTitleBar(root: HTMLElement, words: WindowButtonWords) {
  const html = document.documentElement;
  const strip = document.createElement("div");
  strip.className = "cover__strip";
  strip.setAttribute("data-tauri-drag-region", "");
  strip.setAttribute("aria-hidden", "true");
  const bar = document.createElement("div");
  bar.className = "cover__winbtns";
  const make = (button: Button, name: Mark) => {
    const node = document.createElement("button");
    node.type = "button";
    node.className = `cover__winbtn cover__winbtn--${button}`;
    node.tabIndex = -1;
    node.append(mark(name));
    node.addEventListener("mousedown", (e) => e.preventDefault());
    node.addEventListener("click", () => void invoke("window_button", { button }).catch(() => {}));
    bar.append(node);
    return node;
  };
  const named = (node: HTMLElement, label: string) => {
    node.setAttribute("aria-label", label);
    node.title = label;
  };
  named(make("minimize", "windowMinimize"), words.minimize);
  const maximize = make("maximize", "windowMaximize");
  named(make("close", "windowClose"), words.close);
  // The middle one restores a maximized window: its name and its mark follow the app's word.
  let maximized: boolean | null = null;
  const follow = () => {
    const now = html.hasAttribute("data-maximized");
    if (now === maximized) return;
    maximized = now;
    named(maximize, now ? words.restore : words.maximize);
    maximize.replaceChildren(mark(now ? "windowRestore" : "windowMaximize"));
  };
  follow();
  const watch = new MutationObserver(follow);
  watch.observe(html, { attributes: true, attributeFilter: ["data-maximized"] });
  root.append(strip, bar);
  return () => {
    watch.disconnect();
    strip.remove();
    bar.remove();
  };
}
