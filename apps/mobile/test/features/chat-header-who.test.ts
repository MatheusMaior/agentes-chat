import { describe, expect, test } from "bun:test";
import { channelPortrait } from "../../src/features/chat/screen/who-logic";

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
