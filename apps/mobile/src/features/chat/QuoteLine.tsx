import type { ReplyRef } from "@agenteschat/client";
import { quoteText } from "@agenteschat/client/lib/media";
import { type AccessibilityActionEvent, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import { FADE_IN, Icon, Pressable, PressScale, Text, TOUCH, useTheme } from "@/ui";
import { FIELD_COLUMNS } from "@/ui/Composer";
import { RADIUS } from "@/ui/radius";
import { SPACE } from "@/ui/rhythm";
import { openLink } from "../links/open-link";
import { Face } from "../shared/Face";
import { useColors } from "../shared/hooks";
import { COMPACT_FACE, MSG_INSET, rowBodyInset } from "./logic";
import type { RowLook } from "./look";
import { useRowDirectory } from "./row-data";
import { useRowEnv } from "./row-env";

/** The quote's line (`styles.line`). */
const LINE = 20;

/** What stands over a message's words: the message it answers, or words of its own said whole ("You asked: …"). */
export type Quoted = ReplyRef | string;

/**
 * What a reply answers (the web's `QuotedMessage`); a tap goes to the original. In one line, the face, the name and the
 * words; `block` (a page, ADR 0259, addendum of 2026-12-22), the name over a line of the words behind a thin rule, as
 * the quiet start of the message that answers it.
 */
export function QuoteLine({
  reply,
  onJump,
  ink,
  block = false,
}: {
  reply: Quoted;
  onJump?: (reply: ReplyRef) => void;
  /** On my solid bubble. */
  ink?: string;
  block?: boolean;
}) {
  const { t } = useRowEnv();
  const c = useColors();
  const dir = useRowDirectory();
  const color = ink ? { color: ink } : undefined;
  const rule = block ? <View style={[styles.rule, { backgroundColor: c.lineStrong }]} /> : null;
  if (typeof reply === "string")
    return (
      <View style={block ? styles.block : null}>
        {rule}
        <Text variant="footnote" style={color}>
          {reply}
        </Text>
      </View>
    );
  if (reply.deleted) {
    return (
      <Text variant="caption" tone="muted" style={[styles.gone, color]}>
        {t("channel.quoteGone")}
      </Text>
    );
  }
  const name = dir.nameOf(reply.author) || reply.authorName || t("mobile.chat.someone");
  const excerpt = quoteText(t, reply);
  // Someone else's post from an outside surface (`outsideQuotesOf`) has no message of ours: the line opens the post
  // there and its name the author's profile, when the service gave the post's address.
  const { url, authorUrl } = reply;
  return (
    <Pressable
      onPress={() => (url ? openLink(url) : onJump?.(reply))}
      disabled={!reply.messageId && !url}
      accessibilityRole={reply.messageId ? "button" : url ? "link" : "text"}
      accessibilityLabel={t("channel.quoteOf", { name, excerpt })}
      // A screen reader reads the line as one link: the profile, a nested press, is reachable only as an action.
      {...(authorUrl
        ? {
            accessibilityActions: [{ name: "profile", label: t("channel.openProfile", { name }) }],
            onAccessibilityAction: (e: AccessibilityActionEvent) => {
              if (e.nativeEvent.actionName === "profile") openLink(authorUrl);
            },
          }
        : {})}
      // A 20-point line: 12 above and below make the 44 a finger needs (the row under it keeps its own touches).
      hitSlop={{ top: (TOUCH - LINE) / 2, bottom: (TOUCH - LINE) / 2 }}
      style={({ pressed }) => [block ? styles.block : styles.line, pressed && styles.pressed]}
    >
      {rule ?? (reply.author.id ? <Face who={reply.author} size={16} live={false} /> : null)}
      <Text
        variant={block ? "footnote" : "caption"}
        tone={block ? "ink" : "ink2"}
        numberOfLines={1}
        style={[block ? styles.strong : styles.who, color]}
        {...(authorUrl ? { onPress: () => openLink(authorUrl), accessibilityRole: "link" as const } : {})}
      >
        {block ? name : `@${name}`}
      </Text>
      <Text
        variant={block ? "footnote" : "caption"}
        tone="muted"
        numberOfLines={1}
        style={[block ? undefined : styles.words, color]}
      >
        {excerpt}
      </Text>
    </Pressable>
  );
}

/** The middle of a compact row's face, where the curve to its quote starts. */
const FACE_MIDDLE = MSG_INSET + COMPACT_FACE / 2;

/** Where a line above a row starts: at the row's words. */
export const aboveInset = (look: RowLook) => rowBodyInset(look).left;

/**
 * The line above a row, joined to a compact row's face by a small curve; a row with no face beside its first line has
 * it at its words, no curve. A page has it inside the message (`QuoteLine`'s `block`).
 */
export function QuoteAbove({
  look,
  reply,
  onJump,
  gap,
}: {
  look: RowLook;
  reply: Quoted;
  /** It stands for its row: the row's gap goes above it. */
  gap: number;
  onJump?: (reply: ReplyRef) => void;
}) {
  const c = useColors();
  const start = aboveInset(look);
  return (
    <View style={[styles.above, { paddingLeft: start, marginTop: gap }]}>
      {look.faces && look.style === "compact" ? (
        <View style={[styles.curve, { left: FACE_MIDDLE - 1, width: start - FACE_MIDDLE - 4, borderColor: c.line2 }]} />
      ) : null}
      <QuoteLine reply={reply} onJump={onJump} />
    </View>
  );
}

/** Inside a bubble, on top of its words. */
export function QuotePlate({
  reply,
  onJump,
  ink,
}: {
  reply: Quoted;
  onJump?: (reply: ReplyRef) => void;
  ink?: string;
}) {
  const c = useColors();
  return (
    <View style={[styles.plate, { backgroundColor: ink ? `${ink}26` : c.sunken }]}>
      <QuoteLine reply={reply} onJump={onJump} {...(ink ? { ink } : {})} />
    </View>
  );
}

/**
 * What the next message answers, the field's own first row (`Composer`'s `quote`): who or what in bold, a line of its
 * words under it, and the way out over the send button. In the field, not on a bar of its own above it: the words
 * being typed and what they answer are one message.
 */
export function ComposerQuote({
  title,
  words,
  label,
  cancelLabel,
  onCancel,
}: {
  title: string;
  words?: string;
  /** What a screen reader hears for the two lines (the title when left out). */
  label?: string;
  cancelLabel: string;
  onCancel: () => void;
}) {
  const { colors, reducedMotion } = useTheme();
  return (
    <Animated.View
      entering={reducedMotion ? undefined : FADE_IN}
      // Its box takes the ×'s slop too, as the field's own buttons' boxes do (Android).
      hitSlop={FIELD_COLUMNS.inset}
      style={styles.quote}
    >
      <View accessible accessibilityLabel={label ?? title} style={styles.quoteWords}>
        <Text variant="subhead" numberOfLines={1} style={styles.strong}>
          {title}
        </Text>
        {words ? (
          <Text variant="subhead" tone="muted" numberOfLines={1}>
            {words}
          </Text>
        ) : null}
      </View>
      <PressScale
        to={0.9}
        onPress={onCancel}
        accessibilityRole="button"
        accessibilityLabel={cancelLabel}
        hitSlop={FIELD_COLUMNS.inset}
        style={styles.quoteX}
      >
        <View style={styles.center}>
          <Icon name="x" size={18} color={colors.muted} />
        </View>
      </PressScale>
    </Animated.View>
  );
}

/** The message the next one answers, in the field. */
export function ReplyQuote({ name, words, onCancel }: { name: string; words: string; onCancel: () => void }) {
  const { t } = useRowEnv();
  return (
    <ComposerQuote
      title={name}
      words={words}
      label={[t("channel.replyingTo", { name }), words].filter(Boolean).join(". ")}
      cancelLabel={t("channel.cancelReply")}
      onCancel={onCancel}
    />
  );
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: 5, minHeight: LINE },
  // Two lines on a page, the rule at their start; never wider than a quote needs, so a short answer keeps its bubble.
  block: { alignSelf: "flex-start", maxWidth: "100%", paddingLeft: SPACE[3] },
  rule: { position: "absolute", left: 0, top: 3, bottom: 3, width: 2, borderRadius: 1 },
  strong: { fontWeight: "600" },
  pressed: { opacity: 0.6 },
  who: { flexShrink: 0, maxWidth: "50%", fontWeight: "600" },
  words: { flexShrink: 1 },
  gone: { fontStyle: "italic", lineHeight: 20 },
  above: { paddingRight: 16 },
  curve: {
    position: "absolute",
    top: 10,
    bottom: -3,
    borderTopWidth: 2,
    borderLeftWidth: 2,
    borderTopLeftRadius: 7,
  },
  // Its words start where the capsule's corner has straightened, its × stands over the send button.
  quote: {
    flexDirection: "row",
    alignItems: "center",
    gap: SPACE[2],
    minHeight: FIELD_COLUMNS.button,
    paddingLeft: SPACE[3],
  },
  quoteWords: { flex: 1, minWidth: 0 },
  quoteX: { width: FIELD_COLUMNS.button, height: FIELD_COLUMNS.button, borderRadius: FIELD_COLUMNS.button / 2 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  // One line on a plate: the plates' side room and the scale's item corner, as the other plates in the words.
  plate: { alignSelf: "stretch", paddingHorizontal: 12, paddingVertical: 6, borderRadius: RADIUS.md, marginBottom: 6 },
});
