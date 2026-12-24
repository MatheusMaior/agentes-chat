import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { TimezoneSelect, type TimezoneSelectLabels } from "../src/components/TimezoneSelect";

const labels: TimezoneSelectLabels = {
  search: "Search time zones",
  searchPlaceholder: "City, country or offset",
  groups: {
    suggested: "Suggested",
    America: "America",
    Europe: "Europe",
    Asia: "Asia",
    Africa: "Africa",
    Oceania: "Oceania",
    Antarctica: "Antarctica",
    Other: "Other",
  },
  list: "Time zones",
};

const meta = {
  title: "Kit/Forms/TimezoneSelect",
  component: TimezoneSelect,
  parameters: { layout: "padded" },
  args: {
    value: "America/Sao_Paulo",
    onChange: fn(),
    labels,
    suggested: ["America/Sao_Paulo", "Europe/Lisbon", "UTC"],
    "aria-label": "Time zone",
  },
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: "100%", minHeight: 420 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof TimezoneSelect>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const FriendlyName: Story = {
  name: "Friendly name",
  args: { nameOf: (zone) => (zone === "America/Sao_Paulo" ? "Brasília time" : undefined) },
};
export const Utc: Story = { name: "UTC", args: { value: "UTC" } };
export const Disabled: Story = { args: { disabled: true } };
export const LongName: Story = {
  name: "Long name",
  args: {
    nameOf: () => "Acme headquarters time, where Walter, João, Ada and Atlas meet every morning",
  },
  decorators: [
    (Story) => (
      <div style={{ width: 220, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
};
export const Open: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("combobox"));
    await expect(await within(document.body).findByRole("listbox")).toBeVisible();
  },
};
export const Searching: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("combobox"));
    await userEvent.keyboard("lisbon");
    await expect(await within(document.body).findByRole("listbox")).toBeVisible();
  },
};
export const NoResults: Story = {
  name: "No results",
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("combobox"));
    await userEvent.keyboard("zzzzzz");
    await expect(await within(document.body).findByText(/zzzzzz/)).toBeVisible();
  },
};
