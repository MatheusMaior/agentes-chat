import { describe, expect, test } from "bun:test";
import {
  bankAt,
  bankOf,
  cloudsGo,
  dipAt,
  FOLDED,
  faceAt,
  feetOf,
  foldTick,
  goesWith,
  LANDS,
  LOGO,
  leapAt,
  OFF,
  openedAt,
  pageAt,
  type Stage,
  skyAsks,
  skyAt,
  UNFOLDED,
  waitLine,
} from "../../src/features/launch/logic";
import { CLOUD_ART, SKY_CLOUDS } from "../../src/sky/pixel-sky";

const SCREENS: Stage[] = [
  { width: 402, height: 874, bar: 118 },
  { width: 360, height: 780, bar: 80 },
  { width: 820, height: 1180, bar: 80 },
];

test("one line only once it's late: why it waits", () => {
  expect(waitLine(false, true)).toBeNull();
  expect(waitLine(true, false)).toBe("slow");
  expect(waitLine(true, true)).toBe("offline");
});

describe("the sky the app opens on", () => {
  /** Where the top of a cloud is once the fold is over, `up` or not as it began. */
  const ends = (stage: Stage, { y, depth }: (typeof SKY_CLOUDS)[number], bar: number | null, up: number) =>
    openedAt(y, depth, stage) + skyAt(FOLDED, up, goesWith(depth, skyAsks(stage)), cloudsGo(depth, stage, bar));

  test("folds into the home's: every cloud ends where the home draws it, whatever its bar measures", () => {
    for (const stage of SCREENS)
      for (const bar of [stage.bar, stage.bar - 2, stage.bar + 26])
        for (const up of [0, 1])
          for (const cloud of SKY_CLOUDS) expect(ends(stage, cloud, bar, up)).toBeCloseTo(bar + cloud.y, 6);
  });

  test("over any other screen it leaves nothing behind, the agent on its cloud included", () => {
    for (const stage of SCREENS) {
      for (const cloud of SKY_CLOUDS) {
        const tall = CLOUD_ART[cloud.shape].length * 4;
        expect(ends(stage, cloud, null, 0) + tall).toBeLessThanOrEqual(0);
      }
      const away = bankAt(FOLDED, 0, 0, cloudsGo("hero", stage, null));
      expect(feetOf(stage) + away).toBeLessThanOrEqual(0);
      expect(bankOf(stage) + CLOUD_ART.bank.length * 4 + away).toBeLessThanOrEqual(0);
    }
  });
});

describe("the fold's clock", () => {
  /** What it says after each of these frames, so many ms long. */
  const after = (frames: number[]) => {
    let tick = UNFOLDED;
    return frames.map((frame) => {
      tick = foldTick(tick, frame);
      return tick.f;
    });
  };

  test("starts once the screen under it is drawn, however long the frame that drew it took", () => {
    expect(after([17, 2000, 17, 17, 17])).toEqual([-1, -1, -1, 0, 17]);
  });

  test("starts all the same on a phone whose frames never come on time", () => {
    const slow = after(Array(20).fill(120));
    expect(slow.indexOf(0)).toBeLessThan(5);
  });

  test("is held by a long frame, never taken past what it was to show, and ends where the home rests", () => {
    const [, start, held, on] = after([17, 17, 900, 17]);
    expect(start).toBe(0);
    expect(held).toBeLessThanOrEqual(60);
    expect(on).toBe((held ?? 0) + 17);
    expect(after(Array(60).fill(17)).at(-1)).toBe(FOLDED);
  });
});

describe("the agent that opens the app", () => {
  const from = { x: 201, feet: 484, size: LOGO };
  const to = { x: 42, feet: 155, size: 20 };

  test("leaps from the launch image to exactly where the right hand's face is, which shows once it is there", () => {
    expect(leapAt(0, from, to)).toMatchObject(from);
    const landed = leapAt(LANDS, from, to);
    expect(landed.x).toBeCloseTo(to.x, 6);
    expect(landed.feet).toBeCloseTo(to.feet, 6);
    expect(landed.size).toBeCloseTo(to.size, 6);
    expect(faceAt(LANDS - 1)).toBe(0);
    expect(faceAt(LANDS)).toBeGreaterThan(0.5);
  });

  test("its cloud, before its feet until it is off it, never comes up over its face as it leaps", () => {
    for (const stage of SCREENS) {
      const stands = { x: stage.width / 2, feet: feetOf(stage), size: LOGO };
      const goes = cloudsGo("hero", stage, stage.bar);
      for (let f = 0; f <= OFF; f += 5)
        expect(bankAt(f, 0, 0, goes) + dipAt(f)).toBeGreaterThanOrEqual(leapAt(f, stands, to).feet - stands.feet - 1);
    }
  });

  test("a home nobody is opening the app on has its face, and its page in its place", () => {
    for (const f of [-1, FOLDED, FOLDED + 50]) expect([faceAt(f), pageAt(f)]).toEqual([1, 0]);
  });
});
