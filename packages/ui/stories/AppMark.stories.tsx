import type { Meta, StoryObj } from "@storybook/react-vite";
import { AppMark } from "../src/components/AppMark";

const meta = {
  title: "Kit/Identity/AppMark",
  component: AppMark,
  parameters: { layout: "centered" },
  args: { color: "sky", name: "Acme Calendar" },
} satisfies Meta<typeof AppMark>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Colors: Story = {
  render: () => (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
      {["sky", "indigo", "violet", "rose", "amber", "green", "teal", "graphite"].map((c) => (
        <AppMark key={c} color={c} name={c} />
      ))}
    </div>
  ),
};
export const Sizes: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
      {[16, 20, 24, 28, 36, 48, 64].map((s) => (
        <AppMark key={s} color="indigo" name="Atlas" size={s} />
      ))}
    </div>
  ),
};
export const Initials: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 8 }}>
      <AppMark color="green" name="  walter" />
      <AppMark color="rose" name="João" />
      <AppMark color="amber" name="😀 Party" />
      <AppMark color="teal" name="" />
    </div>
  ),
};
