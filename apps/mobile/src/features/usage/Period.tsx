import type { UsageOverview } from "@agenteschat/client";
import { formatTokensShort } from "@agenteschat/client/lib/format";
import type { OverviewSource } from "@agenteschat/client/lib/usage-overview";
import {
  compareLine,
  dayName,
  dayParts,
  periodTitle,
  tokensIn,
  type UsageBy,
  type UsageCut,
  type UsageCuts,
  usageCuts,
} from "@agenteschat/client/lib/usage-parts";
import { DOT_DROP } from "@agenteschat/ui/usage/pen";
import { type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { fonts, Segmented, Text, textLineOf, useFontScale } from "@/ui";
import { CutList } from "./CutList";
import { type CutTones, useCutTones } from "./cut-tones";
import { DayChart, useDayPlan } from "./DayChart";
import { dotPieces, dotSize } from "./logic";
import { openAgentUsage, Swatch, UsageCard } from "./parts";
import { TokenKinds, UsageFacts, WeekHours } from "./UsageBlocks";

const DAYS_LABEL = {
  agents: "usageOverview.days.byAgent",
  models: "usageOverview.days.label",
  accounts: "usageOverview.days.byAccount",
} as const satisfies Record<UsageBy, string>;

/** How many parts a day names in the number's place. */
const DAY_PARTS = 3;

/**
 * The period, as the web's (ADR 0296, addendum of 2026-12-23): its number, its days and who used them, by agent, by
 * model or by account, a tap leaving one of them alone on the page; then its numbers, its hours and what the tokens
 * were.
 */
export function Period({
  view,
  sources,
  onAccount,
  aside = null,
}: {
  view: UsageOverview;
  /** Every account; none in one account's view. */
  sources: OverviewSource[];
  onAccount: (key: string) => void;
  /** At the end of the number's first line: what to do with the whole period. */
  aside?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const ways = useMemo(
    () =>
      (["agents", "models", "accounts"] as const).filter((by) =>
        by === "agents" ? view.agents.length > 0 : by === "models" ? view.models.length > 0 : sources.length > 0,
      ),
    [view, sources],
  );
  const [picked, setBy] = useState<UsageBy>("agents");
  const by = ways.includes(picked) ? picked : (ways[0] ?? "agents");
  const [pinned, setPinned] = useState<string | null>(null);
  const cuts = useMemo(() => usageCuts(t, locale, view, sources, by), [t, locale, view, sources, by]);
  const tones = useCutTones(cuts);
  const cut = cuts.shown.find((c) => c.key === pinned) ?? null;
  const tone = cut && tones.alone(cut.key);
  const chart = useDayPlan(view);
  const { first, hot, plan } = chart;
  const day = hot === null ? null : dayWords(locale, view, cuts, cut, hot);
  const tokens = (n: number) => formatTokensShort(t, locale, n);
  return (
    <>
      <UsageCard>
        <Say view={view} cut={cut} first={first} day={day} tones={tones} profile={by === "agents"} aside={aside} />
        <DayChart
          view={view}
          chart={chart}
          cuts={cuts}
          tones={tones}
          focus={cut && tone ? { cut, tone } : null}
          label={t(DAYS_LABEL[by])}
          reading={
            day
              ? [`${day.title}: ${tokens(day.tokens)}`, ...day.parts.map((p) => `${p.name} ${tokens(p.tokens)}`)].join(
                  ", ",
                )
              : undefined
          }
        />
        {first && plan.unit > 0 ? (
          <Text variant="small" tone="muted">
            {t("usageOverview.first.note", { tokens: tokens(plan.unit) })}
          </Text>
        ) : null}
        {ways.length > 1 ? (
          <Segmented
            wide
            value={by}
            onChange={(key) => {
              setPinned(null);
              setBy(key as UsageBy);
            }}
            items={ways.map((key) => ({ key, label: t(`usageOverview.by.${key}`) }))}
          />
        ) : null}
        <CutList
          view={view}
          cuts={cuts}
          tones={tones}
          sources={sources}
          pinned={cut?.key ?? null}
          onPin={setPinned}
          onAccount={onAccount}
        />
      </UsageCard>
      {first ? null : (
        <>
          <UsageFacts view={view} cut={cut} />
          <WeekHours view={view} cut={cut} tone={tone} />
          <TokenKinds view={view} cut={cut} tone={tone} />
        </>
      )}
    </>
  );
}

interface DayWords {
  title: string;
  tokens: number;
  parts: ReturnType<typeof dayParts>;
}

/** The day under the finger in the number's place: its name, its tokens (of the one alone, its own) and who used it. */
function dayWords(locale: string, view: UsageOverview, cuts: UsageCuts, cut: UsageCut | null, i: number): DayWords {
  const day = view.days[i];
  const total = Object.values(day?.tokens ?? {}).reduce((a, b) => a + b, 0);
  return {
    title: day ? dayName(locale, day.date) : "",
    tokens: cut ? (cut.days[i] ?? 0) : total,
    parts: dayParts(cuts, i, cuts.shown.length + 1)
      .filter((p) => !cut || p.key === cut.key)
      .slice(0, DAY_PARTS),
  };
}

/** The period's number, of the one alone on the page, or of the day under the finger. */
function Say({
  view,
  cut,
  first,
  day,
  tones,
  profile,
  aside,
}: {
  view: UsageOverview;
  cut: UsageCut | null;
  first: boolean;
  day: DayWords | null;
  tones: CutTones;
  /** The one alone has a usage page of its own. */
  profile: boolean;
  aside: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [width, setWidth] = useState(0);
  // As tall as it has been: a day's words, or a part's, never move the chart under the finger.
  const [tallest, setTallest] = useState(0);
  const line = textLineOf("small", useFontScale()).height;
  const { tokens, responses } = cut ?? view;
  const compared = first ? null : compareLine(t, locale, view, cut);
  const title = day?.title ?? (cut ? cut.name : first ? t("usageOverview.first.title") : periodTitle(t, locale, view));
  return (
    <View style={{ minHeight: tallest }}>
      <View
        onLayout={(e) => {
          const box = e.nativeEvent.layout;
          setWidth(Math.floor(box.width));
          setTallest((old) => Math.max(old, Math.ceil(box.height)));
        }}
      >
        <View style={styles.head}>
          <Text variant="small" tone="muted" style={styles.grow}>
            {title}
          </Text>
          {aside}
        </View>
        <DotNumber words={formatTokensShort(t, locale, day ? day.tokens : tokens)} width={width} />
        <View style={{ minHeight: line * 2 }}>
          {day ? (
            <View style={styles.parts}>
              {day.parts.map((p) => (
                <View key={p.key} style={styles.part}>
                  <Swatch color={tones.page.get(p.key) ?? tones.rest} />
                  <Text variant="small" tone="ink2" style={[styles.tabular, styles.shrink]}>
                    {`${p.name} ${formatTokensShort(t, locale, p.tokens)}`}
                  </Text>
                </View>
              ))}
            </View>
          ) : (
            <>
              <Text variant="small" tone="ink" style={styles.bold}>
                {tokensIn(t, locale, responses)}
              </Text>
              {compared ? (
                <Text variant="small" tone="muted">
                  {compared}
                  {cut && profile ? <Details onPress={() => openAgentUsage(cut.key)} /> : null}
                </Text>
              ) : null}
            </>
          )}
        </View>
      </View>
    </View>
  );
}

function Details({ onPress }: { onPress: () => void }): ReactNode {
  const { t } = useTranslation();
  return (
    <>
      {"  "}
      <Text variant="small" tone="ink" style={styles.link} onPress={onPress} accessibilityRole="link">
        {t("usageOverview.details")}
      </Text>
    </>
  );
}

/** A number in the dot face, its full stop a point on the line (`DOT_DROP`): the face's own reads as a plus. */
function DotNumber({ words, width }: { words: string; width: number }) {
  const size = dotSize(words, width, useFontScale());
  const face = { fontFamily: fonts.dot, fontSize: size, lineHeight: Math.round(size * 1.15) };
  return (
    <View accessible accessibilityLabel={words} style={[styles.number, { opacity: width > 0 ? 1 : 0 }]}>
      {dotPieces(words).map((piece, i) => (
        <Text
          // biome-ignore lint/suspicious/noArrayIndexKey: the number's pieces, in order
          key={i}
          tone="ink"
          allowFontScaling={false}
          style={[styles.dot, face, piece.point && { transform: [{ translateY: size * DOT_DROP }] }]}
        >
          {piece.point ? "·" : piece.text}
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  bold: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  shrink: { flexShrink: 1 },
  grow: { flex: 1, minWidth: 0 },
  head: { flexDirection: "row", alignItems: "center", gap: 8 },
  link: { fontWeight: "600" },
  number: { flexDirection: "row" },
  dot: { includeFontPadding: false },
  parts: { flexDirection: "row", flexWrap: "wrap", columnGap: 12 },
  part: { flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "100%" },
});
