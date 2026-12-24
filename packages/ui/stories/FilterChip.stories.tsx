import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { Avatar } from "../src/components/Avatar";
import { FilterBar, FilterChip, type FilterOption } from "../src/components/FilterChip";

const types: FilterOption[] = [
  { value: "docs", label: "Documents", count: 3 },
  { value: "sheets", label: "Spreadsheets", count: 12 },
  { value: "reports", label: "Reports", count: 0 },
];
const people: FilterOption[] = [
  { value: "walter", label: "Walter", group: "People", leading: <Avatar name="Walter" size="xs" /> },
  { value: "joao", label: "João", group: "People", leading: <Avatar name="João" size="xs" /> },
  { value: "ada", label: "Ada", group: "Agents", leading: <Avatar kind="agent" name="Ada" size="xs" /> },
  { value: "atlas", label: "Atlas", group: "Agents", leading: <Avatar kind="agent" name="Atlas" size="xs" /> },
];
const many: FilterOption[] = Array.from({ length: 14 }, (_, i) => ({
  value: `ch${i}`,
  label: `#channel-${i + 1}`,
}));

const open = async ({ canvasElement }: { canvasElement: HTMLElement }) => {
  await userEvent.click(within(canvasElement).getAllByRole("button")[0] as HTMLElement);
  await expect(await within(document.body).findByRole("listbox")).toBeVisible();
};

const meta = {
  title: "Kit/Forms/FilterChip",
  component: FilterChip,
  subcomponents: { FilterBar },
  parameters: { layout: "centered" },
  decorators: [
    (Story) => (
      <div style={{ minHeight: 360, minWidth: "min(320px, 100vw - 32px)", maxWidth: "calc(100vw - 32px)" }}>
        <Story />
      </div>
    ),
  ],
  args: {
    label: "Type",
    icon: "filter",
    options: types,
    value: [],
    onChange: fn(),
    clearLabel: "Clear Type",
    searchPlaceholder: "Search",
  },
} satisfies Meta<typeof FilterChip>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Idle: Story = {};
export const OneValue: Story = { name: "One value", args: { value: ["docs"] } };
export const SeveralValues: Story = {
  name: "Several values",
  args: {
    options: people,
    multiple: true,
    value: ["walter", "ada", "atlas"],
    label: "Person",
    icon: "members",
    clearLabel: "Clear Person",
  },
};
export const ValueLeading: Story = {
  name: "Value with its own leading",
  args: {
    options: people,
    value: ["ada"],
    valueLeading: true,
    label: "Person",
    icon: "members",
    valueText: (o) => o.label,
  },
};
export const Open: Story = { play: open };
export const OpenWithValue: Story = { name: "Open with a value", args: { value: ["sheets"] }, play: open };
export const OpenGrouped: Story = {
  name: "Open with groups and avatars",
  args: {
    options: people,
    multiple: true,
    value: ["joao"],
    label: "Person",
    icon: "members",
    clearLabel: "Clear Person",
  },
  play: open,
};
export const OpenWithSearch: Story = {
  name: "Open with search (many options)",
  args: { options: many, multiple: true, value: ["ch2", "ch3"], label: "Channel", clearLabel: "Clear Channel" },
  play: open,
};
export const OpenWithAction: Story = {
  name: "Open with an action row",
  args: { action: { label: "New project", icon: "plus", onSelect: fn() } },
  play: open,
};
export const OnlyAction: Story = {
  name: "Open with no options, only the action",
  args: { options: [], action: { label: "New project", icon: "plus", onSelect: fn() } },
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getAllByRole("button")[0] as HTMLElement);
    await expect(await within(document.body).findByRole("button", { name: "New project" })).toBeVisible();
  },
};
export const LongLabel: Story = {
  name: "Long label",
  args: {
    label: "Quarterly financial statements by region",
    options: [
      {
        value: "x",
        label: "Consolidated statements of the Acme subsidiaries in every region and country",
        count: 1284,
      },
      ...types,
    ],
    value: ["x"],
  },
};

export const Bar: Story = {
  render: () => (
    <FilterBar
      label="Filters"
      clearText="Clear filters"
      onClear={fn()}
      filters={[
        {
          key: "type",
          active: false,
          node: (
            <FilterChip label="Type" icon="filter" options={types} value={[]} onChange={fn()} clearLabel="Clear Type" />
          ),
        },
        {
          key: "person",
          active: true,
          node: (
            <FilterChip
              label="Person"
              icon="members"
              options={people}
              value={["walter", "joao"]}
              multiple
              onChange={fn()}
              clearLabel="Clear Person"
            />
          ),
        },
        {
          key: "channel",
          active: false,
          node: (
            <FilterChip
              label="Channel"
              icon="filter"
              options={many}
              value={[]}
              onChange={fn()}
              clearLabel="Clear Channel"
            />
          ),
        },
      ]}
    />
  ),
};
export const BarEmpty: Story = {
  name: "Bar with no filter set",
  render: () => (
    <FilterBar
      label="Filters"
      clearText="Clear filters"
      onClear={fn()}
      filters={[
        {
          key: "type",
          active: false,
          node: (
            <FilterChip label="Type" icon="filter" options={types} value={[]} onChange={fn()} clearLabel="Clear Type" />
          ),
        },
      ]}
    />
  ),
};
