/**
 * How far along things are, for what moves on the UI thread: worklets there, plain functions in the tests. Written out,
 * not Reanimated's `Easing`, where several parts of one motion are read from one clock.
 */

export const clamp = (x: number, least: number, most: number) => {
  "worklet";
  return x < least ? least : x > most ? most : x;
};

export const lerp = (from: number, to: number, k: number) => {
  "worklet";
  return from + (to - from) * k;
};

/** 0 → 1 as `x` goes from `from` to `to`. */
export const part = (x: number, from: number, to: number) => {
  "worklet";
  return clamp((x - from) / (to - from), 0, 1);
};

export const outCubic = (k: number) => {
  "worklet";
  return 1 - (1 - k) ** 3;
};

export const outQuint = (k: number) => {
  "worklet";
  return 1 - (1 - k) ** 5;
};

export const inOutCubic = (k: number) => {
  "worklet";
  return k < 0.5 ? 4 * k ** 3 : 1 - (-2 * k + 2) ** 3 / 2;
};
