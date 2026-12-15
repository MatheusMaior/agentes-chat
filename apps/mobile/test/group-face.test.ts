import { expect, test } from "bun:test";
import { groupCell } from "@agenteschat/ui/agent/group";
import { moreBadge, portraitBox, portraitMembers } from "../src/features/shared/group-face";

test("the count straddles the bottom edge, centred below the two lower faces", () => {
  for (const side of [24, 28, 32, 36, 40, 44, 48, 88]) {
    for (const label of ["+1", "+9", "+10", "+99", "99+"]) {
      const badge = moreBadge(side, label, false);
      expect(badge.left + badge.width / 2).toBe(side / 2);
      expect(badge.width).toBeLessThanOrEqual(side);
      expect(badge.top).toBeGreaterThanOrEqual(side * 0.75 - badge.lift);
      expect(badge.top).toBeLessThan(side - badge.lift);
      expect(badge.top + badge.height).toBeGreaterThan(side);
      expect(badge.top + badge.height).toBeLessThanOrEqual(side + 8);
      expect(badge.font).toBeLessThan(badge.height);
    }
  }
});

test("on the iPhone the count stays in reach above the name and clear of the top right face", () => {
  for (const label of ["+1", "+10", "99+"]) {
    const badge = moreBadge(40, label, true);
    expect(badge.lift).toBe(0);
    expect(badge.left).toBeGreaterThan(30);
    expect(badge.left + badge.width).toBeLessThanOrEqual(64);
    expect(badge.top + badge.height).toBeLessThan(20);
  }
});

test("agents in all four places are centred and a pair is drawn larger, with room for hats", () => {
  for (const accessory of [undefined, "headphones", "antenna", "crown"]) {
    const pair = portraitBox(20, 20, true, accessory);
    const square = portraitBox(20, 20, false, accessory);
    const column = portraitBox(20, 40, false, accessory);
    expect(pair.size).toBeGreaterThan(square.size);
    expect(column.size).toBeGreaterThan(square.size);
    expect(square.top + square.size / 2).toBe(10);
    expect(column.top + column.size / 2).toBe(20);
    for (const i of [0, 1]) {
      const cell = groupCell(2, i, 40);
      expect(cell.top + pair.top).toBeGreaterThanOrEqual(0);
      expect(cell.top + pair.top + pair.size).toBeLessThanOrEqual(40);
    }
  }
});

test("the count opens only the other participants, even with a mixed, reordered roster or a departure", () => {
  const me = { type: "person", id: "me" };
  const person = { type: "person", id: "same" };
  const agent = { type: "agent", id: "same" };
  const other = { type: "agent", id: "other" };
  expect(portraitMembers([person, me, other, agent], me.id, [agent, other])).toEqual({
    pictured: [agent, other],
    others: [person],
  });
  expect(portraitMembers([person, me, other], me.id, [agent, other])).toEqual({ pictured: [other], others: [person] });
});
