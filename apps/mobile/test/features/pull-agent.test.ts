import { describe, expect, test } from "bun:test";
import {
  AHEAD,
  bodyAt,
  CAUGHT_MS,
  CHEER_MS,
  cloudAt,
  FACES,
  faceAt,
  facePose,
  feetAt,
  type PullMoment,
  pullShown,
} from "../../src/features/chats/pull-agent";

const CALM: PullMoment = {
  away: false,
  held: false,
  glad: false,
  caught: CAUGHT_MS,
  cheered: CHEER_MS,
  aloft: 0,
  aside: 0,
};
const poseOf = (moment: Partial<PullMoment>) => facePose(faceAt({ ...CALM, ...moment }));

describe("the agent a pull brings up on Conversas", () => {
  test("looks at the finger, wherever across the screen it is", () => {
    const to = (aside: number) => poseOf({ held: true, aside }).turn?.[0] ?? 0;
    expect(to(-170)).toBeLessThan(to(-60));
    expect(to(-60)).toBeLessThan(0);
    expect(to(0)).toBe(0);
    expect(to(170)).toBeGreaterThan(to(60));
    expect(faceAt({ ...CALM, held: true })).toBe(AHEAD);
  });

  test("says it took, is at work for as long as the news take, and is glad only when they came", () => {
    expect(poseOf({ held: true, caught: 80 }).expression).toBe("surprised");
    for (let aloft = 0; aloft < 9_000; aloft += 90) expect(poseOf({ away: true, aloft }).writing).toBe(true);
    expect(poseOf({ glad: true }).expression).toBe("happy");
    // Let go too soon, or with no news: it goes back down with its eyes closed.
    expect(poseOf({}).expression).toBe("closed");
  });

  test("has every face it may be asked for", () => {
    for (const away of [true, false])
      for (const held of [true, false])
        for (const glad of [true, false])
          for (const caught of [10, CAUGHT_MS])
            for (let aside = -500; aside <= 500; aside += 25) {
              const face = faceAt({ ...CALM, away, held, glad, caught, aside, aloft: aside * 7 + 3_500 });
              expect(Number.isInteger(face) && face >= 0 && face < FACES).toBe(true);
            }
  });

  test("shows nothing on a page at rest, and its head never reaches the name in the bar, however far one pulls", () => {
    expect(pullShown(0)).toBe(0);
    // The name's letters end 17 over the bar's foot. With its headset on, a body 50 tall is about 60.
    for (let down = 3; down < 500; down++)
      for (const moment of [
        { held: true },
        { away: true, aloft: 436 },
        { glad: true, cheered: CHEER_MS / 2 },
        ...(down > 65 ? [{ held: true, caught: 110 }] : []),
      ]) {
        const { up, squash } = bodyAt({ ...CALM, ...moment });
        // Under 40 points down it is still coming up behind the cloud.
        const head = down + cloudAt(down, 0) + feetAt(down) - up - 60 * (1 - 0.045 * squash);
        if (down === Math.round(down)) expect(head).toBeGreaterThan(-17);
      }
  });

  test("stands in its cloud all the way, further up out of it the further one pulls", () => {
    let before = Number.POSITIVE_INFINITY;
    for (let down = 0; down < 300; down += 5) {
      const feet = feetAt(down);
      expect(feet).toBeGreaterThan(0);
      expect(feet).toBeLessThanOrEqual(before);
      before = feet;
    }
  });
});
