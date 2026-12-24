import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { Button } from "../src/components/Button";
import { Popover } from "../src/components/Popover";

const body = (
  <div style={{ display: "grid", gap: 8, padding: 12, width: 240 }}>
    <b>Atlas is working</b>
    <span>It started 2 minutes ago and has read 14 messages from Walter.</span>
  </div>
);

const meta = {
  title: "Kit/Overlays/Popover",
  component: Popover,
  parameters: { layout: "centered" },
  decorators: [
    (Story) => (
      <div style={{ minHeight: 320, minWidth: "min(360px, 100vw - 32px)", display: "grid", placeItems: "center" }}>
        <Story />
      </div>
    ),
  ],
  args: {
    label: "Atlas status",
    trigger: <Button>Status</Button>,
    children: body,
    side: "bottom",
    onOpenChange: fn(),
  },
} satisfies Meta<typeof Popover>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = {
  args: { open: true },
  play: async () => {
    await expect(await within(document.body).findByRole("dialog")).toBeVisible();
  },
};
export const OpenByClick: Story = {
  name: "Open by click",
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Status" }));
    await expect(await within(document.body).findByRole("dialog")).toBeVisible();
  },
};
export const AlignEnd: Story = { name: "Align end", args: { open: true, align: "end" } };
export const AlignCenter: Story = { name: "Align center", args: { open: true, align: "center" } };
export const Top: Story = { args: { open: true, side: "top" } };
export const Right: Story = { args: { open: true, side: "right" } };
export const Left: Story = { args: { open: true, side: "left" } };
/** Opened from something drawn dark whatever the app's look (the computer's full screen dock): dark too. */
export const Dark: Story = { args: { open: true, side: "top", theme: "dark" } };
export const Anchored: Story = {
  args: { open: true, anchor: true },
};
export const LongContent: Story = {
  name: "Long content",
  args: {
    open: true,
    children: (
      <div style={{ display: "grid", gap: 8, padding: 12, width: 260 }}>
        {Array.from({ length: 40 }, (_, i) => `Step ${i + 1}: Lodi asked João and waited for the answer.`).map(
          (line) => (
            <span key={line}>{line}</span>
          ),
        )}
      </div>
    ),
  },
};
