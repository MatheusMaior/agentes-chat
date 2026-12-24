import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useDarkTheme } from "../hooks/useDarkTheme";
import { Icon } from "../icons/Icon";
import { prefersReducedMotion } from "../sky/engine";
import { bayerAt, parseColor } from "../sky/math";
import { ChartTip, type ChartTipAt, DitherLine, useChartCursor, useElementWidth } from "./ChartPieces";
import { CustomBody, type CustomHandlers } from "./CustomBody";
import type { CustomWords } from "./custom";
import { Figure, ScoreDigits } from "./Figure";
import { formatWidgetNumber, formatWithUnit, isMarkUnit, seriesTip, useCountUp, widgetDigits } from "./format";
import { longestLabelWord, pairWidths } from "./look";
import type {
  BarsWidgetSpec,
  DaysWidgetSpec,
  FunnelWidgetSpec,
  GoalWidgetSpec,
  KpiWidgetSpec,
  LineWidgetSpec,
  ListWidgetSpec,
  RankWidgetSpec,
  ShareWidgetSpec,
  StatsWidgetSpec,
  StatusWidgetSpec,
  TextWidgetSpec,
  WidgetDelta,
  WidgetSpec,
  WidgetStatus,
} from "./spec";
import { kpiText } from "./spec";
import { ditherTile, goalFill, WIDGET_CELL, type WidgetColor, widgetTones } from "./tiles";

/** The words a few kinds draw with, in the reader's language (the apps pass them from `widgets.kindWords.*`). */
export interface WidgetWords {
  /** A funnel step's share of the step before: "12% went on". */
  went: (pct: string) => string;
  /** The ends of the days' key: "fewer" … "more". */
  fewer: string;
  more: string;
  /** A custom widget's (ADR 0324): its countdown's time left, its stars, its checklist. */
  custom?: CustomWords;
}

export interface WidgetBodyProps {
  spec: WidgetSpec | null;
  status: WidgetStatus;
  /** The agent who looks after it: its color, as `AgentAvatar` takes it. */
  color: WidgetColor;
  /** Its size in the board's cells (ADR 0135 §23): `w` of 8 columns, `h` rows. */
  size: { w: number; h: number };
  /** The reader's language, for numbers. */
  locale: string;
  /** While it is built: "Theo is building the widget and the routine that will update it…". */
  buildingText?: string;
  /** A number's trend line is drawn by the card, edge to edge at its bottom (`WidgetBleed`), not in the body. */
  sparkApart?: boolean;
  /** The standalone scoreboard uses one plate per digit of a short number. */
  score?: boolean;
  /** A scoreboard can put a KPI change next to its note in the footer. */
  deltaApart?: boolean;
  /** The widget's title: its chart's name for a screen reader. */
  label?: string;
  /**
   * The agent's `note` as a quiet line at the body's end (a preview). Off on a card, whose foot says it beside the
   * agent's name.
   */
  withNote?: boolean;
  words?: WidgetWords;
  /** A custom widget's buttons and ticks (ADR 0324 §5): without them, they wait. */
  custom?: CustomHandlers | undefined;
  /** On a card, which draws a custom widget's buttons and tape itself (`CustomButtons`, `hasTape`). */
  customApart?: boolean;
}

/**
 * What a widget draws (ADR 0135), by kind: one big number with how it moved and its trend, a few numbers side by
 * side, a goal's progress, bars, a ranking, a line, days as pixels, services' health, a funnel, parts of a whole, a
 * short list, a few sentences. Charts in the chat's style (a clean stroke over a 2px dither in the agent's tones);
 * numbers in the app's font, bold, tabular. Being built, the agent's dither moves (`buildingText` under it). How a
 * number moved stands on its own line; the agent's note goes to the card's foot (`withNote` keeps it here).
 */
