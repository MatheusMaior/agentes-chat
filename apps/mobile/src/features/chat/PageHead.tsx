import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Text } from "@/ui";
import { SPACE } from "@/ui/rhythm";
import { useHoldParts } from "./hold/store";
import { CHAT_TEXT_MAX_SCALE, PAGE_FACE, PAGE_UNDER_NAME, pageHeadOf, pageNameOf, pageTimeOf } from "./logic";
import { useRowLook } from "./look";
import { useRowEnv } from "./row-env";

/** A name's line where no conversation says the person's Tamanho do texto. */
const NAME_LINE = 20;

/**
 * The line that names a speaker on a page (`isPage`, ADR 0259, addendum of 2026-12-22): the face and, on its middle,
 * what is said of them, over the words, which keep the whole width. What has no room beside the name wraps under it,
 * still beside the face. `over`: their words come right under it. `named`: the words beside the face say all it does,
 * and a screen reader hears the name once. A held message lifts without it (ADR 0310): it ends where the words start,
 * its own room under it included.
 */
export function PageHead({
  face,
  named = false,
  over = false,
  children,
}: {
  face?: ReactNode;
  named?: boolean;
  over?: boolean;
  children: ReactNode;
}) {
  const { fontScale } = useRowEnv();
  const { text } = useRowLook();
  const at = pageHeadOf(text ? pageNameOf(text).lineHeight : NAME_LINE, fontScale);
  return (
    <View ref={useHoldParts()?.head} style={[styles.head, over && styles.over]}>
      {face ? (
        <View
          accessibilityElementsHidden={named}
          importantForAccessibility={named ? "no-hide-descendants" : "auto"}
          style={{ marginTop: at.face }}
        >
          {face}
        </View>
      ) : null}
      <View style={[styles.words, face ? { minHeight: PAGE_FACE, paddingTop: at.words } : null]}>{children}</View>
    </View>
  );
}

/**
 * Who speaks on that line and when, for what is drawn as a message without being one (a first message, a preview, a
 * routine's earlier reports). `about`: what it speaks for, between the two; with no `name` (a DM) it leads the line.
 */
export function PageName({ name, about, time }: { name: string | null; about?: ReactNode; time?: string }) {
  const { text } = useRowLook();
  const cap = text ? { maxFontSizeMultiplier: CHAT_TEXT_MAX_SCALE } : {};
  return (
    <View style={styles.line}>
      {name === null ? null : (
        <Text variant="small" tone="ink" numberOfLines={1} style={[styles.name, text && pageNameOf(text)]} {...cap}>
          {name}
        </Text>
      )}
      {about}
      {time ? (
        <Text
          variant="footnote"
          tone="muted"
          numberOfLines={1}
          style={[styles.time, text && pageTimeOf(text)]}
          {...cap}
        >
          {time}
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { flexDirection: "row", alignItems: "flex-start", gap: SPACE[2] },
  over: { paddingBottom: PAGE_UNDER_NAME },
  words: { flex: 1, minWidth: 0 },
  line: { flexDirection: "row", alignItems: "baseline", gap: SPACE[2] },
  name: { flexShrink: 1, fontWeight: "600" },
  time: { flexShrink: 0, fontVariant: ["tabular-nums"] },
});
