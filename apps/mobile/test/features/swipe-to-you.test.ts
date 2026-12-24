import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BODY_CUT, BODY_RADIUS } from "@agenteschat/ui/agent/engine";
import { type SkyHour, workspaceTones } from "@agenteschat/ui/sky/workspace";
import { rubberband } from "../../src/features/chat/pull";
import {
  armedAt,
  bandField,
  bandReach,
  bandState,
  COMMIT,
  cellArrival,
  contentShift,
  EYES_AT,
  FIRST_DENS,
  formNoise,
  HAD_MARK,
  isFromSky,
  LIFT_MS,
  LOGO_CELLS,
  logoForming,
  MARK_BEHIND,
  MARK_FOOT,
  MARK_SCALE,
  MARK_TOP,
  MELT,
  markGeometry,
  markHeight,
  opensOn,
  PAST_EDGE,
  PHOTO_CELLS,
  PHOTO_SEED,
  PUSH_AT,
  PUSH_FADE_MS,
  photoForming,
  pullProgress,
  pushDue,
  REACH,
  START,
  SWEEP,
  UNARM,
  YOU_SKY_PARAM,
  YOU_SKY_PUSH,
  youSkyHref,
} from "../../src/features/you-sky/logic";
import { holdYouSkyOpen, playYouSky, waitForYou, youArrived } from "../../src/features/you-sky/opener";
import { shaderToneIndex } from "../../src/sky/math";
import { swipeOffsets } from "../../src/ui/swipe";

const APP = join(import.meta.dir, "../..");
const read = (path: string) => readFileSync(join(APP, path), "utf8");

/** A phone at compact width, in points. */
const WIDTH = 390;
const HEIGHT = 844;
const FULL = WIDTH + PAST_EDGE;

describe("the pull: the sky follows the finger, arms at the line and lets go only well under it", () => {
  test("one to one up to its reach, then the rubber band, ever slower", () => {
    expect(bandReach(-30)).toBe(0);
    expect(bandReach(0)).toBe(0);
    expect(bandReach(60)).toBe(60);
    expect(bandReach(REACH)).toBe(REACH);
    const past = bandReach(REACH + 100);
    expect(past).toBe(REACH + rubberband(100, REACH));
    expect(past).toBeGreaterThan(REACH);
    expect(past).toBeLessThan(REACH + 100);
    expect(bandReach(REACH + 200) - past).toBeLessThan(past - REACH);
    // The line is crossed while the sky still follows the finger point for point.
    expect(COMMIT).toBeLessThan(REACH);
  });

  test("armed at the line, and only under the lower one does it come apart: a resting finger never flickers it", () => {
    expect(armedAt(COMMIT - 1, false)).toBe(false);
    expect(armedAt(COMMIT, false)).toBe(true);
    expect(armedAt(UNARM, true)).toBe(true);
    expect(armedAt(UNARM - 1, true)).toBe(false);
    for (let x = UNARM; x < COMMIT; x += 4) {
      expect(armedAt(x, true)).toBe(true);
      expect(armedAt(x, false)).toBe(false);
    }
  });

  test("a release armed, or flicked hard enough to cross the line, opens You; short and slow springs back", () => {
    expect(opensOn(40, 0, true)).toBe(true);
    expect(opensOn(40, 0, false)).toBe(false);
    // 40 + 900 × 0.08 = 112, past the line.
    expect(opensOn(40, 900, false)).toBe(true);
    expect(opensOn(40, 300, false)).toBe(false);
    // A move back to the left never counts toward it.
    expect(opensOn(COMMIT - 1, -2000, false)).toBe(false);
  });

  test("it starts before a row's own swipe, so the rows' left swipe keeps its actions", () => {
    const row = swipeOffsets(false, true, 0);
    expect(START).toBeLessThan(row.dragOffsetFromLeft);
    expect(row.dragOffsetFromRight).toBe(-24);
    const open = swipeOffsets(false, true, -1);
    expect(open.dragOffsetFromLeft).toBe(24);
    const host = read("src/features/you-sky/SwipeToYou.tsx");
    expect(host).toContain("activeOffsetX: [-1e6, START],");
    expect(host).toContain("failOffsetX: [-8, 1e6],");
    expect(host).toContain("failOffsetY: [-8, 8],");
    // Android: never from the left edge, the system's back.
    expect(host).toContain("...(ANDROID ? { hitSlop: { left: -ANDROID_EDGE } } : {}),");
  });

  test("Chats gives way a little less than the finger moves, never the other way", () => {
    expect(contentShift(0)).toBe(0);
    expect(contentShift(-20)).toBe(0);
    expect(contentShift(100)).toBe(80);
  });
});