export function WidgetBody({
  spec,
  status,
  color,
  size,
  locale,
  buildingText,
  sparkApart = false,
  score = false,
  deltaApart = false,
  label,
  withNote = true,
  words,
  custom,
  customApart = false,
}: WidgetBodyProps) {
  if (status === "building" || !spec) {
    return (
      <div className="wk-build">
        <BuildingDither color={color} still={status !== "building"} />
        {buildingText && <p>{buildingText}</p>}
      </div>
    );
  }
  const note = withNote && "note" in spec && spec.note ? <p className="wk-note">{spec.note}</p> : null;
  switch (spec.kind) {
    case "kpi":
      return (
        <>
          <KpiBody
            spec={spec}
            color={color}
            locale={locale}
            spark={!sparkApart}
            label={label}
            score={score}
            deltaApart={deltaApart}
          />
          {note}
        </>
      );
    case "goal":
      return (
        <>
          <GoalBody spec={spec} locale={locale} />
          {note}
        </>
      );
    case "bars":
      return (
        <>
          <BarsBody spec={spec} size={size} locale={locale} />
          {note}
        </>
      );
    case "line":
      return (
        <>
          <LineBody spec={spec} color={color} size={size} locale={locale} label={label} />
          {note}
        </>
      );
    case "list":
      return <ListBody spec={spec} />;
    case "text":
      return <TextBody spec={spec} />;
    case "stats":
      return (
        <>
          <StatsBody spec={spec} color={color} locale={locale} />
          {note}
        </>
      );
    case "rank":
      return (
        <>
          <RankBody spec={spec} locale={locale} />
          {note}
        </>
      );
    case "days":
      return (
        <>
          <DaysBody spec={spec} color={color} locale={locale} words={words} />
          {note}
        </>
      );
    case "status":
      return (
        <>
          <StatusBody spec={spec} />
          {note}
        </>
      );
    case "funnel":
      return (
        <>
          <FunnelBody spec={spec} color={color} locale={locale} words={words} />
          {note}
        </>
      );
    case "share":
      return (
        <>
          <ShareBody spec={spec} color={color} locale={locale} />
          {note}
        </>
      );
    case "custom":
      return (
        <>
          <CustomBody
            spec={spec}
            color={color}
            locale={locale}
            words={words?.custom}
            handlers={custom}
            apart={customApart}
            score={score}
          />
          {note}
        </>
      );
  }
}

export const Delta = ({ delta }: { delta: WidgetDelta }) => (
  <b className={delta.up ? "wk-up" : "wk-down"}>{delta.text}</b>
);

function KpiBody({
  spec,
  color,
  locale,
  spark,
  label,
  score,
  deltaApart,
}: {
  spec: KpiWidgetSpec;
  deltaApart: boolean;
  score: boolean;
  color: WidgetColor;
  locale: string;
  spark: boolean;
  label?: string | undefined;
}) {
  const shown = useCountUp(spec.value);
  // A long number takes a smaller size, never an ellipsis: the room its prefix leaves, over its characters at about
  // half an em each (`.wk-num > span`). A suffix with words goes under it when the line is full.
  const chars = formatWidgetNumber(spec.value, locale, widgetDigits(spec.value)).length;
  const prefix = spec.prefix ? spec.prefix.length * 10 + 6 : 0;
  const fit = { "--wk-fit": `calc((100cqi - ${prefix}px) / ${chars * 0.56})` } as CSSProperties;
  return (
    <>
      <div className="wk-num" data-value={spec.value} style={fit}>
        {spec.prefix && (
          <small className={isMarkUnit(spec.prefix) ? "wk-num__pre wk-num__mark" : "wk-num__pre"}>{spec.prefix}</small>
        )}
        {score && !spec.prefix && !spec.suffix ? (
          <ScoreDigits text={formatWidgetNumber(spec.value, locale, widgetDigits(spec.value))} />
        ) : (
          <span>
            <Figure text={formatWidgetNumber(shown, locale, widgetDigits(spec.value))} />
          </span>
        )}
        {spec.suffix && (
          <small className={isMarkUnit(spec.suffix) ? "wk-num__suf wk-num__mark" : "wk-num__suf"}>{spec.suffix}</small>
        )}
      </div>
      {!deltaApart && spec.delta && (
        <div className="wk-delta">
          <Delta delta={spec.delta} />
        </div>
      )}
      {spark && spec.spark && spec.spark.length > 1 && (
        <DitherLine
          className="wk-spark"
          values={spec.spark}
          color={color}
          height={40}
          bleed
          dot
          tip={seriesTip(spec.sparkLabels, spec.spark, (v) => kpiText(spec, formatWidgetNumber(v, locale)))}
          label={label}
        />
      )}
    </>
  );
}

