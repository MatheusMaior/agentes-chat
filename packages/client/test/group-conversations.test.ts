import { expect, test } from "bun:test";
import { groupFaceOf, groupPortrait, takesGroupNames } from "../src/lib/group-conversations";

/* A personal workspace's group conversations (ADR 0159, amendment of 2026-11-26), told apart from a server of any age. */

test("a channel's face: its first agents, then its people, and how many in all; none from an older server", () => {
  expect(groupFaceOf({ agentIds: ["a1", "a2", "a3", "a4"], agentCount: 6 })).toEqual({
    agentIds: ["a1", "a2", "a3", "a4"],
    personIds: [],
    count: 6,
  });
  expect(groupFaceOf({ agentIds: ["a1"], agentCount: 1, personIds: ["p1", "p2"], personCount: 9 })).toEqual({
    agentIds: ["a1"],
    personIds: ["p1", "p2"],
    count: 10,
  });
  // People only: a channel with no agent still has a face.
  expect(groupFaceOf({ agentIds: [], agentCount: 0, personIds: ["p1"], personCount: 1 })).toEqual({
    agentIds: [],
    personIds: ["p1"],
    count: 1,
  });
  // A count missing or short of the ids listed never shows fewer than them.
  expect(groupFaceOf({ agentIds: ["a1", "a2"], personIds: ["p1"] })).toEqual({
    agentIds: ["a1", "a2"],
    personIds: ["p1"],
    count: 3,
  });
  expect(groupFaceOf({})).toBeNull();
});

test("a server keeps names as written when it lists the channels' agents", () => {
  expect(takesGroupNames([{ agentIds: [] }])).toBe(true);
  expect(takesGroupNames([{}, {}])).toBe(false);
  expect(takesGroupNames(undefined)).toBe(false);
});

test("a group keeps the first four faces and counts only those missing from the picture", () => {
  const agents = ["a", "b", "c", "d", "e"];
  for (const n of [0, 1, 2, 3, 4]) {
    const { shown, badge, more } = groupPortrait(agents.slice(0, n));
    expect(shown).toHaveLength(n);
    expect([badge, more]).toEqual([null, 0]);
  }
  expect(groupPortrait(agents)).toEqual({
    shown: agents.slice(0, 4).map((id) => ({ type: "agent", id })),
    more: 1,
    badge: "+1",
  });
  expect(groupPortrait(agents, [], 103).badge).toBe("+99");
  expect(groupPortrait(agents, [], 104)).toMatchObject({ more: 100, badge: "99+" });
});

test("agents take the first places, people fill the rest, short or partial lists keep the real total", () => {
  expect(groupPortrait(["a", "b"], ["a", "c", "d"], 1)).toEqual({
    shown: [
      { type: "agent", id: "a" },
      { type: "agent", id: "b" },
      { type: "person", id: "a" },
      { type: "person", id: "c" },
    ],
    more: 1,
    badge: "+1",
  });
  expect(groupPortrait([], [], 7)).toEqual({ shown: [], more: 0, badge: null });
  expect(groupPortrait([], ["p"], 7)).toMatchObject({ more: 6, badge: "+6" });
  expect(groupPortrait(["a", "b", "c", "d"], ["p", "q", "r", "s"], 15)).toMatchObject({ more: 11, badge: "+11" });
});
