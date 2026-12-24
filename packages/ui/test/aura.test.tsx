import { expect, test } from "bun:test";
import { applyStyles, kitCss, styleOf } from "../testing";
import { setupDom } from "../testing/dom";

setupDom();

import { render } from "@testing-library/react";
import { type AgentState, Avatar } from "../src";
import { WORK_AURA, workAuraColors, workAuraReach, workAuraStops, workAuraWidth } from "../src/agent/aura";

/** An agent's face in `state`, and the aura it wears, if any. */
function face(state: AgentState) {
  const { container } = render(<Avatar kind="agent" name="Ada" appearance={{ color: "indigo" }} state={state} />);
  const el = container.querySelector(".ac-avatar") as HTMLElement;
  return { el, aura: el.querySelector(":scope > .ac-aura") as HTMLElement | null };
}

test("an agent at work wears one aura behind its face, in its own colours in each theme, each at its own point", () => {
  const { el, aura: a } = face("thinking");
  if (!a) throw new Error("no aura");
  expect(el.className).toContain("ac-avatar--running");
  expect(a.querySelectorAll(":scope > .ac-aura__light")).toHaveLength(1);
  // The aura is decoration: the face and its line say who works.
  expect(a.getAttribute("aria-hidden")).toBe("true");
  expect(a.textContent).toBe("");
  expect(a.style.getPropertyValue("--aura-lap")).toBe(`${WORK_AURA.lap}s`);
  for (const theme of ["l", "d"]) {
    const dark = theme === "d";
    expect(a.style.getPropertyValue(`--aura-glow-${theme}`)).toBe(workAuraColors("indigo", dark).glow);
    expect(a.style.getPropertyValue(`--aura-sweep-${theme}`)).toContain(workAuraColors("indigo", dark).head);
  }
  // Faces side by side never move in step (a random start in the lap).
  const phases = new Set(
    [a, face("writing").aura, face("thinking").aura].map((x) => x?.style.getPropertyValue("--aura-phase")),
  );
  expect(phases.size).toBeGreaterThan(1);
});

test("only at work: writing and thinking wear it; idle, waiting on a person or asleep never do", () => {
  for (const state of ["thinking", "writing"] as const) expect(face(state).aura).not.toBeNull();
  for (const state of ["idle", "waiting", "sleeping"] as const) {
    const { el, aura } = face(state);
    expect(aura).toBeNull();
    expect(el.className).not.toContain("ac-avatar--running");
  }
  // `running` alone is thinking; a person never wears one.
  const running = render(<Avatar kind="agent" name="Ada" running />).container;
  expect(running.querySelector(".ac-avatar > .ac-aura")).not.toBeNull();
  const person = render(<Avatar name="João" running />).container;
  expect(person.querySelector(".ac-aura")).toBeNull();
});

test("the light fades in from nothing behind its trail to the head, and the head stands out from either ground", () => {
  for (const dark of [false, true]) {
    const c = workAuraColors("violet", dark);
    const stops = workAuraStops(c);
    expect(stops[0]?.alpha).toBe(0);
    expect(stops.at(-1)).toEqual({ at: 1, color: c.head, alpha: 1 });
    // Positions only move forward; the trail covers its share of the turn.
    expect(stops.map((s) => s.at)).toEqual([...stops.map((s) => s.at)].sort((x, y) => x - y));
    expect(1 - (stops.find((s, i) => i > 0 && s.alpha === 0)?.at ?? 0)).toBeCloseTo(WORK_AURA.tail);
  }
  // The head runs to white on a dark ground and to the deepest tone on a light one.
  expect(workAuraColors("violet", true).head).not.toBe(workAuraColors("violet").head);
});

test("a fine line right outside the face at every size, the web's widths the shared ones", async () => {
  let last = 0;
  for (const side of [18, 24, 32, 36, 56, 112]) {
    const width = workAuraWidth(side);
    // Never a band: 1.5 to 3 px, finer on a smaller face.
    expect(width).toBeGreaterThanOrEqual(1.5);
    expect(width).toBeLessThanOrEqual(3);
    expect(width).toBeGreaterThanOrEqual(last);
    last = width;
    // From the centre, its farthest point is a corner's, past the face's own.
    expect(workAuraReach(side)).toBeGreaterThan(side / 2 + width);
  }
  // What the web draws at each of its sizes is what the phone computes for that side.
  const sizes = { xs: 18, sm: 24, md: 36, lg: 56, xl: 112 } as const;
  const undo = applyStyles(await kitCss());
  try {
    for (const [size, side] of Object.entries(sizes) as [keyof typeof sizes, number][]) {
      const { container } = render(<Avatar kind="agent" name="Ada" size={size} running />);
      const face = container.querySelector(".ac-avatar") as HTMLElement;
      expect([size, styleOf(face, "--aura-width")]).toEqual([size, `${workAuraWidth(side)}px`]);
    }
  } finally {
    undo();
  }
});

test("the aura moves in steps, never on every frame of the screen", async () => {
  const css = await Bun.file(new URL("../src/styles/components.css", import.meta.url)).text();
  const moves = [...css.matchAll(/animation: ac-aura-[\w-]+ [^;]+;/g)].map(([rule]) => rule);
  expect(moves).toHaveLength(2);
  for (const rule of moves) expect(rule).toMatch(/ steps\(\d+\) infinite;$/);
});
