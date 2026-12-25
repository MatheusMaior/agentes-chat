import { Platform, View, type ViewProps } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { holdBehindOf, holdBlurAt } from "./logic";
import { holdIn, useFlight, useHeld, useHoldHost } from "./store";

/** The lifted message's views, read after the app's start (`prepareScreen`) or the first time they are asked for. */
const views = () => require("./HoldView") as typeof import("./HoldView");

/** A finger rests on a message: its menu's views are read while it presses in, not once it lifts. */
export const warmHold = () => {
  setTimeout(views, 0);
};

/**
 * Where a held message is lifted (ADR 0310), over every screen like the lightbox. Nothing is drawn while no message
 * is held, and the app's start doesn't evaluate its views. The app's screens under it stand in a `HoldBehind`. A
 * reaction picked there is still on its way to its pill once the menu is gone (`ReactionFlight`).
 */
export function HoldMenu() {
  const host = useHoldHost();
  const held = useHeld();
  const flight = useFlight();
  const mine = held && held.host === host ? held : null;
  const flying = flight && flight.host === host ? flight : null;
  if (!mine && !flying) return null;
  const { HoldView, ReactionFlight } = views();
  return (
    <>
      {mine ? <HoldView key={mine.id} held={mine} /> : null}
      {flying ? <ReactionFlight key={flying.id} flight={flying} /> : null}
    </>
  );
}

/**
 * The app's screens, which blur under a held message's menu as it comes in. On Android the system blurs them as they
 * are drawn, on its own thread: a picture of them, taken for each hold, stopped the menu halfway in and showed the
 * screen under the conversation. On the iPhone the menu's own material does it, over them.
 */
export const HoldBehind = holdBehindOf(Platform.OS, Number(Platform.Version)) === "blur" ? BlurredBehind : View;

function BlurredBehind({ style, ...rest }: ViewProps) {
  const blur = useAnimatedStyle(() => ({ filter: holdBlurAt(holdIn.value) }));
  return <Animated.View {...rest} style={[style, blur]} />;
}
