import type { Rects } from "@agenteschat/ui/usage/days";
import { createPicture } from "@shopify/react-native-skia";
import { withAlpha } from "@/agent/recorder";
import { replay } from "@/agent/skia-ctx";

/** The usage page's squares as one Skia picture, a path a colour. */
export const squaresPicture = (groups: readonly Rects[], width: number, height: number) =>
  createPicture(
    (canvas) =>
      replay(
        canvas,
        groups.map((g) => ({ op: "rects", color: withAlpha(g.color, g.alpha), rects: g.rects })),
      ),
    { width, height },
  );
