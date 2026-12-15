import type { IconShape } from "./types";

/** The cover uses these directly so its first paint doesn't fetch the whole icon set. */
export const windowMarks = {
  /*
   * The window's own buttons where the app draws them (`WindowButtons`: the desktop app on Windows), the four marks
   * Windows draws on its caption buttons, redrawn on our grid and stroke: all four as wide, the square and the × as
   * tall as the line is wide.
   */
  /** Minimize the window: a line. */
  windowMinimize: [["path", { d: "M4.5 10h11" }]],
  /** Maximize the window: a square. */
  windowMaximize: [["rect", { x: "4.5", y: "4.5", width: "11", height: "11", rx: "2" }]],
  /** Restore a maximized window: the square, and a second one behind it, up and to the right. */
  windowRestore: [
    ["rect", { x: "4.5", y: "7", width: "8.5", height: "8.5", rx: "1.75" }],
    ["path", { d: "M7 7v-.5a2 2 0 0 1 2-2h4.5a2 2 0 0 1 2 2V11a2 2 0 0 1-2 2H13" }],
  ],
  /** Close the window: a × as large as the square. */
  windowClose: [["path", { d: "m4.5 4.5 11 11M15.5 4.5l-11 11" }]],
} satisfies Record<string, IconShape[]>;
