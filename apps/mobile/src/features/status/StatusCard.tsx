import { statusEndNote } from "@agenteschat/client/lib/presence";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Icon, type IconName, Text, useTheme } from "@/ui";
import { useInCallText } from "../calls/entry";
import { usePresenceOf } from "./hooks";

/**
 * A status in full (ADR 0084), on a profile: a person's emoji or an agent's icon (ours, never an emoji), the line, and under it who wrote it or when it clears. A
 * raised card with one corner cut, like a word said.
 */
export function StatusCard({
  emoji = null,
  icon,
  text,
  note,
}: {
  emoji?: string | null | undefined;
  /** In place of the emoji: an agent's line leads with our icon (`agentStatusText`). */
  icon?: IconName | null | undefined;
  text: string;
  note?: string | undefined;
}) {
  const { colors: c, shadows } = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={[text, note].filter(Boolean).join(", ")}
      style={[styles.card, { backgroundColor: c.raised, boxShadow: `${shadows.e1}, ${shadows.top}` }]}
    >
      {icon ? (
        <View style={styles.icon}>
          <Icon name={icon} size={20} color={c.ink2} own />
        </View>
      ) : emoji ? (
        <Text style={styles.emoji}>{emoji}</Text>
      ) : null}
      <View style={styles.grow}>
        <Text variant="body" style={styles.text}>
          {text}
        </Text>
        {note ? (
          <Text variant="footnote" tone="faint">
            {note}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Another person's status as a card (the ⋯ of a DM with them): the call they are in, then their line and when it
 * clears; nothing without either.
 */
export function PersonStatusCard({ userId }: { userId: string }) {
  const { t, i18n } = useTranslation();
  const status = usePresenceOf().person(userId)?.status;
  const inCall = useInCallText("person", userId);
  if (!status && !inCall) return null;
  return (
    <View style={styles.cards}>
      {inCall ? <StatusCard icon="call" text={inCall} /> : null}
      {status ? (
        <StatusCard
          emoji={status.emoji}
          text={status.text}
          note={statusEndNote(t, i18n.language || "en", status.until, false) ?? undefined}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 14,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    borderBottomRightRadius: 16,
    borderBottomLeftRadius: 5,
  },
  emoji: { fontSize: 20, lineHeight: 24 },
  // On the emoji's 24pt line.
  icon: { paddingVertical: 2 },
  grow: { flex: 1, minWidth: 0 },
  cards: { gap: 8 },
  text: { fontWeight: "500" },
});
