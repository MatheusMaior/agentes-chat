import { expect, test } from "bun:test";
import { facePileFace } from "../src/ui/face-pile";

test("a face pile as the web's stack: each face 6 over the one before it, 4 at 20 and under, ringed in its ground", () => {
  // The first face: ringed, and its ring outside it, so the pile takes the faces' room alone.
  expect(facePileFace(22, "#fff", 0)).toEqual({ borderWidth: 2, borderColor: "#fff", borderRadius: 8.6, margin: -2 });
  // The next: its ring and the one before it back, then 6 more.
  expect(facePileFace(22, "#fff", 1).marginLeft).toBe(-8);
  const small = facePileFace(18, "#000", 2);
  expect(small.borderWidth).toBe(1.5);
  expect(small.marginLeft).toBe(-5.5);
});
