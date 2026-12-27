import type { UsageOverview } from "@agenteschat/client";
import { formatTokensShort } from "@agenteschat/client/lib/format";
import { dayAxis, overviewDays } from "@agenteschat/client/lib/usage-overview";
import {
  dayMarks,
  dayName,
  dayParts,
  firstDay,
  recordUse,
  splitsDays,
  type UsageCut,
  type UsageCuts,
  type UsageWay,
} from "@agenteschat/client/lib/usage-parts";
import { ChartTip, RoleMark, useChartCursor, useElementSize } from "@agenteschat/ui";
import {
  type DayPlan,
  dayAt,
  dayMiddle,
  daySquares,
  dayTop,
  easeOut,
  markDots,
  markTop,
  planDays,
  type Rects,
  recordPlace,
} from "@agenteschat/ui/usage/days";
import { dayInk } from "@agenteschat/ui/usage/tones";
import { useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { AgentAvatar } from "@/components/AgentAvatar";
import { useDarkTheme } from "@/lib/grow";
import type { CutTones } from "./use-cut-tones";
import { usePlay } from "./use-play";

/** How many parts a day's tip names. */
const TIP_ROWS = 5;

function paint(canvas: HTMLCanvasElement | null, plan: DayPlan, groups: readonly Rects[]) {
  if (!canvas || plan.width < 10) return;
  const scale = Math.min(3, Math.max(1, Math.ceil(devicePixelRatio || 1)));
  const [w, h] = [Math.round(plan.width * scale), Math.round(plan.height * scale)];
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const g = canvas.getContext("2d");
  if (!g) return;
  g.setTransform(scale, 0, 0, scale, 0, 0);
  g.clearRect(0, 0, plan.width, plan.height);
  for (const { color, alpha, rects } of groups) {
    g.fillStyle = color;
    g.globalAlpha = alpha;
    for (let i = 0; i < rects.length; i += 4)
      g.fillRect(rects[i] as number, rects[i + 1] as number, rects[i + 2] as number, rects[i + 3] as number);
  }
  g.globalAlpha = 1;
}

/**
 * The period's days as columns of squares, each square a round number of tokens (ADR 0296, addendum of 2026-12-23): by
 * who used them, or one of them alone lit over the rest. The record day carries the face or the department's mark that used it most.
 */
export function DayChart({
  view,
  cuts,
  tones,
  focus,
  label,
  onUnit,
}: {
  view: UsageOverview;
  cuts: UsageCuts<UsageWay>;
  tones: CutTones;
  /** One agent, department, model or account alone, in its tone. */
  focus: { cut: UsageCut; tone: string } | null;
  label: string;
  /** How many tokens a square stands for, once the chart has a size. */
  onUnit?: (tokens: number) => void;
}) {
  const { t, i18n } = useTranslation();
  const locale = i18n.language;
  const dark = useDarkTheme();
  const [box, width, height] = useElementSize<HTMLDivElement>();
  const canvas = useRef<HTMLCanvasElement>(null);
  const first = firstDay(view);
  const days = useMemo(() => overviewDays(view), [view]);
  const totals = useMemo(() => days.map((d) => d.total), [days]);
  const plan = useMemo(() => planDays({ width, height }, totals, first), [width, height, totals, first]);
  const axis = useMemo(() => dayAxis(t, locale, days), [t, locale, days]);
  const today = view.days.length - 1;
  const cursor = useChartCursor(days.length, (x) => dayAt(plan, x) ?? -1, today);
  const drawn = plan.unit > 0;
  const rise = usePlay(900, `${view.period}:${view.account ?? ""}:${drawn}`);
  const lit = usePlay(380, `${cuts.by}:${focus?.cut.key ?? ""}`);
  const ink = dayInk(dark);
  const marks = first || !drawn ? [] : dayMarks(Math.max(0, ...totals));
  const named = splitsDays(cuts);
  useLayoutEffect(() => {
    if (!drawn) return;
    paint(canvas.current, plan, [
      { color: ink.rest, alpha: 1, rects: marks.flatMap((n) => markDots(plan, n)) },
      { color: ink.rest, alpha: 1, rects: [0, plan.base + 2, plan.right, 1] },
      ...daySquares(plan, {
        days,
        series: named ? cuts.shown.map((c) => ({ tone: tones.page.get(c.key) ?? ink.on, days: c.days })) : [],
        focus: focus && named ? { tone: focus.tone, days: focus.cut.days } : null,
        hot: cursor.at,
        ink,
        rise,
        lit,
      }),
    ]);
  });
  const { unit } = plan;
  useLayoutEffect(() => {
    if (unit > 0) onUnit?.(unit);
  }, [unit, onUnit]);

  // The record: of everything, or of the one alone; with agents or departments, under the one that used that day the most.
  const record = first || !drawn ? null : recordUse(cuts, totals.slice(0, view.days.length), focus?.cut ?? null);
  const best = record?.best;
  const place = record && recordPlace(plan, totals, record.at);
  const middle = record ? dayMiddle(plan, record.at) : 0;
  const arrived = easeOut((rise - 0.75) * 4);
  // As a part of the box, so the words go with it as it changes size.
  const across = (x: number) => `${(x / plan.width) * 100}%`;

  const hot = cursor.at === null || !drawn ? null : cursor.at;
  const day = hot === null ? undefined : days[hot];
  // A day without use has nothing to say: the record keeps its place.
  const told = !!day && day.total > 0;
  const parts = hot === null || !told || day.ahead ? [] : dayParts(cuts, hot, TIP_ROWS);
  const tokens = (n: number) => formatTokensShort(t, locale, n);
  return (
    <div
      className="uso-days"
      ref={box}
      data-named={best ? "" : undefined}
      {...cursor.props}
      role="img"
      aria-label={label}
    >
      <canvas ref={canvas} />
      {drawn && (
        <>
          {marks.map((n) => (
            <span key={n} className="uso-days__mark" style={{ top: markTop(plan, n) }}>
              {tokens(n)}
            </span>
          ))}
          {record && place && !told && arrived > 0 && (
            <span
              className="uso-days__record"
              data-side={place.before ? "start" : undefined}
              style={{ left: across(middle), top: place.top, opacity: arrived }}
            >
              {best?.mark ? (
                <RoleMark {...best.mark} size={24} />
              ) : (
                best && <AgentAvatar agentId={best.key} name={best.name} size="sm" />
              )}
              <b>{tokens(record.tokens)}</b>
            </span>
          )}
          {days.map((d, i) => {
            // The pointer's day says its own number in place of its neighbours'.
            const near = hot !== null && days.length > 8 && Math.abs(hot - i) < 3;
            const words = hot === i ? axis[i] || String(Number(d.date.slice(8))) : near ? "" : axis[i];
            return words ? (
              <span
                key={d.date}
                className="uso-days__name"
                data-first={i === 0 || undefined}
                data-on={(hot === null ? d.today : hot === i) || undefined}
                style={i === 0 ? undefined : { left: across(dayMiddle(plan, i)) }}
              >
                {words}
              </span>
            ) : null;
          })}
        </>
      )}
      <ChartTip
        above
        width={width}
        tip={
          hot !== null && told
            ? {
                x: dayMiddle(plan, hot),
                y: Math.min(dayTop(plan, day.total), plan.base - 24),
                text: (
                  <span className="uso-tip">
                    <b>
                      {dayName(locale, day.date)}
                      <em>{`${day.ahead ? "~" : ""}${tokens(day.total)}`}</em>
                    </b>
                    {parts.map((p) => (
                      <span key={p.key}>
                        <i style={{ background: tones.tip.get(p.key) ?? "var(--faint)" }} />
                        {p.name}
                        <em>{tokens(p.tokens)}</em>
                      </span>
                    ))}
                  </span>
                ),
              }
            : null
        }
      />
    </div>
  );
}
