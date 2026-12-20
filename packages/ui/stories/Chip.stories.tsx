import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Chip, ChipButton, CountBadge, CountChip } from "../src/components/Chip";

const meta = {
  title: "Kit/Status/Chip",
  component: Chip,
  subcomponents: { ChipButton, CountChip, CountBadge },
  parameters: { layout: "centered" },
  args: { children: "Draft" },
} satisfies Meta<typeof Chip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Neutral: Story = {};
export const Small: Story = { args: { size: "sm", tone: "waiting", children: "Approval" } };
export const Tones: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <Chip tone="neutral">Draft</Chip>
      <Chip tone="waiting" icon="waiting">
        Waiting for Walter
      </Chip>
      <Chip tone="done" icon="check">
        Done
      </Chip>
      <Chip tone="info">New</Chip>
      <Chip tone="saving">Saving</Chip>
    </div>
  ),
};
export const AsButton: Story = {
  name: "As button",
  render: () => (
    <ChipButton icon="members" onClick={fn()}>
      Everyone
    </ChipButton>
  ),
};
export const Counts: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
      <CountChip>4</CountChip>
      <CountChip strong>12</CountChip>
      <CountChip size="sm">3</CountChip>
      <CountBadge>9</CountBadge>
      <CountBadge>99+</CountBadge>
    </div>
  ),
};
export const LongText: Story = {
  name: "Long text",
  render: () => (
    <div style={{ width: 160 }}>
      <Chip tone="waiting">Waiting for João Pedro Albuquerque de Oliveira</Chip>
    </div>
  ),
};
/** On a row's hover or chosen plate, a neutral chip and a count still stand a step darker than the plate. */
export const OnAHighlightedRow: Story = {
  name: "On a highlighted row",
  render: () => (
    <div
      style={{
        display: "flex",
        gap: 8,
        alignItems: "center",
        padding: "8px 12px",
        borderRadius: 10,
        background: "var(--chosen-bg)",
      }}
    >
      <span>Ship the onboarding copy</span>
      <Chip icon="check">Lesson</Chip>
      <CountChip>3</CountChip>
    </div>
  ),
};