describe("the mark forms in the sky in the agent engine's order", () => {
  test("most of it on the way, whole with its eyes only once armed; your photo after the logo", () => {
    expect(pullProgress(-10)).toBe(0);
    expect(pullProgress(0)).toBe(0);
    expect(pullProgress(COMMIT / 2)).toBe(0.5);
    expect(pullProgress(COMMIT)).toBe(1);
    expect(pullProgress(REACH + 40)).toBe(1);
    for (const p of [0, 0.3, 0.7, 1, 1.4]) {
      expect(logoForming(p, false)).toBeLessThanOrEqual(EYES_AT);
      expect(photoForming(p, false)).toBeLessThan(1);
      expect(logoForming(p, true)).toBe(1);
      expect(photoForming(p, true)).toBe(1);
    }
    expect(logoForming(0.2, false)).toBeGreaterThan(0);
    expect(photoForming(0.2, false)).toBe(0);
  });

  test("no cell at the start, every cell its own at the end (no spark left), the bottom-left first", () => {
    const n = LOGO_CELLS;
    let bottomLeft = 0;
    let topRight = 0;
    for (let cy = 0; cy < n; cy++)
      for (let cx = 0; cx < n; cx++) {
        expect(formNoise(cx, cy)).toBeGreaterThanOrEqual(0);
        expect(formNoise(cx, cy)).toBeLessThan(1);
        expect(cellArrival(cx, cy, n, 0, 0, 0)).toBeLessThanOrEqual(0);
        expect(cellArrival(cx, cy, n, 0, 0, 1)).toBeGreaterThanOrEqual(0.08);
        const here = cellArrival(cx, cy, n, 0, 0, 0.5) > 0 ? 1 : 0;
        if (cx < n / 2 && cy >= n / 2) bottomLeft += here;
        if (cx >= n / 2 && cy < n / 2) topRight += here;
      }
    expect(bottomLeft).toBeGreaterThan(topRight);
  });

  test("your photo's cells take other noise than the logo's, so the two never arrive in step", () => {
    const n = PHOTO_CELLS;
    let differ = 0;
    for (let c = 0; c < n; c++)
      if (cellArrival(c, c, n, PHOTO_SEED[0], PHOTO_SEED[1], 0.5) !== cellArrival(c, c, n, 0, 0, 0.5)) differ++;
    expect(differ).toBe(n);
  });

  test("its shapes are the bar's mark a quarter larger: the logo with your photo on its corner, or the photo", () => {
    // The bar's numbers on iPhone (`tabHeader`): a 34 logo, an 18 photo in a ring of 2, in a box 6 larger.
    const size = 34 * MARK_SCALE;
    const box = (34 + 6) * MARK_SCALE;
    const solo = markGeometry("personal", 34, 18, 2, 6);
    expect(solo.box).toEqual([size, size]);
    expect(solo.logo).toEqual([0, 0, size, 0.3 * size]);
    expect(solo.photo[3]).toBe(0);
    const team = markGeometry("image", 34, 18, 2, 6);
    expect(team.box).toEqual([box, box]);
    expect(team.logo).toEqual([0, 0, size, 0.3 * size]);
    expect(team.logoCut).toEqual([0.09 * size, LOGO_CELLS]);
    // The photo's ring sits in the box's bottom-right corner, touching both edges.
    const radius = ((18 + 4) * MARK_SCALE) / 2;
    expect(team.photo).toEqual([box - radius, box - radius, radius, 1]);
    expect(team.photoN).toBe(PHOTO_CELLS);
    // The engine's agent: its body from 2 to 30 of a 32 box, with the engine's corners.
    const engine = markGeometry("engine", 34, 18, 2, 6);
    const side = (size * 28) / 32;
    expect(engine.logo).toEqual([(size * 2) / 32, (size * 2) / 32, side, BODY_RADIUS * side]);
    expect(engine.logoCut).toEqual([BODY_CUT * side, LOGO_CELLS]);
    expect(engine.photo).toEqual(team.photo);
  });

  test("it rides where the finger came down, clear of the bar above and the tab bar below", () => {
    expect(markHeight(400, HEIGHT)).toBe(400);
    expect(markHeight(40, HEIGHT)).toBe(MARK_TOP);
    expect(markHeight(820, HEIGHT)).toBe(HEIGHT - MARK_FOOT);
    // A screen too short for both: the bar's side wins.
    expect(markHeight(200, 300)).toBe(MARK_TOP);
  });
});

