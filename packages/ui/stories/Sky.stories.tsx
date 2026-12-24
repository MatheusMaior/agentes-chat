import type { Meta, StoryObj } from "@storybook/react-vite";
import { SkyGlow } from "../src/components/PixelSky";

// The glow has no size of its own: the kit sizes it where it uses it (`.ac-empty__sky`, 320 by 140). A grid cell
// stretches it the same way here; in a plain block it would be 0 px tall and draw nothing.
const box = { display: "grid", width: "min(320px, 100vw - 32px)", height: 140 } as const;

const meta = {
  title: "Kit/Art/SkyGlow",
  component: SkyGlow,
  parameters: { layout: "centered" },
  render: (args) => (
    <div style={box}>
      <SkyGlow {...args} />
    </div>
  ),
} satisfies Meta<typeof SkyGlow>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Bare: Story = { args: { bare: true, color: "teal" } };
export const Colors: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 8 }}>
      {(["sky", "violet", "rose", "amber", "green", "graphite"] as const).map((color) => (
        <div key={color} style={{ ...box, width: 120, height: 120 }}>
          <SkyGlow color={color} />
        </div>
      ))}
    </div>
  ),
};
