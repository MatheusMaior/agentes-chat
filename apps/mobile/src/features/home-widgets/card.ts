import { type Widget, type WidgetSpec, widgetWaiting } from "@agenteschat/client";
import { clockHour } from "@agenteschat/client/lib/format";
import { dark, light, type ThemeColors } from "@agenteschat/tokens";
import { contrastOf, mixHex } from "@agenteschat/ui/agent/engine";
import { curvePieces } from "@agenteschat/ui/sky/chart";
import {
  type CustomWidgetSpec,
  fillText,
  numberOf,
  primaryIndex,
  safeOpenUrl,
  textOf,
} from "@agenteschat/ui/widgets/custom";
import {
  type GroundTones,
  groundTones,
  layoutForReading,
  scoreDigits,
  type WidgetLook,
  type WidgetReadingLayout,
  type WidgetTexture,
  type WidgetVoice,
} from "@agenteschat/ui/widgets/look";
import { clipText, kpiText, noteOfSpec } from "@agenteschat/ui/widgets/spec";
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
  /** A real agent note, distinct from a value's caption. Never a prompt or the cause of a failure. */
  note?: string;
  /** Only healthy readings get a special layout. A small host can always fall back to the text in lines. */
  layout?: WidgetReadingLayout;
  portrait?: string;
  scores?: { label: string; value: string }[];
  delta?: { text: string; up: boolean };
  chart?: Chart;
  /**
   * Its look (ADR 0324 §7): its ground's colours in each theme, the voice of its reading and its texture. On the Home
   * Screen a widget is alone, so it always shows it. Absent: the standard card.
   */
  look?: { voice: WidgetVoice; texture: WidgetTexture; light: HomeTones; dark: HomeTones };
  /**
   * A custom widget's countdown, when it is the card's reading (ADR 0324 §7): the time it counts to, run by the
   * system's clock, and its words once there. `value` says that time, so the card stays the same as time passes
   * (the store reloads the system's widgets only for a changed card) and is right wherever the countdown isn't drawn.
   */
  countdown?: { to: string; done: string };
  /**
   * A custom widget's main button (ADR 0324 §7): its words, and the address an `open` one opens. Any other opens the
   * widget in the app, where a change counts.
   */
  button?: { label: string; url?: string };
}

/**
 * A ground's colours in one theme (ADR 0324 §7): what the native views paint and write with, each `#rrggbb` (the
 * texture's cells laid over the ground). The Home Screen draws no edge: the wallpaper is around it.
 */
export type HomeTones = Pick<
  GroundTones,
  "ground" | "ink" | "muted" | "accent" | "go" | "goInk" | "line" | "good" | "bad"
>;

export type CardLook = Pick<HomeCard, "agent" | "face" | "portrait" | "light" | "dark"> & {
  makePortrait?: () => string | undefined;
};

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
const when = (at: Date, locale: string) =>
  at.toLocaleString(locale, { day: "numeric", month: "short", hour: clockHour(locale), minute: "2-digit" });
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

type Content = Pick<HomeCard, "value" | "lines" | "chart" | "delta" | "countdown" | "button">;

/** How a custom widget's countdown reads as the card is written: the time then, and the reader's "Now". */
interface Clock {
  now: number;
  done: string;
}

/** A single reading with its context, or the first few rows for a list. The whole card opens on tap. */
function content(spec: WidgetSpec, locale: string, clock: Clock): Content {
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
    case "custom":
      return customContent(spec, number, (at) => when(at, locale), clock);
  }
}

/**
 * A custom widget (ADR 0324 §7): its first number, word or countdown, with its captions, or else its first list's
 * rows; and its main button.
 */
function customContent(
  spec: CustomWidgetSpec,
  number: (v: number) => string,
  time: (at: Date) => string,
  clock: Clock,
): Content {
  let value = "";
  let countdown: HomeCard["countdown"];
  const lines: string[] = [];
  const button = mainButton(spec, number);
  for (const part of spec.parts) {
    if (part.type === "number" && !value) {
      const n = numberOf(part, spec.data);
      if (n !== null) value = [part.prefix, number(n), part.unit].filter(Boolean).join(" ");
    } else if (part.type === "word" && !value) {
      const t = textOf(part, spec.data);
      if (t) value = fillText(t, spec.data, number);
    } else if (part.type === "countdown" && !value) {
      const at = Date.parse(textOf(part, spec.data) ?? "");
      if (Number.isNaN(at)) continue;
      const done = clipText(line(part.done || clock.done), 64);
      value = at <= clock.now ? done : time(new Date(at));
      countdown = { to: new Date(at).toISOString(), done };
    } else if (part.type === "caption") {
      lines.push(fillText(part.text, spec.data, number));
    } else if (part.type === "list" && !value && lines.length === 0) {
      return {
        value: "",
        lines: part.rows.slice(0, 4).map((r) => pair(r.text, r.meta)),
        ...(button ? { button } : {}),
      };
    }
  }
  return { value, lines: lines.slice(0, 2), ...(countdown ? { countdown } : {}), ...(button ? { button } : {}) };
}

