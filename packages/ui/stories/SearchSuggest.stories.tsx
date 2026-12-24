import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { SearchSuggest, type SearchSuggestOption } from "../src/components/SearchSuggest";
import { Icon } from "../src/icons/Icon";

const APPS: SearchSuggestOption[] = [
  {
    value: "app:notely",
    label: (
      <>
        <b>No</b>tely
      </>
    ),
    leading: <Icon name="issues" />,
    side: "Docs",
    group: "apps",
  },
  {
    value: "app:northwind",
    label: (
      <>
        <b>No</b>rthwind CRM
      </>
    ),
    leading: <Icon name="chart" />,
    side: "Sales",
    group: "apps",
  },
  {
    value: "app:nova",
    label: (
      <>
        <b>No</b>va Pay
      </>
    ),
    leading: <Icon name="wallet" />,
    side: (
      <>
        <Icon name="lock" size={14} />
        Coming soon
      </>
    ),
    group: "apps",
    disabled: true,
  },
  {
    value: "category:docs",
    label: (
      <>
        <b>No</b>tes and docs
      </>
    ),
    leading: <Icon name="document" />,
    group: "categories",
  },
];

const meta = {
  title: "Kit/Forms/SearchSuggest",
  component: SearchSuggest,
  parameters: { layout: "centered" },
  args: {
    value: "",
    onValueChange: fn(),
    options: [],
    onPick: fn(),
    onSubmit: fn(),
    placeholder: "Search apps",
    groupLabel: (group: string) => (group === "apps" ? "Apps" : "Categories"),
    labels: { search: "Search apps", list: "Suggestions", clear: "Clear search" },
  },
  // As wide as the app store's list of categories, with the room its suggestions float in.
  decorators: [
    (Story) => (
      <div style={{ width: 200, minHeight: 420, marginRight: "clamp(0px, 100vw - 280px, 200px)" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SearchSuggest>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};
export const Typed: Story = { args: { value: "notion" } };
/** Services and categories both: each under its heading, the last row every result. */
export const Suggesting: Story = {
  args: { value: "no", options: APPS, submitLabel: "See all 7 results", defaultOpen: true },
};
export const OneGroup: Story = {
  name: "One group",
  args: {
    value: "no",
    options: APPS.slice(0, 2).map(({ group, ...o }) => o),
    submitLabel: "See all 2 results",
    defaultOpen: true,
  },
};
/** A typed address: the row that connects by it, the address under its name. */
export const Address: Story = {
  args: {
    value: "https://mcp.example.com/mcp",
    options: [
      {
        value: "~address",
        label: "Connect by address",
        description: "https://mcp.example.com/mcp",
        leading: <Icon name="link" />,
      },
    ],
    defaultOpen: true,
  },
};
export const NothingFound: Story = {
  name: "Nothing found",
  args: {
    value: "zzz",
    options: [{ value: "~other", label: "Connect by address", leading: <Icon name="link" /> }],
    emptyText: "No app matches “zzz”",
    defaultOpen: true,
  },
};
export const Small: Story = { args: { size: "sm", value: "no", options: APPS, defaultOpen: true } };
export const LongLabels: Story = {
  name: "Long labels",
  tags: ["long-text"],
  args: {
    value: "integration",
    options: [
      {
        value: "app:long",
        label: "An integration with an extremely long name that goes on and on without any reason to stop",
        leading: <Icon name="bolt" />,
        side: "Automation and workflows",
      },
      {
        value: "~address",
        label: "Connect by address",
        description: "https://a-very-long-unbreakable-host-name-without-any-room-to-wrap.example.com/mcp",
        leading: <Icon name="link" />,
      },
    ],
    submitLabel: "See all 128 results",
    defaultOpen: true,
  },
};
