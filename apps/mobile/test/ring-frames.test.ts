import { expect, test } from "bun:test";
import { gradientOf } from "@agenteschat/ui/agent/engine";
import { argb, OP } from "../src/agent/drawing-numbers";
import "./native";

const { RING_FORMAT } = await import("../src/features/push-faces/plan");
const { RING_FACE, ringNumbers } = await import("../src/features/push-faces/ring-frames");

/** Read as Android does (`RingArt` in modules/push-faces): it finds every drawing by the length before it. */
function read(numbers: Float32Array) {
  let at = 0;
  const next = () => numbers[at++] as number;
  const color = () => ((next() << 16) | next()) >>> 0;
  // An update that writes them another way finds, until the app is opened, what the one before it saved.
  expect(next()).toBe(RING_FORMAT);
  const sky = [color(), color()];
  const count = next();
  const set = () =>
    Array.from({ length: count }, () => {
      const size = next();
      at += size;
      return numbers.subarray(at - size, at);
    });
  const sets = { light: set(), dark: set() };
  expect(at).toBe(numbers.length);
  return { sky, ...sets };
}

test("an agent's drawings for its ring: its sky, its head from side to side, then its eyes shut", async () => {
  const look = { color: "violet", eyes: "round", accessory: "headset" } as const;
  const { sky, light, dark } = read(await ringNumbers("ada", look, 3, async () => {}));
  expect(sky).toEqual(gradientOf("violet").map(argb));
  expect(light).toHaveLength(14);
  for (const drawing of [...light, ...dark]) {
    expect([...drawing.subarray(0, 4)]).toEqual([RING_FACE * 3, RING_FACE * 3, 3, OP.save]);
  }
  const same = (a: Float32Array | undefined, b: Float32Array | undefined) => Bun.deepEquals(a, b);
  // Every turn is a picture of its own, and shut eyes are another one of the same turn.
  expect(new Set(light.map((d) => d.join())).size).toBe(14);
  // What it wears has other inks on a dark ground.
  expect(light.every((d, i) => !same(d, dark[i]))).toBe(true);
});
