import { type Message, useToggleReaction } from "@agenteschat/client";
import { EMOJI_CATEGORIES, EMOJIS, type EmojiEntry, searchEmoji } from "@agenteschat/ui/emoji-data";
import { useQueryClient } from "@tanstack/react-query";
import { useDeferredValue, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { CHROME_MAX_SCALE, EmptyState, GroupedHeader, PressScale, SearchField, Text } from "@/ui";
import { useMeId, useOrgId } from "../../shared/hooks";
import { SheetTitle } from "../../shared/PromptForm";
import { tapHaptic } from "../../shared/parts";
import { useSheet } from "../../shared/SheetHost";
import { reactionToggleOf } from "../sheets";

/** Eight to a row, each as large as a finger. */
const COLUMNS = 8;

/**
 * Every other emoji to react with, from "+" beside a held message's quick reactions (ADR 0310): the same set as the
 * web's picker (`@agenteschat/ui/emoji-data`), by group, and a search over their names. A pick reacts (or takes back
 * a reaction of mine) and closes the sheet.
 */
export function ReactionPicker({ message: m }: { message: Message }) {
  const { t } = useTranslation();
  const orgId = useOrgId();
  const meId = useMeId();
  const qc = useQueryClient();
  const sheet = useSheet();
  const toggle = useToggleReaction(orgId, m.id).mutate;
  const [q, setQ] = useState("");
  const found = useMemo(() => (q.trim() ? searchEmoji(q) : null), [q]);
  const groups = useMemo(
    () => EMOJI_CATEGORIES.map((category) => ({ category, list: EMOJIS.filter((e) => e.category === category) })),
    [],
  );
  // The faces come with the sheet, the other groups right after it: four hundred buttons at once held its opening.
  const whole = useDeferredValue(true, false);
  const pick = (emoji: string) => {
    tapHaptic();
    toggle(reactionToggleOf(qc, orgId, m, meId, emoji));
    sheet.close();
  };
  const grid = (list: EmojiEntry[]) => (
    <View style={styles.grid}>
      {list.map((e) => (
        <PressScale
          key={e.emoji}
          to={0.88}
          haptic={false}
          onPress={() => pick(e.emoji)}
          accessibilityRole="button"
          accessibilityLabel={t("mobile.chat.reactWith", { emoji: e.emoji })}
          style={styles.cell}
          contentStyle={styles.center}
        >
          <Text variant="display2" maxFontSizeMultiplier={CHROME_MAX_SCALE} style={styles.emoji}>
            {e.emoji}
          </Text>
        </PressScale>
      ))}
    </View>
  );
  return (
    <>
      <SheetTitle title={t("mobile.chat.react")} />
      <SearchField value={q} onChangeText={setQ} placeholder={t("emoji.search")} autoCorrect={false} />
      {found ? (
        found.length > 0 ? (
          grid(found)
        ) : (
          <EmptyState size="inline" title={t("common.noMatch", { q: q.trim() })} />
        )
      ) : (
        (whole ? groups : groups.slice(0, 1)).map(({ category, list }) => (
          <View key={category}>
            <GroupedHeader>{t(`emoji.categories.${category}`)}</GroupedHeader>
            {grid(list)}
          </View>
        ))
      )}
    </>
  );
}

const styles = StyleSheet.create({
  grid: { flexDirection: "row", flexWrap: "wrap" },
  cell: { width: `${100 / COLUMNS}%`, aspectRatio: 1 },
  center: { flex: 1, alignItems: "center", justifyContent: "center" },
  emoji: { textAlign: "center" },
});
