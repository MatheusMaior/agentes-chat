import type { Meta, StoryObj } from "@storybook/react-vite";
import { AgentSearching } from "../src/components/SearchPixels";
import { EmptyState } from "../src/components/Surfaces";

const meta = {
  title: "Kit/Pixels/AgentSearching",
  component: AgentSearching,
  parameters: { layout: "centered" },
} satisfies Meta<typeof AgentSearching>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const InAnEmptyList: Story = {
  name: "In an empty list",
  render: () => (
    <EmptyState size="panel" art={<AgentSearching />} title={'Nothing found for "acme-invoices-2026".'}>
      Try fewer words.
    </EmptyState>
  ),
};
