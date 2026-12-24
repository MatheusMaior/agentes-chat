import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { DatePicker } from "../src/components/DatePicker";
import { Icon } from "../src/icons/Icon";

const labels = {
  previousMonth: "Previous month",
  nextMonth: "Next month",
  choose: "Choose a date",
  clear: "Remove the due date",
};

const meta = {
  title: "Kit/Forms/DatePicker",
  component: DatePicker,
  parameters: { layout: "padded" },
  args: {
    value: "2026-10-14",
    onChange: fn(),
    locale: "en-US",
    labels,
    placeholder: "No due date",
    "aria-label": "Due date",
  },
  decorators: [
    (Story) => (
      <div style={{ width: 280, minHeight: 400 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof DatePicker>;

export default meta;
type Story = StoryObj<typeof meta>;

const openIt: Story["play"] = async ({ canvasElement }) => {
  await userEvent.click(within(canvasElement).getByRole("button", { name: "Due date" }));
  await expect(await within(document.body).findByRole("dialog", { name: "Choose a date" })).toBeVisible();
};

export const WithDate: Story = { name: "With a date" };
export const Empty: Story = { args: { value: null } };
export const Small: Story = { args: { size: "sm" } };
export const Short: Story = { args: { short: true } };
export const Disabled: Story = { args: { disabled: true } };
export const Open: Story = { play: openIt };
export const OpenWithClear: Story = {
  name: "Open, with clear and footer",
  args: {
    onClear: fn(),
    footer: (
      <a href="https://example.com/calendar">
        <Icon name="calendar" size={16} />
        View in calendar
      </a>
    ),
  },
  play: openIt,
};
export const OpenWithRange: Story = {
  name: "Open, days out of range",
  args: { min: "2026-10-08", max: "2026-10-20" },
  play: openIt,
};
export const OpenGerman: Story = {
  name: "Open, German",
  args: { locale: "de-DE" },
  play: openIt,
};
export const LongPlaceholder: Story = {
  name: "Long placeholder",
  args: { value: null, placeholder: "Pick the day the whole Acme team has to deliver everything that was promised" },
};
