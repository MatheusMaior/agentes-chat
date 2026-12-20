import { expect, test } from "bun:test";
import { applyFaceEvent, FACE_IDLE, parseFaceEvent } from "../src/lib/call-faces";

test("a walk over and back, from the voice service's events", () => {
  const now = 1_000_000;
  expect(parseFaceEvent({ k: "walk", to: "a:bruno", at: now })).toEqual({ k: "walk", to: "a:bruno", at: now });
  expect(parseFaceEvent({ k: "walk", to: "u:someone", at: now })).toBeNull();
  expect(parseFaceEvent({ k: "walk", to: "a:bruno" })).toBeNull();
  const going = applyFaceEvent(FACE_IDLE, { k: "walk", to: "a:bruno", at: now - 200 }, now);
  expect(going.walk).toEqual({ to: "a:bruno", at: now - 200, back: null });
  const back = applyFaceEvent(going, { k: "walk", to: null, at: now + 8000 }, now + 8000);
  expect(back.walk).toEqual({ to: "a:bruno", at: now - 200, back: now + 8000 });
  // A device whose clock is far from the service's starts the walk when it hears of it.
  expect(applyFaceEvent(FACE_IDLE, { k: "walk", to: "a:bruno", at: now - 60_000 }, now).walk?.at).toBe(now);
});