function GoalBody({ spec, locale }: { spec: GoalWidgetSpec; locale: string }) {
  const pct = Math.max(0, Math.min(100, spec.pct));
  const shown = useCountUp(pct);
  return (
    <>
      <div className="wk-num">
        <span>{formatWidgetNumber(shown, locale, 0)}</span>
        <small className="wk-num__pct">%</small>
      </div>
      <div className="wk-goal__track">
        <GoalFill pct={pct} />
      </div>
      <div className="wk-sub">{spec.line}</div>
    </>
  );
}

/** A goal's fill (`goalFill`): on a look, whole cells, the last one dithered when reached in part. */
export function GoalFill({ pct }: { pct: number }) {
  const fill = goalFill(pct);
  return <div className="wk-goal__fill" style={fill.style} data-part={fill.part || undefined} />;
}

function BarsBody({ spec, size, locale }: { spec: BarsWidgetSpec; size: { w: number; h: number }; locale: string }) {
  const max = Math.max(0, ...spec.values) || 1;
  // A narrow widget keeps its bars readable: the first ones that fit.
  const room = size.w <= 2 ? 5 : 12;
  const labels = spec.labels.slice(0, room);
  const [box, width] = useElementWidth<HTMLDivElement>();
  const cursor = useChartCursor(labels.length, (x) =>
    width > 0 ? Math.max(0, Math.min(labels.length - 1, Math.floor((x / width) * labels.length))) : -1,
  );
  const [over, setOver] = useState<{ x: number; y: number } | null>(null);
  // Over the bar's number: where the bar stands is the layout's to say.
  useLayoutEffect(() => {
    const bar = cursor.at === null || width < 1 ? null : (box.current?.children[cursor.at] as HTMLElement | undefined);
    const value = bar?.querySelector<HTMLElement>(".wk-bar__v");
    setOver(bar && value ? { x: bar.offsetLeft + bar.offsetWidth / 2, y: value.offsetTop } : null);
  }, [cursor.at, box, width]);
  const tip: ChartTipAt =
    over && cursor.at !== null
      ? { ...over, text: seriesTip(labels, spec.values, (v) => formatWithUnit(v, spec.unit, locale))(cursor.at) }
      : null;
  return (
    <>
      {spec.unit && <div className="wk-cap">{spec.unit}</div>}
      <div className="wk-bars" ref={box} {...cursor.props}>
        {labels.map((_, i) => {
          const value = spec.values[i] ?? 0;
          return (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: the bars of one widget, in order
              key={i}
              className="wk-bar"
              data-alert={i === spec.alertIndex || undefined}
              data-dim={(cursor.at !== null && cursor.at !== i) || undefined}
            >
              {/* Only the number: the unit is the tag above the bars, said once (and in the tip). */}
              <span className="wk-bar__v">{formatWidgetNumber(value, locale)}</span>
              <span className="wk-bar__b" style={{ height: `${Math.max(4, (Math.max(0, value) / max) * 100)}%` }} />
            </div>
          );
        })}
        <ChartTip tip={tip} width={width} />
        <span className="ac-visually-hidden" aria-live="polite">
          {tip?.text}
        </span>
      </div>
      <div className="wk-axis">
        {labels.map((label, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the labels, in order
          <span key={i}>{label}</span>
        ))}
      </div>
    </>
  );
}

function LineBody({
  spec,
  color,
  size,
  locale,
  label,
}: {
  spec: LineWidgetSpec;
  color: WidgetColor;
  size: { w: number; h: number };
  locale: string;
  label?: string | undefined;
}) {
  const last = spec.values[spec.values.length - 1];
  // Seven labels at most under the line: the first, the last and evenly between.
  const step = Math.max(1, Math.ceil(spec.labels.length / 7));
  return (
    <>
      {spec.unit && <div className="wk-cap">{spec.unit}</div>}
      <DitherLine
        className="wk-line"
        values={spec.values}
        color={color}
        // As tall as the card's free height (its rows are fixed, ADR 0135 §23), this much at the least.
        height={size.h >= 4 ? 160 : size.h === 3 ? 96 : 56}
        fill
        dot
        tip={seriesTip(spec.labels, spec.values, (v) => formatWithUnit(v, spec.unit, locale))}
        label={label}
      />
      <div className="wk-axis wk-axis--line">
        {spec.labels.map((label, i) =>
          i % step === 0 || i === spec.labels.length - 1 ? (
            // biome-ignore lint/suspicious/noArrayIndexKey: the labels, in order
            <span key={i}>{label}</span>
          ) : null,
        )}
      </div>
      {!spec.note && last !== undefined && <div className="wk-sub">{formatWithUnit(last, spec.unit, locale)}</div>}
    </>
  );
}

