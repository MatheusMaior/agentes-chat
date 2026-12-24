import type { UsageOutlook, UsageOverview, UsageOverviewPeriod } from "@agenteschat/client";
import { formatPercent, formatTokensShort } from "@agenteschat/client/lib/format";
import { can } from "@agenteschat/client/lib/permissions";
import { USAGE_PERIODS } from "@agenteschat/client/lib/person-usage";
import { accountName, notSharedText, splitUsage } from "@agenteschat/client/lib/plan-usage";
import { breaksAfterAt } from "@agenteschat/client/lib/text";
import {
  accountLine,
  accountLost,
  accountSubline,
  apiPace,
  barParts,
  burnAxis,
  burnBars,
  burnLabels,
  cacheShare,
  costLine,
  limitFrom,
  OTHER_MODELS,
  type OverviewList,
  type OverviewPart,
  type OverviewSource,
  outlookSource,
  outlookWords,
  overviewAccounts,
  overviewDays,
  overviewLists,
  overviewMatches,
  overviewSources,
  partLine,
  sourceLine,
  sourceNote,
  sourcePickLine,
  sourceSeries,
  sourceState,
  sourceSubline,
  totalLine,
  totalUnit,
  usdText,
  whoElse,
  whoUsed,
} from "@agenteschat/client/lib/usage-overview";
import { PLAN_TONE } from "@agenteschat/ui/plan-state";
import {
  areaCells,
  areaClip,
  chartAreaTones,
  chartInk,
  chartSlices,
  lineTops,
  nearestPoint,
  smoothPath,
} from "@agenteschat/ui/sky/chart";
import { mix } from "@agenteschat/ui/sky/math";
import {
  Canvas,
  DashPathEffect,
  Group,
  LinearGradient,
  Path,
  Rect,
  rect,
  rrect,
  Skia,
  vec,
} from "@shopify/react-native-skia";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { StyleSheet, View } from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import { useOrg } from "@/providers/org";
import {
  Button,
  ChartAxis,
  Disclosure,
  EmptyState,
  GroupedList,
  GroupedRow,
  Icon,
  LineIcon,
  Notice,
  ProviderLogo,
  Refreshing,
  RowPressable,
  SearchField,
  SHEET_X,
  Sheet,
  SheetBar,
  Text,
  TOUCH,
  useFontScale,
  useTheme,
} from "@/ui";
import { useContentWidth } from "@/ui/pane";
import { openConnectAi } from "../ai/NoAiCard";
import { CellImage } from "../dashboards/cell-image";
import { AgentFace } from "../shared/Face";
import { NoResults } from "../shared/FirstUse";
import { useColors, useDirectory } from "../shared/hooks";
import { agentLook } from "../shared/logic";
import { pickOne } from "../shared/PickerSheet";
import { useChartCursor } from "./charts";
import { ALL_ACCOUNTS, agentTones, compactUsage, outlookReading, overviewShown } from "./logic";
import { Meter, openAgentUsage, PlanMeter, Swatch, UsageCard } from "./parts";
import { UsageDays } from "./UsageDays";

/*
 * Uso's overview on the phone (ADR 0296), as the web's `UsageOverview`: every account or one, and a period, picked at
 * its top. Every account: whether the agents' AI lasts until it renews, then how much was used, by day and account,
 * each account with its share and where it stands now (a tap opens its own view), by model, by agent and by kind of
 * token. One account (addendum of 2026-12-14): its window so far and at this pace, its limits now, and its own use. A
 * server that lists no sources yet gets the overview as it was. The words are the shared
 * `@agenteschat/client/lib/usage-overview`.
 */

const BURN_H = 140;
/** The chart's top, over the limit, so a line reaching it still shows above it (percent). */
const CEIL = 112;
const PAD_TOP = 16;
/** Where the limit's line runs. */
const burnY = (p: number) => PAD_TOP + (1 - Math.min(p, CEIL) / CEIL) * (BURN_H - PAD_TOP - 4);
const LIMIT_Y = burnY(100);
/** A bar under the line takes about half its day (or week), 40 points wide at most (the web's). */
const BAR_SHARE = 0.56;
const BAR_MAX = 40;
const DAY_MS = 86_400_000;

/**
 * Each agent's tone where a chart or a bar tells them apart (the web's `useAgentTones`), for `ids` biggest first: its
 * colour, and a further shade of it for the next agents of one colour, so the biggest keeps its own.
 */
function useAgentTones(ids: readonly string[]) {
  const dir = useDirectory();
  const { scheme } = useTheme();
  const key = ids.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the ids it is made of.
  return useMemo(() => {
    const tones = agentTones(
      ids.map((id) => agentLook(dir.anyAgent(id)).color),
      scheme === "dark",
    );
    return new Map(ids.map((id, i) => [id, tones[i] ?? ""]));
  }, [key, dir, scheme]);
}

/**
 * The choices (every account or one, and the period), then the view they make: every account's, one account's own,
 * or, from a server that lists no sources yet, the overview as it was. One card each.
 */