/** A custom widget's main button: its words, and its address when it opens one that is safe to open. */
function mainButton(spec: CustomWidgetSpec, number: (v: number) => string): HomeCard["button"] {
  const buttons = spec.buttons ?? [];
  const main = buttons[primaryIndex(buttons)];
  if (!main) return undefined;
  const label = clipText(line(fillText(main.label, spec.data, number)), 32);
  if (!label) return undefined;
  const url = "open" in main.action ? safeOpenUrl(main.action.open) : null;
  return url ? { label, url } : { label };
}

/** A colour as the native views read it: `#rrggbb`, an `rgba()` one laid over the ground it is drawn on. */
function opaque(color: string, ground: string): string {
  const m = /^rgba\((\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\)$/.exec(color);
  if (!m) return color;
  const hex = `#${[m[1], m[2], m[3]].map((v) => Number(v).toString(16).padStart(2, "0")).join("")}`;
  return mixHex(ground, hex, Number(m[4]));
}

/** A look's colours in each theme, as the native views read them (no more than they draw with). */
function lookOf(look: WidgetLook): NonNullable<HomeCard["look"]> {
  const tones = (dark: boolean): HomeTones => {
    const t = groundTones(look.ground, dark);
    const keep = ["ground", "ink", "muted", "accent", "go", "goInk", "line", "good", "bad"] as const;
    return Object.fromEntries(keep.map((k) => [k, opaque(t[k], t.ground)])) as HomeTones;
  };
  return { voice: look.voice, texture: look.texture, light: tones(false), dark: tones(true) };
}

export type CardSource = Pick<Widget, "kind" | "title" | "spec" | "refreshedAt" | "status" | "wait" | "look">;

/** The card a Home Screen widget shows, written at `now`. */
export function homeCard(
  key: string,
  w: CardSource,
  color: AgentColor | CardLook,
  locale: string,
  say: (key: string) => string,
  now = Date.now(),
): HomeCard {
  const status = widgetWaiting(w)
    ? say("agora.sections.waiting")
    : w.status === "failed"
      ? say("widgets.status.failed")
      : w.status === "ok" && w.spec
        ? ""
        : say(w.status === "updating" ? "widgets.doing.updating" : "widgets.doing.building");
  const clock = { now, done: say("widgets.kindWords.leftDone") };
  const data: Content = w.spec ? content(w.spec, locale, clock) : { value: "", lines: [] };
  const layout = !status ? layoutForReading(w.spec, w.look) : null;
  const scores =
    layout === "score" && w.spec?.kind === "stats"
      ? w.spec.items.map((item) => ({
          label: line(item.label),
          value: line(kpiText({ ...item, kind: "kpi" }, formatWidgetNumber(item.value, locale))),
        }))
      : layout === "score" && !data.countdown
        ? scoreDigits(data.value)?.map((value) => ({ label: "", value }))
        : undefined;
  const note = !status && w.look && (data.value || scores) && noteOfSpec(w.spec);
  const portrait =
    layout === "agent" && typeof color !== "string" ? (color.portrait ?? color.makePortrait?.()) : undefined;
  // An absolute date and time stay accurate while the phone is offline or the app is asleep.
  const at = w.refreshedAt && new Date(w.refreshedAt);
  return {
    key,
    title: line(shownWidgetTitle(w.title, w.kind, say)),
    value: clipText(data.value, 64),
    lines: data.lines.map(line).filter(Boolean),
    stamp: at && Number.isFinite(at.getTime()) ? when(at, locale) : "",
    status,
    light: readableInk(typeof color === "string" ? widgetTones(color, false).stroke : color.light, light),
    dark: readableInk(typeof color === "string" ? widgetTones(color, true).stroke : color.dark, dark),
    ...(typeof color !== "string" && color.agent ? { agent: line(color.agent) } : {}),
    ...(typeof color !== "string" && color.face ? { face: color.face } : {}),
    ...(note ? { note: line(note) } : {}),
    ...(layout ? { layout } : {}),
    ...(portrait ? { portrait } : {}),
    ...(scores ? { scores } : {}),
    ...(data.delta ? { delta: data.delta } : {}),
    ...(data.chart ? { chart: data.chart } : {}),
    ...(w.look ? { look: lookOf(w.look) } : {}),
    ...(data.countdown ? { countdown: data.countdown } : {}),
    ...(data.button ? { button: data.button } : {}),
  };
}
