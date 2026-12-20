import { expect, test } from "bun:test";
import { HAND_DOWN_MS, HAND_UP_MS, handAfter, handLevel } from "../src/camera/hand";
import {
  ARRIVE_S,
  figures,
  liveWalk,
  OFFICE_MAX,
  officeFor,
  presence,
  RISE_S,
  STAY_MAX_S,
  seenFrom,
  WALK_S,
  type Walk,
  walkPhase,
} from "../src/camera/office";

const crew = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ who: `a:agent-${(i * 37) % 101}`, color: "sky" as const }));

test("everyone gets the same desk whatever order the agents come in", () => {
  for (let n = 2; n <= OFFICE_MAX; n++) {
    const a = officeFor(crew(n));
    const b = officeFor(crew(n).reverse());
    expect(b.desks.map((d) => [d.who, d.seat])).toEqual(a.desks.map((d) => [d.who, d.seat]));
    expect(a.id).toBe(`office-${n}`);
  }
  expect(officeFor(crew(OFFICE_MAX + 3)).desks).toHaveLength(OFFICE_MAX);
});

test("every camera sees the others in front of it, inside the room, each at one place in the room", () => {
  for (let n = 2; n <= OFFICE_MAX; n++) {
    const o = officeFor(crew(n));
    const { x0, x1, z0, z1 } = o.room;
    for (const v of o.desks) {
      const cam: [number, number] = [v.seat[0] + v.face[0], v.seat[1] + v.face[1]];
      expect(cam[0] > x0 && cam[0] < x1 && cam[1] > z0 && cam[1] < z1).toBe(true);
      for (const d of o.desks) {
        if (d === v) continue;
        expect(seenFrom(v, d.seat, 0.5).d).toBeGreaterThan(0.9);
      }
    }
    // The desks never overlap.
    for (const a of o.desks)
      for (const b of o.desks)
        if (a !== b) expect(Math.hypot(a.seat[0] - b.seat[0], a.seat[1] - b.seat[1])).toBeGreaterThan(1.5);
  }
});

const o = officeFor(crew(3));
const [ada, bruno, clara] = o.desks.map((d) => d.who) as [string, string, string];
const at = 1_000_000;
const s = (sec: number) => at + sec * 1000;

test("a walk: rise, walk over, stay until the answer ends, walk back, sit", () => {
  const w: Walk = { from: ada, to: bruno, at, back: s(12) };
  expect(walkPhase(w, s(-1)).phase).toBe("before");
  expect(walkPhase(w, s(0.4)).phase).toBe("rise");
  expect(walkPhase(w, s(2)).phase).toBe("there");
  expect(walkPhase(w, s(8)).phase).toBe("away");
  expect(walkPhase(w, s(13)).phase).toBe("back");
  expect(walkPhase(w, s(12 + WALK_S + 0.3)).phase).toBe("sit");
  expect(walkPhase(w, s(12 + WALK_S + RISE_S + 0.1)).phase).toBe("done");
});

test("the asker reaches the other's desk in about two seconds, so the answer it waits for starts soon", () => {
  const w: Walk = { from: ada, to: bruno, at, back: null };
  expect(ARRIVE_S).toBeLessThanOrEqual(2.2);
  expect(walkPhase(w, s(ARRIVE_S + 0.01)).phase).toBe("away");
});

test("an answer that ends before the asker gets there still lets it arrive; with no answer it comes back by itself", () => {
  const quick = walkPhase({ from: ada, to: bruno, at, back: s(1) }, s(RISE_S + WALK_S + 0.5));
  expect(quick.phase).toBe("away");
  const lost = { from: ada, to: bruno, at, back: null };
  expect(walkPhase(lost, s(STAY_MAX_S)).phase).toBe("away");
  expect(walkPhase(lost, s(STAY_MAX_S + RISE_S + WALK_S + 0.5)).phase).toBe("back");
});

