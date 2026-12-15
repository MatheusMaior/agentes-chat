import { describe, expect, test } from "bun:test";
import {
  BAR_ROW,
  BODY_BELOW_ROW,
  channelPortrait,
  FRONT_TILE,
  MEMBER_NAME_TOP,
  memberNameWidth,
  NAME_PILL,
  nameDropOf,
  nameTopOf,
  TAP_FACES,
  TAP_HOLD_MS,
  tapFace,
} from "../../src/features/chat/screen/who-logic";

describe("a channel's portrait", () => {
  const channel = {
    isMember: true,
    personIds: ["p1", "p2"],
    personCount: 2,
    agentIds: ["a1", "a2"],
    agentCount: 2,
  };
  const me = { type: "person", id: "me" } as const;
  const people = ["p2", "p1"].map((id) => ({ type: "person" as const, id }));
  const agents = ["a2", "a1"].map((id) => ({ type: "agent" as const, id }));
  const roster = [me, ...people, ...agents];

  test("the list picture is ready before the roster and keeps its order if join times tie", () => {
    const face = { agentIds: ["a1", "a2"], personIds: ["p1", "p2"], count: 4 };
    expect(channelPortrait(channel, undefined, null)).toEqual(face);
    expect(channelPortrait(channel, roster, me.id)).toEqual(face);
    expect(channelPortrait({ ...channel, personCount: 98 }, undefined, me.id)?.count).toBe(100);
  });

  test("the full roster fills gaps in a short list, even if the listed totals were correct", () => {
    const partial = { ...channel, personIds: ["p2"] };
    expect(channelPortrait(partial, roster, me.id)).toEqual({
      agentIds: ["a2", "a1"],
      personIds: ["p2", "p1"],
      count: 4,
    });
    expect(channelPortrait({ ...channel, isMember: false }, roster, me.id)).toBeNull();
  });

  test("a changed roster replaces departed members, even with the same total", () => {
    expect(
      channelPortrait(channel, [me, ...people, { type: "agent", id: "a3" }, { type: "agent", id: "a1" }], me.id),
    ).toEqual({ agentIds: ["a3", "a1"], personIds: ["p2", "p1"], count: 4 });
    expect(channelPortrait(channel, [me, ...agents], me.id)).toEqual({
      agentIds: ["a2", "a1"],
      personIds: [],
      count: 2,
    });
    expect(channelPortrait(channel, [me], me.id)).toEqual({ agentIds: [], personIds: [], count: 0 });
  });

  test("no portrait from a nonmember's preview or an older server until the roster is available", () => {
    expect(channelPortrait({ ...channel, isMember: false }, undefined, me.id)).toBeNull();
    const older = { isMember: true };
    expect(channelPortrait(older, undefined, me.id)).toBeNull();
    expect(channelPortrait(older, roster, null)).toBeNull();
    expect(channelPortrait(older, roster, me.id)).toEqual({
      agentIds: ["a2", "a1"],
      personIds: ["p2", "p1"],
      count: 4,
    });
  });
});

describe("a DM's agent when its body is tapped", () => {
  test("a face per tap, one after another and round again, held a moment", () => {
    expect(TAP_FACES).toEqual(["happy", "wink", "heart", "surprised"]);
    expect([0, 1, 2, 3, 4, 5].map(tapFace)).toEqual(["happy", "wink", "heart", "surprised", "happy", "wink"]);
    expect(tapFace(-1)).toBe("surprised");
    expect(TAP_HOLD_MS).toBeGreaterThanOrEqual(1000);
    expect(TAP_HOLD_MS).toBeLessThanOrEqual(2000);
  });
});

describe("the name under iOS's bar", () => {
  test("the glass overlaps the portrait by three points, clear of the words at every safe area", () => {
    for (const safe of [0, 20, 59, 62]) {
      const edge = nameTopOf(safe, true);
      expect(edge).toBe(safe + MEMBER_NAME_TOP);
      expect(safe + (BAR_ROW + FRONT_TILE) / 2 - edge).toBe(3);
    }
    for (const available of [0, 48, 96, 200, 270, 700]) {
      const room = memberNameWidth(available);
      expect(room.maxWidth).toBe(available);
      expect(room.minWidth).toBe(Math.min(available, FRONT_TILE + NAME_PILL.height));
    }
  });

  test("the first message moves up with the channel name, keeping space even in landscape", () => {
    for (const safe of [0, 20, 59, 62]) {
      for (const height of [32, 44, 54, 100]) {
        const bar = safe + height;
        const top = nameTopOf(safe, true);
        expect(top).toBe(nameTopOf(safe) - 9);
        expect(bar + nameDropOf(safe, bar, true)).toBe(Math.max(bar, top + NAME_PILL.height + NAME_PILL.below));
      }
    }
  });

  test("it stands at the body's feet, under the bar's row, whatever the bar's own height", () => {
    // A phone with a 59 status bar: the row is 59 to 103, the body's feet at 107, the pill from there.
    expect(nameTopOf(59)).toBe(59 + BAR_ROW + BODY_BELOW_ROW);
    expect(nameTopOf(59)).toBe(107);
    expect(nameTopOf(0)).toBe(48);
  });

  test("the conversation starts under it, and never above the bar", () => {
    // iOS's bar is 54 under a 59 status bar: the pill ends at 139, the first line 8 under it.
    expect(nameDropOf(59, 113)).toBe(107 + 32 + 8 - 113);
    expect(nameTopOf(59) + NAME_PILL.height + NAME_PILL.below).toBe(113 + nameDropOf(59, 113));
    expect(nameDropOf(59, 400)).toBe(0);
  });
});
