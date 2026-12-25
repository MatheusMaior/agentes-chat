import { createContext } from "react";
import type { PanGesture } from "react-native-gesture-handler";
import type { SharedValue } from "react-native-reanimated";

/**
 * What a pull to the right does on a strip that stands at its start, where the strip would only stretch: the pull of the
 * screen around it (Conversas: the home goes with the finger and the menu comes in under it, `features/menu`). A hook the
 * screen gives, which makes the strip's pan, live while `atStart` says so. None: a strip keeps every drag (`SideScroll`).
 */
export type StartPull = (atStart: SharedValue<boolean>) => PanGesture;

export const StartPullContext = createContext<StartPull | null>(null);
