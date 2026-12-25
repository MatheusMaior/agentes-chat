import type { ComponentProps } from "react";
import { Pressable as NativePressable } from "react-native";
import { holdAfter, useTap } from "./tap";

/**
 * React Native's own press, taking only a tap where something scrolls (`useTap`): a flick that begins on it moves the
 * list and presses nothing, as with the system's own controls. It is the bare press, for what has a look of its own: a
 * row is `RowPressable`, a control that gives under the finger `PressScale`. `tapOnly`: only a tap wherever it stands,
 * for what must never be pressed by a flick (a request's decision).
 */
export function Pressable({
  tapOnly = false,
  onTouchStart,
  onPress,
  onLongPress,
  ...rest
}: ComponentProps<typeof NativePressable> & { tapOnly?: boolean }) {
  const tap = useTap({ always: tapOnly, aside: tapOnly });
  return (
    <NativePressable
      {...rest}
      onTouchStart={(e) => {
        tap.landed(e);
        onTouchStart?.(e);
      }}
      {...(onLongPress ? { onLongPress } : {})}
      {...(onPress ? { onPress: tap.only(onPress, onLongPress, holdAfter(rest)) } : {})}
    />
  );
}