describe("what the sky draws, frame by frame", () => {
  test("at rest nothing shows; on the way the sky thickens and clears round the forming mark", () => {
    expect(bandState(0, false, false, 0, 0, false, FULL, false)).toMatchObject({ opacity: 0, markOn: 0 });
    const half = bandState(COMMIT / 2, false, false, 0, 0, false, FULL, false);
    expect(half.reach).toBe(COMMIT / 2);
    expect(half.dens).toBeCloseTo(FIRST_DENS + (1 - FIRST_DENS) / 2);
    // Already sky from its first point, not a haze over the list.
    expect(bandState(1, false, false, 0, 0, false, FULL, false).dens).toBeGreaterThanOrEqual(FIRST_DENS);
    expect(half.clearing).toBe(0.5);
    expect(half.logoP).toBeCloseTo(0.5 * EYES_AT);
    expect(half.photoP).toBeCloseTo(0.375 * 0.97);
    expect(half.markX).toBe(COMMIT / 2 - MARK_BEHIND);
    expect(half.opacity).toBe(1);
    expect(bandState(COMMIT, true, false, 0, 0, false, FULL, false)).toMatchObject({
      dens: 1,
      clearing: 1,
      logoP: 1,
      photoP: 1,
      markOn: 1,
    });
  });

  test("the sweep covers the screen while the mark closes its eyes and goes back into the sky", () => {
    const from = bandReach(116);
    const at = (sweep: number) => bandState(0, false, true, sweep, from, true, FULL, false);
    expect(at(0)).toMatchObject({ reach: from, logoP: 1, photoP: 1, markOn: 1 });
    const mid = at(MELT / 2);
    expect(mid.logoP).toBeCloseTo(0.5 * EYES_AT);
    expect(mid.photoP).toBeCloseTo(0.5);
    expect(mid.markOn).toBe(1);
    expect(at(MELT)).toMatchObject({ dens: 1, clearing: 0, logoP: 0, photoP: 0, markOn: 0 });
    expect(at(1)).toMatchObject({ reach: FULL, dens: 1, clearing: 0, markOn: 0, opacity: 1 });
    let was = -1;
    for (let k = 0; k <= 1; k += 0.05) {
      const st = at(k);
      expect(st.reach).toBeGreaterThan(was);
      expect(st.markX).toBe(from - MARK_BEHIND);
      expect(st.opacity).toBe(1);
      was = st.reach;
    }
  });

  test("a short flick and the bar's tap sweep bare sky: no mark to take apart", () => {
    for (const from of [HAD_MARK, 0])
      for (let k = 0; k <= 1; k += 0.1) expect(bandState(0, false, true, k, from, false, FULL, false).markOn).toBe(0);
    expect(bandState(0, false, true, 0, 0, false, FULL, false).reach).toBe(0);
    expect(bandState(0, false, true, 1, 0, false, FULL, false).reach).toBe(FULL);
  });

  test("once it covers the screen there is sky in every cell, by the shader's own choice of tone", () => {
    const st = bandState(0, false, true, 1, 116, true, FULL, false);
    for (const hour of ["day", "dusk"] as SkyHour[])
      for (const surface of ["#ffffff", "#0b0b0d"]) {
        const count = workspaceTones(hour, surface).length;
        let clear = 0;
        for (let Y = 0; Y < HEIGHT / 4; Y++)
          for (let X = 0; X < WIDTH / 4; X++) {
            const f = bandField(X * 4 + 2, Y * 4 + 2, HEIGHT, st, { x: st.markX, y: 400 });
            // Tone 0 is the page's own color, which the shader leaves see-through.
            if (shaderToneIndex(f, count, X, Y) === 0) clear++;
          }
        expect({ hour, surface, clear }).toEqual({ hour, surface, clear: 0 });
      }
    // Nothing past its reach.
    expect(bandField(FULL, 10, HEIGHT, st, { x: 0, y: 0 })).toBe(0);
  });

  test("reduced motion: nothing forms or travels; the full sky and the whole mark fade in with the pull", () => {
    expect(bandState(0, false, false, 0, 0, false, FULL, true)).toMatchObject({ opacity: 0, markOn: 0 });
    expect(bandState(COMMIT / 2, false, false, 0, 0, false, FULL, true)).toEqual({
      reach: FULL,
      dens: 1,
      clearing: 0,
      logoP: 1,
      photoP: 1,
      markOn: 1,
      markX: COMMIT - MARK_BEHIND,
      opacity: 0.5,
    });
    expect(bandState(0, false, true, 0, 0, false, FULL, true).opacity).toBe(1);
    // No sweep and no cover: the release pushes, and You comes in with the push's crossfade alone.
    const host = read("src/features/you-sky/SwipeToYou.tsx");
    expect(host).toMatch(/if \(!reducedMotion\) \{\s*open\(bandReach\(x\), e\.velocityX, wasArmed\);\s*return;\s*\}/);
    expect(host).toContain("if (!focused || reducedMotion) return;");
    expect(read("src/features/you-sky/YouSkyCover.tsx")).toContain(
      "SWIPE_TO_YOU && !reducedMotion && isFromSky(params) && youSkyEffect() !== null",
    );
  });
});

