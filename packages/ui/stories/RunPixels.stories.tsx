import type { Meta, StoryObj } from "@storybook/react-vite";
import {
  BrowserMark,
  type BrowserPixelKind,
  BrowserStrip,
  CriteriaPixels,
  MonthRuns,
  PlanStrip,
  type PlanStripCell,
  RunMark,
  SkyStrip,
} from "../src/components/RunPixels";

const row = { display: "flex", gap: 14, alignItems: "center", flexWrap: "wrap" } as const;
const KINDS: BrowserPixelKind[] = ["open", "read", "read", "act", "act", "shot", "act", "failed"];
const CELLS: PlanStripCell[] = ["done", "done", "doing", "waiting", "stopped", "todo", "todo", "dropped"];

const meta = {
  title: "Kit/Pixels/RunPixels",
  component: RunMark,
  subcomponents: {
    MonthRuns,
    BrowserStrip,
    BrowserMark,
    CriteriaPixels,
    PlanStrip,
    SkyStrip,
  },
  parameters: { layout: "centered" },
} satisfies Meta<typeof RunMark>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Marks: Story = {
  render: () => (
    <div style={{ display: "grid", gap: 10 }}>
      <div style={row}>
        {(["ok", "silent", "failed", "skipped", "next"] as const).map((status) => (
          <span key={status} style={row}>
            <RunMark status={status} />
            <span>{status}</span>
          </span>
        ))}
      </div>
    </div>
  ),
};
export const Month: Story = {
  render: () => (
    <div style={{ width: "min(420px, 100vw - 32px)" }}>
      <MonthRuns
        days={31}
        today={14}
        perDay={[
          { day: 1, runs: 3, failed: 0 },
          { day: 2, runs: 12, failed: 2 },
          { day: 5, runs: 1, failed: 0 },
          { day: 9, runs: 24, failed: 0 },
          { day: 13, runs: 6, failed: 1 },
          { day: 14, runs: 2, failed: 0 },
        ]}
      />
    </div>
  ),
};
export const MonthQuiet: Story = {
  name: "Month: no runs",
  render: () => (
    <div style={{ width: "min(420px, 100vw - 32px)" }}>
      <MonthRuns days={30} today={10} perDay={[]} />
    </div>
  ),
};
export const BrowserSteps: Story = {
  name: "Browser steps",
  render: () => (
    <div style={{ display: "grid", gap: 12 }}>
      <BrowserStrip kinds={KINDS} />
      <BrowserStrip kinds={KINDS} rows={7} color="teal" />
      <BrowserStrip kinds={["open"]} />
      <div style={row}>
        {(["open", "read", "act", "shot", "failed"] as const).map((kind) => (
          <span key={kind} style={row}>
            <BrowserMark kind={kind} />
            <span>{kind}</span>
          </span>
        ))}
      </div>
    </div>
  ),
};
export const Criteria: Story = {
  render: () => (
    <div style={{ display: "grid", gap: 10 }}>
      <CriteriaPixels done={[true, true, false, false, true]} color="amber" />
      <CriteriaPixels done={[true, false, false]} />
      <CriteriaPixels done={[false, false, false, false]} color="sky" />
      <CriteriaPixels done={Array.from({ length: 24 }, (_, i) => i % 3 !== 0)} color="green" />
    </div>
  ),
};
export const Plan: Story = {
  render: () => (
    <div style={{ display: "grid", gap: 12 }}>
      <PlanStrip
        cells={CELLS}
        label="2 of 8 items done"
        titles={["Draft", "Review", "Push · running", "Waiting for Walter", "Stopped", "Test", "Ship", null]}
      />
      <PlanStrip cells={["todo"]} label="0 of 1 item done" color="violet" />
      <PlanStrip cells={Array.from({ length: 40 }, (_, i) => (i < 25 ? "done" : "todo"))} label="25 of 40 items done" />
    </div>
  ),
};
export const SkyStrips: Story = {
  name: "Sky strip",
  render: () => (
    <div style={{ display: "grid", gap: 12, width: "min(360px, 100vw - 32px)" }}>
      <SkyStrip moving={false} />
      <SkyStrip color="violet" moving={false} />
      <SkyStrip color="violet" muted moving={false} />
    </div>
  ),
};
