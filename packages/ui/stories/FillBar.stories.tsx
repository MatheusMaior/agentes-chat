import type { Meta, StoryObj } from "@storybook/react-vite";
import { FillBar, LimitBar, type LimitSegment } from "../src/components/FillBar";
import { ProviderLogo } from "../src/components/ProviderLogo";

/** An account's tone in the chart, as Uso gives it: `deep` on the light theme, `light` on the dark. */
const SKY = { deep: "#2b6f9e", light: "#8cc8f0" };

const segment = (over: Partial<LimitSegment> & Pick<LimitSegment, "key" | "name">): LimitSegment => {
  const left = over.left === undefined ? 60 : over.left;
  const amount = over.amount ?? `${left}% left`;
  return {
    left,
    amount,
    pace: 50,
    renews: "2 h",
    label: `${over.name}: ${amount}`,
    level: "ok",
    ...over,
  };
};

const fiveHours = segment({ key: "5h", name: "5 hours", left: 38, pace: 40, renews: "2 h" });
const week = segment({ key: "7d", name: "Week", left: 59, pace: 43, renews: "3 d" });

const meta = {
  title: "Kit/Feedback/FillBar",
  component: FillBar,
  subcomponents: { LimitBar },
  args: {
    value: 58,
    label: "Opus 5.5: 58%",
    end: "1.2M",
    children: (
      <>
        <ProviderLogo id="anthropic" size="xs" />
        <span>Opus 5.5</span>
      </>
    ),
  },
  decorators: [
    (Story) => (
      <div style={{ width: 520, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FillBar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Share: Story = { name: "A share of the period" };
export const Toned: Story = { name: "In an account's tone", args: { tone: SKY } };
export const Sliver: Story = { name: "Under one percent", args: { value: 0.4, label: "Sonnet 5.5: 0.4%" } };
export const LongName: Story = {
  name: "A name that wraps",
  decorators: [
    (Story) => (
      <div style={{ width: 280, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
  args: {
    label: "claude-sonnet-5-5-20261201-preview-long: 58%",
    children: <span>claude-sonnet-5-5-20261201-preview-long</span>,
  },
};

export const PlanWindows: Story = {
  name: "A plan's windows: what is left, the time to come, when it renews",
  render: () => <LimitBar label="Limits of the shared account" tone={SKY} segments={[fiveHours, week]} />,
};
export const Idle: Story = {
  name: "An account the period didn't use, in no tone",
  render: () => <LimitBar label="Limits of ChatGPT" segments={[segment({ key: "5h", name: "5 hours", left: 88 })]} />,
};
export const Almost: Story = {
  name: "Almost at the limit",
  render: () => (
    <LimitBar
      label="Limits of the shared account"
      tone={SKY}
      segments={[{ ...fiveHours, left: 15, amount: "15% left", level: "almost", pace: 20, renews: "1 h" }, week]}
    />
  ),
};
export const AtTheLimit: Story = {
  name: "At the limit",
  render: () => (
    <LimitBar
      label="Limits of lena@example.com"
      tone={SKY}
      segments={[
        { ...fiveHours, left: 65, amount: "65% left", pace: 60, renews: "3 h" },
        { ...week, left: 0, amount: "0% left", level: "limited", pace: 26, renews: "1 d 20 h" },
      ]}
    />
  ),
};
export const OldReading: Story = {
  name: "A window read too long ago",
  render: () => (
    <LimitBar
      label="Limits of ChatGPT"
      segments={[
        segment({ key: "5h", name: "5 hours", left: null, amount: "updated Sep 28", pace: null, renews: null }),
      ]}
    />
  ),
};
export const Budget: Story = {
  name: "The API's month against its budgets",
  render: () => (
    <LimitBar
      label="Limits of the API key"
      tone={SKY}
      segments={[segment({ key: "api", name: "Budget", left: 97, pace: 56, renews: "17 d 10 h" })]}
    />
  ),
};
export const Wrapping: Story = {
  name: "Many windows on a phone, one under the other",
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
  render: () => (
    <LimitBar
      label="Limits of the team's account"
      tone={SKY}
      segments={[
        fiveHours,
        week,
        segment({ key: "opus", name: "Week · Opus", left: 12, level: "critical", pace: 43, renews: "3 d" }),
        segment({ key: "gemini", name: "Claude and GPT · 5 hours", left: 70, pace: 20, renews: "1 h" }),
      ]}
    />
  ),
};
