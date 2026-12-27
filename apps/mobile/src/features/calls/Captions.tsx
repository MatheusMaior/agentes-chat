import { captionWaiting } from "@agenteschat/client/lib/call-faces";
import { captionsFollow } from "@agenteschat/client/lib/call-store";
import { useRef } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, type ScrollViewInstance, StyleSheet, View } from "react-native";
import { Text, useReducedMotion, useTheme, weights } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { RecordingBars } from "../chat/LiveRows";
import { Face } from "../shared/Face";
import { useDirectory, useMeId } from "../shared/hooks";
import { identityOf } from "./logic";
import type { CallSession } from "./session";

/** A caption line's face: the height of its first line, so the words start level with it. */
const FACE = 20;
/** About four lines, from its first one: the stage never moves as it fills. */
export const CAPTIONS_H = SPACE[8] * 4;

/**
 * What is said in the call, the newest at the bottom. It follows the newest unless the person scrolled up to read; one
 * that just appeared (captions turned back on) opens there.
 */
export function Captions({ lines }: { lines: CallSession["captionLines"] }) {
  const { t } = useTranslation();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const dir = useDirectory();
  const meId = useMeId() ?? "";
  const box = useRef<ScrollViewInstance>(null);
  const at = useRef({ follows: true, top: 0 });
  return (
    <ScrollView
      ref={box}
      style={[styles.box, { backgroundColor: colors.raised }]}
      contentContainerStyle={styles.inner}
      accessibilityLiveRegion="polite"
      scrollEventThrottle={100}
      onScroll={({ nativeEvent: e }) => {
        at.current = captionsFollow(at.current, {
          scrollHeight: e.contentSize.height,
          scrollTop: e.contentOffset.y,
          clientHeight: e.layoutMeasurement.height,
        });
      }}
      onContentSizeChange={() => {
        if (at.current.follows) box.current?.scrollToEnd({ animated: !reduced });
      }}
    >
      {lines.map((c) => {
        const who = identityOf(c.speaker);
        const mine = who?.kind === "person" && who.id === meId;
        const name = !who ? "" : mine ? t("mobile.phoneCall.you") : dir.nameOf({ type: who.kind, id: who.id });
        const face = <Face who={who ? { type: who.kind, id: who.id } : null} size={FACE} live={false} />;
        // The voice's bars until the first words, not a loader: nothing loads, someone is speaking.
        if (captionWaiting(c))
          return (
            <View
              key={c.id}
              style={styles.line}
              accessibilityLabel={mine ? t("call.captionPending") : t("call.captionPendingOf", { name })}
            >
              {face}
              <View style={styles.pending}>
                <Text variant="subhead" style={styles.name}>
                  {name}
                </Text>
                <RecordingBars color={colors.muted} />
              </View>
            </View>
          );
        return (
          <View key={c.id} style={styles.line}>
            {face}
            <Text variant="subhead" style={styles.words}>
              <Text variant="subhead" style={styles.name}>
                {name ? `${name}  ` : ""}
              </Text>
              {c.text}
            </Text>
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  box: { flexGrow: 0, height: CAPTIONS_H, borderRadius: SPACE[3] },
  inner: { flexGrow: 1, justifyContent: "flex-end", padding: SPACE[3], gap: SPACE[2] },
  line: { flexDirection: "row", alignItems: "flex-start", gap: SPACE[2] },
  words: { flex: 1, minWidth: 0 },
  name: { fontWeight: weights.semibold },
  pending: { flexDirection: "row", alignItems: "center", gap: SPACE[2] },
});
