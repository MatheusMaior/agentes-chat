import { ALBUM_TILES } from "@agenteschat/client/lib/artifacts";
import { space } from "@agenteschat/tokens";

/** A single photo and a full album have the same height budget in the message column. */
export const albumHeight = (width: number) => Math.round(width * 0.84);

/** The same crop boxes for uploads and delivered pictures. The last column and row absorb rounding. */
export function albumLayout(count: number, width: number) {
  const gap = space[1] / 2;
  const height = count >= 4 ? albumHeight(width) : Math.round(width * (count === 2 ? 0.56 : 0.7));
  const left = Math.round((width - gap) * (count === 3 ? 0.6 : 0.5));
  const top = Math.round((height - gap) / 2);
  const columns = [
    { left: 0, width: left },
    { left: left + gap, width: width - left - gap },
  ] as const;
  const full = { top: 0, height };
  const first = { top: 0, height: top };
  const last = { top: top + gap, height: height - top - gap };
  const [a, b] = columns;
  const cells =
    count === 2
      ? [
          { ...a, ...full },
          { ...b, ...full },
        ]
      : count === 3
        ? [
            { ...a, ...full },
            { ...b, ...first },
            { ...b, ...last },
          ]
        : [
            { ...a, ...first },
            { ...b, ...first },
            { ...a, ...last },
            { ...b, ...last },
          ];
  return { width, height, cells, more: Math.max(0, count - ALBUM_TILES) };
}
