import { codingStateKeys, sessionsNamed, useChannels, useMentionableSessions } from "@agenteschat/client";
import { channelOptions } from "@agenteschat/client/lib/channel-refs";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { FadeInDown, FadeOut } from "react-native-reanimated";
import { Icon, OPTION_ROW, RowPressable, Text, useTheme } from "@/ui";
import { SessionLogo } from "../coding/session/SessionLogo";
import { useOrgId } from "../shared/hooks";

/**
 * The "#" picker (the "@" picker's card): channels I can see whose name has the query (`channelOptions`), each
 * with its topic. Under them, my own coding sessions, by app, for who connected one that has them. Tapping one
 * inserts "#name ". Nothing when none matches. Between the header and the keyboard there is room for about five rows:
 * more of them scroll.
 */
export function ChannelPicker({ query, pick }: { query: string; pick: (name: string) => void }) {
  const { t } = useTranslation();
  const { colors: c, reducedMotion } = useTheme();
  const room = useWindowDimensions().height * ROOM;
  const orgId = useOrgId();
  const sessions = sessionsNamed(useMentionableSessions(orgId, query) ?? [], query);
  // The sessions take part of the room, so the card never covers the conversation.
  const options = channelOptions(query, useChannels(orgId).data ?? [], sessions.length > 0 ? 3 : 6);
  if (options.length === 0 && sessions.length === 0) return null;
  return (
    <Animated.View
      entering={reducedMotion ? undefined : CARD_IN}
      exiting={reducedMotion ? undefined : CARD_OUT}
      accessibilityRole="list"
      accessibilityLabel={t("mobile.channelRef.list")}
      style={[
        styles.card,
        {
          backgroundColor: c.raised,
          boxShadow: `0px 0px 0px 0.5px ${c.line2}, 0px 12px 30px -12px rgba(0, 0, 0, 0.3)`,
        },
      ]}
    >
      <ScrollView
        keyboardShouldPersistTaps="always"
        style={[styles.list, { maxHeight: room }]}
        contentContainerStyle={styles.rows}
      >
        {options.map((o, i) => (
          <RowPressable
            key={o.id}
            onPress={() => pick(o.name)}
            accessibilityRole="button"
            accessibilityLabel={t("mobile.channelRef.a11y", { name: o.name })}
            style={styles.row}
          >
            {i > 0 ? <View style={[styles.divider, { backgroundColor: c.line2 }]} /> : null}
            <Icon name={o.visibility === "private" ? "lock" : "hash"} size={MARK} color={c.muted} />
            <View style={styles.tx}>
              <Text variant="body" numberOfLines={1} style={styles.name}>
                #{o.name}
              </Text>
              {o.topic || !o.isMember ? (
                <Text variant="footnote" tone="muted" numberOfLines={1}>
                  {[o.topic, o.isMember ? null : t("mobile.channelRef.notMember")].filter(Boolean).join(" · ")}
                </Text>
              ) : null}
            </View>
          </RowPressable>
        ))}
        {sessions.map((s, i) => {
          const first = s.app.name !== sessions[i - 1]?.app.name;
          return (
            <Fragment key={`${s.connectionId}:${s.id}`}>
              {first ? (
                <Text variant="caption" style={[styles.heading, { color: c.faint }]}>
                  {t("coding.session.mine", { app: s.app.name })}
                </Text>
              ) : null}
              <RowPressable
                onPress={() => pick(s.handle)}
                accessibilityRole="button"
                accessibilityLabel={[s.title, s.project, t(codingStateKeys[s.state])].filter(Boolean).join(", ")}
                style={styles.row}
              >
                {first ? null : <View style={[styles.divider, { backgroundColor: c.line2 }]} />}
                <View style={styles.app}>
                  <SessionLogo app={s.app} />
                </View>
                <View style={styles.tx}>
                  <Text variant="body" numberOfLines={1} style={styles.name}>
                    {s.title}
                  </Text>
                  <Text variant="footnote" tone="muted" numberOfLines={1}>
                    {[s.project, t(codingStateKeys[s.state])].filter(Boolean).join(" · ")}
                  </Text>
                </View>
              </RowPressable>
            </Fragment>
          );
        })}
      </ScrollView>
    </Animated.View>
  );
}

/** The card comes in as the keys bring it and goes as they take it away: built once, never while it redraws. */
const CARD_IN = FadeInDown.duration(160);
const CARD_OUT = FadeOut.duration(100);
/** The part of the screen it may take: a phone's header, composer and keyboard have the rest. */
const ROOM = 0.34;
/** A row's inset, its mark and the gap to the name: the hairline above starts where the name does. */
const INSET = 16;
const MARK = 18;
const GAP = 12;

const styles = StyleSheet.create({
  card: { marginHorizontal: 2, marginBottom: 8, borderRadius: 20, overflow: "hidden" },
  list: { flexGrow: 0 },
  rows: { paddingVertical: 4 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: GAP,
    paddingVertical: 8,
    paddingHorizontal: INSET,
    minHeight: OPTION_ROW.height,
  },
  divider: { position: "absolute", top: 0, left: INSET + MARK + GAP, right: 0, height: StyleSheet.hairlineWidth },
  heading: { paddingTop: 8, paddingHorizontal: INSET, paddingBottom: 4, fontWeight: "600" },
  app: { width: MARK, alignItems: "center" },
  tx: { flex: 1, minWidth: 0 },
  name: { fontWeight: "600" },
});
