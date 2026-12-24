import type { Meta, StoryObj } from "@storybook/react-vite";
import { Avatar } from "../src/components/Avatar";
import { PlanMeter, type PlanMeterText, type PlanMeterUsage } from "../src/components/PlanMeter";

const NOW = Date.parse("2026-10-14T13:44:00Z");
const HOUR = 3_600_000;
const at = (ms: number) => new Date(NOW + ms).toISOString();
const hm = (iso: string) => iso.slice(11, 16);

const text: PlanMeterText = {
  window: (w) => (w.kind === "five_hour" ? "5 hours" : w.kind === "seven_day" ? "Week" : (w.label ?? "Other")),
  short: (w) => (w.kind === "five_hour" ? "5h" : w.kind === "seven_day" ? "week" : (w.label ?? "other")),
  used: (percent) => `${percent}% used`,
  resets: (iso) => `resets at ${hm(iso)}`,
  almost: "Almost at the limit",
  limited: (until) => (until ? `At the limit until ${hm(until)}` : "At the limit"),
  paid: (by) => (by === "credits" ? "Using credits" : "Using extra usage"),
  credits: (c) =>
    c.left ? { name: "Credits", amount: c.unlimited ? "Unlimited" : String(c.balance ?? "Available") } : null,
  updated: (iso) => `Updated at ${hm(iso)}`,
  ago: (iso) => `updated at ${hm(iso)}`,
  stale: (iso) => `out of date, from ${hm(iso)}`,
  lastRead: (windows, iso) => `${windows}: last read at ${hm(iso)}`,
  group: (name) => (name ? `Only ${name}` : "All models"),
};

const usage = (windows: PlanMeterUsage["windows"], extra: Partial<PlanMeterUsage> = {}): PlanMeterUsage => ({
  windows,
  at: at(-60_000),
  ...extra,
});

const ok = usage([
  { kind: "five_hour", usedPercent: 32, resetsAt: at(2 * HOUR) },
  { kind: "seven_day", usedPercent: 12, resetsAt: at(48 * HOUR) },
]);

const meta = {
  title: "Kit/Status/PlanMeter",
  component: PlanMeter,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 420 }}>
        <Story />
      </div>
    ),
  ],
  args: { usage: ok, text, now: NOW },
} satisfies Meta<typeof PlanMeter>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Ok: Story = {};
export const Almost: Story = {
  args: {
    usage: usage([
      { kind: "five_hour", usedPercent: 84, resetsAt: at(HOUR) },
      { kind: "seven_day", usedPercent: 41, resetsAt: at(48 * HOUR) },
    ]),
  },
};
export const Credits: Story = {
  args: {
    usage: usage(
      [
        { kind: "seven_day", usedPercent: 100, resetsAt: at(48 * HOUR) },
        { kind: "five_hour", usedPercent: 12, resetsAt: at(HOUR) },
      ],
      { credits: { left: true, balance: 1250 }, creditsOn: true },
    ),
  },
};
export const Critical: Story = {
  args: { usage: usage([{ kind: "five_hour", usedPercent: 94, resetsAt: at(HOUR) }]) },
};
export const Limited: Story = {
  args: {
    usage: usage([
      { kind: "five_hour", usedPercent: 100, resetsAt: at(HOUR) },
      { kind: "seven_day", usedPercent: 63, resetsAt: at(48 * HOUR) },
    ]),
  },
};
export const LimitedUnknownReset: Story = {
  name: "Limited, reset not known",
  args: { usage: usage([], { limited: true }) },
};
export const OldNumbers: Story = {
  name: "Old numbers",
  args: { usage: { ...ok, at: at(-30 * 60_000) } },
};
export const StaleWindow: Story = {
  name: "A window read too long ago",
  args: {
    usage: usage([
      { kind: "five_hour", usedPercent: 22, resetsAt: at(2 * HOUR) },
      { kind: "seven_day", usedPercent: 70, resetsAt: at(48 * HOUR), at: at(-7 * HOUR) },
    ]),
  },
};
export const ResetPassed: Story = {
  name: "A window that already reset",
  args: { usage: usage([{ kind: "five_hour", usedPercent: 91, resetsAt: at(-HOUR) }]) },
};
export const WithPart: Story = {
  name: "With one agent's part and a note",
  args: {
    usage: usage([
      { kind: "five_hour", usedPercent: 60, part: 25, note: "Ada used about 25% of it", resetsAt: at(2 * HOUR) },
    ]),
  },
};
export const WithSegments: Story = {
  name: "Split by agent",
  args: {
    usage: usage([
      {
        kind: "five_hour",
        usedPercent: 70,
        resetsAt: at(2 * HOUR),
        segments: [
          { key: "ada", value: 30, light: "#7fb2ff", deep: "#2468dc" },
          { key: "atlas", value: 20, light: "#c3a6ff", deep: "#6b3fd4" },
        ],
      },
    ]),
  },
};
export const ModelGroups: Story = {
  name: "Grouped by model",
  args: {
    usage: usage([
      { kind: "five_hour", usedPercent: 40, resetsAt: at(2 * HOUR) },
      { kind: "seven_day", usedPercent: 55, resetsAt: at(48 * HOUR) },
      { kind: "other", label: "Claude and GPT models · 7d", usedPercent: 75, resetsAt: at(48 * HOUR) },
      { kind: "other", label: "Gemini models · 7d", usedPercent: 10, resetsAt: at(96 * HOUR) },
    ]),
  },
};
export const WithChildren: Story = {
  name: "With the account's agents",
  args: {
    children: (
      <div style={{ display: "flex", gap: 8, padding: "8px 0" }}>
        <Avatar kind="agent" name="Ada" size="sm" />
        <Avatar kind="agent" name="Atlas" size="sm" />
        <Avatar kind="agent" name="Lodi" size="sm" />
      </div>
    ),
  },
};
export const Compact: Story = { args: { compact: true, label: "Acme account" } };
export const CompactSegments: Story = {
  name: "Compact, split by agent",
  args: {
    compact: true,
    label: "Acme account",
    usage: usage([
      {
        kind: "seven_day",
        usedPercent: 46,
        resetsAt: at(48 * HOUR),
        segments: [
          { key: "ada", value: 23, light: "#ae8cf7", deep: "#6e45d1" },
          { key: "atlas", value: 13, light: "#5fcf8b", deep: "#1f8a4c" },
          { key: "lodi", value: 8, light: "#f58aa6", deep: "#c9406a" },
        ],
      },
    ]),
  },
};
export const CompactAlmost: Story = {
  name: "Compact, almost",
  args: {
    compact: true,
    label: "Acme account",
    usage: usage([
      { kind: "five_hour", usedPercent: 88, resetsAt: at(HOUR) },
      { kind: "seven_day", usedPercent: 40, resetsAt: at(48 * HOUR) },
    ]),
  },
};
export const CompactLimited: Story = {
  name: "Compact, limited",
  args: {
    compact: true,
    label: "Acme account",
    usage: usage([{ kind: "five_hour", usedPercent: 100, resetsAt: at(HOUR) }]),
  },
};
export const CompactOld: Story = {
  name: "Compact, old numbers",
  args: { compact: true, label: "Acme account", usage: { ...ok, at: at(-51 * 60_000) } },
};
export const LongLabels: Story = {
  name: "Long labels",
  args: {
    usage: usage([
      {
        kind: "other",
        label: "A provider window with a very long name that does not fit in one line",
        usedPercent: 99,
        resetsAt: at(HOUR),
        note: "Used by Atlas, Ada, Lodi, Walter and João together",
      },
    ]),
  },
};