describe("one sky across the push to You", () => {
  test("the open is short: You is pushed on the way, and its sky lifts as soon as the crossfade is over", () => {
    expect(pushDue(false, 1)).toBe(false);
    expect(pushDue(true, PUSH_AT - 0.01)).toBe(false);
    expect(pushDue(true, PUSH_AT)).toBe(true);
    expect(PUSH_AT).toBeLessThan(0.5);
    // Release to You's band in place, at most: the push comes before the sweep ends; the cover's fade is over its band.
    expect(SWEEP.duration + PUSH_FADE_MS + LIFT_MS).toBeLessThanOrEqual(700);
    const host = read("src/features/you-sky/SwipeToYou.tsx");
    expect(host).toContain("() => pushDue(opening.value, sweep.value),");
    expect(host).toContain("if (due && !was) scheduleOnRN(go);");
    expect(host).not.toContain("if (finished) scheduleOnRN(go);");
    // The sky's views are there before the first pull, not mounted by it.
    expect(host).toContain("const timer = setTimeout(() => setDrawn(true), SKY_READY_MS);");
    const cover = read("src/features/you-sky/YouSkyCover.tsx");
    expect(cover).toContain("const timer = setTimeout(() => setCrossed(true), PUSH_FADE_MS);");
    expect(cover).toContain("const lift = ended || crossed;");
  });

  test("the You screen is pushed with a crossfade it drops once it is up, so going back slides", () => {
    expect(youSkyHref).toBe(`/me?${YOU_SKY_PARAM}=1`);
    expect(isFromSky({ [YOU_SKY_PARAM]: "1" })).toBe(true);
    for (const params of [{}, { [YOU_SKY_PARAM]: undefined }, null, undefined, "sky=1"])
      expect(isFromSky(params)).toBe(false);
    expect(YOU_SKY_PUSH).toEqual({ animation: "fade", animationDuration: PUSH_FADE_MS });
    const layout = read("app/(app)/(main,sheet)/_layout.tsx");
    expect(layout).toContain("if (isFromSky(route.params)) return { ...options, ...YOU_SKY_PUSH };");
  });
});

describe("only on Chats' compact root, and never stuck over the screen", () => {
  test("the bar's mark plays the sky while Chats holds it, and pushes You plainly anywhere else", () => {
    expect(read("src/features/shared/tabHeader.tsx")).toContain('if (!playYouSky()) router.push("/me");');
    expect(playYouSky()).toBe(false);
    let played = 0;
    const release = holdYouSkyOpen(() => {
      played++;
      return true;
    });
    expect(playYouSky()).toBe(true);
    expect(played).toBe(1);
    // A newer holder isn't let go by an older one's release.
    const releaseNext = holdYouSkyOpen(() => true);
    release();
    expect(playYouSky()).toBe(true);
    releaseNext();
    expect(playYouSky()).toBe(false);
    expect(played).toBe(1);
  });

  test("only the current outgoing sky resets when the native push finishes", () => {
    const reset: string[] = [];
    const previous = waitForYou(() => reset.push("previous"));
    waitForYou(() => reset.push("current"));
    previous();
    expect(reset).toEqual([]);
    youArrived();
    youArrived();
    expect(reset).toEqual(["current"]);

    const cancel = waitForYou(() => reset.push("left"));
    cancel();
    youArrived();
    expect(reset).toEqual(["current"]);
  });
});
