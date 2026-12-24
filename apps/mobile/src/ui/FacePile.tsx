import { Children, isValidElement, type ReactNode } from "react";
import { type ColorValue, StyleSheet, View, type ViewStyle } from "react-native";
import Animated, { type EntryExitAnimationFunction } from "react-native-reanimated";
import { facePileFace } from "./face-pile";
import { SPACE } from "./rhythm";
import { Text } from "./Text";

/**
 * A group of faces (each a `Face` or an avatar of `size`), each over the one before it and cut out of it by a thin ring
 * of `ground`, the surface under them: every row of faces in the app goes through it, as the web's `AvatarStack`.
 * `more`: how many it had no room for, as "+N" after them. `atWork`: which of its faces, in order,
 * wear their aura (the ring clears it). `entering`: how a face comes in, its ring with it. Decorative: the words beside
 * it name who they are.
 */
export function FacePile({
  size,
  ground,
  more = 0,
  atWork,
  entering,
  style,
  children,
}: {
  size: number;
  ground: ColorValue;
  more?: number;
  atWork?: readonly boolean[] | undefined;
  entering?: EntryExitAnimationFunction | undefined;
  style?: ViewStyle;
  children: ReactNode;
}) {
  const faces = Children.toArray(children).filter(isValidElement);
  if (faces.length === 0) return null;
  return (
    <View style={[styles.pile, style]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      {faces.map((face, i) => (
        <Animated.View key={face.key ?? i} entering={entering} style={facePileFace(size, ground, i, atWork)}>
          {face}
        </Animated.View>
      ))}
      {more > 0 ? (
        <Text variant="footnote" tone="muted" style={styles.more}>
          {`+${more}`}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  pile: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
  more: { marginLeft: SPACE[1] },
});
