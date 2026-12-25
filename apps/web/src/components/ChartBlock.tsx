import {
  barPointText,
  barSegments,
  type ChartSpec,
  chartData,
  chartShares,
  chartTable,
  formatChartValue,
  parseChart,
} from "@agenteschat/client/lib/chart";
import {
  type AgentColor,
  Button,
  ChartTip,
  type ChartTipAt,
  Dialog,
  DialogBody,
  gradientOf,
  lineAreaClip,
  paintCells,
  paintLineArea,
  useElementWidth,
} from "@agenteschat/ui";
import {
  axisOffsets,
  barCells,
  CHART_CELL,
  chartInk,
  chartRamp,
  chartSlices,
  nearestPoint,
  ringCells,
  seriesLinePoints,
  seriesTone,
  smoothPath,
} from "@agenteschat/ui/sky/chart";
import { chartBlockToWidgetSpec } from "@agenteschat/ui/widgets/spec";
import {
  type CSSProperties,
  createContext,
  memo,
  type PointerEvent,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";
import { CodeBlock } from "@/components/CodeBlock";
import { useOrg } from "@/components/org-context";
import { TableBox } from "@/components/TableBox";
import { TableCard } from "@/components/TableCard";
import { PinToDashboard } from "@/components/widgets/PinToDashboard";
import { useDarkTheme, useGrowFrom } from "@/lib/grow";
import { inlineWords } from "@/lib/markdown";

/** The color of the agent who wrote the message (its charts take its tones); sky elsewhere. */
export const ChartAccent = createContext<AgentColor>("sky");

/**
 * The agent's message a chart is in, where it can be pinned to a board as a widget (ADR 0135): its "Pin" button.
 * Null elsewhere (a notice, a consultation): no button.
 */
export const ChartMessage = createContext<{ messageId: string; agentId: string } | null>(null);

/** Charts already drawn once (by their data): one mounted again (its row drawn again) shouldn't grow in twice. */
const drawn = new Set<string>();
const ChartStill = createContext(false);

const reduceMotion = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** A ```chart block: the chart when its JSON reads as one, else its data as a table, else the code. */
export function ChartOrCode({ text }: { text: string }) {
  const { t, i18n } = useTranslation();
  const spec = useMemo(() => parseChart(text), [text]);
  if (spec) return <ChartBlock spec={spec} source={text} />;
  const data = chartData(text, i18n.language, { item: t("common.chartItem") });
  if (data)
    return (
      <>
        {data.title && (
          <p className="md__h">
            <strong>{data.title}</strong>
          </p>
        )}
        {data.subtitle && <p>{data.subtitle}</p>}
        <TableCard
          header={data.header}
          rows={data.rows}
          align={data.header.map((_, i) => (i ? "right" : "left"))}
          inline={inlineWords}
          preview
        />
      </>
    );
  return <CodeBlock lang="json" text={text} />;
}

/**
 * A chart in a message: clean shapes filled with a fine dither
 * in the agent's tones. Hover shows a value; "Tabela" flips the card to the same data as a table; full screen
 * grows out of the card with the chart big and its table under it.
 */
export function ChartBlock({
  spec,
  source,
}: {
  spec: ChartSpec;
  /** The block's JSON as written in the message: what "Pin" keeps. */
  source?: string;
}) {
  const { t } = useTranslation();
  const [table, setTable] = useState(false);
  const message = useContext(ChartMessage);
  const pinnable = useMemo(() => Boolean(message && source && chartBlockToWidgetSpec(source)), [message, source]);
  const [pinning, setPinning] = useState(false);
  const [still] = useState(() => {
    const key = JSON.stringify([spec.type, spec.title, spec.labels, spec.series, spec.value]);
    const seen = drawn.has(key);
    drawn.add(key);
    return seen;
  });
  const [open, setOpen] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const remember = useGrowFrom(open, card, ".chart-viewer");
  return (
    <figure className="chart-card" ref={card}>
      <figcaption className="chart-card__top ac-actline">
        <span className="chart-card__titles">
          <b>{spec.title}</b>
          {spec.subtitle && <small>{spec.subtitle}</small>}
        </span>
        <span className="ac-acts">
          {pinnable && (
            <Button
              variant="ghost"
              size="sm"
              iconOnly
              icon="pin"
              aria-label={t("widgets.pin.label")}
              title={t("widgets.pin.label")}
              onClick={() => setPinning(true)}
            />
          )}
          <Button variant="ghost" size="sm" aria-pressed={table} onClick={() => setTable((v) => !v)}>
            {t("common.table")}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            iconOnly
            icon="expand"
            aria-label={t("common.fullScreen")}
            title={t("common.fullScreen")}
            onClick={() => {
              remember();
              setOpen(true);
            }}
          />
        </span>
      </figcaption>
      <div className="chart-card__body">
        <ChartStill.Provider value={still}>
          {table ? <ChartTable spec={spec} /> : <ChartView spec={spec} />}
        </ChartStill.Provider>
      </div>
      <Dialog
        open={open}
        onOpenChange={setOpen}
        title={spec.title}
        description={spec.subtitle}
        closeLabel={t("common.close")}
        size="lg"
        className="chart-viewer"
      >
        <DialogBody className="chart-viewer__body">
          <ChartView spec={spec} big />
          <ChartTable spec={spec} />
        </DialogBody>
      </Dialog>
      {pinning && message && source && (
        <ChartPin
          messageId={message.messageId}
          agentId={message.agentId}
          block={source}
          onClose={() => setPinning(false)}
        />
      )}
    </figure>
  );
}

/** "Pin" on a chart: the dialog that puts it on My Home or a board, in the workspace on screen. */
function ChartPin(props: { messageId: string; agentId: string; block: string; onClose: () => void }) {
  const { org } = useOrg();
  return <PinToDashboard orgId={org.id} {...props} />;
}

/** The chart itself, with no card around it: a message's chart card, and a chart inside a live block (ADR 0113). */
export function ChartView({ spec, big = false }: { spec: ChartSpec; big?: boolean }) {
  switch (spec.type) {
    case "bar":
      return spec.vertical || spec.series.length > 1 ? (
        <SeriesBars spec={spec} big={big} />
      ) : (
        <BarChart spec={spec} big={big} />
      );
    case "line":
      return <LineChart spec={spec} big={big} />;
    case "pie":
      return <PieChart spec={spec} big={big} />;
    default:
      return <NumberChart spec={spec} big={big} />;
  }
}

function ChartTable({ spec }: { spec: ChartSpec }) {
  const { t, i18n } = useTranslation();
  const { header, rows } = chartTable(spec, i18n.language, {
    share: t("common.chartShare"),
  });
  return (
    <TableBox className="chart-table">
      <table>
        {/* A column with no name of its own still says what it holds to a screen reader. */}
        <thead className={header.some(Boolean) ? undefined : "ac-visually-hidden"}>
          <tr>
            {header.map((h, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: static table
              <th key={j} style={{ textAlign: j ? "right" : "left" }}>
                {h || (
                  <span className="ac-visually-hidden">{t(j ? "live.slides.chart.value" : "common.chartItem")}</span>
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: static table
            <tr key={i}>
              {r.map((c, j) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: static table
                <td key={j} style={{ textAlign: j ? "right" : "left" }}>
                  {c}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </TableBox>
  );
}

/* ---------- pieces ---------- */

/** True a frame after mount (so a width or a stroke can transition from zero); at once with reduced motion. */
function useShown() {
  const still = useContext(ChartStill);
  const [shown, setShown] = useState(() => still || reduceMotion());
  useEffect(() => {
    if (shown) return;
    const frame = requestAnimationFrame(() => setShown(true));
    return () => cancelAnimationFrame(frame);
  }, [shown]);
  return shown;
}

/* ---------- bars ---------- */

function BarChart({ spec, big }: { spec: ChartSpec; big: boolean }) {
  const { i18n } = useTranslation();
  const color = useContext(ChartAccent);
  const values = spec.series[0]?.values ?? [];
  const max = Math.max(0, ...values) || 1;
  const shown = useShown();
  const [rail, railWidth] = useElementWidth<HTMLSpanElement>();
  const [tip, setTip] = useState<ChartTipAt>(null);
  const [hot, setHot] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const height = big ? 20 : 14;
  return (
    <div
      className="chart-bars"
      data-big={big}
      ref={box}
      onPointerLeave={() => {
        setTip(null);
        setHot(null);
      }}
    >
      {spec.labels.map((label, i) => {
        const value = values[i] ?? 0;
        const share = Math.max(0, value) / max;
        return (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: the rows of one chart, in order
            key={i}
            className="chart-bar"
            data-dim={hot !== null && hot !== i}
            onPointerEnter={(e) => {
              const b = box.current?.getBoundingClientRect();
              const r = (
                e.currentTarget.querySelector(".chart-bar__rail") as HTMLElement | null
              )?.getBoundingClientRect();
              setHot(i);
              if (b && r)
                setTip({
                  x: r.left - b.left + r.width * share,
                  y: r.top - b.top,
                  text: `${label}: ${formatChartValue(value, spec.unit, i18n.language)}`,
                });
            }}
          >
            <span className="chart-bar__label">{label}</span>
            <span className="chart-bar__rail" ref={i === 0 ? rail : undefined} style={{ height }}>
              <span className="chart-bar__fill" style={{ width: shown ? `${share * 100}%` : 0 }}>
                <BarFill width={railWidth * share} height={height} color={color} lead={value === max} />
              </span>
            </span>
            <span className="chart-bar__value">{formatChartValue(value, spec.unit, i18n.language)}</span>
          </div>
        );
      })}
      <ChartTip tip={tip} />
    </div>
  );
}

function BarFill({ width, height, color, lead }: { width: number; height: number; color: AgentColor; lead: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const cols = Math.max(1, Math.round(width / CHART_CELL));
  const rows = Math.max(1, Math.round(height / CHART_CELL));
  useEffect(() => {
    const ramp = chartRamp(color);
    paintCells(canvas.current, cols, rows, barCells(cols, rows, lead), (v) => ramp[v] ?? null);
  }, [cols, rows, color, lead]);
  return <canvas ref={canvas} className="chart-cells" style={{ width, height }} />;
}

/**
 * Bars of several series (side by side, or stacked as parts of each label's total) or going up as columns: plain
 * fills, one tone of the agent's per series, so each series reads apart; a legend names them. One series going right
 * keeps the dithered bars above.
 */
function SeriesBars({ spec, big }: { spec: ChartSpec; big: boolean }) {
  const { i18n } = useTranslation();
  const color = useContext(ChartAccent);
  const dark = useDarkTheme();
  const shown = useShown();
  const [tip, setTip] = useState<ChartTipAt>(null);
  const [hot, setHot] = useState<number | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const bars = useMemo(() => barSegments(spec), [spec]);
  const slices = chartSlices(color, dark);
  const one = spec.series.length === 1;
  const tone = (k: number) => (one ? chartInk(color, dark) : seriesTone(slices, k, spec.series.length));
  const vertical = spec.vertical === true;
  const stacked = spec.stacked === true;
  const total = (i: number) => spec.series.reduce((a, s) => a + (s.values[i] ?? 0), 0);
  // Side by side, each series keeps its own lane across the track; stacked, they share the whole track.
  const lanes = stacked ? 1 : spec.series.length;
  const lane = (k: number) => {
    const at = `${((stacked ? 0 : k) / lanes) * 100}%`;
    const size = `calc(${100 / lanes}% - ${lanes > 1 ? 1 : 0}px)`;
    return vertical ? { left: at, width: size } : { top: at, height: size };
  };
  const point = (e: PointerEvent<HTMLElement>, i: number) => {
    const b = box.current?.getBoundingClientRect();
    const r = e.currentTarget.querySelector(".chart-col__track")?.getBoundingClientRect();
    setHot(i);
    if (!b || !r) return;
    const end = Math.max(0, ...(bars[i] ?? []).map((x) => x.to));
    const text = barPointText(spec, i, i18n.language);
    setTip(
      vertical
        ? { x: r.left - b.left + r.width / 2, y: r.top - b.top + r.height * (1 - end), text }
        : { x: r.left - b.left + r.width * end, y: r.top - b.top, text },
    );
  };
  return (
    <div
      className="chart-series"
      data-vertical={vertical}
      data-big={big}
      ref={box}
      onPointerLeave={() => {
        setTip(null);
        setHot(null);
      }}
    >
      <div className="chart-series__plot" style={vertical ? { height: big ? 260 : 150 } : undefined}>
        {spec.labels.map((label, i) => (
          <div
            // biome-ignore lint/suspicious/noArrayIndexKey: the labels of one chart, in order
            key={i}
            className="chart-col"
            data-dim={hot !== null && hot !== i}
            onPointerEnter={(e) => point(e, i)}
          >
            {!vertical && <span className="chart-bar__label">{label}</span>}
            <span className="chart-col__track" data-stacked={stacked} style={{ "--lanes": lanes } as CSSProperties}>
              {vertical && stacked && (
                // On its own stack, however short, so it reads as that column's total.
                <span
                  className="chart-col__total"
                  style={{ bottom: `${shown ? Math.max(0, ...(bars[i] ?? []).map((b) => b.to)) * 100 : 0}%` }}
                >
                  {formatChartValue(total(i), spec.unit, i18n.language)}
                </span>
              )}
              {(bars[i] ?? []).map((b) => (
                <span
                  key={b.series}
                  className="chart-col__bar"
                  data-end={b.end}
                  style={{
                    background: tone(b.series),
                    ...lane(b.series),
                    ...(vertical
                      ? { height: shown ? `${(b.to - b.from) * 100}%` : 0, bottom: `${b.from * 100}%` }
                      : { width: shown ? `${(b.to - b.from) * 100}%` : 0, left: `${b.from * 100}%` }),
                  }}
                />
              ))}
            </span>
            {!vertical && (
              <span className="chart-bar__value">
                {stacked
                  ? formatChartValue(total(i), spec.unit, i18n.language)
                  : spec.series.map((s) => formatChartValue(s.values[i] ?? 0, spec.unit, i18n.language)).join(" · ")}
              </span>
            )}
          </div>
        ))}
      </div>
      {vertical && (
        <div className="chart-col__labels">
          {spec.labels.map((l, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the labels, in order
            <span key={i}>{l}</span>
          ))}
        </div>
      )}
      {!one && (
        <div className="chart-legend">
          {spec.series.map((s, k) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the series, in order
            <span key={k}>
              <i style={{ background: tone(k) }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
      <ChartTip tip={tip} />
    </div>
  );
}

/* ---------- line ---------- */

/** Keep each tick under its point. Hidden labels still measure at the reader's font size as it changes. */
const LineAxis = memo(function LineAxis({
  points,
  labels,
  width,
}: {
  points: [number, number][];
  labels: string[];
  width: number;
}) {
  const axis = useRef<HTMLDivElement>(null);
  const [sizes, setSizes] = useState<Record<string, number>>({});
  useLayoutEffect(() => {
    const spans = axis.current?.querySelectorAll("span");
    if (!spans) return;
    const measure = () => setSizes(Object.fromEntries(labels.map((label, i) => [label, spans[i]?.clientWidth ?? 0])));
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    for (const span of spans) observer.observe(span);
    return () => observer.disconnect();
  }, [labels]);
  const ticks = points.map(([x], i) => ({ x, label: labels[i] ?? "" }));
  const offsets = axisOffsets(ticks, sizes, width);
  return (
    <div className="chart-line__x" ref={axis} role="img" aria-label={labels.join(", ")}>
      {labels.map((label, i) => {
        const tick = ticks[i];
        const left = tick && offsets.get(tick);
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: the labels of one chart, in order
          <span key={i} style={left === undefined ? { visibility: "hidden" } : { left }}>
            {label}
          </span>
        );
      })}
    </div>
  );
});

function LineChart({
  spec,
  big,
  spark = false,
  bleed = false,
  height,
}: {
  spec: ChartSpec;
  big: boolean;
  spark?: boolean;
  /** Edge to edge (a card's own chart): the line from side to side, its area down to the bottom. */
  bleed?: boolean;
  height?: number;
}) {
  const { i18n } = useTranslation();
  const color = useContext(ChartAccent);
  const dark = useDarkTheme();
  const shown = useShown();
  const [plot, width] = useElementWidth<HTMLDivElement>();
  const h = height ?? (big ? 260 : 150);
  const main = spec.series[0]?.values ?? [];
  const points = useMemo(
    () =>
      width < 10 || main.length === 0
        ? []
        : seriesLinePoints(
            spec.series.map((s) => s.values),
            width,
            h,
            bleed ? 0 : 8,
          ),
    [width, h, spec.series, main, bleed],
  );
  const ink = chartInk(color, dark);
  const slices = chartSlices(color, dark);
  const path = useRef<SVGPathElement>(null);
  const area = useRef<HTMLCanvasElement>(null);
  const [length, setLength] = useState(0);
  const [tip, setTip] = useState<ChartTipAt>(null);
  const [cursor, setCursor] = useState<number | null>(null);
  const first = points[0] ?? [];
  const at = cursor === null ? undefined : first[cursor];
  const peak = main.indexOf(Math.max(...main));

  // The area under the main line: a fine dither following the same curve; the stroke draws itself in.
  useLayoutEffect(() => {
    const el = path.current;
    if (!el || width < 10) return;
    setLength(el.getTotalLength());
    paintLineArea(area.current, first, width, h, color, dark, bleed);
  }, [width, h, color, dark, first, bleed]);

  return (
    <div className="chart-line" data-spark={spark} data-bleed={bleed || undefined}>
      <div
        className="chart-line__plot"
        ref={plot}
        style={{ height: h }}
        onPointerMove={
          spark
            ? undefined
            : (e) => {
                const r = e.currentTarget.getBoundingClientRect();
                const x = e.clientX - r.left;
                const i = nearestPoint(first, x);
                const p = first[i];
                if (!p) return;
                setCursor(i);
                setTip({
                  x: p[0],
                  y: p[1],
                  text: `${spec.labels[i]}: ${spec.series
                    .map((s) => formatChartValue(s.values[i] ?? 0, spec.unit, i18n.language))
                    .join(" · ")}`,
                });
              }
        }
        onPointerLeave={() => {
          setTip(null);
          setCursor(null);
        }}
      >
        <canvas
          ref={area}
          className="chart-cells chart-line__area"
          data-shown={shown}
          style={lineAreaClip(first, width, h)}
        />
        {width > 10 && (
          <svg viewBox={`0 0 ${width} ${h}`} width={width} height={h} aria-hidden="true">
            {!spark &&
              [0.25, 0.5, 0.75].map((k) => (
                <line key={k} x1={0} x2={width} y1={h * k} y2={h * k} className="chart-line__grid" />
              ))}
            {at && <line x1={at[0]} x2={at[0]} y1={0} y2={h} className="chart-line__cursor" />}
            {points.slice(1).map((pts, k) => (
              <path
                // biome-ignore lint/suspicious/noArrayIndexKey: the series, in order
                key={k}
                d={smoothPath(pts)}
                fill="none"
                stroke={seriesTone(slices, k + 1, spec.series.length)}
                strokeWidth={1.8}
                strokeDasharray="4 4"
              />
            ))}
            <path
              ref={path}
              d={smoothPath(first)}
              fill="none"
              stroke={ink}
              strokeWidth={big ? 2.25 : 1.8}
              strokeLinecap="round"
              className="chart-line__stroke"
              style={length ? { strokeDasharray: length, strokeDashoffset: shown ? 0 : length } : undefined}
            />
            {!spark &&
              first.map(([x, y], i) => (
                <circle
                  // biome-ignore lint/suspicious/noArrayIndexKey: the points, in order
                  key={i}
                  cx={x}
                  cy={y}
                  r={i === peak ? 4.5 : 3}
                  fill={i === peak ? ink : "var(--surface-sunken)"}
                  stroke={ink}
                  strokeWidth={2}
                  className="chart-line__point"
                  data-shown={shown}
                />
              ))}
          </svg>
        )}
        <ChartTip tip={tip} width={width} />
      </div>
      {!spark && <LineAxis points={first} labels={spec.labels} width={width} />}
      {!spark && spec.series.length > 1 && (
        <div className="chart-legend">
          {spec.series.map((s, k) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the series, in order
            <span key={k}>
              <i style={{ background: k === 0 ? ink : seriesTone(slices, k, spec.series.length) }} />
              {s.name}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------- pie ---------- */

function PieChart({ spec, big }: { spec: ChartSpec; big: boolean }) {
  const { i18n } = useTranslation();
  const color = useContext(ChartAccent);
  const dark = useDarkTheme();
  const size = big ? 220 : 132;
  const shares = useMemo(() => chartShares(spec), [spec]);
  // By the colors it resolves to: `sky` follows the workspace's accent.
  const [top, bottom] = gradientOf(color);
  const slices = useMemo(() => chartSlices([top, bottom], dark), [top, bottom, dark]);
  const values = spec.series[0]?.values ?? [];
  const total = values.reduce((a, b) => a + b, 0);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [tip, setTip] = useState<ChartTipAt>(null);
  const still = useContext(ChartStill);

  // The ring sweeps in clockwise once; then it stays drawn.
  useEffect(() => {
    const cells = Math.round(size / CHART_CELL);
    const draw = (sweep: number) =>
      paintCells(canvas.current, cells, cells, ringCells(cells, shares, sweep), (v) =>
        v < 0 ? null : (slices[v % slices.length] ?? null),
      );
    if (still || reduceMotion()) return draw(1);
    const start = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const p = Math.min(1, (now - start) / 700);
      draw(1 - (1 - p) ** 3);
      if (p < 1) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [size, shares, slices, still]);

  return (
    <div className="chart-pie">
      <div className="chart-pie__ring" style={{ width: size, height: size }}>
        <canvas ref={canvas} className="chart-cells" />
        <span className="chart-pie__total">
          {formatChartValue(total, spec.unit, i18n.language)}
          <small>{spec.series[0]?.name}</small>
        </span>
      </div>
      <ul className="chart-pie__legend" onPointerLeave={() => setTip(null)}>
        {spec.labels.map((label, i) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: the slices, in order
            key={i}
            onPointerEnter={() =>
              setTip({
                x: size / 2,
                y: 4,
                text: `${label}: ${formatChartValue(values[i] ?? 0, spec.unit, i18n.language)}`,
              })
            }
          >
            <i style={{ background: slices[i % slices.length] }} />
            <span>{label}</span>
            <b>{formatChartValue(Math.round((shares[i] ?? 0) * 100), "%", i18n.language)}</b>
          </li>
        ))}
      </ul>
      <ChartTip tip={tip} />
    </div>
  );
}

/* ---------- number ---------- */

function NumberChart({ spec, big }: { spec: ChartSpec; big: boolean }) {
  const { i18n } = useTranslation();
  const hasLine = spec.labels.length > 1 && (spec.series[0]?.values.length ?? 0) > 1;
  return (
    <div className="chart-number" data-big={big}>
      <div>
        <div className="chart-number__value">{formatChartValue(spec.value ?? 0, spec.unit, i18n.language)}</div>
        {spec.delta && <div className="chart-number__delta">{spec.delta}</div>}
      </div>
      {hasLine && (
        <div className="chart-number__spark">
          <LineChart spec={spec} big={big} spark height={big ? 110 : 56} />
        </div>
      )}
    </div>
  );
}
