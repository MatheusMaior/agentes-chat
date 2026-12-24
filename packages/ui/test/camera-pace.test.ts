import { expect, test } from "bun:test";
import type { CameraFrame } from "../src/camera/draw";
import { HAND_UP_MS } from "../src/camera/hand";
import { CAMERA_FRAME_MS, CAMERA_REST_MS, cameraGap } from "../src/camera/live";

const at = 100_000;
const cam = (over: Partial<CameraFrame> = {}): CameraFrame => ({
  scene: "office",
  color: "sky",
  mode: "listening",
  seed: 1,
  ...over,
});

test("a camera only listening rests; speaking or thinking it moves at the full rate", () => {
  expect(cameraGap(cam(), at, false)).toBe(CAMERA_REST_MS);
  expect(cameraGap(cam({ mode: "speaking" }), at, false)).toBe(CAMERA_FRAME_MS);
  expect(cameraGap(cam({ mode: "thinking" }), at, false)).toBe(CAMERA_FRAME_MS);
  expect(CAMERA_REST_MS).toBeGreaterThan(CAMERA_FRAME_MS * 3);
});

test("a listening camera keeps the full rate while a reaction plays, a nod runs or its hand moves", () => {
  expect(cameraGap(cam(), at, true)).toBe(CAMERA_FRAME_MS);
  expect(cameraGap(cam({ nod: { t0: at / 1000 - 0.3, amp: 0.15 } }), at, false)).toBe(CAMERA_FRAME_MS);
  expect(cameraGap(cam({ nod: { t0: at / 1000 - 5, amp: 0.15 } }), at, false)).toBe(CAMERA_REST_MS);
  expect(cameraGap(cam({ react: { id: "agree", t0: at / 1000 - 0.05 } }), at, false)).toBe(CAMERA_FRAME_MS);
  expect(cameraGap(cam({ react: { id: "agree", t0: at / 1000 - 5 } }), at, false)).toBe(CAMERA_REST_MS);
  expect(cameraGap(cam({ hand: { up: true, at: at - HAND_UP_MS / 2 } }), at, false)).toBe(CAMERA_FRAME_MS);
  expect(cameraGap(cam({ hand: { up: true, at: at - HAND_UP_MS * 4 } }), at, false)).toBe(CAMERA_REST_MS);
});
