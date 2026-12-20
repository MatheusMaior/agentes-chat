import type { UsageOverview as Overview, UsageOutlook, UsageOverviewPeriod } from "@agenteschat/client";
import { useUsageOverview } from "@agenteschat/client";
import { formatPercent, formatShortDate, formatTime, formatTokensShort } from "@agenteschat/client/lib/format";
import { USAGE_PERIODS } from "@agenteschat/client/lib/person-usage";
import { accountName, planMeterText } from "@agenteschat/client/lib/plan-usage";
import {
  accountLost,
  barWords,
  burnAxis,
  burnBars,
  burnLabels,
  burnValue,
  cacheShare,
  costLine,
  dayAxis,
  limitFrom,
  limitSegments,
  limitState,
  niceStep,
  OTHER_MODELS,
  type OverviewDay,
  type OverviewList,
  type OverviewPart,
  type OverviewSource,
  outlookSource,
  outlookWords,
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
  whoElse,
  whoUsed,
} from "@agenteschat/client/lib/usage-overview";
import {
  agentGradient,
  Button,
  Card,
  CardHeader,
  ChartTip,
  type ChartTipAt,
  Dialog,
  DialogSearchList,
  FillBar,
  GroupHeading,
  Icon,
  LimitBar,
  lineAreaClip,
  PlanMeter,
  ProviderLogo,
  paintLineArea,
  Refreshing,
  Section,
  Select,
  SettingNote,
  SettingRow,
  SettingRows,
  Toolbar,
  useChartCursor,
  useElementWidth,
} from "@agenteschat/ui";
import { chartInk, chartSlices, colorTones, nearestPoint, smoothPath } from "@agenteschat/ui/sky/chart";
import {
  type CSSProperties,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar, AgentWho } from "@/components/AgentAvatar";
import { useConnectAi, useMayConnectAi } from "@/components/connect-ai-context";
import { ErrorState, LoadingPage } from "@/components/Loading";
import { useOrg } from "@/components/org-context";
import { colorOf } from "@/components/Sky";
import { useDirectory } from "@/hooks/useDirectory";
import { useDarkTheme } from "@/lib/grow";
import { softBreaks } from "@/lib/soft-breaks";
import { burnMarks, type MarkBox } from "./burn-marks";
import "./usage-overview.css";

/*
 * Configurações › IA e uso › Uso (ADR 0296): every account, or one, and a period. Every account: whether the agents'
 * AI lasts until it renews, then how much was used, by day and account, each account with its share and where it
 * stands now (a click opens its own view), by model, by agent and by kind of token. One account (addendum of
 * 2026-12-14): its window so far and at this pace, its limits now, and its own use by day and model, by model and agent.
 */

const CHART_H = 220;
/** The chart's top, over the limit, so a line reaching it still shows above it (percent). */
const CEIL = 112;
const PAD_TOP = 18;
/** The line heights of the plot's words (`.uso-burn__mark`) and of the limit's tag (`.uso-burn__tag`). */
const MARK_LINE = 16;
const TAG_LINE = 14;
/** A bar under the line takes about half its day (or week), as wide as the day chart's columns at most. */
const BAR_SHARE = 0.56;
const BAR_MAX = 40;
const DAY_MS = 86_400_000;

/**
 * Each agent's tone where a chart or a bar tells them apart, for `ids` biggest first: its colour, and a further shade
 * of it for the next agents of one colour (`colorTones`), so the biggest keeps its own.
 */
function useAgentTones(ids: readonly string[]) {
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  const dark = useDarkTheme();
  const key = ids.join(",");
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the ids it is made of.
  return useMemo(() => {
    const tones = colorTones(
      ids.map((id) => colorOf(dir.anyAgent(id))),
      dark,
    );
    return new Map(ids.map((id, i) => [id, tones[i] ?? "currentColor"]));
  }, [key, dir, dark]);
}

