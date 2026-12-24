import type { Meta, StoryObj } from "@storybook/react-vite";
import { CalmHorizon, glowOptions, PixelSky } from "../src/components/PixelSky";

// The sky fills its parent, which must be positioned and clip it.
const box = { position: "relative", width: "min(320px, 100vw - 32px)", height: 200, overflow: "hidden" } as const;

const meta = {
  title: "Kit/Art/PixelSky",
  component: PixelSky,
  subcomponents: { CalmHorizon },
  parameters: { layout: "centered" },
  args: { options: glowOptions("sky") },
  render: (args) => (
    <div style={box}>
      <PixelSky {...args} />
    </div>
  ),
} satisfies Meta<typeof PixelSky>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Violet: Story = { args: { options: () => glowOptions("violet") } };
export const SeeThrough: Story = { name: "See-through (bare)", args: { options: glowOptions("amber", "--bg", true) } };
export const Narrow: Story = {
  args: { options: glowOptions("green") },
  render: (args) => (
    <div style={{ ...box, width: 96 }}>
      <PixelSky {...args} />
    </div>
  ),
};

/** The quiet horizon low behind a menu or a dialog on a ground of its own (`Dialog`'s `backdrop`). */
export const Calm: Story = {
  render: () => (
    <div style={box}>
      <CalmHorizon />
    </div>
  ),
};
