import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CAMERA, islandSize, islandTop } from "../src/features/island/logic";
import { TOAST_SIDE } from "../src/ui/fold-room";
import { paneBarHeight } from "../src/ui/pane-bar";

const source = (file: string) => readFileSync(join(import.meta.dir, "../src", file), "utf8");

const phone = { width: 390, camera: false, openHeight: 260, openMax: 640, touch: 48 };

test("opening a notice preserves both edges on a phone, a folded pane or a tablet", () => {
  for (const width of [280, 320, 390, 430, 768, 1024]) {
    const room = { ...phone, width };
    const closed = islandSize("pill", room);
    expect(closed.h).toBe(phone.touch);
    expect(islandSize("open", room).w).toBe(closed.w);
    expect(closed.w).toBeLessThanOrEqual(width - 2 * TOAST_SIDE);
    expect((width - islandSize("small", room).w) / 2).toBeGreaterThanOrEqual(phone.touch);
  }
  expect(islandSize("pill", { ...phone, width: 1024 }).w).toBe(islandSize("pill", { ...phone, width: 768 }).w);
});

test("a persistent request clears the bar, a new one starts at the same height it opens at", () => {
  for (const os of ["ios", "android"] as const) {
    const inset = os === "ios" ? 44 : 24;
    expect(islandTop("small", inset, false, os)).toBe(inset + paneBarHeight(os));
    expect(islandTop("pill", inset, false, os)).toBe(islandTop("open", inset, false, os));
    expect(islandTop("open", inset, false, os)).toBeGreaterThanOrEqual(inset);
  }
  expect(islandTop("small", 59, true, "ios") + CAMERA.height).toBeLessThanOrEqual(59);
  expect(islandTop("pill", 59, true, "ios")).toBeGreaterThanOrEqual(59);
});

test("the camera has room above the text and the waiting reminder leaves it clear", () => {
  const camera = { ...phone, camera: true, touch: 44 };
  const closed = islandSize("pill", camera);
  expect(closed.h).toBe(islandSize("pill", phone).h);
  expect(islandSize("open", camera).w).toBe(closed.w);
  expect(islandSize("small", camera).w).toBeGreaterThan(CAMERA.width);
  expect(islandSize("small", phone).h).toBeGreaterThanOrEqual(phone.touch);
});

test("a face's corner reaches the tile it draws, through every layer to the agent and the person", () => {
  const face = source("features/shared/Face.tsx");
  expect(face).toContain("radius={radius}\n      />");
  expect(face).toContain("photo={photo} radius={radius} />");
  expect(face).toContain("radius={moment.radius}");
  expect(source("agent/AgentAvatar.tsx")).toContain("borderRadius: radius ?? size * 0.3");
  expect(source("agent/AgentAvatar.tsx")).toContain("a.radius === b.radius");
  const person = source("agent/PersonAvatar.tsx");
  expect(person).toContain("radius = size * 0.3");
  expect(person.match(/borderRadius: radius\b/g)?.length).toBe(2);
});