test("in the asker's camera its chair empties; the asked one turns to it; every camera agrees where it stands", () => {
  const w: Walk = { from: ada, to: bruno, at, back: s(12) };
  expect(presence(o, ada, w, s(8)).rise).toBe(1);
  expect(presence(o, ada, w, s(30)).rise).toBe(0);
  expect(presence(o, bruno, w, s(8)).look).not.toBeUndefined();
  const there = figures(o, w, s(8));
  const asker = there.find((f) => f.who === ada);
  expect(asker?.pose).toBe("stand");
  expect(there.find((f) => f.who === bruno)?.turned).toBe(true);
  // One place in the room: Clara's camera and Bruno's both see it there, each from its own desk.
  const fromClara = seenFrom(o.desks[2] as (typeof o.desks)[number], asker?.at as [number, number], 0.5);
  expect(fromClara.d).toBeGreaterThan(0);
  expect(figures(o, w, s(30)).every((f) => f.pose === "sit")).toBe(true);
  expect(liveWalk(o, [w], s(8))).toBe(w);
  expect(liveWalk(o, [w], s(30))).toBeNull();
  expect(liveWalk(o, [{ ...w, to: "a:someone-else" }], s(8))).toBeNull();
  expect(clara).toBeTruthy();
});

test("a raised hand goes up, comes down, and holds still with reduced motion", () => {
  let h = handAfter(null, true, 0);
  expect(handLevel(h, 0)).toBe(0);
  expect(handLevel(h, HAND_UP_MS / 2)).toBeCloseTo(0.5);
  expect(handLevel(h, HAND_UP_MS)).toBe(1);
  expect(handAfter(h, true, 9999)).toBe(h);
  h = handAfter(h, false, 2000);
  expect(handLevel(h, 2000)).toBe(1);
  expect(handLevel(h, 2000 + HAND_DOWN_MS)).toBe(0);
  expect(handLevel(handAfter(null, true, 0), 0, true)).toBe(1);
  expect(handLevel(handAfter(h, true, 3000), 3000, true)).toBe(1);
  // Already up when first seen (someone joined late): up at once, no rise.
  expect(handLevel(handAfter(undefined, true, 5000), 5000)).toBe(1);
  expect(handAfter(undefined, false, 5000)).toBeNull();
});

test("with reduced motion the asker stands at the other's desk until it starts back, never midway", async () => {
  const { officeMoment } = await import("../src/camera/office");
  const w: Walk = { from: ada, to: bruno, at, back: null };
  const early = officeMoment(o, [w], s(0.2), true);
  expect(early.walk).toBe(w);
  expect(figures(o, early.walk, early.now).find((f) => f.who === ada)?.pose).toBe("stand");
  const back = officeMoment(o, [{ ...w, back: s(9) }], s(10), true);
  expect(back.walk).toBeNull();
  expect(officeMoment(o, [w], s(0.2), false).now).toBe(s(0.2));
});

test("a camera drawn on change wakes when a walk starts ahead of its clock and when a stay ends with no word", async () => {
  const { officeMoment, officeWake } = await import("../src/camera/office");
  const w: Walk = { from: ada, to: bruno, at, back: null };
  const limit = s(STAY_MAX_S + RISE_S + WALK_S);
  // The worker's clock is ahead of this device's: the walk starts in 3 s, not drawn yet.
  expect(officeWake(o, [w], s(-3))).toBeGreaterThanOrEqual(3000);
  expect(officeWake(o, [w], s(-3))).toBeLessThan(3100);
  // Standing at the other's desk with reduced motion: the next change is sitting back down at the longest stay.
  const wait = officeWake(o, [w], s(5)) as number;
  expect(officeMoment(o, [w], s(5) + wait - 50, true).walk).toBe(w);
  expect(s(5) + wait).toBeGreaterThanOrEqual(limit);
  expect(officeMoment(o, [w], s(5) + wait, true).walk).toBeNull();
  expect(officeWake(o, [w], limit + 1)).toBeNull();
  expect(officeWake(o, [{ ...w, from: "a:elsewhere" }], s(-3))).toBeNull();
});

test("wakeOnOffice draws at each timed change and stops when told", async () => {
  const { wakeOnOffice } = await import("../src/camera/office");
  const now = Date.now();
  const walks: Walk[] = [{ from: ada, to: bruno, at: now + 40, back: null }];
  let drawn = 0;
  const stop = wakeOnOffice({ office: o, walks }, () => drawn++);
  await new Promise((r) => setTimeout(r, 120));
  expect(drawn).toBe(1);
  stop();
  const stopped = wakeOnOffice({ office: o, walks: [{ ...walks[0], at: Date.now() + 30 } as Walk] }, () => drawn++);
  stopped();
  await new Promise((r) => setTimeout(r, 60));
  expect(drawn).toBe(1);
});
