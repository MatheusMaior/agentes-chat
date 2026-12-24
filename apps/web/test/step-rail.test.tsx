import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { cleanup, render } from "@testing-library/react";
import { type RailStep, StepRail } from "@/components/StepRail";

const NAMES = ["Workspace", "Contexto", "Seus agentes", "Computador", "Agentes e IA", "Time", "Pronto"];
const steps: RailStep[] = NAMES.map((name, i) => ({ id: `s${i}`, name, done: i < 6, disabled: false }));

/**
 * A step bar narrower than its steps (a phone zoomed in): a 231px strip from x = 16 and 32px pills 4px apart, moved
 * by the strip's own sideways scroll. Patched on Element.prototype, where the method lives: put back there, no copy
 * is left on HTMLElement.prototype to hide later test files' own patches.
 */
const real = Element.prototype.getBoundingClientRect;
const box = (left: number, width: number) => ({ left, right: left + width, top: 0, bottom: 32, width, height: 32 });
function phoneWidth() {
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const strip = this.parentElement;
    if (this.classList.contains("onb__steps")) return box(16, 231) as DOMRect;
    if (strip?.classList.contains("onb__steps"))
      return box(16 + [...strip.children].indexOf(this) * 36 - strip.scrollLeft, 32) as DOMRect;
    return real.call(this);
  };
}

afterEach(() => {
  Element.prototype.getBoundingClientRect = real;
  cleanup();
});

const rail = (current: number) => (
  <StepRail label="Passos para começar" steps={steps} current={current} onGo={() => {}} doneLabel="(concluído)" />
);

describe("the step bar on a phone", () => {
  test("it scrolls sideways to keep the current step in sight: Done, the last, shows whole", () => {
    phoneWidth();
    const { container, rerender } = render(rail(6));
    const strip = container.querySelector(".onb__steps") as HTMLElement;
    // Done's pill ends at 16 + 6 × 36 + 32 = 264, past the strip's 247: 17px more.
    expect(strip.scrollLeft).toBe(17);
    // Back to the first step: the strip scrolls back to show it.
    rerender(rail(0));
    expect(strip.scrollLeft).toBe(0);
  });

  test("the window narrowed to a phone's while on Done: the strip follows as it resizes", () => {
    const g = globalThis as unknown as { ResizeObserver: unknown };
    const saved = g.ResizeObserver;
    let resized = () => {};
    g.ResizeObserver = class {
      constructor(cb: () => void) {
        resized = cb;
      }
      observe() {}
      disconnect() {}
    };
    try {
      const { container } = render(rail(6));
      const strip = container.querySelector(".onb__steps") as HTMLElement;
      expect(strip.scrollLeft).toBe(0);
      phoneWidth();
      resized();
      expect(strip.scrollLeft).toBe(17);
    } finally {
      g.ResizeObserver = saved;
    }
  });

  test("a step already in sight, or a rail that fits (the desktop's column), moves nothing", () => {
    phoneWidth();
    const { container } = render(rail(3));
    expect((container.querySelector(".onb__steps") as HTMLElement).scrollLeft).toBe(0);
    Element.prototype.getBoundingClientRect = real;
    cleanup();
    const desktop = render(rail(6));
    expect((desktop.container.querySelector(".onb__steps") as HTMLElement).scrollLeft).toBe(0);
  });
});

describe("a step left for later", () => {
  test("is marked with a neutral dash, never the done check, and isn't read out as done", () => {
    const later: RailStep[] = steps.map((s, i) =>
      i === 3 || i === 5 ? { ...s, later: true, value: "Mais tarde" } : { ...s, value: "Feito" },
    );
    const { container } = render(
      <StepRail label="Passos" steps={later} current={6} onGo={() => {}} doneLabel="(concluído)" />,
    );
    const items = [...container.querySelectorAll(".onb__steps > li")];
    expect(items.map((li) => li.hasAttribute("data-later"))).toEqual([false, false, false, true, false, true, false]);
    expect(items.map((li) => li.hasAttribute("data-done"))).toEqual([true, true, true, true, true, true, false]);
    // The later ones draw one glyph, and not the done steps' check.
    const glyph = (i: number) => items[i]?.querySelector(".onb__n path")?.getAttribute("d");
    expect(glyph(3)).toBe(glyph(5));
    expect(glyph(3)).not.toBe(glyph(0));
    expect(items[3]?.textContent).toBe("ComputadorMais tarde");
    expect(items[0]?.textContent).toBe("Workspace (concluído)Feito");
    const css = readFileSync(join(import.meta.dir, "../src/layout.css"), "utf8");
    expect(css).toContain(".onb__steps li[data-later] .onb__n {\n  color: var(--faint);\n}");
  });
});
