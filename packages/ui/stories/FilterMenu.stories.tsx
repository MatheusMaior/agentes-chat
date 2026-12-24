import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { FilterMenu } from "../src/components/FilterMenu";
import { MenuCheckboxItem, MenuHeading } from "../src/components/Menu";

const items = (
  <>
    <MenuHeading>Assignee</MenuHeading>
    <MenuCheckboxItem checked onCheckedChange={fn()}>
      Ada
    </MenuCheckboxItem>
    <MenuCheckboxItem checked={false} onCheckedChange={fn()}>
      Walter
    </MenuCheckboxItem>
    <MenuHeading>Type</MenuHeading>
    <MenuCheckboxItem checked={false} onCheckedChange={fn()}>
      Spreadsheets
    </MenuCheckboxItem>
  </>
);

const meta = {
  title: "Kit/Overlays/FilterMenu",
  component: FilterMenu,
  parameters: { layout: "padded" },
  args: { label: "Filters", buttonText: "Filter", chips: [], children: items },
  decorators: [
    (Story) => (
      <div style={{ minHeight: 320 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof FilterMenu>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NoFilters: Story = { name: "No filters" };
export const Open: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Filter" }));
    await expect(await within(document.body).findByRole("menu")).toBeVisible();
  },
};
export const WithChips: Story = {
  name: "With chips",
  args: {
    chips: [
      { key: "assignee", icon: "members", text: "Assignee: Ada", clearLabel: "Clear Ada", clear: fn() },
      { key: "type", icon: "file", text: "Type: Spreadsheets", clearLabel: "Clear Spreadsheets", clear: fn() },
    ],
  },
};
export const ChipOpen: Story = {
  name: "Chip open",
  args: { chips: [{ key: "assignee", icon: "members", text: "Assignee: Ada", clearLabel: "Clear Ada", clear: fn() }] },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("button", { name: "Assignee: Ada" }));
    await expect(await within(document.body).findByRole("menu")).toBeVisible();
  },
};
export const LongChips: Story = {
  name: "Long chips",
  decorators: [
    (Story) => (
      <div style={{ width: 320, maxWidth: "100%", minHeight: 320 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    chips: [
      {
        key: "assignee",
        icon: "members",
        text: "Assignee: Walter Albuquerque de Oliveira Santos Junior",
        clearLabel: "Clear Walter",
        clear: fn(),
      },
      {
        key: "type",
        icon: "file",
        text: "Type: A_very_long_unbreakable_file_type_name",
        clearLabel: "Clear type",
        clear: fn(),
      },
    ],
  },
};
