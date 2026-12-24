import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, within } from "storybook/test";
import { Button } from "../src/components/Button";
import { Tip } from "../src/components/Tip";

const meta = {
  title: "Kit/Overlays/Tip",
  component: Tip,
  parameters: { layout: "centered" },
  args: { tip: "Sent Oct 14, 13:44 · 1,204 tokens", look: "ac-msg__tip", children: <span>13:44</span> },
  decorators: [
    (Story) => (
      <div style={{ padding: "96px min(200px, 20vw)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Tip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = { args: { open: true } };
export const OpenedByFocus: Story = {
  name: "Opened by focus",
  args: { tabIndex: 0 },
  play: async ({ canvasElement }) => {
    await userEvent.tab();
    await expect(within(canvasElement).getByText("13:44").parentElement).toHaveFocus();
  },
};
export const AlignedToTheStart: Story = { name: "Aligned to the start", args: { open: true, align: "start" } };
export const AlignedToTheMiddle: Story = { name: "Aligned to the middle", args: { open: true, align: "center" } };
export const AlignedToTheEnd: Story = { name: "Aligned to the end", args: { open: true, align: "end" } };
export const Glass: Story = { args: { open: true, look: "ac-msg__note-tip ac-glass", tip: "Atlas left a note here" } };
export const OnAButton: Story = {
  name: "On a button",
  args: {
    button: true,
    open: true,
    tip: "Copies the link to this message",
    children: <Button icon="link" iconOnly aria-label="Copy link" />,
  },
};
export const NothingToSay: Story = { name: "Nothing to say", args: { tip: null, open: true } };
export const Long: Story = {
  args: {
    open: true,
    tip: "Ada answered with Atlas's draft of the Acme quarterly report after reading a very-long-unbreakable-attachment-name-2026-10-14-final-v3-reviewed.pdf and 48 more files",
  },
};
