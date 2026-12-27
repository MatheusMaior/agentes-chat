import { expect, mock, test } from "bun:test";

const said: string[] = [];
let hear: (ring: unknown) => void = () => undefined;
const native = {
  here: (id: string) => void said.push(`here ${id}`),
  over: (id: string) => void said.push(`over ${id}`),
  fullScreenHeld: () => true,
  addListener: (_: string, run: typeof hear) => {
    hear = run;
    return { remove: () => void said.push("removed") };
  },
};
mock.module("react-native", () => ({ Platform: { OS: "android" } }));
mock.module("expo", () => ({ requireOptionalNativeModule: (name: string) => (name === "CallRing" ? native : null) }));
const { endRing, forgetRings, isRinging, startRing } = await import("../src/features/calls/rings");
const { fullScreenHeld, onRingOver, ringIsHere, ringIsOver } = await import("../src/features/calls/system-ring");

const ring = { ringId: "r1", callId: "c1", orgId: "o1", orgName: "Acme", kind: "dm" as const, from: null };

test("the system's ring ends with the app's, whichever name the end came by, and the other way round", () => {
  const off = onRingOver((over) => endRing(over as typeof ring));
  startRing(ring);
  endRing({ callId: "c1", orgId: "o1" });
  expect(said).toEqual(["over r1"]);
  startRing({ ...ring, ringId: "r2" });
  hear({ ringId: "r2", callId: "c1", orgId: "o1" });
  expect(isRinging({ ringId: "r2", callId: "c1" })).toBe(false);
  // Heard before its ring: the push that comes after must not ring either.
  endRing({ ringId: "r3", callId: "c2", orgId: "o1" });
  expect(said).toEqual(["over r1", "over r2", "over r3"]);
  off();
  expect(said.at(-1)).toBe("removed");
  forgetRings();
});

test("a ring from a server that gives it no id is none of the system's", () => {
  said.length = 0;
  ringIsHere(undefined);
  ringIsOver(undefined);
  expect(said).toEqual([]);
  expect(fullScreenHeld()).toBe(true);
});
