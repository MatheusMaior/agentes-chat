import type { ComponentProps } from "react";
import { Text as RNText } from "react-native";
import { useTap } from "./tap";

/**
 * React Native's own `Text` that is pressed, taking only a tap where something scrolls (`useTap`), as the kit's
 * `Pressable` does. A piece of its own, so only words that are pressed pay for it.
 */
export function TapText({ onPress, ...rest }: ComponentProps<typeof RNText>) {
  const tap = useTap();
  const pressed = onPress ? { onResponderGrant: tap.landed, onPress: tap.only(onPress, rest.onLongPress) } : {};
  return <RNText {...rest} {...pressed} />;
}