export function UsageOverviewCards({
  view,
  busy,
  period,
  onPeriod,
  account,
  onAccount,
}: {
  view: UsageOverview;
  /** The last view's numbers stand in while the next period's or account's load. */
  busy: boolean;
  period: UsageOverviewPeriod;
  onPeriod: (p: UsageOverviewPeriod) => void;
  account: string | null;
  /** Every account (null) or one; `top`: picked down the page, whose view then starts at the page's top. */
  onAccount: (key: string | null, top?: boolean) => void;
}) {
  const { t } = useTranslation();
  const sources = useMemo(() => overviewSources(t, view.sources ?? []), [t, view.sources]);
  // An account that is gone (removed since it was picked) shows every account again.
  const lost = accountLost(account, view, busy, sources);
  useEffect(() => {
    if (lost) onAccount(null);
  }, [lost, onAccount]);
  const shown = overviewShown(view, sources);
  const note = shown.mode === "account" && !view.outlook ? sourceNote(t, shown.source) : null;
  const limits = shown.mode === "account" && shown.source.account ? shown.source.usage : null;
  // The day chart's cursor and the models' focus start over with another period or account.
  const used = `${view.period}:${view.from}:${view.account ?? ""}`;
  const open = (key: string) => onAccount(key, true);
  return (
    <>
      <Choices sources={sources} account={account} onAccount={onAccount} period={period} onPeriod={onPeriod} />
      <Refreshing busy={busy} label={t("common.loading")}>
        <View style={styles.body}>
          {shown.mode === "account" ? (
            <>
              {view.outlook ? <OutlookCard outlook={view.outlook} plans={1} chart /> : null}
              {note ? (
                <Notice icon="info">
                  <Text variant="small" tone="ink2">
                    {note}
                  </Text>
                </Notice>
              ) : null}
              {limits ? (
                <UsageCard icon="clock" title={t("usageOverview.limits")}>
                  <PlanMeter usage={limits} />
                </UsageCard>
              ) : null}
              <UsedCard key={used} view={view} />
            </>
          ) : shown.mode === "all" ? (
            <>
              {view.outlook ? (
                <OutlookCard
                  outlook={view.outlook}
                  plans={1 + view.accounts.length}
                  onDetails={((key) => (key ? () => open(key) : undefined))(outlookSource(view))}
                />
              ) : null}
              <UsedCard key={used} view={view} sources={sources} onPick={open} />
            </>
          ) : (
            <>
              {view.outlook ? <OutlookCard outlook={view.outlook} plans={1 + view.accounts.length} chart /> : null}
              {view.accounts.length > 0 || view.api ? <OtherAccounts view={view} /> : null}
              <UsedCard key={used} view={view} />
            </>
          )}
        </View>
      </Refreshing>
    </>
  );
}

/**
 * The web's toolbar as a phone's list: every account or one (its logo by its name), and the period, each picked in the
 * app's picker. Every account only once the server lists them.
 */
function Choices({
  sources,
  account,
  onAccount,
  period,
  onPeriod,
}: {
  sources: OverviewSource[];
  account: string | null;
  onAccount: (key: string | null) => void;
  period: UsageOverviewPeriod;
  onPeriod: (p: UsageOverviewPeriod) => void;
}) {
  const { t } = useTranslation();
  const picked = account === null ? null : (sources.find((s) => s.key === account) ?? null);
  const pickAccount = () =>
    void pickOne({
      title: t("usageOverview.pick.label"),
      value: account ?? ALL_ACCOUNTS,
      options: [
        { key: ALL_ACCOUNTS, label: t("usageOverview.pick.all"), leading: { kind: "icon", name: "apps" } },
        ...sources.map((s) => ({
          key: s.key,
          label: s.name,
          labelLines: 0,
          sub: sourcePickLine(s) ?? undefined,
          subLines: 0,
          leading:
            s.type === "api"
              ? ({ kind: "icon", name: "key" } as const)
              : ({ kind: "node", node: <SourceLogo source={s} size="row" /> } as const),
        })),
      ],
    }).then((key) => {
      if (key !== null) onAccount(key === ALL_ACCOUNTS ? null : key);
    });
  const pickPeriod = () =>
    void pickOne({
      title: t("peopleUsage.periodLabel"),
      value: period,
      options: USAGE_PERIODS.map((p) => ({ key: p, label: t(`peopleUsage.period.${p}`) })),
    }).then((key) => {
      if (key) onPeriod(key as UsageOverviewPeriod);
    });
  return (
    <GroupedList>
      {sources.length > 0 ? (
        <GroupedRow
          label={t("usageOverview.pick.label")}
          value={picked?.name ?? t("usageOverview.pick.all")}
          {...(picked ? { valueLeading: <SourceLogo source={picked} size="xs" /> } : {})}
          wholeValue
          menu
          onPress={pickAccount}
        />
      ) : null}
      <GroupedRow
        label={t("peopleUsage.periodLabel")}
        value={t(`peopleUsage.period.${period}`)}
        menu
        onPress={pickPeriod}
      />
    </GroupedList>
  );
}

/** A source's mark: its maker's logo (off once removed or signed out), or the key for the API. */
function SourceLogo({ source: s, size }: { source: OverviewSource; size: "xs" | "row" }) {
  const c = useColors();
  if (s.type === "api") return <Icon name="key" size={16} color={c.muted} />;
  return (
    <ProviderLogo
      id={s.account?.provider ?? s.account?.kind ?? s.kind ?? "claude_code"}
      size={size}
      off={s.removed || Boolean(s.account?.signedOut)}
    />
  );
}

/**
 * The answer: where the AI stands and why. With `chart` (one account's view), its window drawn so far and at this
 * pace; else `onDetails` opens the view of the account it speaks of.
 */
