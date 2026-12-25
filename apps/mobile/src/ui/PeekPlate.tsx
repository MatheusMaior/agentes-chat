import { useIsPreview } from "expo-router";
import { type ReactNode, useMemo } from "react";
import { sheetColors } from "./palette";
import { ThemeColorsOverride, useTheme } from "./theme";

/**
 * A screen that can be peeked at (the iPhone's long press on its row, `Link.Preview`). The system gives the plate it
 * shows there no edge of its own, so in dark, black over the dimmed black list, it only cut the rows behind it. Peeked
 * at, the page is lifted one step over what is behind it, as a sheet is (`sheetColors`). Opened, it is the page as ever.
 */
export function PeekPlate({ children }: { children: ReactNode }) {
  const peeking = useIsPreview();
  const { colors, scheme } = useTheme();
  const lifted = useMemo(() => (peeking ? sheetColors(colors, scheme) : null), [peeking, colors, scheme]);
  return lifted ? <ThemeColorsOverride colors={lifted}>{children}</ThemeColorsOverride> : children;
}
