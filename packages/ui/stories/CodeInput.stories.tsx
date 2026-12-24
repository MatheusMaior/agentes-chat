import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { CodeInput } from "../src/components/CodeInput";

const meta = {
  title: "Kit/Forms/CodeInput",
  component: CodeInput,
  parameters: { layout: "centered" },
  args: {
    length: 6,
    value: "",
    onChange: fn(),
    onComplete: fn(),
    label: "Verification code",
    boxLabel: (position, length) => `Digit ${position} of ${length}`,
  },
} satisfies Meta<typeof CodeInput>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const Medium: Story = { args: { size: "md", value: "482" } };
export const Partial: Story = { args: { value: "482" } };
export const Complete: Story = { args: { value: "482913" } };
export const Invalid: Story = { args: { value: "482913", invalid: true } };
export const Disabled: Story = { args: { value: "482", disabled: true } };
export const Letters: Story = { name: "Letters and digits", args: { numeric: false, value: "A7K9" } };
export const Focused: Story = { name: "Focused", args: { autoFocus: true, value: "48" } };
export const FourBoxes: Story = { name: "Four boxes", args: { length: 4, value: "73" } };
export const EightBoxes: Story = { name: "Eight boxes (worst case)", args: { length: 8, value: "12345678" } };
