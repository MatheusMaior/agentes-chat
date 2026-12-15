import { SPACE, TOUCH_OF } from "../../ui/rhythm";
import type { OS } from "../../ui/type-scale";

/** A long schedule wraps below "Not now". Its own press area keeps the system's full touch target on either line. */
export function teamWeekControls(os: OS) {
  const minHeight = TOUCH_OF[os];
  return {
    controls: {
      flexDirection: "row",
      flexWrap: "wrap",
      alignItems: "center",
      justifyContent: "space-between",
      minHeight,
      columnGap: SPACE[4],
      rowGap: SPACE[2],
    },
    when: { maxWidth: "100%" },
    whenContent: { minHeight, justifyContent: "center" },
  } as const;
}
