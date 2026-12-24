import type { Meta, StoryObj } from "@storybook/react-vite";
import { Stack } from "../src/components/Stack";
import { Alert } from "../src/components/Surfaces";
import { MorphRoom } from "../src/motion";

const meta = {
  title: "Kit/Motion/MorphRoom",
  component: MorphRoom,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 480 }}>
        <Story />
      </div>
    ),
  ],
  args: { children: <Alert>Ada lost the connection to the Acme calendar.</Alert> },
} satisfies Meta<typeof MorphRoom>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithContent: Story = { name: "With content" };
export const Empty: Story = { args: { children: null }, tags: ["renders-nothing"] };
export const Entering: Story = { args: { enter: true } };
export const PanelPace: Story = { name: "Panel pace", args: { pace: "panel" } };
export const SeveralParts: Story = {
  name: "Several parts",
  args: {
    children: (
      <Stack gap={2}>
        <Alert>First notice.</Alert>
        <Alert tone="neutral" icon="info">
          Second notice, a quieter one.
        </Alert>
      </Stack>
    ),
  },
};
