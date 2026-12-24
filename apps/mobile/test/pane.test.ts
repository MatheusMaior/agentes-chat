import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { panePillRoom } from "../src/features/chat/pill-room";
import {
  PANE_BAR_GAP,
  PANE_BAR_HEIGHT,
  PANE_BAR_SIDE,
  PANE_BUTTON,
  PANE_CAPSULE_PAD,
  paneCapsuleWidth,
  paneTitleRoom,
} from "../src/ui/pane-bar";

const src = (path: string) => readFileSync(join(import.meta.dir, "../src", path), "utf8");

describe("a pane's bar (ADR 0212)", () => {
  test("the conversation's 44-point pill fits it; our 40-point buttons sit in a 44-point capsule", () => {
    expect([PANE_BAR_HEIGHT, PANE_BAR_SIDE, PANE_BAR_GAP, PANE_BUTTON, PANE_CAPSULE_PAD]).toEqual([52, 16, 8, 40, 2]);
    expect(paneCapsuleWidth(0, 0)).toBe(0);
    expect(paneCapsuleWidth(1, 0)).toBe(44);
    expect(paneCapsuleWidth(3, 0)).toBe(124);
    // A count beside a mark (an agent's tasks) is first in the capsule, as wide as it measures.
    expect(paneCapsuleWidth(2, 57)).toBe(141);
    expect(paneCapsuleWidth(0, 30)).toBe(34);
  });

  test("the title is centred on the pane, clear of the wider end on both sides, never below zero", () => {
    expect(paneTitleRoom(500, 0)).toBe(452);
    expect(paneTitleRoom(500, 44)).toBe(364);
    expect(paneTitleRoom(100, 60)).toBe(0);
  });

  test("the conversation's pill in a pane: centred, with no back button, clear of its capsule on both sides", () => {
    // "…" alone, the computer and "…", and those with the agent's tasks counted first.
    expect(panePillRoom(480, 0, 0)).toBe(344);
    expect(panePillRoom(480, 1, 0)).toBe(264);
    expect(panePillRoom(480, 1, 57)).toBe(150);
    // A narrow pane with everything in the bar: never below its face and a few letters.
    expect(panePillRoom(360, 1, 57)).toBe(96);
    const pill = src("features/chat/HeaderPill.tsx");
    expect(pill).toContain("const pane = usePane();");
    expect(pill).toMatch(/const room = pane\s*\?\s*panePillRoom\(pane\.width, extraActions, leadRoom\)/);
  });
});
