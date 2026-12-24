import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Avatar } from "../src/components/Avatar";
import { Button } from "../src/components/Button";
import type { KpiWidgetSpec, WidgetSpec } from "../src/widgets/spec";
import { WidgetBleed, WidgetCard } from "../src/widgets/WidgetCard";

const face = <Avatar kind="agent" name="Ada" size="xs" appearance={{ color: "sky" }} />;
const agent = { face, name: "Ada" };

const KPI: KpiWidgetSpec = {
  kind: "kpi",
  value: 18420,
  prefix: "$",
  delta: { text: "+12%", up: true },
  note: "Ada: revenue is up on the same day last week.",
  spark: [12, 14, 13, 18, 16, 21, 24, 22, 27],
  sparkLabels: ["Oct 6", "Oct 7", "Oct 8", "Oct 9", "Oct 10", "Oct 11", "Oct 12", "Oct 13", "Oct 14"],
};
const BARS: WidgetSpec = {
  kind: "bars",
  labels: ["Mon", "Tue", "Wed", "Thu", "Fri"],
  values: [4, 9, 6, 12, 7],
  alertIndex: 3,
  unit: "runs",
};
const LIST: WidgetSpec = {
  kind: "list",
  rows: [
    { text: "Review Atlas's draft", meta: "today" },
    { text: "Reply to Walter about the invoice", meta: "tomorrow" },
    { text: "Ship the release notes", meta: "Fri" },
    { text: "Plan the Lodi onboarding", meta: "next week" },
    { text: "Archive old channels", meta: "later" },
    { text: "Rotate the staging keys", meta: "later" },
    { text: "Write the Acme handoff", meta: "later" },
    { text: "Clean up the board", meta: "later" },
  ],
};
const GOAL: WidgetSpec = {
  kind: "goal",
  pct: 62,
  line: "$248k of $400k",
  note: "At this pace, it gets there on the 27th.",
};

const meta = {
  title: "Kit/Widgets/WidgetCard",
  component: WidgetCard,
  subcomponents: { WidgetBleed },
  parameters: { layout: "centered" },
  args: {
    title: "Revenue today",
    spec: KPI,
    status: "ok",
    color: "sky",
    size: { w: 2, h: 2 },
    locale: "en",
    agent,
    when: "54 min ago",
  },
  decorators: [
    (Story) => (
      <div style={{ width: 280, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof WidgetCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Metric: Story = { name: "Number" };
export const Bars: Story = { args: { spec: BARS, title: "Runs this week", size: { w: 4, h: 2 } } };
export const Goal: Story = { args: { spec: GOAL, title: "Quarter goal" } };
export const Rows: Story = { args: { spec: LIST, title: "Next up", size: { w: 2, h: 4 } } };
export const Large: Story = { args: { size: { w: 4, h: 4 } } };
export const NoSaying: Story = {
  name: "Nothing to say",
  args: { spec: { ...KPI, note: undefined } },
};
export const Building: Story = { args: { status: "building", spec: null, step: "reading GitHub" } };
export const BuildingNoStep: Story = {
  name: "Building, no step",
  args: { status: "building", spec: null, working: { building: "Building the widget", updating: "Updating" } },
};
export const Updating: Story = { args: { status: "updating", step: "reading the Acme billing export" } };
// The way out as the app draws it (`wg__resolve`): underlined words on the balloon's words' baseline.
const resolve = (
  <button type="button" className="wg__resolve" onClick={fn()}>
    Resolve
  </button>
);
export const Failed: Story = {
  args: {
    status: "failed",
    failure: {
      line: "I couldn't update this",
      detail: "GitHub refused the token: it expired.",
      action: resolve,
    },
  },
};
/** A number with no trend: its balloon's row takes the card's free height, the way out stays on its words. */
export const FailedNoTrend: Story = {
  name: "Failed, no trend",
  args: { ...Failed.args, spec: { kind: "kpi", value: 18420, prefix: "$", delta: { text: "+12%", up: true } } },
};
export const Clickable: Story = { args: { onOpen: fn() } };
export const WithActions: Story = {
  name: "With actions",
  args: {
    onOpen: fn(),
    actions: <Button variant="ghost" icon="refresh" iconOnly size="sm" aria-label="Update now" />,
  },
};
export const Organize: Story = {
  args: {
    organize: {
      sizeLabel: "Size",
      size: "4x2",
      sizeText: "4 × 2",
      sizes: [
        { value: "2x2", label: "2 × 2", w: 2, h: 2 },
        { value: "4x2", label: "4 × 2", w: 4, h: 2 },
        { value: "4x4", label: "4 × 4", w: 4, h: 4 },
      ],
      removeLabel: "Remove",
      dragLabel: "Drag to move",
      onSize: fn(),
      onRemove: fn(),
      onMove: fn(),
    },
  },
};
export const OnABoardCut: Story = {
  name: "On a board, cut",
  args: {
    spec: LIST,
    title: "Next up",
    onOpen: fn(),
    board: { seeMore: "See more", hidden: (n: number) => `${n} more` },
  },
};
export const WorstCase: Story = {
  name: "Worst case",
  args: {
    title: "A widget title that is far too long for its card and goes on to the Acme quarterly numbers",
    when: "about fifty-four minutes ago",
    spec: {
      kind: "kpi",
      value: 123456789012,
      prefix: "US$",
      suffix: " in total",
      delta: { text: "+1,234,567%", up: false },
      note: "Ada: a very-long-unbreakable-note-without-any-space-to-wrap-at-all-in-this-balloon-of-the-card",
    },
    agent: { face, name: "Ada with a very long agent name" },
  },
};
export const Bleed: Story = {
  render: (args) => (
    <div style={{ position: "relative", height: 120, width: 280, maxWidth: "100%" }}>
      <WidgetBleed spec={args.spec} color="sky" size={{ w: 2, h: 2 }} locale="en" label="Revenue today" />
    </div>
  ),
};
