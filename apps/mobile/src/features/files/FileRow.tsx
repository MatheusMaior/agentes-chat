import { useLivePresence } from "@agenteschat/client";
import type { ReactNode } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { type IconName, LineIcon, PressScale, Text, useTheme } from "@/ui";
import { BUBBLE_X, SPACE, TOUCH } from "@/ui/rhythm";
import { CHAT_TEXT_MAX_SCALE, chatNameOf, chatTitleOf } from "../chat/logic";
import { useMessageCardFrame, useRowLook } from "../chat/look";
import { PresentFaces, useInItNow } from "../live-files/shared/HereFaces";
import { BUBBLE_RADIUS } from "../shared/bubble-part";
import { useOrgId } from "../shared/hooks";
import { wrappingName } from "./file-row";

/** The files of a message as one card (as on the web), a row each (`FileRow`). */
export function FileList({ width, children }: { width: number; children: ReactNode }) {
  const frame = useMessageCardFrame();
  return <View style={[styles.list, frame.style, { width }]}>{children}</View>;
}

/**
 * A file as one line of its message's list: the icon of its kind, its name whole (it wraps) and its kind and size under
 * it. What it holds is a tap away. While it goes up a spinner stands in the icon's place, so nothing moves when it is
 * sent. `quiet`: a file that is gone.
 */
export function FileRow({
  name,
  meta,
  icon,
  liveId,
  sending = false,
  quiet = false,
  onPress,
  onHold,
}: {
  name: string;
  meta?: string;
  icon: IconName;
  /** A live file: who is in it now shows at the row's end. */
  liveId?: string | undefined;
  sending?: boolean;
  quiet?: boolean;
  onPress?: (() => void) | undefined;
  onHold?: (() => void) | undefined;
}) {
  const { colors } = useTheme();
  const { fill } = useMessageCardFrame();
  const { text } = useRowLook();
  const present = useLivePresence(useOrgId(), liveId ? [liveId] : []).data?.[liveId ?? ""];
  const size = text && chatTitleOf(text);
  const own = size ? { text: size, grown: true } : {};
  const label = [name, meta, useInItNow(present)].filter(Boolean).join(", ");
  const words = (
    <View style={styles.row}>
      {sending ? (
        <LineIcon size={20} variant="cardTitle" {...own} mark>
          <ActivityIndicator color={colors.muted} />
        </LineIcon>
      ) : (
        <LineIcon name={icon} size={20} color={colors.muted} variant="cardTitle" {...own} />
      )}
      <View style={styles.words}>
        <Text
          variant="cardTitle"
          tone={quiet ? "muted" : undefined}
          style={[size, quiet && styles.quiet]}
          maxFontSizeMultiplier={CHAT_TEXT_MAX_SCALE}
        >
          {wrappingName(name)}
        </Text>
        {meta ? (
          <Text
            variant="caption"
            tone="muted"
            style={text && chatNameOf(text, true)}
            maxFontSizeMultiplier={CHAT_TEXT_MAX_SCALE}
          >
            {meta}
          </Text>
        ) : null}
      </View>
      <PresentFaces present={present} ring={fill} said />
    </View>
  );
  return onPress ? (
    // Opening it is navigation: the row gives under the finger, no tap.
    <PressScale
      fill={false}
      haptic={false}
      onPress={onPress}
      onLongPress={onHold}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.press}
    >
      {words}
    </PressScale>
  ) : (
    <View accessible accessibilityLabel={label}>
      {words}
    </View>
  );
}

const styles = StyleSheet.create({
  list: { padding: SPACE[1] },
  // Its corner is the card's less the air between them, so the two curves share a center.
  press: { borderRadius: BUBBLE_RADIUS - SPACE[1], overflow: "hidden" },
  // The icon stands where a bubble's words start.
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: SPACE[3],
    minHeight: TOUCH,
    paddingHorizontal: BUBBLE_X - SPACE[1],
    paddingVertical: SPACE[2],
  },
  words: { flex: 1, minWidth: 0 },
  quiet: { fontWeight: "400" },
});
