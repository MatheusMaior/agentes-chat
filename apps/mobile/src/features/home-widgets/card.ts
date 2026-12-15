import { type Widget, type WidgetSpec, widgetWaiting } from "@agenteschat/client";
import { dark, light, type ThemeColors } from "@agenteschat/tokens";
import { contrastOf, mixHex } from "@agenteschat/ui/agent/engine";
import { curvePieces } from "@agenteschat/ui/sky/chart";
import { clipText, kpiText } from "@agenteschat/ui/widgets/spec";
import { parseDay, shareParts } from "../dashboards/kinds";
import { formatWidgetNumber, formatWithUnit, goalShare, shownWidgetTitle, widgetTones } from "../dashboards/logic";
import { type AgentColor, previewOf } from "../shared/logic";

/**
 * All the widget extension and the launcher get (ADR 0307). The key is local to this choice on this phone.
 * Keep this an allowlist: even a card with no data must never fall back to the prompt, failure detail or history.
 */
export interface HomeCard {
  key: string;
  title: string;
  value: string;
  lines: string[];
  stamp: string;
  status: string;
  light: string;
  dark: string;
  agent?: string;
  face?: string;
  delta?: { text: string; up: boolean };
  chart?: Chart;
}

export type CardLook = Pick<HomeCard, "agent" | "face" | "light" | "dark">;

/** Fractions in drawing order. Both native views can draw at their own size, in the agent's own ink. */
interface Chart {
  style: "line" | "bars" | "goal" | "share";
  points: number[];
  /** The two control heights per segment of the dashboard's smooth line. The x positions are thirds. */
  controls?: number[];
  labels?: string[];
  readings?: string[];
  unit?: string;
  note?: string;
  focus?: number;
  /** Height of zero for bars that go below it. */
  zero?: number;
}

const line = (s: string) => clipText(previewOf(s), 128);
const pair = (a: string, b?: string) => [a, b].filter(Boolean).join(" · ");

// Both native views also use the chart stroke for highlighted text. Check the lightest card surface in each
// theme, keeping the agent's tone when possible. Rechecking a saved card on a background wake is a no-op.
function readableInk(stroke: string, theme: ThemeColors): string {
  let ink = stroke;
  for (let step = 1; step <= 20 && contrastOf(ink, theme.raised2) < 4.5; step++) {
    ink = mixHex(stroke, theme.ink, step / 20);
  }
  return ink;
}

/** Include zero on a bar chart and use all the height for a trend, even below zero. */
function series(style: "line" | "bars", values?: number[]): Chart | undefined {
  if (!values?.length || (style === "line" && values.length < 2)) return;
  const low = style === "bars" ? Math.min(0, ...values) : Math.min(...values);
  const high = style === "bars" ? Math.max(0, ...values) : Math.max(...values);
  const points = values.map((n) => (low === high ? (style === "line" ? 0.5 : 0) : (n - low) / (high - low)));
  if (style === "line" && points.length > 2) {
    const curve = curvePieces(points.map((p, i) => [i, p]));
    return { style, points, controls: curve.flatMap(({ c1, c2 }) => (c1 && c2 ? [c1[1], c2[1]] : [])) };
  }
  return { style, points, ...(style === "bars" && low < 0 ? { zero: -low / (high - low) } : {}) };
}

type Content = Pick<HomeCard, "value" | "lines" | "chart" | "delta">;

