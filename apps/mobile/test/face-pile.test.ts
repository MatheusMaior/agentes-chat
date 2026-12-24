import { expect, test } from "bun:test";
import { facePileFace } from "../src/ui/face-pile";

test("a face pile as the web's stack: each face 6 over the one before it, 4 at 20 and under, ringed in its ground", () => {
  // The first face as it stands alone: nothing under it to cut.
  expect(facePileFace(22, "#fff", 0)).toBeUndefined();
  // The next: its ring outside it, so the pile takes the faces' room alone, and 6 over the one before.
  expect(facePileFace(22, "#fff", 1)).toEqual({
    borderWidth: 2,
    borderColor: "#fff",
    borderRadius: 8.6,
    margin: -2,
    marginLeft: -8,
  });
  expect(facePileFace(18, "#000", 2)).toMatchObject({ borderWidth: 1.5, marginLeft: -5.5 });
  // At work: the ring starts past the aura (1.5 at 24), the overlap goes from aura to aura.
  expect(facePileFace(24, "#000", 1, [true, true])).toMatchObject({ borderWidth: 3.5, margin: -3.5, marginLeft: -6.5 });
  // One at work beside one that is not: only its own light counts, on whichever side it stands.
  expect(facePileFace(24, "#000", 1, [true, false])).toMatchObject({ borderWidth: 2, margin: -2, marginLeft: -6.5 });
  expect(facePileFace(24, "#000", 1, [false, true])).toMatchObject({ borderWidth: 3.5, marginLeft: -8 });
});
