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
