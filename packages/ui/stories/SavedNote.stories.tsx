import type { Meta, StoryObj } from "@storybook/react-vite";
import { SavedNote } from "../src/components/SavedNote";

const meta = {
  title: "Kit/Feedback/SavedNote",
  component: SavedNote,
  parameters: { layout: "centered" },
  args: { shown: true, label: "Saved" },
} satisfies Meta<typeof SavedNote>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Shown: Story = {};
export const IconOnly: Story = { args: { iconOnly: true } };
export const Hidden: Story = { args: { shown: false }, tags: ["renders-nothing"] };
export const LongLabel: Story = {
  name: "Long label",
  decorators: [
    (Story) => (
      <div style={{ width: 160 }}>
        <Story />
      </div>
    ),
  ],
  args: { label: "Saved to the Acme workspace for everyone" },
};
