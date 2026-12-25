import { requireNativeView, requireOptionalNativeModule } from "expo";
import type { ViewProps } from "react-native";

interface AppPerfNativeModule {
  hasAvatar(key: string): boolean;
  storeAvatar(key: string, bytes: Uint8Array, scale: number): boolean;
  preconnect(url: string): void;
  /** Android alone: it draws the agents itself, from a drawing's numbers (`drawingNumbers`). */
  drawAvatar?(key: string, drawing: Float32Array): boolean;
  drawFace?(id: number, sky: string, drawing: Float32Array): void;
  dropFace?(id: number): void;
  holdAuras?(still: boolean): void;
  /** The sky's drawings (`PixelPictureView`). */
  hasPixels?(key: string): boolean;
  keepPixels?(key: string, columns: number, cells: Uint8Array): boolean;
  ditherPixels?(key: string, columns: number, lines: Float32Array, tones: Uint8Array, wave: number): boolean;
  blowSky?(blowing: boolean): void;
  /** The iPhone alone. */
  warmHaptics?(): void;
}

const native = requireOptionalNativeModule<AppPerfNativeModule>("AppPerf");

/** Whether this build includes the native AppPerf module (cached static avatar view & preconnect). */
export const HAS_STATIC_AVATAR = native !== null;

/** Native UIImageView / ImageView backed by an in-memory decoded image cache (zero GPU Canvas per row). */
export const StaticAvatarView = native
  ? requireNativeView<ViewProps & { avatarKey: string }>("AppPerf", "StaticAvatarView")
  : null;

/**
 * Android's own view for a living agent: the still picture `avatarKey` until its first frame and while it isn't
 * `living`, then the latest frame sent to its number (`drawFace`). A Skia canvas there is a surface of its own, and
 * each frame of each one cost the main thread a change of GL context and a buffer swap: a few agents on the screen took
 * nearly all of a slow phone's. This one is drawn with everything else, in the window's one pass.
 */
export const LiveAvatarView = native?.drawFace
  ? requireNativeView<ViewProps & { face: number; avatarKey: string; living: boolean }>("AppPerf", "LiveAvatarView")
  : null;

/**
 * Android's own view for the auras of who is at work, for the same reason: `auras` as `auraNumbers` writes them, `pixels`
 * to a point. Not `moving`, the light rests where it was; `steady` (Reduce Motion), the line alone.
 */
export const AuraView = native?.holdAuras
  ? requireNativeView<ViewProps & { auras: number[][]; pixels: number; moving: boolean; steady: boolean }>(
      "AppPerf",
      "AuraView",
    )
  : null;

/** What a `PixelPictureView` shows and how it goes by and comes in, each by itself, without JavaScript. */
export interface PixelPictureProps extends ViewProps {
  /** The drawing kept under this name (`keepPixels`, `ditherPixels`), as large as the view: a texel a cell. */
  picture: string;
  /** Smoothed: a drawing at the screen's own pixels, not cells. */
  smooth?: boolean;
  /** Goes by along its `drift`; else it rests where it is. */
  moving?: boolean;
  /**
   * To the left with the sky and round again: how many points a second, how long its way is, where on it it starts and
   * how far that is off the view's left edge. Two views with the same numbers stand in the same place.
   */
  drift?: [speed: number, way: number, from: number, off: number];
  /** As it first shows, up from so many points lower and out of nothing: after a wait, in so long (ms). */
  rise?: [points: number, wait: number, ms: number];
  /** As it first shows, cell by cell from one outward: `reach` cells away it is all there. After a wait, in so long. */
  open?: [column: number, row: number, reach: number, wait: number, ms: number];
}

/**
 * A pixel drawing kept in native memory, a texel a cell, that the GPU draws large with no smoothing: a whole screen of
 * sky is about 100 KB, and moving one draws nothing again. A Skia canvas draws its whole surface at each step, and on
 * Android it is a surface of its own that a tab one leaves takes away. Null where the build has none.
 */
export const PixelPictureView = native?.keepPixels
  ? requireNativeView<PixelPictureProps>("AppPerf", "PixelPictureView")
  : null;

/** Whether a drawing is kept under `key` (the ones nobody asked for in a while are let go). */
export function hasPixels(key: string): boolean {
  return native?.hasPixels?.(key) ?? false;
}

/** Keeps a drawing under `key`: red, green, blue and alpha of each cell (the colors already multiplied by it). */
export function keepPixels(key: string, columns: number, cells: Uint8Array): boolean {
  return native?.keepPixels?.(key, columns, cells) ?? false;
}

/**
 * Draws a field of sky in cells and keeps it under `key`. `lines`: four numbers a row, how deep the sky is there (0 the
 * first tone, 1 the last), where its wave stands, how much deeper it gets toward the right and how much of the row shows.
 * `tones`: red, green and blue of each.
 */
export function ditherPixels(
  key: string,
  columns: number,
  lines: Float32Array,
  tones: Uint8Array,
  wave: number,
): boolean {
  return native?.ditherPixels?.(key, columns, lines, tones, wave) ?? false;
}

/** The wind: everything that goes by in the sky speeds up while it blows (a pull that is loading). */
export function blowSky(blowing: boolean): void {
  native?.blowSky?.(blowing);
}

/**
 * Has the iPhone load its haptics ahead of the first one. It loads them on the main thread, and the first touch felt
 * after a launch paid for it: a filter's plate stood still for a quarter of a second or more before it moved.
 */
export function warmHaptics(): void {
  native?.warmHaptics?.();
}

/** Whether Android draws a still picture from its numbers by itself (`drawNativeAvatar`). */
export const DRAWS_AVATARS = Boolean(native?.drawAvatar);

/** Draws a still picture into native memory under `key` from its numbers. */
export function drawNativeAvatar(key: string, drawing: Float32Array): boolean {
  return native?.drawAvatar?.(key, drawing) ?? false;
}

/** The next frame of the living face `id`, over the still picture `sky` when it stands in a tile (`""` for none). */
export function drawFace(id: number, sky: string, drawing: Float32Array): void {
  native?.drawFace?.(id, sky, drawing);
}

/** The living face `id` is gone, with the pictures it kept. */
export function dropFace(id: number): void {
  native?.dropFace?.(id);
}

/** Holds every aura where it is while `still` (a screen sliding in, the app away). */
export function holdAuras(still: boolean): void {
  native?.holdAuras?.(still);
}

/** Whether `key` is already decoded and cached in native memory. */
export function hasNativeAvatar(key: string): boolean {
  return native ? native.hasAvatar(key) : false;
}

/** Stores PNG bytes in native memory under `key` at display `scale`, decoded once for zero-cost scroll blits. */
export function storeNativeAvatar(key: string, bytes: Uint8Array, scale: number): boolean {
  return native ? native.storeAvatar(key, bytes, scale) : false;
}

/** Warms DNS + TCP + TLS to `url` on a native background thread (no-op if already warmed). */
export function preconnectServer(url: string): void {
  native?.preconnect(url);
}
