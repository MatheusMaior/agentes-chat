import { makeMutable } from "react-native-reanimated";

/**
 * A long press took the touch: what it opened (a row's menu) is over the screen while the finger is still down. A drag
 * that starts under that same finger is refused, so a row never slides, and the home never moves, behind its own menu.
 * Whatever drags says when a new touch begins; whatever is held says when the hold took (`RowPressable`, `PressScale`).
 */
export const heldTouch = makeMutable(false);
