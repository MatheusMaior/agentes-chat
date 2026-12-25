import { type SharedValue, withSpring, withTiming } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { CLOSES, OPENS } from "./logic";

/** Reduced motion: no slide, the two trade places in a fade. */
const FADE_MS = 160;

/** The home over the menu, as what moves it knows it: everything here is read and set on the UI thread. */
export interface Home {
  /** Where it stands: 0 over the menu, `width` to its side. */
  x: SharedValue<number>;
  /** How far it goes. */
  width: number;
  /** Letting go now opens the menu (or it is open): the mark of the workspace you are in has its eyes open. */
  awake: SharedValue<boolean>;
  /** Reduced motion: it changes sides at once and fades in there (`shown`). */
  fades: boolean;
  shown: SharedValue<number>;
  /** Hears which side it goes to, as it leaves. */
  told: (open: boolean) => void;
}

/** The home goes to its side or back over the menu, at the speed the finger let it go. */
export function settle({ x, width, awake, fades, shown, told }: Home, toOpen: boolean, velocity: number) {
  "worklet";
  const to = toOpen ? width : 0;
  awake.set(toOpen);
  if (fades) {
    x.set(to);
    shown.set(0);
    shown.set(withTiming(1, { duration: FADE_MS }));
  } else x.set(withSpring(to, { ...(toOpen ? OPENS : CLOSES), velocity }));
  scheduleOnRN(told, toOpen);
}
