import type { Meta, StoryObj } from "@storybook/react-vite";
import { Logo, LogoMark } from "../src/components/Logo";

const meta = {
  title: "Kit/Brand/Logo",
  component: Logo,
  subcomponents: { LogoMark },
  parameters: { layout: "centered" },
} satisfies Meta<typeof Logo>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Main: Story = {};
export const Expanded: Story = { args: { variant: "expanded" } };
export const Mono: Story = { args: { mono: true } };
export const ExpandedMono: Story = { name: "Expanded, mono", args: { variant: "expanded", mono: true } };
export const Small: Story = { args: { size: 18 } };
export const Large: Story = { args: { size: 36, variant: "expanded" } };
export const Mark: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
      <LogoMark size={16} label="agentes" />
      <LogoMark size={32} label="agentes" />
      <LogoMark size={64} label="agentes" />
    </div>
  ),
};
export const MarkWorkspaceSky: Story = {
  name: "Mark in a workspace's colors",
  render: () => (
    <div style={{ display: "flex", gap: 16, alignItems: "center" }}>
      <LogoMark size={48} label="Acme" sky={["#f59e0b", "#b45309"]} />
      <LogoMark size={48} label="Atlas" sky={["#34d399", "#047857"]} />
    </div>
  ),
};
