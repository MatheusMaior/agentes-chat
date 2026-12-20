import { expect, test } from "bun:test";
import { ACCESSORIES } from "@agenteschat/ui/agent/engine";
import { INK_ALPHAS, inkOrbitCells, orbitCells, orbitHead, RING, stopBreath } from "../src/agent/orbit";
import { agentLayout, framedByDefault, framedLayout, memberLayout, nodded, poseFor, seedOf } from "../src/agent/poses";

test("run: writing eyes", () => {
  expect(poseFor("run", 1, 0.5).writing).toBe(true);
});

test("think: looks up and aside", () => {
  const p = poseFor("think", 3, 1);
  expect(p.turn?.[1]).toBe(-0.3);
  expect(p.look?.[1]).toBe(-0.14);
});

test("rest: eyes closed, still with reduced motion", () => {
  const p = poseFor("rest", 3, 1, true);
  expect(p.expression).toBe("closed");
  expect(p.squash).toBe(0);
});

test("idle: only happy faces and winks", () => {
  for (let t = 0; t < 60; t += 0.5) {
    const e = poseFor("idle", t, 2).expression;
    if (e) expect(["happy", "wink"]).toContain(e);
  }
});

test("seeds are stable and small", () => {
  expect(seedOf("agent-1")).toBe(seedOf("agent-1"));
  expect(seedOf("agent-1")).toBeLessThan(8);
});

test("layout leaves room for an accessory at every size (the composer's and the bar's faces too)", () => {
  expect(agentLayout(20, true).withAccessory).toBe(true);
  expect(agentLayout(20, false).withAccessory).toBe(false);
  const big = agentLayout(40, true);
  expect(big.withAccessory).toBe(true);
  expect(big.inner).toBeCloseTo(29.6);
  expect(big.y + big.inner).toBeCloseTo(40);
  expect(agentLayout(16, false).cells).toBe(9);
  expect(agentLayout(30, false).cells).toBe(12);
  expect(agentLayout(80, false).cells).toBeUndefined();
});

test("the full unframed body matches a photo on both sides and in front, without zoom or cropping", () => {
  for (const size of [16, 21, 22, 28, 30, 34, 36, 40]) {
    for (const accessory of [undefined, "none", "unknown"]) {
      const box = memberLayout(size, accessory);
      expect([box.x, box.y, box.inner]).toEqual([0, 0, size]);
      expect(box.withAccessory).toBe(false);
    }
  }
});

test("a member's accessory fits with the body, including a brim on the right and a scarf below", () => {
  for (const size of [16, 21, 22, 28, 30, 34, 36, 40]) {
    for (const [name, art] of Object.entries(ACCESSORIES)) {
      const box = memberLayout(size, name);
      const cell = box.inner / 16;
      const width = Math.max(...art.rows.map((row) => row.length));
      expect(box.withAccessory).toBe(true);
      expect(box.x + cell * Math.min(0, art.ox)).toBeGreaterThan(0);
      expect(box.y + cell * Math.min(0, art.oy)).toBeGreaterThan(0);
      expect(box.x + cell * Math.max(16, art.ox + width)).toBeLessThan(size);
      expect(box.y + cell * Math.max(16, art.oy + art.rows.length)).toBeLessThan(size);
    }
  }
});

test("the pixel orbit walks the 3×3 ring with a three-cell tail", () => {
  expect(RING).toHaveLength(8);
  const cells = orbitCells("sky", "#f4f4f1", 3);
  expect(cells.filter((c) => c.opacity === 1)).toHaveLength(3);
  expect(orbitHead(110 * 9)).toBe(1);
  expect(orbitHead(5000, true)).toBe(0);
});

test("framed: list and chat faces get the sky tile, tiny faces and heroes don't (like the web)", () => {
  expect(framedByDefault(18)).toBe(false);
  expect(framedByDefault(32)).toBe(true);
  expect(framedByDefault(50)).toBe(true);
  expect(framedByDefault(78)).toBe(false);
});

test("framed layout: the agent stands centered above the bottom edge, smaller with an accessory", () => {
  const plain = framedLayout(50, false);
  expect(plain.inner).toBeCloseTo(33);
  expect(plain.x).toBeCloseTo(8.5);
  expect(plain.y + plain.inner).toBeCloseTo(50 - 7);
  const hat = framedLayout(50, true);
  expect(hat.withAccessory).toBe(true);
  expect(hat.inner).toBeLessThan(plain.inner);
  expect(framedLayout(22, true).withAccessory).toBe(true);
});

test("the ink orbit: the head in full ink, a fading trail, the rest faint", () => {
  const cells = inkOrbitCells(2);
  expect(cells).toHaveLength(8);
  expect(cells[2]?.opacity).toBe(INK_ALPHAS[0]);
  expect(cells[1]?.opacity).toBe(INK_ALPHAS[1]);
  expect(cells[0]?.opacity).toBe(INK_ALPHAS[2]);
  expect(cells[3]?.opacity).toBe(INK_ALPHAS[3]);
});

test("the stop square breathes 1 → 0.6 → 1 every 1.6 s, solid when still", () => {
  expect(stopBreath(0)).toBeCloseTo(1);
  expect(stopBreath(800)).toBeCloseTo(0.6);
  expect(stopBreath(1600)).toBeCloseTo(1);
  expect(stopBreath(800, true)).toBe(1);
});

test("sleep: rest's closed eyes (the zz are drawn over it)", () => {
  expect(poseFor("sleep", 3, 1, true)).toEqual(poseFor("rest", 3, 1, true));
  expect(poseFor("sleep", 3, 1).expression).toBe("closed");
});

test("a call's nod: the head dips and comes back, then the pose is as it was; none with reduced motion", () => {
  const base = poseFor("idle", 3, 1, true);
  const nod = { at: 10, amp: 0.15 };
  const dip = nodded(base, 10.15, nod);
  expect(dip.turn?.[1] ?? 0).toBeGreaterThan(base.turn?.[1] ?? 0);
  expect(nodded(base, 12, nod)).toEqual(base);
  expect(nodded(base, 10.15, nod, true)).toBe(base);
  expect(nodded(base, 10.15, undefined)).toBe(base);
});
