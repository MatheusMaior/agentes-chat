import { describe, expect, test } from "bun:test";
import { parseAgentPointer, parseRunnerFrame } from "../src/machine-protocol";

const frame = (extra: Record<string, unknown>) =>
  parseRunnerFrame(JSON.stringify({ agentId: "a1", x: 320, y: 200, width: 1280, height: 800, act: "click", ...extra }));

describe("the agent's pointer on the wire", () => {
  test("a point on its page and on its desktop, with what it does there", () => {
    expect(frame({ type: "browser.pointer" })).toEqual({
      type: "browser.pointer",
      agentId: "a1",
      x: 320,
      y: 200,
      width: 1280,
      height: 800,
      act: "click",
    });
    expect(frame({ type: "desktop.pointer", act: "type" })).toMatchObject({ type: "desktop.pointer", act: "type" });
    // A scroll says its way; a drag, a wait and a page opening say theirs.
    for (const act of ["scroll-up", "scroll-down", "scroll-left", "scroll-right", "drag", "wait", "open"]) {
      expect(frame({ type: "browser.pointer", act })).toMatchObject({ act });
    }
  });

  test("a point past the surface lands on its edge, in whole pixels", () => {
    expect(parseAgentPointer({ x: 1500.6, y: -4, width: 1280, height: 800, act: "move" })).toEqual({
      x: 1280,
      y: 0,
      width: 1280,
      height: 800,
      act: "move",
    });
  });

  test("a verification's widget rides on its solve pointer, inside the surface; no other act carries one", () => {
    const box = { x: 1200, y: 300.4, width: 300, height: 78 };
    expect(frame({ type: "desktop.pointer", act: "solve", box })).toMatchObject({
      act: "solve",
      box: { x: 1200, y: 300, width: 80, height: 78 },
    });
    expect(frame({ type: "browser.pointer", act: "click", box })).not.toHaveProperty("box");
    expect(frame({ type: "browser.pointer", act: "solve", box: { ...box, width: 0 } })).not.toHaveProperty("box");
    expect(frame({ type: "browser.pointer", act: "solve", box: { ...box, y: "1" } })).not.toHaveProperty("box");
  });

  test("no agent, no size, an unknown act or a number that isn't one: dropped", () => {
    expect(frame({ type: "browser.pointer", agentId: 7 })).toBeNull();
    expect(frame({ type: "browser.pointer", width: 0 })).toBeNull();
    expect(frame({ type: "browser.pointer", height: 99_999 })).toBeNull();
    expect(frame({ type: "browser.pointer", act: "smash" })).toBeNull();
    expect(frame({ type: "desktop.pointer", x: "12" })).toBeNull();
    expect(frame({ type: "desktop.pointer", y: Number.NaN })).toBeNull();
  });
});