/** A single reading with its context, or the first few rows for a list. The whole card opens on tap. */
function content(spec: WidgetSpec, locale: string): Content {
  const number = (v: number) => formatWidgetNumber(v, locale);
  const rows = (lines: string[]): Content => ({ value: "", lines: lines.slice(0, 4) });
  switch (spec.kind) {
    case "kpi":
      return {
        value: kpiText(spec, number(spec.value)),
        lines: [spec.note ?? ""],
        ...(spec.delta ? { delta: { text: line(spec.delta.text), up: spec.delta.up } } : {}),
        chart: series("line", spec.spark),
      };
    case "goal":
      return {
        value: `${number(spec.pct)}%`,
        lines: [spec.line],
        chart: { style: "goal", points: [goalShare(spec.pct)] },
      };
    case "line":
    case "bars": {
      const i = (spec.kind === "bars" ? spec.alertIndex : undefined) ?? spec.values.length - 1;
      const chart = series(spec.kind, spec.values);
      // Keep the actual labels and readings for a full bar chart, and a single reading for a narrow placement.
      if (chart && spec.kind === "bars") {
        chart.labels = spec.labels.map((label) => clipText(line(label), 32));
        chart.readings = spec.values.map(number);
        if (spec.unit) chart.unit = line(spec.unit);
        if (spec.note) chart.note = line(spec.note);
        if (spec.alertIndex !== undefined) chart.focus = spec.alertIndex;
      }
      return {
        value: formatWithUnit(spec.values[i] ?? 0, spec.unit, locale),
        lines: [pair(spec.labels[i] ?? "", spec.note)],
        chart,
      };
    }
    case "days": {
      const end = parseDay(spec.end);
      return {
        value: formatWithUnit(spec.values.at(-1) ?? 0, spec.unit, locale),
        lines: [end ? end.toLocaleDateString(locale, { timeZone: "UTC", month: "short", day: "numeric" }) : spec.end],
        chart: series("bars", spec.values.slice(-14)),
      };
    }
    case "list":
      return rows(spec.rows.map((r) => pair(r.text, r.meta)));
    case "text":
      return rows(spec.items);
    case "stats":
      return rows(spec.items.map((item) => pair(item.label, kpiText({ ...item, kind: "kpi" }, number(item.value)))));
    case "rank":
      return rows(spec.rows.map((r) => pair(r.label, formatWithUnit(r.value, spec.unit, locale))));
    case "status": {
      // Surface the failure even if the service is the last of many.
      const priority = { down: 0, warn: 1, ok: 2 };
      return rows(
        [...spec.rows].sort((a, b) => priority[a.state] - priority[b.state]).map((r) => pair(r.label, r.value)),
      );
    }
    case "funnel": {
      const last = spec.steps.at(-1);
      return {
        value: number(last?.value ?? 0),
        lines: [last?.label ?? ""],
        chart: series(
          "bars",
          spec.steps.map((s) => s.value),
        ),
      };
    }
    case "share": {
      const parts = shareParts(spec.parts);
      return {
        ...rows(parts.map((part) => pair(part.label, `${part.pct}%`))),
        chart: { style: "share", points: parts.map((p) => p.share) },
      };
    }
  }
}

export type CardSource = Pick<Widget, "kind" | "title" | "spec" | "refreshedAt" | "status" | "wait">;

export function homeCard(
  key: string,
  w: CardSource,
  color: AgentColor | CardLook,
  locale: string,
  say: (key: string) => string,
): HomeCard {
  const status = widgetWaiting(w)
    ? say("agora.sections.waiting")
    : w.status === "failed"
      ? say("widgets.status.failed")
      : w.status === "ok" && w.spec
        ? ""
        : say(w.status === "updating" ? "widgets.doing.updating" : "widgets.doing.building");
  const data: Content = w.spec ? content(w.spec, locale) : { value: "", lines: [] };
  // An absolute date and time stay accurate while the phone is offline or the app is asleep.
  const at = w.refreshedAt && new Date(w.refreshedAt);
  return {
    key,
    title: line(shownWidgetTitle(w.title, w.kind, say)),
    value: clipText(data.value, 64),
    lines: data.lines.map(line).filter(Boolean),
    stamp:
      at && Number.isFinite(at.getTime())
        ? at.toLocaleString(locale, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
        : "",
    status,
    light: readableInk(typeof color === "string" ? widgetTones(color, false).stroke : color.light, light),
    dark: readableInk(typeof color === "string" ? widgetTones(color, true).stroke : color.dark, dark),
    ...(typeof color !== "string" && color.agent ? { agent: line(color.agent) } : {}),
    ...(typeof color !== "string" && color.face ? { face: color.face } : {}),
    ...(data.delta ? { delta: data.delta } : {}),
    ...(data.chart ? { chart: data.chart } : {}),
  };
}
