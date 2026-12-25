import { createContext, type ReactNode, useContext } from "react";
import { useWindowDimensions } from "react-native";
import { APP_TEXT_SCALE, type AppTextSize, fullWidthRowText } from "./type-scale";

/**
 * The person's text size for the whole app (`APP_TEXT_SCALE`): `Text` grows its variant by it, and whatever lines an
 * icon up with a text line (`textLineOf`) reads `useFontScale`, so both move together. 1 outside the provider.
 */
const TextScaleContext = createContext(1);

export function TextScaleProvider({ size, children }: { size: AppTextSize; children: ReactNode }) {
  return <TextScaleContext.Provider value={APP_TEXT_SCALE[size] ?? 1}>{children}</TextScaleContext.Provider>;
}

/** The app's own text multiplier (1 at the default size). */
export const useTextScale = () => useContext(TextScaleContext);

const TextCapContext = createContext<number | undefined>(undefined);

/**
 * A box whose height doesn't grow (the strip over the tab bar, a card on the home's strip): the most its words grow
 * with the text size, the app's and the system's together. All of them stop at once, so the box keeps its proportions
 * and no line leaves it. A text's own lower cap still holds.
 */
export function TextCap({ max, children }: { max: number; children: ReactNode }) {
  return <TextCapContext.Provider value={max}>{children}</TextCapContext.Provider>;
}

/** The cap of the box this is in, or undefined outside one. */
export const useTextCap = () => useContext(TextCapContext);

/** The system's text size times the app's: what a line of `Text` grows by, for `textLineOf`. */
export function useFontScale(): number {
  const scale = useWindowDimensions().fontScale * useTextScale();
  return Math.min(scale, useTextCap() ?? scale);
}

/** Use the same effective size for the item's line boxes and the space beside them. */
export function useRowType() {
  const { width } = useWindowDimensions();
  const fontScale = useFontScale();
  return { width, fontScale, fullWidth: fullWidthRowText(width, fontScale) };
}