export function UsageOverview({ orgId, children }: { orgId: string; children?: ReactNode }) {
  const { t } = useTranslation();
  const [period, setPeriod] = useState<UsageOverviewPeriod>("month");
  const [account, setAccount] = useState<string | null>(null);
  const query = useUsageOverview(orgId, period, account);
  const view = query.data;
  const sources = useMemo(() => overviewSources(t, view?.sources ?? []), [t, view?.sources]);
  // An account that is gone (removed since it was picked) shows every account again.
  const lost = accountLost(account, view, query.isPlaceholderData, sources);
  useEffect(() => {
    if (lost) setAccount(null);
  }, [lost]);
  const top = useRef<HTMLDivElement>(null);
  // From a row down the page, or the answer's Ver detalhes: the account's view from its start. The page moves only
  // when the toolbar (the first child) is out of sight, as from the list, never from the answer just under it.
  const open = (key: string) => {
    setAccount(key);
    top.current?.firstElementChild?.scrollIntoView?.({ block: "nearest" });
  };
  if (query.error && !view) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  if (!view) return <LoadingPage rows={3} />;
  // What the numbers on screen are for: the last view's while the next one loads.
  const shown = view.account ? (sources.find((s) => s.key === view.account) ?? null) : null;
  return (
    <div className="uso" ref={top}>
      <Toolbar size="sm">
        {sources.length > 0 && <AccountPick sources={sources} value={account} onChange={setAccount} />}
        <Select
          size="sm"
          aria-label={t("peopleUsage.periodLabel")}
          value={period}
          onValueChange={(v) => setPeriod(v as UsageOverviewPeriod)}
          options={USAGE_PERIODS.map((p) => ({ value: p, label: t(`peopleUsage.period.${p}`) }))}
        />
      </Toolbar>
      <Refreshing className="uso-body" busy={query.isPlaceholderData} label={t("common.loading")}>
        {shown ? (
          <AccountView view={view} source={shown} />
        ) : (
          <>
            {view.outlook && (
              <Outlook
                outlook={view.outlook}
                plans={1 + view.accounts.length}
                onDetails={((key) => (key ? () => open(key) : undefined))(outlookSource(view))}
              />
            )}
            <Section className="uso-sec" title={t("usageOverview.title")}>
              <Used view={view} sources={sources} onPick={open} />
            </Section>
            {children}
          </>
        )}
      </Refreshing>
    </div>
  );
}

/** Every account, or one: each with its logo and what tells two of one name apart. */
function AccountPick({
  sources,
  value,
  onChange,
}: {
  sources: OverviewSource[];
  value: string | null;
  onChange: (key: string | null) => void;
}) {
  const { t } = useTranslation();
  return (
    <Select
      size="sm"
      aria-label={t("usageOverview.pick.label")}
      value={value ?? ""}
      onValueChange={(v) => onChange(v === "" ? null : v)}
      options={[
        { value: "", label: t("usageOverview.pick.all"), leading: <Icon name="layers" size={16} /> },
        ...sources.map((s) => ({
          value: s.key,
          label: s.name,
          description: sourcePickLine(s) ?? undefined,
          leading: <SourceLogo source={s} />,
        })),
      ]}
    />
  );
}

function SourceLogo({ source: s }: { source: OverviewSource }) {
  if (s.type === "api") return <Icon name="key" size={16} />;
  return (
    <ProviderLogo
      id={s.account?.provider ?? s.account?.kind ?? s.kind ?? "claude_code"}
      size="xs"
      off={s.removed || s.account?.signedOut}
    />
  );
}

/** One account's view: its window so far and at this pace, its limits now, then its own use in the period. */
function AccountView({ view, source }: { view: Overview; source: OverviewSource }) {
  const { t, i18n } = useTranslation();
  const usage = source.account ? source.usage : null;
  const note = view.outlook ? null : sourceNote(t, source);
  return (
    <>
      {view.outlook && <Outlook outlook={view.outlook} plans={1} chart />}
      {note && (
        <SettingNote icon="info" className="uso-note">
          {note}
        </SettingNote>
      )}
      {usage && (
        <Section className="uso-sec" title={t("usageOverview.limits")}>
          <PlanMeter usage={usage} text={planMeterText(t, i18n.language)} />
        </Section>
      )}
      <Section className="uso-sec" title={t("usageOverview.title")}>
        <Used view={view} />
      </Section>
    </>
  );
}

// ── Will it last ─────────────────────────────────────────────────────────────

/**
 * The answer: where the AI stands and why. With `chart` (one account's view), its window drawn so far and at this
 * pace; else `onDetails` opens the view of the account it speaks of.
 */
