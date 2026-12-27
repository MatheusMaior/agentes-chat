import { type AgentColorName, gradientOf } from "../agent/engine.js";
import { mix } from "../sky/math";
import type { DayInk } from "./days";

/*
 * The usage page's colours (ADR 0296, addendum of 2026-12-23): the page is ink, an agent or a department keeps its
 * own colour, and models and accounts, which have none, are steps of the same ink.
 */

export const dayInk = (dark: boolean): DayInk =>
  dark ? { on: "#e9e7e1", rest: "#33322f", ahead: "#262523" } : { on: "#2a2927", rest: "#dddbd5", ahead: "#efeeea" };

const STEPS = {
  light: ["#2a2927", "#66645e", "#989690", "#b4b2ab", "#cdcbc4"],
  dark: ["#e9e7e1", "#a5a39c", "#74726c", "#5b5954", "#454340"],
} as const;

/** The tone of the model or account in place `i` of its list. */
export function stepTone(i: number, dark: boolean) {
  const steps = STEPS[dark ? "dark" : "light"];
  return steps[Math.min(i, steps.length - 1)] ?? steps[0];
}

/** An agent's tone in place `i`: one light, the next deep, so two neighbours stay apart without their hues. */
export function agentTone(color: AgentColorName, i: number) {
  const [light, deep] = gradientOf(color);
  return mix(light, deep, i % 2 ? 0.96 : 0.06);
}

/** One of them alone on the page: its colour where it reads as words too. Without one, the sky's. */
export function focusTone(color: AgentColorName | null, dark: boolean) {
  const [light, deep] = gradientOf(color ?? "sky");
  return mix(light, deep, dark ? 0.12 : 0.62);
}
