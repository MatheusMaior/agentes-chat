import type { Meta, StoryObj } from "@storybook/react-vite";
import { ProviderLogo, ProviderStack } from "../src/components/ProviderLogo";

const row = { display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" } as const;
const sizes = ["xs", "chip", "sm", "md", "tile"] as const;

const meta = {
  title: "Kit/Identity/ProviderLogo",
  component: ProviderLogo,
  subcomponents: { ProviderStack },
  parameters: { layout: "centered" },
  args: { id: "claude" },
} satisfies Meta<typeof ProviderLogo>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Tile: Story = {};
export const CodingApps: Story = {
  render: () => (
    <div style={row}>
      <ProviderLogo id="t3" size="md" label="T3 Code" />
      <ProviderLogo id="orca" size="md" label="Orca" />
      <ProviderLogo id="maestri" size="md" label="Maestri" />
    </div>
  ),
};
export const Labelled: Story = { args: { label: "Claude" } };
export const Off: Story = { args: { off: true } };
export const Sizes: Story = {
  render: () => (
    <div style={row}>
      {sizes.map((size) => (
        <ProviderLogo key={size} id="claude" size={size} />
      ))}
    </div>
  ),
};
export const Makers: Story = {
  render: () => (
    <div style={{ display: "grid", gap: 12 }}>
      {sizes.map((size) => (
        <div key={size} style={row}>
          {["claude", "openai", "gemini", "deepseek", "kimi", "zai", "openrouter", "cursor", "xai", "custom"].map(
            (id) => (
              <ProviderLogo key={id} id={id} size={size} />
            ),
          )}
        </div>
      ))}
    </div>
  ),
};
export const OffAll: Story = {
  name: "Off at every size",
  render: () => (
    <div style={row}>
      {sizes.map((size) => (
        <ProviderLogo key={size} id="openai" size={size} off />
      ))}
    </div>
  ),
};
export const Unknown: Story = {
  name: "Unknown id (initial)",
  render: () => (
    <div style={row}>
      {sizes.map((size) => (
        <ProviderLogo key={size} id="acme-models" size={size} />
      ))}
    </div>
  ),
};
export const Stack: Story = {
  render: () => <ProviderStack ids={["claude", "openai", "zai", "kimi"]} label="Claude, ChatGPT, GLM and Kimi" />,
};
export const StackLong: Story = {
  name: "Stack of many",
  render: () => (
    <ProviderStack
      ids={["claude", "openai", "gemini", "deepseek", "kimi", "zai", "xai", "cursor", "acme-models", "custom"]}
    />
  ),
};
