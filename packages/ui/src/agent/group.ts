/** A member's block of a group's picture, its corners' radii [top left, top right, bottom right, bottom left]. */
export interface GroupBlock {
  left: number;
  top: number;
  width: number;
  height: number;
  corners: [number, number, number, number];
}

/** The air between two blocks of a group's picture of `side`: whole device pixels, 2 at least. */
export const groupAir = (side: number, px = 1) => Math.max(2, Math.round((side * px) / 24)) / px;

/**
 * A group's picture as blocks (the phone's, ADR 0159, amendment of 2026-12-22): up to four members, each filling its
 * part of one rounded square of `side`, with air between them. Two stand side by side, three are a tall one and two
 * squares, four a grid. The square keeps a face's own corners (30% of its side) and the ones where blocks meet are
 * small (9%), so four colours read as one picture. Every edge falls on a whole device pixel (`px` of them to a unit):
 * between two, the air would blur and look wider on one side.
 */
export function groupBlocks(shown: number, side: number, px = 1): GroupBlock[] {
  const S = Math.round(side * px);
  const air = Math.round(groupAir(side, px) * px);
  const a = Math.floor((S - air) / 2);
  const b = S - air - a;
  const at = a + air;
  const boxes: [number, number, number, number][] =
    shown <= 1
      ? [[0, 0, S, S]]
      : shown === 2
        ? [
            [0, 0, a, S],
            [at, 0, b, S],
          ]
        : shown === 3
          ? [
              [0, 0, a, S],
              [at, 0, b, a],
              [at, at, b, b],
            ]
          : [
              [0, 0, a, a],
              [at, 0, b, a],
              [0, at, a, b],
              [at, at, b, b],
            ];
  const outer = S * 0.3;
  const inner = Math.max(2, S * 0.09);
  return boxes.map(([x, y, w, h]) => {
    const corner = (atX: boolean, atY: boolean) => (atX && atY ? outer : inner) / px;
    const [left, top, right, bottom] = [x === 0, y === 0, x + w === S, y + h === S];
    return {
      left: x / px,
      top: y / px,
      width: w / px,
      height: h / px,
      corners: [corner(left, top), corner(right, top), corner(right, bottom), corner(left, bottom)],
    };
  });
}

/**
 * A shared portrait for two, a mosaic for three or four. Units are points on the phone and percentages on the web.
 * The two portraits share their sky and meet at the shoulder. Only the outside of the mosaic is rounded.
 */
export function groupCell(shown: number, index: number, side: number) {
  const half = side / 2;
  if (shown === 1) return { left: 0, top: 0, width: side, height: side };
  if (shown === 2) {
    return {
      left: side * (index === 0 ? 0.04 : 0.46),
      top: side * (index === 0 ? 0.18 : 0.35),
      width: half,
      height: half,
    };
  }
  if (shown === 3 && index === 0) return { left: 0, top: 0, width: half, height: side };
  const column = shown === 3 ? 1 : index % 2;
  return { left: column * half, top: index >= 2 ? half : 0, width: half, height: half };
}
