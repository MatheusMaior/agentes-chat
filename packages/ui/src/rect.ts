/** Whether a point is inside a box (its right and bottom edges are the next box's). */
export const pointIn = (r: { left: number; top: number; right: number; bottom: number }, x: number, y: number) =>
  x >= r.left && x < r.right && y >= r.top && y < r.bottom;
