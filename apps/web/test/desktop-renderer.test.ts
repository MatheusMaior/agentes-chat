import { afterEach, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { setWindowSeen, sight, watchSight } from "@agenteschat/ui";
import { applyStyles, drawn, styleOf } from "@agenteschat/ui/testing";
import { holdReload } from "@/lib/app-version";
import { desktopRenderer, desktopReportTags, followWindowSeen, offerReloadCuts } from "@/lib/desktop";
import { appCss } from "./app-css";
import { atRule } from "./built-css";

const app = (bridge: object | undefined) => {
  (window as { __agentesDesktop?: object }).__agentesDesktop = bridge;
};

afterEach(() => app(undefined));

test("the renderer the app says it paints with; Linux apps that don't say painted on the CPU", () => {
  expect(desktopRenderer()).toBeNull();
  app({ platform: "linux", renderer: "gpu" });
  expect(desktopRenderer()).toBe("gpu");
  app({ platform: "linux", renderer: "cpu" });
  expect(desktopRenderer()).toBe("cpu");
  app({ platform: "linux" });
  expect(desktopRenderer()).toBe("cpu");
  app({ platform: "mac" });
  expect(desktopRenderer()).toBe("gpu");
  app({ platform: "windows", renderer: "something else" });
  expect(desktopRenderer()).toBe("gpu");
});

test("error reports carry how the app draws, from the app's own facts only", () => {
  expect(desktopReportTags()).toEqual({});
  app({ platform: "mac", renderer: "gpu", system: null });
  expect(desktopReportTags()).toEqual({ desktop_renderer: "gpu" });
  app({
    platform: "linux",
    renderer: "cpu",
    system: {
      distro: "Ubuntu 26.04 LTS",
      session: "wayland (GNOME)",
      webkit: "2.50.4",
      gpu: "",
      renderer: "cpu",
      bundle: "AppImage",
      odd: 3,
    },
  });
  expect(desktopReportTags()).toEqual({
    desktop_renderer: "cpu",
    desktop_distro: "Ubuntu 26.04 LTS",
    desktop_session: "wayland (GNOME)",
    desktop_webkit: "2.50.4",
    desktop_bundle: "AppImage",
  });
});

test("a Windows app says when its window can be seen; one that doesn't is out of sight without the focus", () => {
  const focus = spyOn(document, "hasFocus").mockReturnValue(false);
  const stop = watchSight();
  const page = window as { __agentesSeen?: (seen: boolean) => void };
  try {
    app({ platform: "mac" });
    followWindowSeen();
    expect(page.__agentesSeen).toBeUndefined();
    expect(sight()).toBe("away");
    app({ platform: "windows" });
    followWindowSeen();
    expect(sight()).toBe("hidden");
    setWindowSeen(true);
    app({ platform: "windows", seen: true });
    followWindowSeen();
    // Not said yet: a window made hidden at login.
    expect(sight()).toBe("hidden");
    page.__agentesSeen?.(true);
    expect(sight()).toBe("away");
    page.__agentesSeen?.(false);
    expect(sight()).toBe("hidden");
  } finally {
    setWindowSeen(true);
    delete page.__agentesSeen;
    stop();
    focus.mockRestore();
  }
});

test("only the app is told whether a reload would cut something", () => {
  const page = window as { __agentesDesktop?: object; __agentesReloadCuts?: () => boolean };
  try {
    delete page.__agentesDesktop;
    offerReloadCuts();
    expect(page.__agentesReloadCuts).toBeUndefined();
    app({ platform: "mac" });
    offerReloadCuts();
    expect(page.__agentesReloadCuts?.()).toBe(false);
    const release = holdReload();
    expect(page.__agentesReloadCuts?.()).toBe(true);
    release();
  } finally {
    delete page.__agentesReloadCuts;
  }
});

const css = await appCss("desktop.css");
/** What `look` reads in a themed page whose <html> carries `data`: on the page, a box in it and what that box draws. */
const inPage = <T>(data: Record<string, string>, look: (page: Element, parts: Element[]) => T) => {
  const { dataset } = document.documentElement;
  Object.assign(dataset, data);
  document.body.innerHTML = '<div data-theme="light"><p></p></div>';
  const [page, box] = document.body.querySelectorAll("*") as unknown as [Element, Element];
  const undo = applyStyles(css);
  try {
    return look(page, [box, drawn(box, "before"), drawn(box, "after")]);
  } finally {
    undo();
    document.body.innerHTML = "";
    for (const name of Object.keys(data)) delete dataset[name];
  }
};

test("painted on the CPU, glass is solid and nothing blurs or loops; on the GPU both stay", () => {
  const drawnOn = (desktopRenderer: string) =>
    inPage({ desktopRenderer }, (page, parts) => ({
      solid: styleOf(page, "--glass") === styleOf(page, "--glass-solid"),
      parts: ["backdrop-filter", "-webkit-backdrop-filter", "animation-iteration-count"].map((property) =>
        parts.map((part) => styleOf(part, property)),
      ),
    }));
  const each = (value: string) => [value, value, value];
  expect(drawnOn("cpu")).toEqual({ solid: true, parts: [each("none"), each("none"), each("1")] });
  expect(drawnOn("gpu")).toEqual({ solid: false, parts: [each(""), each(""), each("")] });
});

test("Drive previews appear at once on the CPU and keep their entrance on the GPU and the web", () => {
  const css = readFileSync(path.join(import.meta.dir, "../src/pages/drive.css"), "utf8");
  const motion = new window.CSSStyleSheet();
  motion.replaceSync(atRule(css, "@media (prefers-reduced-motion: no-preference)"));
  const animates = (renderer?: "cpu" | "gpu") => {
    const doc = document.implementation.createHTMLDocument();
    if (renderer) doc.documentElement.dataset.desktopRenderer = renderer;
    const group = doc.createElement("section");
    group.className = "drive-group";
    doc.body.append(group);
    return [...motion.cssRules].some(
      (rule) => rule instanceof window.CSSStyleRule && rule.style.animation && group.matches(rule.selectorText),
    );
  };
  expect(animates()).toBe(true);
  expect(animates("gpu")).toBe(true);
  expect(animates("cpu")).toBe(false);
});

test("out of sight, endless loops end their round; behind another window or merely idle, they keep going", () => {
  const rounds = (sight: string) =>
    inPage({ sight }, (_, parts) => parts.map((part) => styleOf(part, "animation-iteration-count")));
  expect(rounds("hidden")).toEqual(["1", "1", "1"]);
  for (const sight of ["seen", "idle", "away"]) expect(rounds(sight)).toEqual(["", "", ""]);
});