function OutlookCard({
  outlook,
  plans,
  chart = false,
  onDetails,
}: {
  outlook: UsageOutlook;
  /** How many plan accounts the agents think with now ("Os planos aguentam" for more than one). */
  plans: number;
  chart?: boolean;
  onDetails?: (() => void) | undefined;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const c = useColors();
  const words = outlookWords(t, i18n.language, outlook, plans);
  const connects =
    words.short && outlook.kind === "plan" && (can(org, "manage_credentials") || can(org, "create_agents"));
  return (
    <UsageCard>
      <View style={styles.answer}>
        <Text variant="footnote" style={[styles.bold, { color: words.at ? c.danger : words.short ? c.warn : c.ok }]}>
          {words.state}
        </Text>
        <Text variant="title3" tone="ink" accessibilityRole="header">
          {words.verdict}
        </Text>
        {words.why.length > 0 ? (
          <Text variant="small" tone="muted">
            {words.why.join(" ")}
          </Text>
        ) : null}
        {/* Ver detalhes under the words, as every toggle like it; beside Conectar while both fit. */}
        {connects || onDetails ? (
          <View style={styles.acts}>
            {connects ? (
              <Button
                variant="secondary"
                size="sm"
                icon="plus"
                label={t("usageOverview.connect")}
                onPress={() => openConnectAi({ add: "1" })}
              />
            ) : null}
            {onDetails ? (
              <Button variant="text" size="sm" label={t("usageOverview.details")} onPress={onDetails} />
            ) : null}
          </View>
        ) : null}
      </View>
      {chart ? <BurnChart key={outlook.start} outlook={outlook} /> : null}
    </UsageCard>
  );
}

/**
 * The window so far (its line over a bar a day, or a week, split by agent; the dithered area under the line while no
 * one's use is known), on at this pace (dashed) to the limit or to when it renews.
 */
function BurnChart({ outlook }: { outlook: UsageOutlook }) {
  const { t, i18n } = useTranslation();
  const { scheme } = useTheme();
  const c = useColors();
  const dark = scheme === "dark";
  const [width, setWidth] = useState(0);
  const start = Date.parse(outlook.start);
  const end = Date.parse(outlook.end);
  const span = Math.max(1, end - start);
  // Keep the endpoint squares whole at either end of the time axis.
  const x = (at: number) => 4 + ((at - start) / span) * (width - 8);
  const points = useMemo(
    () =>
      width > 10
        ? outlook.points.map((p): [number, number] => [
            4 + ((Date.parse(p.at) - start) / span) * (width - 8),
            burnY(p.percent),
          ])
        : [],
    [outlook.points, start, span, width],
  );
  const stroke = useMemo(() => (points.length > 1 ? Skia.Path.MakeFromSVGString(smoothPath(points)) : null), [points]);
  const clip = useMemo(
    () => (points.length > 1 ? Skia.Path.MakeFromSVGString(areaClip(points, width, BURN_H)) : null),
    [points, width],
  );
  const area = useMemo(
    () => (points.length > 1 ? areaCells(width, BURN_H, lineTops(points, width)) : new Uint8Array(0)),
    [points, width],
  );
  const [near, far] = chartAreaTones("sky", dark);
  const tones = useMemo(() => [null, near, far], [near, far]);
  const bars = useMemo(() => burnBars(outlook), [outlook]);
  const agentTone = useAgentTones((outlook.parts ?? []).map((p) => p.agentId));
  const ink = chartInk("sky", dark);
  const now = points.at(-1);
  const full = outlook.full ? Date.parse(outlook.full) : null;
  const labels = burnLabels(t, i18n.language, outlook);
  // At the limit nothing goes on at a pace: the red stretch says until when, the key when it renews.
  const ahead: [number, number] | null = labels.atLimit
    ? null
    : full !== null
      ? [x(full), LIMIT_Y]
      : [x(end), burnY(outlook.ends)];
  const short = full !== null;
  // Straight lines as SVG path text: Skia parses them, nothing to build.
  const dashed = now && ahead ? `M${now[0]},${now[1]} L${ahead[0]},${ahead[1]}` : null;
  const limit = `M0,${LIMIT_Y} L${width},${LIMIT_Y}`;
  const axis = burnAxis(i18n.language, outlook);
  const stop = limitFrom(outlook);
  const stopX = stop !== null ? Math.max(0, Math.min(width, x(stop))) : null;
  const name = outlook.account ? accountName(t, outlook.account) : null;
  const cursor = useChartCursor(points.length, (px) => (points.length ? nearestPoint(points, px) : null));
  const on = cursor.index !== null ? points[cursor.index] : undefined;
  const sample = cursor.index !== null ? outlook.points[cursor.index] : undefined;
  const reading = sample ? outlookReading(i18n.language, outlook, sample) : null;
  // A point closes the hour (the API's day) before it: its bar is that one's, the others fade while the finger is on.
  const hot = sample ? bars.find((b) => b.from <= Date.parse(sample.at) - 1 && Date.parse(sample.at) - 1 < b.to) : null;
  const barWidth = Math.min(BAR_MAX, ((width - 8) * (bars[0]?.span === "week" ? 7 : 1) * DAY_MS * BAR_SHARE) / span);
  const forecast = short ? c.danger : c.ink2;
  const ticks = axis.labels.map((l) => ({ label: l.label, x: x(l.at), today: l.today }));
  return (
    <View>
      {/* The two labels can coincide on the plot, especially just before a renewal. Let them wrap in a key. */}
      <View style={styles.key} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <View style={styles.keyItem}>
          <Swatch color={ink} />
          <Text variant="caption" tone="ink" style={[styles.bold, styles.tabular, styles.shrink]}>
            {reading ?? labels.now}
          </Text>
        </View>
        {!reading ? (
          <View style={styles.keyItem}>
            <Swatch color={forecast} />
            <Text variant="caption" style={[styles.bold, styles.tabular, styles.shrink, { color: forecast }]}>
              {labels.end}
            </Text>
          </View>
        ) : null}
      </View>
      <GestureDetector gesture={cursor.gesture}>
        <View
          {...cursor.controls}
          accessibilityLabel={name ? t("usageOverview.chart.label", { name }) : t("usageOverview.chart.apiLabel")}
          accessibilityValue={{ text: reading ?? `${labels.now}, ${labels.limit}, ${labels.end}` }}
          onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}
          style={{ height: BURN_H }}
        >
          {width > 10 && now && stroke ? (
            <Canvas style={{ width, height: BURN_H }}>
              {stopX !== null ? (
                <Rect x={stopX} y={PAD_TOP} width={width - stopX} height={BURN_H - PAD_TOP} color={`${c.danger}17`} />
              ) : null}
              {axis.lines.map((at) => (
                <Rect key={at} x={Math.round(x(at))} y={PAD_TOP} width={1} height={BURN_H - PAD_TOP} color={c.line} />
              ))}
              <Rect x={0} y={BURN_H - 1} width={width} height={1} color={c.line} />
              {bars.length === 0 ? (
                <Group clip={clip ?? undefined}>
                  <CellImage cells={area} cols={width} rows={BURN_H} tones={tones} />
                </Group>
              ) : (
                bars.map((bar) => {
                  if (bar.total <= 0) return null;
                  const left = x(Math.max(bar.from, start));
                  const right = x(Math.min(bar.to, end));
                  const w = Math.max(2, Math.min(barWidth, right - left - 4));
                  const h = Math.max(2, burnY(0) - burnY(bar.total));
                  const at = (left + right - w) / 2;
                  const foot = BURN_H - 1;
                  const pieces = [
                    ...bar.parts.map((p) => ({ key: p.agentId, value: p.percent, tone: agentTone.get(p.agentId) })),
                    ...(bar.others > 0 ? [{ key: "", value: bar.others, tone: c.faint }] : []),
                  ];
                  let top = foot;
                  return (
                    // Rounded at the top only: the corners below fall under the plot's edge.
                    <Group
                      key={bar.from}
                      clip={rrect(rect(at, foot - h, w, h + 4), 3, 3)}
                      opacity={hot && hot !== bar ? 0.45 : 1}
                    >
                      {pieces.map((piece, i) => {
                        const tall = (h * piece.value) / bar.total;
                        top -= tall;
                        const tone = piece.tone || c.faint;
                        // In rows like the web's: two of the tone and one lighter, today's lighter still.
                        const light = mix(tone, c.raised, bar.now ? 0.7 : 0.4);
                        const solid = bar.now ? 1 / 3 : 2 / 3;
                        return (
                          <Rect key={piece.key} x={at} y={top} width={w} height={Math.max(0, tall - (i > 0 ? 1 : 0))}>
                            <LinearGradient
                              start={vec(0, foot)}
                              end={vec(0, foot - 3)}
                              colors={[tone, tone, light, light]}
                              positions={[0, solid, solid, 1]}
                              mode="repeat"
                            />
                          </Rect>
                        );
                      })}
                    </Group>
                  );
                })
              )}
              <Path path={limit} color={short ? c.danger : c.faint} style="stroke" strokeWidth={1}>
                <DashPathEffect intervals={[4, 4]} />
              </Path>
              {dashed ? (
                <Path path={dashed} color={c.muted} style="stroke" strokeWidth={1.5} strokeCap="round">
                  <DashPathEffect intervals={[3, 4]} />
                </Path>
              ) : null}
              <Path path={stroke} color={ink} style="stroke" strokeWidth={1.75} strokeCap="round" />
              <Rect x={now[0] - 4} y={now[1] - 4} width={8} height={8} color={ink} />
              {ahead ? <Rect x={ahead[0] - 4} y={ahead[1] - 4} width={8} height={8} color={forecast} /> : null}
              {on ? (
                <>
                  <Rect x={on[0]} y={0} width={1} height={BURN_H} color={c.muted} />
                  <Rect x={on[0] - 6} y={on[1] - 6} width={12} height={12} color={c.raised} />
                  <Rect x={on[0] - 4} y={on[1] - 4} width={8} height={8} color={ink} />
                </>
              ) : null}
            </Canvas>
          ) : null}
          <Text
            variant="caption"
            style={[
              styles.tag,
              { bottom: BURN_H - LIMIT_Y + 4, color: short ? c.danger : c.muted, backgroundColor: c.raised },
            ]}
            aria-hidden
          >
            {labels.limit}
          </Text>
        </View>
      </GestureDetector>
      <ChartAxis width={width} ticks={width > 10 ? ticks : []} gap={4} />
      <WhoUsed parts={outlook.parts} used={outlook.used} titled />
    </View>
  );
}

