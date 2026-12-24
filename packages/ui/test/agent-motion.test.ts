import { expect, test } from "bun:test";
import { agentMotion, voiceMoves } from "../src/agent/live";

const on = (over: Partial<Parameters<typeof agentMotion>[1]> = {}) => ({
  sight: "present" as const,
  reduced: false,
  reacting: false,
  gazing: false,
  hovered: false,
  ...over,
});

test("present: an agent at work or waiting moves at the full rate; one at rest or asleep stands still", () => {
  expect(agentMotion("thinking", on())).toBe("full");
  expect(agentMotion("writing", on())).toBe("full");
  expect(agentMotion("waiting", on())).toBe("full");
  expect(agentMotion("idle", on())).toBe("still");
  expect(agentMotion("sleeping", on())).toBe("still");
});

test("a face playing or the gaze moves an agent at rest at the full rate; the pointer on it, at rest's", () => {
  expect(agentMotion("idle", on({ reacting: true }))).toBe("full");
  expect(agentMotion("idle", on({ gazing: true }))).toBe("full");
  expect(agentMotion("idle", on({ hovered: true }))).toBe("rest");
  expect(agentMotion("sleeping", on({ hovered: true }))).toBe("rest");
});

test("idle: only an agent at work moves; one waiting on someone who isn't there stands still", () => {
  expect(agentMotion("thinking", on({ sight: "idle" }))).toBe("full");
  expect(agentMotion("writing", on({ sight: "idle" }))).toBe("full");
  expect(agentMotion("waiting", on({ sight: "idle" }))).toBe("still");
  expect(agentMotion("idle", on({ sight: "idle", hovered: true, gazing: true }))).toBe("still");
});

test("another window in front: an agent at work keeps moving, at rest's rate; the others stand still", () => {
  expect(agentMotion("thinking", on({ sight: "away" }))).toBe("rest");
  expect(agentMotion("writing", on({ sight: "away" }))).toBe("rest");
  for (const state of ["waiting", "idle", "sleeping"] as const)
    expect(agentMotion(state, on({ sight: "away", hovered: true, gazing: true }))).toBe("still");
});

test("a face being made plays to its end wherever it can be seen", () => {
  for (const sight of ["present", "idle", "away"] as const)
    expect(agentMotion("idle", on({ sight, reacting: true }))).toBe("full");
});

test("out of sight, or with reduced motion: nothing moves", () => {
  for (const state of ["thinking", "writing", "waiting", "idle"] as const)
    expect(agentMotion(state, on({ sight: "hidden", hovered: true, reacting: true }))).toBe("still");
  expect(agentMotion("writing", on({ reduced: true, reacting: true }))).toBe("still");
});

test("in a call a face moves while its voice is heard, not for being in the call", () => {
  expect(voiceMoves({ current: 0 })).toBe(false);
  expect(voiceMoves({ current: 0.005 })).toBe(false);
  expect(voiceMoves({ current: 0.3 })).toBe(true);
  expect(voiceMoves(undefined)).toBe(false);
});
