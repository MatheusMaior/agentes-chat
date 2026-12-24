import { formatTokensShort } from "@agenteschat/client/lib/format";
import { breaksAfterAt } from "@agenteschat/client/lib/text";
import {
  type LimitBarSegment,
  limitSegments,
  limitState,
  type OverviewSource,
  sourceLine,
  sourceState,
  sourceSubline,
} from "@agenteschat/client/lib/usage-overview";
import { PLAN_TONE } from "@agenteschat/ui/plan-state";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { Disclosure, Icon, ProviderLogo, RowPressable, Text, TOUCH, useTheme } from "@/ui";
import { useColors } from "../shared/hooks";

/** A source's mark: its maker's logo (off once removed or signed out), or the key for the API. */
export function SourceLogo({ source: s, size = "sm" }: { source: OverviewSource; size?: "xs" | "sm" | "row" }) {
  const c = useColors();
  if (s.type === "api") return <Icon name="key" size={size === "xs" ? 16 : 20} color={c.muted} />;
  return (
    <ProviderLogo
      id={s.account?.provider ?? s.account?.kind ?? s.kind ?? "claude_code"}
      size={size}
      off={s.removed || Boolean(s.account?.signedOut)}
    />
  );
}

/** One limit of an account now: what is left of it, the time left until it renews marked, and its words. */
export function LimitLine({
  left,
  pace,
  level,
  text,
  end,
}: Pick<LimitBarSegment, "left" | "pace" | "level"> & {
  text: string;
  /** At the line's end: how long until it renews. */
  end?: string | null;
}) {
  const { colors: c } = useTheme();
  const tone = level === "ok" ? c.muted : c[PLAN_TONE[level]];
  return (
    <View style={styles.limit}>
      {left !== null ? (
        <View style={[styles.track, { backgroundColor: c.plate }]}>
          <View style={[styles.left, { width: `${left}%`, backgroundColor: level === "ok" ? c.ink2 : tone }]} />
          {pace !== null ? <View style={[styles.pace, { left: `${pace}%`, backgroundColor: c.ink }]} /> : null}
        </View>
      ) : null}
      <View style={styles.limitWords}>
        <Text variant="caption" style={[styles.tabular, styles.grow, { color: tone }]}>
          {text}
        </Text>
        {end ? (
          <Text variant="caption" tone="muted" style={styles.tabular}>
            {end}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

/**
 * Every account by its share of the period and with its limits now, then the ones the period didn't use, under their
 * own heading (the web's list by account). Each opens its own view.
 */
export function AccountRows({
  sources,
  total,
  onPick,
}: {
  sources: OverviewSource[];
  total: number;
  onPick: (key: string) => void;
}) {
  const { t } = useTranslation();
  const used = sources.filter((s) => s.tokens > 0);
  const idle = sources.filter((s) => s.tokens === 0);
  return (
    <View style={styles.list}>
      {used.map((s) => (
        <AccountRow key={s.key} source={s} total={total} onPick={onPick} />
      ))}
      {idle.length > 0 && used.length > 0 ? (
        <Text variant="footnote" tone="muted" style={styles.bold} accessibilityRole="header">
          {`${t("usageOverview.notUsed")} · ${idle.length}`}
        </Text>
      ) : null}
      {idle.map((s) => (
        <AccountRow key={s.key} source={s} total={total} onPick={onPick} />
      ))}
    </View>
  );
}

/** Its logo, name and tokens on one line, then what it is, its limits now, and its part of the period in words. */
function AccountRow({
  source: s,
  total,
  onPick,
}: {
  source: OverviewSource;
  total: number;
  onPick: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const locale = i18n.language;
  // Its limits as bars, what they can't say in words under them; with none known, where it stands in words.
  const limits = limitSegments(t, locale, s);
  const state = limits.length > 0 ? limitState(t, locale, s) : sourceState(t, locale, s);
  const sub = sourceSubline(t, s);
  const tokens = s.tokens > 0 ? formatTokensShort(t, locale, s.tokens) : null;
  const line = tokens ? sourceLine(t, locale, s, total) : null;
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={[s.name, tokens, sub, ...limits.map((l) => l.label), state?.text, line]
        .filter(Boolean)
        .join(", ")}
      onPress={() => onPick(s.key)}
      style={styles.row}
    >
      <View style={styles.head}>
        <SourceLogo source={s} size="xs" />
        <Text variant="subhead" tone="ink" style={[styles.bold, styles.grow]}>
          {breaksAfterAt(s.name)}
        </Text>
        {tokens ? (
          <Text variant="subhead" tone="ink" style={[styles.bold, styles.tabular]}>
            {tokens}
          </Text>
        ) : null}
        <Disclosure />
      </View>
      {sub ? (
        <Text variant="footnote" tone="muted">
          {sub}
        </Text>
      ) : null}
      {limits.map((l) => (
        <LimitLine
          key={l.key}
          left={l.left}
          pace={l.pace}
          level={l.level}
          text={`${l.name}: ${l.amount}`}
          end={l.renews ? t("usageOverview.bar.renews", { time: l.renews }) : null}
        />
      ))}
      {state ? (
        <Text
          variant="footnote"
          style={[styles.tabular, { color: state.level === "ok" ? c.muted : c[PLAN_TONE[state.level]] }]}
        >
          {state.text}
        </Text>
      ) : null}
      {line ? (
        <Text variant="footnote" tone="muted" style={styles.tabular}>
          {line}
        </Text>
      ) : null}
    </RowPressable>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  list: { gap: 16 },
  row: { gap: 4, minHeight: TOUCH, justifyContent: "center" },
  head: { flexDirection: "row", alignItems: "center", gap: 12 },
  limit: { gap: 4, marginTop: 4 },
  track: { height: 4, borderRadius: 2 },
  left: { position: "absolute", top: 0, bottom: 0, left: 0, borderRadius: 2 },
  pace: { position: "absolute", top: -2, bottom: -2, width: 2, transform: [{ translateX: -1 }] },
  limitWords: { flexDirection: "row", alignItems: "baseline", gap: 12 },
});