/** Who used a window so far, as the web shows it: each agent's face, name and part of the limit, the smallest folded. */
function WhoUsed({
  parts,
  used,
  titled = false,
}: {
  parts: UsageOutlook["parts"];
  used: number;
  /** Say what the list is, under the chart; an account's row needs no words over its bar. */
  titled?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const who = whoUsed(parts, used);
  const rest = whoElse(t, i18n.language, who);
  if (who.shown.length === 0) return null;
  const spoken = [
    ...who.shown.map((p) => `${p.name || t("channel.unknownAgent")} ${formatPercent(i18n.language, p.percent)}`),
    ...(rest ? [rest] : []),
  ].join(", ");
  return (
    <View style={styles.who} accessible accessibilityLabel={`${t("usageOverview.parts")}: ${spoken}`}>
      {titled ? (
        <Text variant="footnote" tone="muted">
          {t("usageOverview.parts")}
        </Text>
      ) : null}
      {who.shown.map((p) => (
        <View key={p.agentId} style={styles.whoItem}>
          <AgentFace agentId={p.agentId} size={16} live={false} />
          <Text variant="footnote" tone="ink2">
            {p.name || t("channel.unknownAgent")}
          </Text>
          <Text variant="footnote" tone="ink" style={[styles.bold, styles.tabular]}>
            {formatPercent(i18n.language, p.percent)}
          </Text>
        </View>
      ))}
      {rest ? (
        <Text variant="footnote" tone="muted">
          {rest}
        </Text>
      ) : null}
    </View>
  );
}

/**
 * The accounts agents think with now, then the API, then the ones no agent thinks with now under their own heading,
 * as the web lists them: each with its plan and who thinks with it, its meter and who used the window its bar shows.
 */
function OtherAccounts({ view }: { view: UsageOverview }) {
  const { t } = useTranslation();
  const rows = useMemo(() => overviewAccounts(t, view.accounts), [t, view.accounts]);
  const inUse = rows.filter((r) => r.inUse);
  const idle = rows.filter((r) => !r.inUse);
  const first = inUse.length > 0 || view.api !== null;
  return (
    <UsageCard icon="sparkle" title={t("usageOverview.others")}>
      {first ? (
        <View style={styles.rows}>
          {inUse.map((row) => (
            <AccountRow key={row.account.key} row={row} />
          ))}
          {view.api ? <ApiRow api={view.api} /> : null}
        </View>
      ) : null}
      {idle.length > 0 ? (
        <View style={styles.rows}>
          {first ? (
            <Text variant="footnote" tone="muted" style={styles.bold} accessibilityRole="header">
              {`${t("usageOverview.idle")} · ${idle.length}`}
            </Text>
          ) : null}
          {idle.map((row) => (
            <AccountRow key={row.account.key} row={row} />
          ))}
        </View>
      ) : null}
    </UsageCard>
  );
}

/** An account's mark on its name's first line, its name and what it says under it. */
function AccountHead({ mark, name, sub }: { mark: ReactNode; name: string; sub: string | null }) {
  return (
    <View style={styles.accountHead}>
      <LineIcon variant="subhead" size={16}>
        {mark}
      </LineIcon>
      <View style={styles.grow}>
        <Text variant="subhead" tone="ink" style={styles.bold}>
          {breaksAfterAt(name)}
        </Text>
        {sub ? (
          <Text variant="footnote" tone="muted">
            {sub}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

function AccountRow({ row }: { row: ReturnType<typeof overviewAccounts>[number] }) {
  const { t } = useTranslation();
  const { account, usage } = row;
  const bar = barParts(usage);
  // Its bar split by who used it, in the tones its legend's faces stand for.
  const tones = useAgentTones(whoUsed(bar?.parts, bar?.used ?? 0).shown.map((p) => p.agentId));
  const split = useMemo(
    () =>
      usage &&
      splitUsage(usage, (id) => {
        const tone = tones.get(id) || "#888888";
        return [tone, tone];
      }),
    [usage, tones],
  );
  // As the meter has it (`planLine`): something to show once a window is known, or the plan refused for its limit.
  const shows = usage !== null && (usage.windows.length > 0 || usage.limited === true);
  return (
    <View style={styles.account}>
      <AccountHead
        mark={<ProviderLogo id={account.provider ?? account.kind} size="xs" off={account.signedOut} />}
        name={row.name}
        sub={accountSubline(t, row) || null}
      />
      {shows && split ? (
        <PlanMeter compact usage={split} />
      ) : (
        <Text variant="caption" tone="muted">
          {notSharedText(t, account) ?? t(row.inUse ? "usageViews.noWindows" : "usageViews.unused")}
        </Text>
      )}
      {bar ? <WhoUsed parts={bar.parts} used={bar.used} /> : null}
    </View>
  );
}

function ApiRow({ api }: { api: NonNullable<UsageOverview["api"]> }) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const locale = i18n.language;
  const pace = apiPace(t, locale, api);
  // The month's bar split by who spent it, as its legend shows them; the rest of it plain.
  const shown = whoUsed(api.parts, api.percent).shown;
  const tones = useAgentTones(shown.map((p) => p.agentId));
  const segments = shown.map((p) => {
    const tone = tones.get(p.agentId) || c.ink;
    return { key: p.agentId, value: p.percent, light: tone, deep: tone };
  });
  const spent =
    api.spentUsd !== undefined && api.budgetUsd !== undefined
      ? t("usageOverview.apiSpent", { spent: usdText(locale, api.spentUsd), budget: usdText(locale, api.budgetUsd) })
      : t("usageOverview.apiShare", { percent: formatPercent(locale, api.percent) });
  return (
    <View style={styles.account}>
      <AccountHead
        mark={<Icon name="key" size={16} color={c.muted} />}
        name={t("usageOverview.api")}
        sub={accountLine(t, api.agents)}
      />
      <View style={styles.apiMeter}>
        <Text variant="caption" tone="muted" style={styles.tabular}>
          {pace && !pace.short ? `${spent} · ${pace.text}` : spent}
        </Text>
        <Meter value={Math.min(100, api.percent)} label={t("usageOverview.api")} segments={segments} />
        {pace?.short ? (
          <Text variant="caption" tone="danger" style={styles.bold}>
            {pace.text}
          </Text>
        ) : null}
      </View>
      {(api.parts?.length ?? 0) > 0 ? <WhoUsed parts={api.parts} used={api.percent} /> : null}
    </View>
  );
}

/**
 * Every account by its share of the period, in the chart's tones, with where it stands now; the ones the period didn't
 * use after them, under their own heading (the web's list by account). Each opens its own view.
 */
function SourceList({
  sources,
  total,
  tones,
  onPick,
}: {
  sources: OverviewSource[];
  total: number;
  tones: Map<string, string>;
  onPick: (key: string) => void;
}) {
  const { t } = useTranslation();
  const used = sources.filter((s) => s.tokens > 0);
  const idle = sources.filter((s) => s.tokens === 0);
  return (
    <View style={styles.list}>
      <Text variant="footnote" tone="muted" style={styles.bold} accessibilityRole="header">
        {t("usageOverview.byAccount")}
      </Text>
      {used.map((s) => (
        <SourceRow
          key={s.key}
          source={s}
          total={total}
          tone={tones.get(s.key) ?? tones.get(OTHER_MODELS)}
          onPick={onPick}
        />
      ))}
      {idle.length > 0 && used.length > 0 ? (
        <Text variant="footnote" tone="muted" style={styles.bold} accessibilityRole="header">
          {`${t("usageOverview.notUsed")} · ${idle.length}`}
        </Text>
      ) : null}
      {idle.map((s) => (
        <SourceRow key={s.key} source={s} total={total} onPick={onPick} />
      ))}
    </View>
  );
}

/**
 * An account's row: its tone and logo on its name's line with its tokens, then what it is, where it stands now (in its
 * level's colour) and its share of the period's bar, full width under them (a lead never owns a column).
 */
function SourceRow({
  source: s,
  total,
  tone,
  onPick,
}: {
  source: OverviewSource;
  total: number;
  /** The account's tone in the chart; none for an account the period didn't use. */
  tone?: string | undefined;
  onPick: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const c = useColors();
  const locale = i18n.language;
  const state = sourceState(t, locale, s);
  const sub = sourceSubline(t, s);
  const line = tone ? sourceLine(t, locale, s, total) : null;
  const tokens = tone ? formatTokensShort(t, locale, s.tokens) : null;
  const stateColor = !state || state.level === "ok" ? c.muted : c[PLAN_TONE[state.level]];
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityLabel={[s.name, tokens, sub, state?.text, line].filter(Boolean).join(", ")}
      onPress={() => onPick(s.key)}
      style={styles.source}
    >
      <View style={styles.partHead}>
        <View style={styles.lead}>
          {tone ? <Swatch color={tone} /> : null}
          <SourceLogo source={s} size="xs" />
        </View>
        <Text variant="subhead" tone="ink" style={styles.grow}>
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
      {state ? (
        <Text variant="footnote" style={[styles.tabular, state.level !== "ok" && styles.bold, { color: stateColor }]}>
          {state.text}
        </Text>
      ) : null}
      {tone && line ? (
        <View style={styles.sourceUse}>
          <Meter value={(s.tokens / Math.max(total, s.tokens, 1)) * 100} label={`${s.name}: ${line}`} color={tone} />
          <Text variant="footnote" tone="muted" style={styles.tabular}>
            {line}
          </Text>
        </View>
      ) : null}
    </RowPressable>
  );
}

/**
 * A model's or an agent's row in Uso's lists, as the web draws it (ADR 0296): the lead, the name and the tokens on one
 * line, then its share's bar in its colour and the share in words; rows apart by space.
 */
function PartRow({
  lead,
  name,
  tokens,
  share,
  line,
  color,
  onPress,
  selected,
}: {
  lead: ReactNode;
  name: string;
  tokens: string;
  share: number;
  line: string;
  color: string;
  onPress?: (() => void) | undefined;
  selected?: boolean | undefined;
}) {
  const content = (
    <>
      <View style={styles.partHead}>
        {lead}
        <Text variant="subhead" tone="ink" style={styles.grow}>
          {name}
        </Text>
        <Text variant="subhead" tone="ink" style={[styles.bold, styles.tabular]}>
          {tokens}
        </Text>
        {onPress && selected === undefined ? <Disclosure /> : null}
      </View>
      <View style={styles.partFoot}>
        <View style={styles.grow}>
          <Meter value={share} label={`${name}: ${line}`} color={color} />
        </View>
        <Text variant="footnote" tone="muted" style={styles.tabular}>
          {line}
        </Text>
      </View>
    </>
  );
  if (!onPress) return <View style={styles.part}>{content}</View>;
  return (
    <RowPressable
      accessibilityRole="button"
      accessibilityState={{ selected }}
      accessibilityLabel={`${name}: ${tokens}, ${line}`}
      hold={selected === undefined}
      onPress={onPress}
      style={styles.part}
    >
      {content}
    </RowPressable>
  );
}

/** The full list lives only while its sheet is on screen, including while it slides away. */
function Breakdown({
  list,
  view,
  tones,
  focus,
  onFocus,
}: {
  list: OverviewList;
  view: UsageOverview;
  /** Each row's tone (the chart's, or the agent's); none: models drawn in ink, no swatch (the chart is by account). */
  tones?: Map<string, string> | undefined;
  focus?: string | null;
  onFocus?: (key: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<string | null>(null);
  const pendingAgent = useRef<string | null>(null);
  const more = list.all.length > list.rows.length;
  const { searchable, rows } = overviewMatches(list, query ?? "");
  const tokens = (n: number) => formatTokensShort(t, i18n.language, n);
  const close = () => setOpen(false);
  const pickAgent = (id: string, inSheet: boolean) => {
    if (!inSheet) return openAgentUsage(id);
    // Wait for the sheet to dismiss before pushing the agent's month.
    pendingAgent.current = id;
    close();
  };
  const row = (part: OverviewPart, inSheet: boolean) => {
    const model = "key" in part;
    const key = model ? part.key : part.agentId;
    const tone = tones ? (tones.get(key) ?? tones.get(OTHER_MODELS) ?? colors.ink) : null;
    // Only the legend maps one-to-one to chart series. The sheet names every model within "Other".
    const select = model && !inSheet ? onFocus : undefined;
    return (
      <PartRow
        key={key}
        selected={select ? focus === key : undefined}
        onPress={select ? () => select(focus === key ? null : key) : model ? undefined : () => pickAgent(key, inSheet)}
        lead={
          model ? (
            tone || part.provider ? (
              <View style={styles.lead}>
                {tone ? <Swatch color={tone} /> : null}
                {part.provider ? <ProviderLogo id={part.provider} size="xs" /> : null}
              </View>
            ) : null
          ) : (
            <AgentFace agentId={key} size={24} live={false} />
          )
        }
        name={part.name || t("channel.unknownAgent")}
        tokens={tokens(part.tokens)}
        share={(part.tokens / view.tokens) * 100}
        line={partLine(i18n.language, part, view.tokens)}
        color={select && focus && focus !== key ? colors.lineStrong : (tone ?? colors.ink)}
      />
    );
  };
  return (
    <View style={styles.list}>
      <View style={styles.partHead}>
        <Text variant="footnote" tone="muted" style={[styles.bold, styles.grow]} accessibilityRole="header">
          {list.title}
        </Text>
        {more ? (
          <Button
            variant="text"
            size="sm"
            label={t("channel.long.more")}
            hint={list.title}
            onPress={() => {
              setQuery("");
              setOpen(true);
            }}
          />
        ) : null}
      </View>
      {list.rows.map((part) => row(part, false))}
      {query !== null ? (
        <Sheet
          open={open}
          onClose={close}
          onGone={() => {
            setQuery(null);
            const id = pendingAgent.current;
            pendingAgent.current = null;
            if (id) openAgentUsage(id);
          }}
          {...(searchable ? { detents: [0.8, 1] } : {})}
          header={
            <View>
              <SheetBar title={list.title} onClose={close} />
              <View style={styles.sheetIntro}>
                <Text variant="footnote" tone="muted">
                  {`${tokens(view.tokens)} ${totalUnit(t, i18n.language, view)}`}
                </Text>
                {searchable ? (
                  <SearchField
                    value={query}
                    onChangeText={setQuery}
                    placeholder={list.search}
                    accessibilityLabel={list.search}
                    returnKeyType="search"
                  />
                ) : null}
              </View>
            </View>
          }
        >
          {rows.length ? (
            <View style={styles.list}>{rows.map((part) => row(part, true))}</View>
          ) : searchable && query.trim() ? (
            <NoResults title={t("filters.noResults")} label={t("filters.clearSearch")} onPress={() => setQuery("")} />
          ) : (
            <EmptyState size="inline" title={t("filters.noResults")} />
          )}
        </Sheet>
      ) : null}
    </View>
  );
}

/**
 * How much the period used. With `sources` (every account's view) the chart is by account and each account follows
 * it, its share and where it stands, a tap opening its own view; else the chart is by model, as its list.
 */
function UsedCard({
  view,
  sources,
  onPick,
}: {
  view: UsageOverview;
  sources?: OverviewSource[];
  onPick?: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const { scheme } = useTheme();
  const c = useColors();
  const dir = useDirectory();
  const compact = compactUsage(useContentWidth(), useFontScale());
  const locale = i18n.language;
  const tokens = (n: number) => formatTokensShort(t, locale, n);
  const { models, agents } = useMemo(() => overviewLists(t, view), [t, view]);
  const [focus, setFocus] = useState<string | null>(null);
  const series = useMemo(() => {
    const slices = chartSlices("sky", scheme === "dark");
    const shown = sources ? sourceSeries(t, sources) : models.rows.map((m) => ({ key: m.key, name: m.name }));
    return shown.map((s, i) => ({ ...s, color: slices[i % slices.length] ?? c.ink }));
  }, [t, sources, models, scheme, c.ink]);
  const { days, average } = useMemo(
    () =>
      overviewDays(
        view,
        series.map((s) => s.key).filter((k) => k !== OTHER_MODELS),
        sources ? "sources" : "models",
      ),
    [view, series, sources],
  );
  const toneOf = new Map(series.map((s) => [s.key, s.color]));
  // The models' legend lights its series only while the chart is by model.
  const active = !sources && focus && toneOf.has(focus) ? focus : null;
  // Assign shades before searching, so each agent keeps the same bar in the summary and the full list.
  const shades = agentTones(
    agents.all.map((a) => agentLook(dir.anyAgent(a.agentId)).color),
    scheme === "dark",
  );
  const agentColors = new Map(agents.all.map((a, i) => [a.agentId, shades[i] ?? c.ink]));
  const cost = costLine(t, locale, view);
  const cache = cacheShare(view.kinds);
  const list =
    sources && sources.length > 0 && onPick ? (
      <SourceList sources={sources} total={view.tokens} tones={toneOf} onPick={onPick} />
    ) : null;
  const kinds = [
    { key: "input", value: view.kinds.input, hint: t("usageOverview.kinds.inputHint") },
    {
      key: "cacheRead",
      value: view.kinds.cacheRead,
      hint: cache === null ? null : t("usageOverview.kinds.cacheReadHint", { percent: formatPercent(locale, cache) }),
    },
    { key: "cacheWrite", value: view.kinds.cacheWrite, hint: t("usageOverview.kinds.cacheWriteHint") },
    { key: "output", value: view.kinds.output, hint: t("usageOverview.kinds.outputHint") },
  ] as const;
  return (
    <UsageCard icon="chart" title={t("usageOverview.title")}>
      {view.tokens === 0 ? (
        <>
          <EmptyState size="inline" title={t("usageOverview.empty")} />
          {list}
        </>
      ) : (
        <>
          <View>
            <View style={styles.total}>
              <Text variant="display2" tone="ink" style={styles.tabular}>
                {tokens(view.tokens)}
              </Text>
              <Text variant="small" tone="muted">
                {totalUnit(t, locale, view)}
              </Text>
            </View>
            <Text variant="small" tone="ink2">
              {totalLine(t, locale, view)}
            </Text>
            {cost ? (
              <Text variant="small" tone="ink2">
                {cost}
              </Text>
            ) : null}
          </View>
          <View style={styles.chart}>
            <UsageDays
              days={days}
              series={series}
              label={sources ? t("usageOverview.days.byAccount") : t("usageOverview.days.label")}
              amount={tokens}
              average={average}
              focus={active}
            />
            {days.some((d) => d.ahead) ? (
              <Text variant="caption" tone="faint" style={styles.note}>
                {t("usageOverview.days.ahead")}
              </Text>
            ) : null}
          </View>
          {list}
          {sources ? (
            <Breakdown list={models} view={view} />
          ) : (
            <Breakdown list={models} view={view} tones={toneOf} focus={active} onFocus={setFocus} />
          )}
          {agents.rows.length > 0 ? <Breakdown list={agents} view={view} tones={agentColors} /> : null}
          <View style={styles.kinds} accessibilityLabel={t("usageOverview.kinds.label")}>
            {kinds.map((k) => (
              <View key={k.key} style={[styles.kind, compact && styles.full]}>
                <Text variant="footnote" tone="muted">
                  {t(`usageOverview.kinds.${k.key}`)}
                </Text>
                <Text variant="title3" tone="ink" style={styles.tabular}>
                  {tokens(k.value)}
                </Text>
                {k.hint ? (
                  <Text variant="caption" tone="faint">
                    {k.hint}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        </>
      )}
    </UsageCard>
  );
}

const styles = StyleSheet.create({
  grow: { flex: 1, minWidth: 0 },
  bold: { fontWeight: "600" },
  shrink: { flexShrink: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  body: { gap: 16 },
  answer: { gap: 4 },
  // Ver detalhes under the answer's words, 16 from Conectar's plate; under it when both don't fit.
  acts: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 16, rowGap: 8, marginTop: 8 },
  tag: { position: "absolute", left: 4 },
  key: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    columnGap: 12,
    rowGap: 4,
  },
  keyItem: { flexDirection: "row", alignItems: "center", gap: 4, maxWidth: "100%" },
  rows: { gap: 16 },
  account: { gap: 8 },
  // An account's bare mark or the key on its name's first line (`LineIcon`): no tile, as the lists' marks below.
  accountHead: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  apiMeter: { gap: 4 },
  who: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 4 },
  whoItem: { flexDirection: "row", alignItems: "center", gap: 4 },
  total: { flexDirection: "row", alignItems: "baseline", flexWrap: "wrap", columnGap: 8 },
  chart: { gap: 8 },
  note: { alignSelf: "flex-end" },
  list: { gap: 16 },
  sheetIntro: { paddingHorizontal: SHEET_X, gap: 12, paddingBottom: 8 },
  part: { gap: 4, minHeight: TOUCH, justifyContent: "center" },
  source: { gap: 4, minHeight: TOUCH, justifyContent: "center" },
  sourceUse: { gap: 4, marginTop: 4 },
  partHead: { flexDirection: "row", alignItems: "center", gap: 12 },
  partFoot: { flexDirection: "row", alignItems: "center", gap: 12 },
  lead: { flexDirection: "row", alignItems: "center", gap: 8 },
  kinds: { flexDirection: "row", flexWrap: "wrap", rowGap: 16 },
  kind: { width: "50%", paddingRight: 8 },
  full: { width: "100%" },
});