function Outlook({
  outlook,
  plans,
  chart = false,
  onDetails,
}: {
  outlook: UsageOutlook;
  /** How many plan accounts the agents think with now ("Os planos aguentam" for more than one). */
  plans: number;
  chart?: boolean;
  onDetails?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const connect = useConnectAi();
  const mayConnect = useMayConnectAi();
  const words = outlookWords(t, i18n.language, outlook, plans);
  const name = outlook.account ? accountName(t, outlook.account) : null;
  const connects = words.short && connect && mayConnect && outlook.kind === "plan";
  return (
    <section className="uso-top" aria-label={t("usageOverview.situation")}>
      <p className="uso-state" data-tone={words.at ? "danger" : words.short ? "warn" : "ok"}>
        {words.state}
      </p>
      <h2 className="uso-verdict">{words.verdict}</h2>
      {words.why.length > 0 && <p className="uso-why">{words.why.join(" ")}</p>}
      {(connects || onDetails) && (
        <div className="ac-acts uso-act">
          {connects && (
            <Button size="sm" icon="plus" onClick={() => connect?.open({ account: true })}>
              {t("usageOverview.connect")}
            </Button>
          )}
          {onDetails && (
            <Button size="sm" variant="ghost" onClick={onDetails}>
              {t("usageOverview.details")}
            </Button>
          )}
        </div>
      )}
      {chart && (
        <BurnChart
          outlook={outlook}
          label={name ? t("usageOverview.chart.label", { name }) : t("usageOverview.chart.apiLabel")}
        />
      )}
    </section>
  );
}

function BurnChart({ outlook, label }: { outlook: UsageOutlook; label: string }) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const dark = useDarkTheme();
  const [box, width] = useElementWidth<HTMLDivElement>();
  const bars = useMemo(() => burnBars(outlook), [outlook]);
  const tones = useAgentTones((outlook.parts ?? []).map((p) => p.agentId));
  // The agent the legend's pointer is on: its pieces stay, the rest fade.
  const [focus, setFocus] = useState<string | null>(null);
  const area = useRef<HTMLCanvasElement>(null);
  const nowWords = useRef<HTMLSpanElement>(null);
  const endWords = useRef<HTMLSpanElement>(null);
  const tagWords = useRef<HTMLSpanElement>(null);
  const [sizes, setSizes] = useState({ now: 0, end: 0, tag: 0 });
  const start = Date.parse(outlook.start);
  const end = Date.parse(outlook.end);
  const span = Math.max(1, end - start);
  const x = (at: number) => ((at - start) / span) * width;
  const y = (p: number) => PAD_TOP + (1 - Math.min(p, CEIL) / CEIL) * (CHART_H - PAD_TOP);
  const at = outlook.points.map((p) => ({ at: Date.parse(p.at), percent: p.percent }));
  const points = width > 10 ? at.map((p): [number, number] => [x(p.at), y(p.percent)]) : [];
  const key = points.map((p) => p.join(",")).join(" ");
  const cursor = useChartCursor(points.length, (px) => nearestPoint(points, px));
  // The bars stand for the area under the line: what each day added, by whom.
  const shaded = bars.length === 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `key` stands for the points it is made of.
  useLayoutEffect(() => {
    if (points.length < 2 || !shaded) return;
    paintLineArea(area.current, points, width, CHART_H, "sky", dark, false, 1);
  }, [key, width, dark, shaded]);
  const ink = chartInk("sky", dark);
  const now = points.at(-1);
  const full = outlook.full ? Date.parse(outlook.full) : null;
  const labels = burnLabels(t, locale, outlook);
  // At the limit nothing goes on at a pace: the red stretch says until when, its words when it renews.
  const ahead: [number, number] | null = labels.atLimit
    ? null
    : full !== null
      ? [x(full), y(100)]
      : [x(end), y(outlook.ends)];
  const stop = limitFrom(outlook);
  const stopX = stop !== null && width > 10 ? Math.max(0, Math.min(width, x(stop))) : null;
  const on = cursor.at !== null ? points[cursor.at] : undefined;
  const onPoint = cursor.at !== null ? at[cursor.at] : undefined;
  // A point closes the hour (the API's day) before it: its bar is that one's.
  const hot = onPoint ? bars.find((b) => b.from <= onPoint.at - 1 && onPoint.at - 1 < b.to) : undefined;
  const hotWords = hot && hot.total > 0 ? barWords(t, locale, outlook, hot) : null;
  const unit = (bars[0]?.span === "week" ? 7 : 1) * DAY_MS;
  const barWidth = Math.min(BAR_MAX, ((width * unit) / span) * BAR_SHARE);
  // Where each bar stands on the plot: drawn there, and kept clear by the words (`burnMarks`).
  const barBox = (bar: { from: number; to: number; total: number }): MarkBox => {
    const left = x(Math.max(bar.from, start));
    const right = x(Math.min(bar.to, end));
    const w = Math.max(2, Math.min(barWidth, right - left - 4));
    const h = Math.max(2, CHART_H - y(bar.total));
    return { left: (left + right - w) / 2, top: CHART_H - h, width: w, height: h };
  };
  const drawn = shaded || width <= 10 ? [] : bars.filter((bar) => bar.total > 0);
  const near = full !== null;
  const axis = burnAxis(locale, outlook);
  // The words' own widths, so none of them lands on another or past the plot's edge (`burnMarks`).
  // biome-ignore lint/correctness/useExhaustiveDependencies: measured again when the words change, and once the plot has its width (the words show only then).
  useLayoutEffect(() => {
    const next = {
      now: nowWords.current?.offsetWidth ?? 0,
      end: endWords.current?.offsetWidth ?? 0,
      tag: tagWords.current?.offsetWidth ?? 0,
    };
    setSizes((s) => (s.now === next.now && s.end === next.end && s.tag === next.tag ? s : next));
  }, [labels.now, labels.end, labels.limit, width]);
  const marks = burnMarks({
    width,
    height: CHART_H,
    line: MARK_LINE,
    now: now ?? null,
    nowWidth: sizes.now,
    end: ahead,
    endWidth: sizes.end,
    renew: labels.atLimit,
    tag: { left: 4, top: y(100) - 3 - TAG_LINE, width: sizes.tag, height: TAG_LINE },
    bars: drawn.map(barBox),
  });
  const place = (b: MarkBox | null): CSSProperties =>
    b ? { left: b.left, top: b.top } : { left: 0, top: 0, visibility: "hidden" };
  return (
    <div className="uso-burn">
      <div
        className="uso-burn__plot"
        ref={box}
        style={{ height: CHART_H }}
        {...cursor.props}
        role="img"
        aria-label={label}
      >
        {stopX !== null && (
          <span className="uso-burn__stop" style={{ left: stopX, width: width - stopX, top: PAD_TOP }} />
        )}
        {shaded ? (
          <canvas ref={area} className="uso-burn__area" style={lineAreaClip(points, width, CHART_H)} />
        ) : (
          width > 10 && (
            <div className="uso-burn__bars" aria-hidden="true">
              {drawn.map((bar) => {
                const b = barBox(bar);
                return (
                  <span
                    key={bar.from}
                    className="uso-burn__bar"
                    data-now={bar.now || undefined}
                    data-dim={(hot !== undefined && hot !== bar) || undefined}
                    style={{ left: b.left, width: b.width, height: b.height }}
                  >
                    {bar.parts.map((p) => (
                      <i
                        key={p.agentId}
                        data-dim={(focus !== null && focus !== p.agentId) || undefined}
                        style={
                          {
                            "--c": tones.get(p.agentId) ?? "currentColor",
                            height: `${(p.percent / bar.total) * 100}%`,
                          } as CSSProperties
                        }
                      />
                    ))}
                    {bar.others > 0 && (
                      <i
                        className="uso-burn__others"
                        data-dim={focus !== null || undefined}
                        style={{ height: `${(bar.others / bar.total) * 100}%` }}
                      />
                    )}
                  </span>
                );
              })}
            </div>
          )
        )}
        {width > 10 && now && (
          <svg viewBox={`0 0 ${width} ${CHART_H}`} width={width} height={CHART_H} aria-hidden="true">
            {axis.lines.map((line) => (
              <line key={line} x1={x(line)} x2={x(line)} y1={PAD_TOP} y2={CHART_H} className="uso-burn__day" />
            ))}
            <line x1={0} x2={width} y1={CHART_H - 0.5} y2={CHART_H - 0.5} className="uso-burn__base" />
            <line x1={0} x2={width} y1={y(100)} y2={y(100)} className="uso-burn__limit" data-near={near} />
            {ahead && <path d={`M${now[0]},${now[1]} L${ahead[0]},${ahead[1]}`} className="uso-burn__ahead" />}
            <path d={smoothPath(points)} fill="none" stroke={ink} strokeWidth={1.75} strokeLinecap="round" />
            {on && <line x1={on[0]} x2={on[0]} y1={0} y2={CHART_H} className="chart-line__cursor" />}
            <rect x={now[0] - 4} y={now[1] - 4} width={8} height={8} fill={ink} className="uso-burn__on" />
            {ahead && (
              <rect x={ahead[0] - 4} y={ahead[1] - 4} width={8} height={8} className="uso-burn__end" data-full={near} />
            )}
            {on && <rect x={on[0] - 4} y={on[1] - 4} width={8} height={8} fill={ink} className="uso-burn__on" />}
          </svg>
        )}
        <span ref={tagWords} className="uso-burn__tag" style={{ top: y(100) }} data-near={near}>
          {labels.limit}
        </span>
        {now && (
          <span ref={nowWords} className="uso-burn__mark" style={place(marks.now)}>
            {labels.now}
          </span>
        )}
        {width > 10 && (
          <span
            ref={endWords}
            className="uso-burn__mark uso-burn__mark--end"
            data-full={near || undefined}
            style={place(marks.end)}
          >
            {labels.end}
          </span>
        )}
        <ChartTip
          tip={
            on && onPoint
              ? {
                  x: on[0],
                  y: on[1],
                  text: (
                    <span className="uso-tip">
                      <b>
                        {`${formatShortDate(locale, new Date(onPoint.at).toISOString())} ${formatTime(locale, new Date(onPoint.at).toISOString())} · ${burnValue(locale, outlook, onPoint.percent)}`}
                      </b>
                      {hotWords && (
                        <>
                          <span className="uso-tip__added">{hotWords.head}</span>
                          {hotWords.parts.map((p) => (
                            <span key={p.agentId}>
                              <i style={{ background: tones.get(p.agentId) }} />
                              {p.text}
                            </span>
                          ))}
                          {hotWords.rest && <span>{hotWords.rest}</span>}
                        </>
                      )}
                    </span>
                  ),
                }
              : null
          }
          width={width}
        />
      </div>
      <div className="uso-burn__axis" aria-hidden="true">
        {axis.labels.map((tick) => {
          const share = (tick.at - start) / span;
          return (
            <span
              key={tick.at}
              style={{ left: `${share * 100}%` }}
              data-align={share < 0.04 ? "start" : share > 0.96 ? "end" : undefined}
              data-today={tick.today || undefined}
            >
              {tick.label}
            </span>
          );
        })}
      </div>
      {(outlook.parts?.length ?? 0) > 0 && (
        <WhoUsed
          parts={outlook.parts}
          used={outlook.used}
          titled
          {...(bars.length > 0 ? { focus, onFocus: setFocus } : {})}
        />
      )}
    </div>
  );
}