function ListBody({ spec }: { spec: ListWidgetSpec }) {
  return (
    <ul className="wk-list">
      {spec.rows.map((row, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the rows, in order
        <li key={i}>
          <Icon name={row.tone === "warn" ? "alert" : row.tone === "ok" ? "check" : "document"} size={16} />
          <span className="wk-list__t">{row.text}</span>
          {row.meta && (
            <span className="wk-list__s" data-tone={row.tone}>
              {row.meta}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function TextBody({ spec }: { spec: TextWidgetSpec }) {
  return (
    <ul className="wk-text">
      {spec.items.map((item, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the sentences, in order
        <li key={i}>{item}</li>
      ))}
    </ul>
  );
}

/** Densities of the agent's dither, from the strongest part to the faintest (shares, days). */
const DENSITY = [0.9, 0.55, 0.3, 0.14];

/** The agent's dither tile at each density, as a CSS background. */
function useDensityTiles(color: WidgetColor): (i: number) => string {
  const dark = useDarkTheme();
  const { fill } = widgetTones(color, dark);
  return (i) => `${ditherTile(fill, DENSITY[Math.min(i, DENSITY.length - 1)] ?? 0.14)} 0 0 / 8px 8px`;
}

/** Two to four numbers side by side, each with its name, how it moved and a short trend. */
function StatsBody({ spec, color, locale }: { spec: StatsWidgetSpec; color: WidgetColor; locale: string }) {
  const values = spec.items.map((it) => formatWidgetNumber(it.value, locale));
  const readings = spec.items.map((it, i) => [it.prefix, values[i], it.suffix].filter(Boolean).join(""));
  // Both halves of a scoreboard take the type size that fits the longer of the two readings.
  const longest = Math.max(1, ...readings.map((value) => value.length));
  const labels = spec.items.map((it) => it.label);
  const word = Math.max(1, ...labels.map(longestLabelWord));
  const widths = readings.length === 2 ? pairWidths(readings[0] ?? "", readings[1] ?? "", labels) : null;
  const style = {
    "--n": spec.items.length,
    "--stat-chars": longest,
    "--label-ems": word * 0.55,
    ...(widths && { "--pair-columns": `${widths[0]}fr ${widths[1]}fr`, "--pair-places": widths[0] + widths[1] }),
  } as CSSProperties;
  return (
    <div className="wk-stats" style={style} data-many={spec.items.length > 2 || undefined}>
      {spec.items.map((it, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the numbers, in order
        <div key={i} className="wk-stat">
          <span className="wk-stat__l">{it.label}</span>
          <span className="wk-stat__v">
            {it.prefix && <small className="wk-stat__pre">{it.prefix}</small>}
            <Figure text={values[i] ?? ""} />
            {it.suffix && <small className="wk-stat__suf">{it.suffix}</small>}
          </span>
          {it.delta && (
            <span className="wk-stat__d">
              <Delta delta={it.delta} />
            </span>
          )}
          {it.spark && it.spark.length > 1 && (
            <DitherLine className="wk-stat__spark" values={it.spark} color={color} height={36} dot label={it.label} />
          )}
        </div>
      ))}
    </div>
  );
}

/** A ranking: the name, a bar lying down from the same start, the move and the number, each in its own column. */
function RankBody({ spec, locale }: { spec: RankWidgetSpec; locale: string }) {
  const max = Math.max(1, ...spec.rows.map((r) => Math.max(0, r.value)));
  return (
    <div className="wk-rank">
      {spec.unit && <div className="wk-rank__unit">{spec.unit}</div>}
      <ol>
        {spec.rows.map((r, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the rows, in order
          <li key={i}>
            <span className="wk-rank__l" title={r.label}>
              {r.label}
            </span>
            <span className="wk-rank__bar" aria-hidden="true">
              <span style={{ width: `${Math.max(1.2, (Math.max(0, r.value) / max) * 100)}%` }} />
            </span>
            <span className="wk-rank__d">{r.delta && <Delta delta={r.delta} />}</span>
            <span className="wk-rank__v">{formatWidgetNumber(r.value, locale)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

/** The day `iso` ("YYYY-MM-DD") at noon UTC: whole days, whatever the reader's zone. */
const dayAt = (iso: string) => new Date(`${iso}T12:00:00Z`);

/**
 * Days as pixels: a column per week (Monday on top), a cell per day, denser the more it had; the months over the
 * columns and the weekdays beside the rows in the reader's language, the last day outlined.
 */
function DaysBody({
  spec,
  color,
  locale,
  words,
}: {
  spec: DaysWidgetSpec;
  color: WidgetColor;
  locale: string;
  words?: WidgetWords | undefined;
}) {
  const tile = useDensityTiles(color);
  const values = spec.values;
  const max = Math.max(1, ...values);
  const end = dayAt(spec.end);
  const start = new Date(end.getTime() - (values.length - 1) * 86_400_000);
  const lead = (start.getUTCDay() + 6) % 7;
  const cells: (number | null)[] = [...Array<null>(lead).fill(null), ...values];
  const weeks = Math.ceil(cells.length / 7);
  const month = new Intl.DateTimeFormat(locale, { month: "short", timeZone: "UTC" });
  const weekday = new Intl.DateTimeFormat(locale, { weekday: "narrow", timeZone: "UTC" });
  const months: { col: number; name: string }[] = [];
  for (let w = 0; w < weeks; w++) {
    const day = new Date(start.getTime() + (w * 7 - lead) * 86_400_000);
    if (w === 0 || day.getUTCDate() <= 7) months.push({ col: w, name: month.format(day).replace(/\.$/, "") });
  }
  // A Monday to name the rows by (2024-01-01 was one).
  const monday = Date.UTC(2024, 0, 1, 12);
  const level = (v: number) => (v <= 0 ? -1 : v >= max * 0.75 ? 0 : v >= max * 0.5 ? 1 : v >= max * 0.25 ? 2 : 3);
  return (
    <div className="wk-days" style={{ "--weeks": weeks } as CSSProperties}>
      <div className="wk-days__months" aria-hidden="true">
        {months.map((m) => (
          <span key={m.col} style={{ gridColumn: m.col + 2 }}>
            {m.name}
          </span>
        ))}
      </div>
      <div className="wk-days__grid" role="img" aria-label={spec.unit ?? undefined}>
        {[0, 2, 4, 6].map((d) => (
          <span key={`d${d}`} className="wk-days__wd" style={{ gridRow: d + 1, gridColumn: 1 }} aria-hidden="true">
            {weekday.format(new Date(monday + d * 86_400_000))}
          </span>
        ))}
        {cells.map((v, i) => {
          const l = v === null ? -2 : level(v);
          return (
            <span
              // biome-ignore lint/suspicious/noArrayIndexKey: one cell per day, in order
              key={i}
              className="wk-days__c"
              data-l={l}
              data-today={i === cells.length - 1 || undefined}
              style={{
                gridRow: (i % 7) + 1,
                gridColumn: Math.floor(i / 7) + 2,
                ...(l >= 0 ? { background: tile(l) } : {}),
              }}
            />
          );
        })}
      </div>
      {words && (
        <div className="wk-days__key" aria-hidden="true">
          <span>{words.fewer}</span>
          {[3, 2, 1, 0].map((l) => (
            <i key={l} style={{ background: tile(l) }} />
          ))}
          <span>{words.more}</span>
        </div>
      )}
    </div>
  );
}

/**
 * Services and their checks: a row each (one grid for all, so every strip starts and ends at the same x), its last
 * checks as ticks and its state in words, in the attention tone when it isn't fine.
 */
function StatusBody({ spec }: { spec: StatusWidgetSpec }) {
  return (
    <ul className="wk-status">
      {spec.rows.map((r, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the rows, in order
        <li key={i} data-state={r.state}>
          <Icon name={r.state === "ok" ? "check" : "alert"} size={16} />
          <span className="wk-status__l" title={r.label}>
            {r.label}
          </span>
          <span className="wk-status__ticks" aria-hidden="true">
            {r.checks.map((c, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: the checks, in order
              <i key={j} data-c={c >= 1 ? "ok" : c > 0 ? "slow" : "down"} />
            ))}
          </span>
          <span className="wk-status__v">{r.value}</span>
        </li>
      ))}
    </ul>
  );
}

/**
 * Steps that lose people on the way: a row each, its bar as wide as the first step's. Full, those who got here;
 * light, those this step lost; empty, those lost before. The number at the row's end, the share that went on beside
 * the step's name.
 */
function FunnelBody({
  spec,
  color,
  locale,
  words,
}: {
  spec: FunnelWidgetSpec;
  color: WidgetColor;
  locale: string;
  words?: WidgetWords | undefined;
}) {
  const tile = useDensityTiles(color);
  const first = spec.steps[0]?.value || 1;
  return (
    <ol className="wk-funnel">
      {spec.steps.map((step, i) => {
        const prev = spec.steps[i - 1]?.value ?? step.value;
        const kept = (step.value / first) * 100;
        const lost = ((prev - step.value) / first) * 100;
        const pct = prev > 0 ? `${formatWidgetNumber((step.value / prev) * 100, locale, 0)}%` : "";
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: the steps, in order
          <li key={i}>
            <span className="wk-funnel__l">
              {step.label}
              {i > 0 && pct && <span className="wk-funnel__p">{words ? words.went(pct) : pct}</span>}
            </span>
            <span className="wk-funnel__v">{formatWidgetNumber(step.value, locale)}</span>
            <span className="wk-funnel__bar" aria-hidden="true">
              <span className="wk-funnel__kept" style={{ width: `${Math.min(100, kept)}%` }} />
              {lost > 0 && <span className="wk-funnel__lost" style={{ width: `${lost}%`, background: tile(2) }} />}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

/** Parts of a whole: one bar cut in the agent's dither, densest first, and the legend with each part's share. */
function ShareBody({ spec, color, locale }: { spec: ShareWidgetSpec; color: WidgetColor; locale: string }) {
  const tile = useDensityTiles(color);
  const total = spec.parts.reduce((sum, p) => sum + Math.max(0, p.value), 0) || 1;
  const pct = (v: number) => `${formatWidgetNumber((Math.max(0, v) / total) * 100, locale, 0)}%`;
  return (
    <>
      <div className="wk-share" aria-hidden="true">
        {spec.parts.map((p, i) => (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: the parts, in order
            key={i}
            className="wk-share__seg"
            style={{ flexGrow: Math.max(0, p.value), background: tile(i) }}
          />
        ))}
      </div>
      <ul className="wk-share__legend">
        {spec.parts.map((p, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts, in order
          <li key={i}>
            <i style={{ background: tile(i) }} />
            <span title={p.label}>{p.label}</span>
            <b>{pct(p.value)}</b>
          </li>
        ))}
      </ul>
    </>
  );
}

/**
 * A widget being built: the agent's dither with a wave walking across it (one frame, still, with reduced motion or
 * when nothing is being built).
 */
export function BuildingDither({ color, still = false }: { color: WidgetColor; still?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const dark = useDarkTheme();
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    const [r, g, b] = parseColor(widgetTones(color, dark).fill);
    const draw = (t: number) => {
      const cols = Math.max(1, Math.round((el.clientWidth || 240) / WIDGET_CELL));
      const rows = Math.max(1, Math.round((el.clientHeight || 64) / WIDGET_CELL));
      if (el.width !== cols || el.height !== rows) {
        el.width = cols;
        el.height = rows;
      }
      const img = ctx.createImageData(cols, rows);
      const phase = (t / 1400) % 1;
      for (let y = 0; y < rows; y++)
        for (let x = 0; x < cols; x++) {
          const u = x / cols;
          const near = Math.max(0, 0.55 - Math.abs(u - phase) * 2.2);
          const v = 0.12 + near + 0.08 * Math.sin(u * 12 + y * 0.6 + t / 400);
          if (v <= bayerAt(x, y)) continue;
          const i = (y * cols + x) * 4;
          img.data[i] = r;
          img.data[i + 1] = g;
          img.data[i + 2] = b;
          img.data[i + 3] = 255;
        }
      ctx.putImageData(img, 0, 0);
    };
    if (still || prefersReducedMotion() || typeof requestAnimationFrame !== "function") {
      draw(700);
      return;
    }
    // About 20 frames a second: a slow wave, a light load beside a board of live widgets.
    let frame = 0;
    let drawn = -Infinity;
    const tick = (t: number) => {
      if (t - drawn >= 50) {
        draw(t);
        drawn = t;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [color, dark, still]);
  return <canvas ref={canvas} className="wk-build__dither" />;
}
