import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ReactNode } from "react";
import { useDarkTheme } from "../src/hooks/useDarkTheme";
import type { WidgetSpec } from "../src/widgets/spec";
import { widgetTileVars } from "../src/widgets/tiles";
import { BuildingDither, WidgetBody, type WidgetBodyProps, type WidgetWords } from "../src/widgets/WidgetBody";

const words: WidgetWords = { went: (pct) => `${pct} went on`, fewer: "fewer", more: "more" };
const base = {
  status: "ok",
  color: "sky",
  size: { w: 4, h: 2 },
  locale: "en-US",
  words,
  buildingText: "Atlas is building the widget and the routine that will update it…",
} satisfies Omit<WidgetBodyProps, "spec">;

const specs = {
  kpi: {
    kind: "kpi",
    value: 18420,
    prefix: "$",
    delta: { text: "+12%", up: true },
    note: "vs. yesterday so far",
    spark: [3, 5, 4, 7, 6, 9, 8, 12],
    sparkLabels: ["Oct 7", "Oct 8", "Oct 9", "Oct 10", "Oct 11", "Oct 12", "Oct 13", "Oct 14"],
  },
  goal: { kind: "goal", pct: 62, line: "$248k of $400k", note: "At this pace, it gets there on the 27th." },
  bars: {
    kind: "bars",
    labels: ["Mon", "Tue", "Wed", "Thu", "Fri"],
    values: [12, 18, 9, 24, 15],
    alertIndex: 3,
    unit: "runs per day",
    note: "Thursday is the busiest day",
  },
  line: {
    kind: "line",
    labels: ["Oct 8", "Oct 9", "Oct 10", "Oct 11", "Oct 12", "Oct 13", "Oct 14"],
    values: [820, 940, 880, 1100, 1020, 1320, 1250],
    unit: "orders",
    note: "1,320 yesterday · +33% this week",
  },
  list: {
    kind: "list",
    rows: [
      { text: "Fix the invoice export", meta: "#412", tone: "ok" },
      { text: "Late order for Walter", meta: "2 days", tone: "warn" },
      { text: "Update the pricing page", meta: "#418" },
    ],
  },
  text: { kind: "text", items: ["Revenue is up on the week.", "Two orders are late and João is on them."] },
  stats: {
    kind: "stats",
    items: [
      { label: "Visitors", value: 4210, delta: { text: "+8%", up: true }, spark: [3, 4, 4, 6, 5, 7] },
      { label: "Page views", value: 12980, delta: { text: "-3%", up: false } },
      { label: "Sessions", value: 5120, suffix: " s" },
    ],
    note: "Last 7 days",
  },
  rank: {
    kind: "rank",
    unit: "sessions",
    rows: [
      { label: "/pricing", value: 1820, delta: { text: "+4%", up: true } },
      { label: "/docs/getting-started", value: 1210 },
      { label: "/blog/acme-launch", value: 96, delta: { text: "-12%", up: false } },
    ],
  },
  days: {
    kind: "days",
    end: "2026-10-14",
    values: Array.from({ length: 70 }, (_, i) => (i * 7) % 11),
    unit: "messages",
  },
  status: {
    kind: "status",
    rows: [
      { label: "API", state: "ok", value: "99.98%", checks: [1, 1, 1, 1, 1, 1, 1, 1, 1, 1] },
      {
        label: "Search",
        state: "warn",
        value: "slow for 40 min",
        checks: [1, 1, 1, 0.6, 0.5, 0.6, 0.5, 0.6, 0.5, 0.6],
      },
      { label: "Mail", state: "down", value: "down since 13:44", checks: [1, 1, 1, 1, 1, 0, 0, 0, 0, 0] },
    ],
  },
  funnel: {
    kind: "funnel",
    steps: [
      { label: "Visited", value: 10000 },
      { label: "Signed up", value: 2400 },
      { label: "Paid", value: 310 },
    ],
  },
  share: {
    kind: "share",
    unit: "%",
    parts: [
      { label: "Chat", value: 52 },
      { label: "Email", value: 30 },
      { label: "Phone", value: 18 },
    ],
  },
} satisfies Record<string, WidgetSpec>;

/** The card a body sits in, as the app gives it: its agent's tones (`widgetTileVars`), at the width a story asks. */
function Frame({ width, children }: { width: number; children: ReactNode }) {
  const tones = widgetTileVars(base.color, useDarkTheme());
  return (
    <div
      style={{
        width,
        maxWidth: "100%",
        boxSizing: "border-box",
        padding: 16,
        border: "1px solid var(--line, #8884)",
        borderRadius: 12,
        ...tones,
      }}
    >
      {children}
    </div>
  );
}

const meta = {
  title: "Kit/Widgets/WidgetBody",
  component: WidgetBody,
  subcomponents: { BuildingDither },
  parameters: { layout: "centered" },
  args: { ...base, spec: specs.kpi },
  decorators: [
    (Story, ctx) => (
      <Frame width={(ctx.parameters.frame as number | undefined) ?? 360}>
        <Story />
      </Frame>
    ),
  ],
} satisfies Meta<typeof WidgetBody>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NumberKind: Story = { name: "Number" };
export const Goal: Story = { args: { spec: specs.goal } };
export const Bars: Story = { args: { spec: specs.bars } };
/** Values close to the greatest: each bar still stands as tall as its own. */
export const BarsClose: Story = {
  name: "Bars, close values",
  args: { spec: { kind: "bars", labels: ["Mon", "Tue", "Wed", "Thu", "Fri"], values: [18, 24, 21, 33, 41] } },
};
export const Line: Story = { args: { spec: specs.line } };
export const List: Story = { args: { spec: specs.list } };
export const TextKind: Story = { name: "Text", args: { spec: specs.text } };
export const Stats: Story = { args: { spec: specs.stats } };
export const Rank: Story = { args: { spec: specs.rank } };
export const Days: Story = { args: { spec: specs.days } };
export const Status: Story = { args: { spec: specs.status } };
export const Funnel: Story = { args: { spec: specs.funnel } };
export const Share: Story = { args: { spec: specs.share } };
export const SmallNumber: Story = { name: "Small card", args: { size: { w: 2, h: 2 } }, parameters: { frame: 170 } };
export const SparkApart: Story = { name: "Number, trend apart", args: { sparkApart: true } };
export const NoNote: Story = { name: "Number, no note", args: { withNote: false } };
export const Euro: Story = {
  name: "Number, other unit and locale",
  args: { locale: "de-DE", spec: { kind: "kpi", value: 1234567.5, suffix: "€", delta: { text: "-4%", up: false } } },
};
export const Building: Story = { args: { status: "building", spec: null } };
export const BuildingStill: Story = {
  name: "Building dither, still",
  render: () => <BuildingDither color="amber" still />,
};
export const Worst: Story = {
  name: "Long text",
  parameters: { frame: 240 },
  args: {
    spec: {
      kind: "rank",
      unit: "sessions per day on the whole site",
      rows: [
        {
          label: "/a_path_without_any_break_that_is_far_wider_than_the_card_it_is_drawn_in",
          value: 98765432,
          delta: { text: "+1,000%", up: true },
        },
        { label: "/x", value: 1 },
      ],
      note: "A note that goes on well past one line",
    },
  },
};
