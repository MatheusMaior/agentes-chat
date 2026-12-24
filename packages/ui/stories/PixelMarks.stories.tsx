import type { Meta, StoryObj } from "@storybook/react-vite";
import { PixelDone, PixelFail, PixelStop } from "../src/components/PixelMarks";

const row = { display: "flex", gap: 20, alignItems: "center" } as const;

const meta = {
  title: "Kit/Pixels/PixelMarks",
  component: PixelDone,
  subcomponents: { PixelFail, PixelStop },
  parameters: { layout: "centered" },
  args: {},
} satisfies Meta<typeof PixelDone>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Done: Story = { args: { label: "Done" } };
export const Failed: Story = { name: "Failed", render: () => <PixelFail label="Failed" /> };
export const Stopped: Story = { render: () => <PixelStop label="Stopped" /> };
export const Working: Story = { render: () => <PixelStop animated label="Working" /> };
export const Dimmed: Story = { render: () => <PixelStop dim label="Halted" /> };
export const Decorative: Story = {
  render: () => (
    <div style={row}>
      <PixelDone />
      <PixelFail />
      <PixelStop />
    </div>
  ),
};
export const Sizes: Story = {
  render: () => (
    <div style={{ ...row, flexWrap: "wrap" }}>
      {[10, 14, 20, 32, 48].map((size) => (
        <span key={size} style={row}>
          <PixelDone size={size} />
          <PixelFail size={size} />
          <PixelStop size={size} />
        </span>
      ))}
    </div>
  ),
};
