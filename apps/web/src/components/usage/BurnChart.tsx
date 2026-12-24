import type { UsageOutlook } from "@agenteschat/client";
import { formatPercent, formatShortDate, formatTime } from "@agenteschat/client/lib/format";
import {
  barWords,
  burnAxis,
  burnBars,
  burnLabels,
  burnValue,
  limitFrom,
  whoElse,
  whoUsed,
} from "@agenteschat/client/lib/usage-overview";
import { ChartTip, lineAreaClip, paintLineArea, useChartCursor, useElementWidth } from "@agenteschat/ui";
import { chartInk, colorTones, nearestPoint, smoothPath } from "@agenteschat/ui/sky/chart";
import { type CSSProperties, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentWho } from "@/components/AgentAvatar";
import { useOrg } from "@/components/org-context";
import { colorOf } from "@/components/Sky";
import { useDirectory } from "@/hooks/useDirectory";
import { useDarkTheme } from "@/lib/grow";
import { burnMarks, type MarkBox } from "./burn-marks";

/*
 * One account's window (ADR 0296): how full it is, at this pace, and who filled it.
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

export function BurnChart({ outlook, label }: { outlook: UsageOutlook; label: string }) {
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
    limit: y(100),
    bars: drawn.map(barBox),
  });
  // As a part of the plot, so what stands on it goes with it as it changes size.
  const across = (px: number) => `${(px / width) * 100}%`;
  // Words in the plot's second half hold on to its end, so a wider or narrower one never pushes them past it.
  const place = (b: MarkBox | null): CSSProperties => {
    if (!b || width === 0) return { left: 0, top: 0, visibility: "hidden" };
    const after = width - b.left - b.width;
    return b.left > after ? { right: across(after), top: b.top } : { left: across(b.left), top: b.top };
  };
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
        {stopX !== null && <span className="uso-burn__stop" style={{ left: across(stopX), right: 0, top: PAD_TOP }} />}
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
                    style={{ left: across(b.left), width: across(b.width), height: b.height }}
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
          <svg
            viewBox={`0 0 ${width} ${CHART_H}`}
            width="100%"
            height={CHART_H}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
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