/** Who used a window so far: each agent's face, name and part of the limit, the smallest folded into one. */
function WhoUsed({
  parts,
  used,
  titled = false,
  focus = null,
  onFocus,
}: {
  parts: UsageOutlook["parts"];
  used: number;
  /** Say what the list is, under the chart; an account's row needs no words over its bar. */
  titled?: boolean;
  /** Under the chart's bars: the agent the pointer is on, whose pieces the bars keep while the rest fade. */
  focus?: string | null;
  onFocus?: (agentId: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const who = whoUsed(parts, used);
  const rest = whoElse(t, locale, who);
  if (who.shown.length === 0) return null;
  return (
    <div className="uso-who">
      {titled && (
        <span className="uso-who__title" aria-hidden="true">
          {t("usageOverview.parts")}
        </span>
      )}
      <ul aria-label={t("usageOverview.parts")} onPointerLeave={onFocus && (() => onFocus(null))}>
        {who.shown.map((p) => (
          <li
            key={p.agentId}
            data-dim={(focus !== null && focus !== p.agentId) || undefined}
            onPointerEnter={onFocus && (() => onFocus(p.agentId))}
          >
            <AgentWho agentId={p.agentId} name={p.name || t("channel.unknownAgent")} />{" "}
            <b className="uso-who__percent tabular">{formatPercent(locale, p.percent)}</b>
          </li>
        ))}
        {rest && <li className="uso-who__rest">{rest}</li>}
      </ul>
    </div>
  );
}

// ── How much was used ────────────────────────────────────────────────────────

interface Series {
  key: string;
  name: string;
  tone: string;
}

/**
 * How much the period used. With `sources` (every account's view) the chart is by account and each account follows
 * it, its share and where it stands, a click opening its own view; else the chart is by model, as its list.
 */
function Used({
  view,
  sources,
  onPick,
}: {
  view: Overview;
  sources?: OverviewSource[];
  onPick?: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const dark = useDarkTheme();
  const [focus, setFocus] = useState<string | null>(null);
  const { models, agents } = useMemo(() => overviewLists(t, view), [t, view]);
  const series = useMemo<Series[]>(() => {
    const slices = chartSlices("sky", dark);
    const shown = sources ? sourceSeries(t, sources) : models.rows.map((m) => ({ key: m.key, name: m.name }));
    return shown.map((s, i) => ({ ...s, tone: slices[i % slices.length] ?? "currentColor" }));
  }, [t, sources, models, dark]);
  const { days, average } = useMemo(
    () =>
      overviewDays(
        view,
        series.map((s) => s.key).filter((k) => k !== OTHER_MODELS),
        sources ? "sources" : "models",
      ),
    [view, series, sources],
  );
  const tokens = (n: number) => formatTokensShort(t, locale, n);
  const cost = costLine(t, locale, view);
  const cache = cacheShare(view.kinds);
  const toneOf = new Map(series.map((s) => [s.key, s.tone]));
  const list = sources && sources.length > 0 && onPick && (
    <AccountList sources={sources} total={view.tokens} tones={toneOf} onPick={onPick} />
  );
  if (view.tokens === 0)
    return (
      <>
        <SettingNote icon="chart">{t("usageOverview.empty")}</SettingNote>
        {list}
      </>
    );
  return (
    <>
      <div className="uso-total">
        <p className="uso-total__value tabular">
          {tokens(view.tokens)}
          <small>{totalUnit(t, locale, view)}</small>
        </p>
        <p className="uso-total__line">{totalLine(t, locale, view)}</p>
        {cost && <p className="uso-total__line">{cost}</p>}
      </div>

      <div className="uso-chart">
        <DayColumns
          series={series}
          days={days}
          average={average}
          focus={focus}
          label={sources ? t("usageOverview.days.byAccount") : t("usageOverview.days.label")}
        />
        {days.some((d) => d.ahead) && (
          <p className="uso-chart__note">
            <i className="uso-dots" aria-hidden="true" />
            {t("usageOverview.days.ahead")}
          </p>
        )}
      </div>

      {list}

      <div
        className="uso-lists"
        style={{ "--uso-rows": Math.max(models.rows.length, agents.rows.length) } as CSSProperties}
      >
        {sources ? (
          <Breakdown list={models} view={view} />
        ) : (
          <Breakdown list={models} view={view} tones={toneOf} focus={focus} onFocus={setFocus} />
        )}
        {agents.rows.length > 0 && <Breakdown list={agents} view={view} />}
      </div>

      <dl className="uso-kinds" aria-label={t("usageOverview.kinds.label")}>
        <div>
          <dt>{t("usageOverview.kinds.input")}</dt>
          <dd className="tabular">{tokens(view.kinds.input)}</dd>
          <dd className="uso-kinds__hint">{t("usageOverview.kinds.inputHint")}</dd>
        </div>
        <div>
          <dt>{t("usageOverview.kinds.cacheRead")}</dt>
          <dd className="tabular">{tokens(view.kinds.cacheRead)}</dd>
          {cache !== null && (
            <dd className="uso-kinds__hint">
              {t("usageOverview.kinds.cacheReadHint", { percent: formatPercent(locale, cache) })}
            </dd>
          )}
        </div>
        <div>
          <dt>{t("usageOverview.kinds.cacheWrite")}</dt>
          <dd className="tabular">{tokens(view.kinds.cacheWrite)}</dd>
          <dd className="uso-kinds__hint">{t("usageOverview.kinds.cacheWriteHint")}</dd>
        </div>
        <div>
          <dt>{t("usageOverview.kinds.output")}</dt>
          <dd className="tabular">{tokens(view.kinds.output)}</dd>
          <dd className="uso-kinds__hint">{t("usageOverview.kinds.outputHint")}</dd>
        </div>
      </dl>
    </>
  );
}

/**
 * Every account by its share of the period, in the chart's tones, with where it stands now; the ones the period didn't
 * use after them, under their own heading. Each opens its own view.
 */
function AccountList({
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
    <Card className="uso-accounts" aria-labelledby="uso-by-account">
      <CardHeader id="uso-by-account" title={t("usageOverview.byAccount")} />
      <SettingRows>
        {used.map((s) => (
          <AccountRow
            key={s.key}
            source={s}
            total={total}
            tone={tones.get(s.key) ?? tones.get(OTHER_MODELS) ?? "currentColor"}
            onPick={onPick}
          />
        ))}
        {idle.length > 0 && used.length > 0 && (
          <GroupHeading title={t("usageOverview.notUsed")} count={idle.length} level={3} />
        )}
        {idle.map((s) => (
          <AccountRow key={s.key} source={s} total={total} onPick={onPick} />
        ))}
      </SettingRows>
    </Card>
  );
}

function AccountRow({
  source: s,
  total,
  tone,
  onPick,
}: {
  source: OverviewSource;
  total: number;
  /** The account's tone in the chart; none for an account the period didn't use. */
  tone?: string;
  onPick: (key: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  // Its limits as bars, what they can't say in words beside them; with none known, where it stands in words.
  const segments = limitSegments(t, locale, s);
  const state = segments.length > 0 ? limitState(t, locale, s) : sourceState(t, locale, s);
  const sub = sourceSubline(t, s);
  const line = tone ? sourceLine(t, locale, s, total) : null;
  return (
    <SettingRow
      lead={
        <span className="uso-acc__lead">
          {tone && <i style={{ background: tone }} />}
          <SourceLogo source={s} />
        </span>
      }
      title={softBreaks(s.name, "@")}
      sub={sub || undefined}
      status={
        state ? (
          <span className="uso-acc__state" data-level={state.level}>
            {state.text}
          </span>
        ) : undefined
      }
      value={tone ? <b className="tabular">{formatTokensShort(t, locale, s.tokens)}</b> : undefined}
      under={
        segments.length > 0 || line ? (
          <span className="uso-acc__use">
            {segments.length > 0 && (
              <LimitBar segments={segments} tone={tone} label={t("usageOverview.bar.label", { name: s.name })} />
            )}
            {line && <small className="tabular">{line}</small>}
          </span>
        ) : undefined
      }
      onOpen={() => onPick(s.key)}
    />
  );
}

/** A summary below the chart, with the same rows in the full, scrollable breakdown. */
function Breakdown({
  list,
  view,
  tones,
  focus,
  onFocus,
}: {
  list: OverviewList;
  view: Overview;
  tones?: Map<string, string>;
  focus?: string | null;
  onFocus?: (key: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const { rows, searchable } = overviewMatches(list, query);
  const id = `uso-by-${list.kind}`;
  const more = list.all.length > list.rows.length;
  return (
    <Card className="uso-list" aria-labelledby={id}>
      <CardHeader
        id={id}
        title={list.title}
        action={
          more && (
            <Button
              variant="link"
              aria-haspopup="dialog"
              aria-label={`${t("channel.long.more")} · ${list.title}`}
              onClick={() => {
                setQuery("");
                setOpen(true);
              }}
            >
              {t("channel.long.more")}
            </Button>
          )
        }
      />
      <PartRows rows={list.rows} total={view.tokens} tones={tones} focus={focus} onFocus={onFocus} />
      {more && (
        <Dialog
          open={open}
          onOpenChange={setOpen}
          title={list.title}
          subtitle={`${formatTokensShort(t, i18n.language, view.tokens)} ${totalUnit(t, i18n.language, view)}`}
          className={searchable ? "uso-searchable" : undefined}
        >
          <DialogSearchList
            search={searchable}
            query={query}
            onQueryChange={setQuery}
            searchLabel={list.search}
            searchPlaceholder={list.search}
            listLabel={list.title}
            focusableList
            isEmpty={rows.length === 0}
            emptyText={t("filters.noResults")}
          >
            <PartRows rows={rows} total={view.tokens} tones={tones} />
          </DialogSearchList>
        </Dialog>
      )}
    </Card>
  );
}

/** Only the legend highlights the matching series on the chart. */
function PartRows({
  rows,
  total,
  tones,
  focus,
  onFocus,
}: {
  rows: OverviewPart[];
  total: number;
  tones?: Map<string, string>;
  focus?: string | null;
  onFocus?: (key: string | null) => void;
}) {
  const { t, i18n } = useTranslation();
  const { org } = useOrg();
  const dir = useDirectory(org.id);
  return (
    <ul className="uso-parts" onPointerLeave={onFocus && (() => onFocus(null))}>
      {rows.map((part) => {
        const model = "key" in part;
        const key = model ? part.key : part.agentId;
        const tone = tones ? (tones.get(key) ?? tones.get(OTHER_MODELS) ?? "currentColor") : null;
        const [light, deep] = model
          ? tone
            ? [tone, tone]
            : [undefined, undefined]
          : agentGradient(colorOf(dir.agentById.get(key)));
        const line = partLine(i18n.language, part, total);
        return (
          <li
            key={key}
            data-dim={(focus != null && focus !== key) || undefined}
            onPointerEnter={onFocus && (() => onFocus(key))}
          >
            <FillBar
              value={part.tokens}
              max={total}
              label={`${part.name}: ${line}`}
              {...(light && deep ? { tone: { light, deep } } : {})}
              end={formatTokensShort(t, i18n.language, part.tokens)}
            >
              <span className="uso-parts__line">
                <span className="uso-parts__lead">
                  {model ? (
                    <>
                      {tone && <i style={{ background: tone }} />}
                      {part.provider && <ProviderLogo id={part.provider} size="xs" />}
                    </>
                  ) : (
                    <AgentAvatar agentId={key} size="xs" name={part.name} />
                  )}
                </span>
                <span className="uso-parts__name" data-raw={!/\s/.test(part.name) || undefined}>
                  {part.name}
                </span>
              </span>
            </FillBar>
            <small className="tabular">{line}</small>
          </li>
        );
      })}
    </ul>
  );
}

function DayColumns({
  series,
  days,
  average,
  focus,
  label,
}: {
  series: Series[];
  days: OverviewDay[];
  average: number | null;
  focus: string | null;
  /** What the chart is by: model, or account. */
  label: string;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const [box, width] = useElementWidth<HTMLDivElement>();
  const [hot, setHot] = useState<number | null>(null);
  const [tip, setTip] = useState<ChartTipAt>(null);
  const tokens = (n: number) => formatTokensShort(t, locale, n);
  const max = Math.max(1, ...days.map((d) => d.total));
  const step = niceStep(max, 3);
  const top = Math.ceil((max * 1.06) / step) * step;
  const lines = Array.from({ length: Math.floor(top / step) + 1 }, (_, i) => i * step);
  const axis = dayAxis(t, locale, days);
  const count = { "--days": days.length } as CSSProperties;
  const point = (e: PointerEvent<HTMLElement>, i: number) => {
    const d = days[i];
    const b = box.current?.getBoundingClientRect();
    const r = e.currentTarget.getBoundingClientRect();
    if (!d || !b) return;
    setHot(i);
    const shown = series
      .map((s) => ({ ...s, v: d.parts[s.key] ?? 0 }))
      .filter((s) => s.v > 0)
      .sort((a, z) => z.v - a.v)
      .slice(0, 3);
    const date = formatShortDate(locale, d.date, false, "UTC");
    setTip({
      x: r.left - b.left + r.width / 2,
      y: r.top - b.top + r.height * (1 - d.total / top),
      text: (
        <span className="uso-tip">
          <b>
            {date}
            {d.today ? ` · ${t("usageOverview.days.soFar")}` : ""}: {tokens(d.total)}
          </b>
          {shown.map((s) => (
            <span key={s.key}>
              <i style={{ background: s.tone }} />
              {s.name} {tokens(s.v)}
            </span>
          ))}
        </span>
      ),
    });
  };
  return (
    <div
      className="uso-days"
      ref={box}
      role="img"
      aria-label={label}
      onPointerLeave={() => {
        setHot(null);
        setTip(null);
      }}
    >
      <div className="uso-days__plot" style={{ height: CHART_H }}>
        {lines.map((v) => (
          <span key={v} className="uso-days__grid" style={{ bottom: `${(v / top) * 100}%` }}>
            {/* A grid number too close to the average's line would sit on its label. */}
            {v > 0 && (average === null || (Math.abs(v - average) / top) * CHART_H > 18) && (
              <small className="tabular">{tokens(v)}</small>
            )}
          </span>
        ))}
        {average !== null && average > 0 && (
          <span className="uso-days__avg" style={{ bottom: `${(average / top) * 100}%` }}>
            <small>{t("usageOverview.days.average", { value: tokens(average) })}</small>
          </span>
        )}
        <div className="uso-days__cols" style={count}>
          {days.map((d, i) =>
            d.ahead ? (
              <span key={d.date} className="uso-days__col">
                <span className="uso-days__ghost" style={{ height: `${(d.total / top) * 100}%` }} />
              </span>
            ) : (
              <span
                key={d.date}
                className="uso-days__col"
                data-dim={(hot !== null && hot !== i) || undefined}
                data-today={d.today || undefined}
                onPointerEnter={(e) => point(e, i)}
              >
                <span className="uso-days__stack" style={{ height: `${(d.total / top) * 100}%` }}>
                  {series.map((s) => {
                    const v = d.parts[s.key] ?? 0;
                    if (v <= 0) return null;
                    return (
                      <i
                        key={s.key}
                        data-dim={(focus !== null && focus !== s.key) || undefined}
                        style={{ "--c": s.tone, height: `${(v / d.total) * 100}%` } as CSSProperties}
                      />
                    );
                  })}
                </span>
              </span>
            ),
          )}
        </div>
      </div>
      <div className="uso-days__axis tabular" style={count} aria-hidden="true">
        {days.map((d, i) => (
          <span key={d.date} data-today={d.today || undefined}>
            {axis[i]}
          </span>
        ))}
      </div>
      <ChartTip tip={tip} width={width} />
    </div>
  );
}
