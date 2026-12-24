import type { Meta, StoryObj } from "@storybook/react-vite";
import { ScrollArea } from "../src/components/ScrollArea";

const lines = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}: Walter and João read this first.`);
const box = {
  height: 200,
  width: 360,
  maxWidth: "calc(100vw - 32px)",
  boxSizing: "border-box",
  overflow: "auto",
  padding: 16,
} as const;

const meta = {
  title: "Kit/Layout/ScrollArea",
  component: ScrollArea,
  parameters: { layout: "centered" },
  args: {
    style: box,
    children: lines.map((line) => <p key={line}>{line}</p>),
  },
} satisfies Meta<typeof ScrollArea>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Scrolling: Story = {};
export const ShortContent: Story = {
  name: "Content that fits (no fade)",
  args: { children: <p>Nothing to scroll here.</p> },
};
export const AsSection: Story = { name: "As a section", args: { as: "section" } };
export const AsMain: Story = { name: "As main", args: { as: "main" } };
export const Unbreakable: Story = {
  name: "Unbreakable text",
  args: {
    children: <p>{"averyveryveryverylongwordthatcannotbreakanywhereandkeepsgoing".repeat(6)}</p>,
  },
};
