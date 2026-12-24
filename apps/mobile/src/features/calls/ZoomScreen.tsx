import { sameShape, ZOOM_VIEW_MAX } from "@agenteschat/client/lib/zoom";
import { type ReactNode, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { usePanGesture } from "react-native-gesture-handler";
import { useReducedMotion } from "@/ui";
import { OwnZoom } from "../files/ZoomPicture";
import type { Size } from "../files/zoom";

const nothing = () => {};

/**
 * A shared screen in the call's main place, zoomed for whoever holds this phone alone: a pinch, a double tap in and
 * back, one finger to move it once zoomed. The files' own zoom on both systems, inside the picture's box, which never
 * changes: a live picture mounted in another view (the system's zooming one) would start over. `shape`: its width over
 * its height. A new one is another window or screen, seen whole again.
 */
export function ZoomScreen({
  size,
  shape,
  label,
  onPress,
  children,
}: {
  size: Size;
  shape: number;
  /** For a screen reader: what is shown, or what a tap does. */
  label: string;
  /** One tap, once it is no double one. */
  onPress?: () => void;
  children: ReactNode;
}) {
  // The viewer's pull to close, which a call has none of.
  const pull = usePanGesture({ enabled: false });
  const seen = useRef(shape);
  if (!sameShape(seen.current, shape)) seen.current = shape;
  return (
    <OwnZoom
      picture={size}
      screen={size}
      pictureStyle={undefined}
      max={ZOOM_VIEW_MAX}
      pull={pull}
      enabled={size.width > 0}
      reduced={useReducedMotion()}
      onTap={onPress ?? nothing}
      onLongPress={undefined}
      onZoom={nothing}
      overlay={undefined}
      live={{ shape: seen.current, label, onPress }}
    >
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        {children}
      </View>
    </OwnZoom>
  );
}
