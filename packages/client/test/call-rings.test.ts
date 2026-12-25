import { describe, expect, test } from "bun:test";
import type { CallRing } from "../src/calls/types";
import {
  endedRingsOf,
  endRing,
  type HeardRing,
  hearRing,
  RING_MS,
  RING_OVER_KEPT_MS,
  type Rings,
  ringOf,
  ringWithoutId,
} from "../src/lib/call-rings";

const NOW = Date.parse("2026-12-01T10:00:00.000Z");
const NONE: Rings = { on: [], over: [] };
const said = (ringId: string, more: Partial<CallRing> = {}): CallRing => ({
  ringId,
  callId: "call-1",
  orgId: "org-b",
  orgName: "Northwind",
  channelId: "c-1",
  kind: "dm",
  from: { kind: "person", id: "u-ana", name: "Ana", image: null },
  endsAt: new Date(NOW + 30_000).toISOString(),
  ...more,
});
const older = (at = NOW) =>
  ringWithoutId({ callId: "call-1", channelId: "c-1", from: { kind: "person", id: "u-ana" } }, "org-b", at);
const hear = (rings: Rings, ...list: HeardRing[]) => list.reduce((all, ring) => hearRing(all, ring, NOW), rings);

describe("one ring, whichever way it is heard first", () => {
  test("the ring by its id, then the same with none: one ring, started once", () => {
    const first = hear(NONE, ringOf(said("r1"), NOW));
    expect(hear(first, older(), ringOf(said("r1"), NOW + 500))).toBe(first);
  });

  test("the other way round: it takes the id, the names and the end, and goes on as the same ring", () => {
    const { on } = hear(NONE, older(NOW - 20), ringOf(said("r1"), NOW));
    expect(on).toHaveLength(1);
    expect(on[0]).toMatchObject({ ringId: "r1", orgName: "Northwind", since: NOW - 20, endsAt: NOW + 30_000 });
  });

  test("a guest's ring names no conversation: the word of its own workspace fills it in", () => {
    const { on } = hear(NONE, ringOf(said("r1", { channelId: undefined }), NOW), older());
    expect(on[0]).toMatchObject({ ringId: "r1", channelId: "c-1", since: NOW });
  });

  test("rung again in the same call takes the place of the ring before", () => {
    const { on } = hear(NONE, ringOf(said("r1"), NOW), ringOf(said("r2"), NOW));
    expect(on.map((r) => r.ringId)).toEqual(["r2"]);
  });
});

describe("a ring that ended here never starts again", () => {
  const ended = (rings: Rings, ringId: string | null) => endRing(rings, { ringId, callId: "call-1" }, NOW);

  test("not from a late push, the other event or the read; the call's next ring does", () => {
    const over = ended(hear(NONE, ringOf(said("r1"), NOW)), "r1");
    expect(over.on).toEqual([]);
    expect(hear(over, ringOf(said("r1"), NOW), older())).toBe(over);
    expect(hear(over, ringOf(said("r2"), NOW)).on).toHaveLength(1);
  });

  test("its end heard before the ring itself", () => {
    expect(hear(ended(NONE, "r1"), ringOf(said("r1"), NOW)).on).toEqual([]);
  });

  test("ended while it had no id: named later, it is still over", () => {
    expect(hear(ended(hear(NONE, older()), null), ringOf(said("r1"), NOW)).on).toEqual([]);
  });

  test("a server that names no rings: rung again right after a no, it rings", () => {
    expect(hear(ended(hear(NONE, older()), null), older()).on).toHaveLength(1);
  });

  test("an end with no id leaves a named ring, which may be the call's next one, and is kept for none", () => {
    const next = hear(ended(hear(NONE, ringOf(said("r1"), NOW)), "r1"), ringOf(said("r2"), NOW));
    expect(ended(next, null)).toBe(next);
    expect(hear(ended(NONE, null), ringOf(said("r1"), NOW)).on).toHaveLength(1);
  });
});

test("a ring with no id ended in another tab is heeded once: the call's next one there rings on", () => {
  const theirs = { ringId: null, callId: "call-1", until: NOW + 50_000 };
  const heeded = endRing(hear(NONE, older()), theirs, NOW);
  expect(heeded).toEqual({ on: [], over: [theirs] });
  expect(endRing(NONE, theirs, NOW).over).toEqual([theirs]);
});

test("it stops when the server says; a clock that is off gives it one ring's time at most", () => {
  expect(ringOf(said("r1"), NOW).endsAt).toBe(NOW + 30_000);
  for (const off of [-3_600_000, 3_600_000])
    expect(ringOf(said("r1", { endsAt: new Date(NOW + off).toISOString() }), NOW).endsAt).toBe(NOW + RING_MS);
});

test("what a browser kept is read as rings that ended, and nothing else is", () => {
  const kept = { ringId: "r1", callId: "call-1", until: NOW + 1000 };
  const list = [kept, { ...kept, until: NOW }, { ...kept, until: NOW + RING_OVER_KEPT_MS + 1 }, { ringId: 3 }, null];
  expect(endedRingsOf(JSON.stringify(list), NOW)).toEqual([kept]);
  for (const raw of [null, "", "{}", "nonsense"]) expect(endedRingsOf(raw, NOW)).toEqual([]);
});
