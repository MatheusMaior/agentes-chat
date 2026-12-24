import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { HintLine, InfoHint } from "../src/components/InfoHint";

const meta = {
  title: "Kit/Overlays/InfoHint",
  component: InfoHint,
  subcomponents: { HintLine },
  parameters: { layout: "centered" },
  args: { name: "About the time zone", children: "Routines, reminders and the calendar follow this time zone." },
  decorators: [
    (Story) => (
      <div style={{ padding: "96px min(160px, 50vw - 48px)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof InfoHint>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const TitleMark: Story = {
  name: "Page title mark",
  args: { icon: "globe", iconSize: 18, name: "Who can see this", children: "Everyone in Acme" },
};
export const Open: Story = {
  play: async ({ canvasElement, args }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: args.name }));
    await expect(await within(document.body).findByRole("tooltip")).toBeVisible();
  },
};
export const InALine: Story = {
  name: "In a line",
  render: (args) => (
    <HintLine name={args.name} hint={args.children}>
      Time zone
    </HintLine>
  ),
};
