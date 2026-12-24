/** Types for portrait.js (plain JavaScript so plain HTML pages can import it as is). */

/** A computer's system. Code that asks "is it a Mac" asks this; the drawing is its `ComputerShape`. */
export type ComputerKind = "mac" | "windows" | "linux";
/** What a computer looks like: its system's own drawing, or a desktop Mac or a PC laptop. */
export type ComputerShape = ComputerKind | "macMini" | "macStudio" | "imac" | "windowsLaptop" | "linuxLaptop";
/** A phone reached through a computer, drawn by the same engine. */
export type PhoneKind = "android" | "iphone";
export type PortraitKind = ComputerShape | PhoneKind;
export type ComputerState = "online" | "paused" | "offline";

/** The 2D context subset the portraits draw with. */
export type ComputerCtx = Pick<CanvasRenderingContext2D, "fillRect" | "clearRect"> & { fillStyle: unknown };

export const COMPUTER_GRID: 48;
export const COMPUTER_ART: Record<PortraitKind, readonly [first: number, count: number]>;
export const COMPUTER_ROWS: Record<PortraitKind, readonly [first: number, count: number]>;
export const COMPUTER_KINDS: ComputerKind[];
export const COMPUTER_SHAPES: ComputerShape[];
export const PHONE_KINDS: PhoneKind[];
export const COMPUTER_STATES: ComputerState[];

export function drawComputer(
  ctx: ComputerCtx,
  kind: PortraitKind,
  state: ComputerState,
  options?: { dark?: boolean; t?: number },
): void;
