import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Chip } from "../src/components/Chip";
import { Field, Input } from "../src/components/Field";
import { OptionLinks, OptionList, type OptionListItem } from "../src/components/OptionList";
import { Icon } from "../src/icons/Icon";

const options: OptionListItem<string>[] = [
  {
    value: "ask",
    title: "Ask me first",
    description: "Ada waits for your yes before every step.",
    leading: <Icon name="bell" size={20} />,
  },
  {
    value: "plan",
    title: "Plan, then act",
    tag: "Recommended",
    description: "Ada shows the plan once and then goes.",
    leading: <Icon name="check" size={20} />,
    side: "Runs on Acme Cloud",
    foot: <Chip>Acme Cloud</Chip>,
    children: (
      <Field label="Where plans show">
        <Input defaultValue="#eng" />
      </Field>
    ),
  },
  {
    value: "free",
    title: "Act alone",
    description: "Not available on this plan.",
    leading: <Icon name="star" size={20} />,
    disabled: true,
  },
];

const meta = {
  title: "Kit/Forms/OptionList",
  component: OptionList,
  subcomponents: { OptionLinks },
  parameters: { layout: "padded" },
  args: { value: "plan", onValueChange: fn(), options, "aria-label": "Autonomy" },
  decorators: [
    (Story) => (
      <div style={{ width: 560, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof OptionList>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Titles alone: each row as tall as a main control, the chosen one in its attached card too. */
const titles: OptionListItem<string>[] = [
  { value: "read", title: "Read only" },
  {
    value: "write",
    title: "Read and send tasks",
    children: <p style={{ margin: 0 }}>Messages go out marked with the app's name.</p>,
  },
  { value: "manage", title: "Everything you can do" },
];

export const Rows: Story = {};
export const RowsAttached: Story = { name: "Rows, attached", args: { attached: true } };
export const RowsAttachedTitles: Story = {
  name: "Rows, attached, titles only",
  args: { attached: true, options: titles, value: "write" },
};
export const Cards: Story = { args: { layout: "cards" } };
export const Tiles: Story = { args: { layout: "tiles" } };
export const FirstChosen: Story = { name: "First chosen", args: { value: "ask" } };
export const Locked: Story = { args: { disabled: true } };
export const List: Story = {
  args: {
    layout: "list",
    value: "src",
    options: [
      { value: "root", title: "Acme" },
      { value: "src", title: "src", depth: 1 },
      { value: "ui", title: "ui", depth: 2 },
      { value: "docs", title: "docs", depth: 1, description: "Read-only" },
      { value: "old", title: "archive", depth: 1, disabled: true },
    ],
  },
};
export const LongText: Story = {
  name: "Long text",
  decorators: [
    (Story) => (
      <div style={{ width: 340, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
  args: {
    value: "a",
    options: [
      {
        value: "a",
        title: "A_title_with_no_break_points_that_is_longer_than_the_whole_row_can_hold",
        tag: "Recommended for everyone",
        description:
          "A description that goes on over several lines so the row has to grow taller than its siblings do.",
        side: "Runs on a computer with a long name",
        leading: <Icon name="file" size={20} />,
      },
      { value: "b", title: "Short", description: "One line." },
    ],
  },
};

const links = [
  {
    value: "slack",
    title: "Slack",
    description: "Bring your channels and people.",
    leading: <Icon name="message" size={20} />,
    tag: "Popular",
    side: "One sign-in",
    onSelect: fn(),
  },
  {
    value: "mail",
    title: "Email",
    description: "Forward what matters.",
    leading: <Icon name="mail" size={20} />,
    onSelect: fn(),
  },
  { value: "more", title: "More apps", end: "chevronDown" as const, onSelect: fn() },
  { value: "soon", title: "Atlas Cloud", description: "Not available yet.", disabled: true, onSelect: fn() },
];

export const Links: Story = {
  render: () => <OptionLinks options={links} aria-label="Bring a team from" />,
};
export const LinksFlat: Story = {
  name: "Links, flat",
  render: () => <OptionLinks options={links} flat aria-label="Bring a team from" />,
};
export const LinksLong: Story = {
  name: "Links, long text",
  render: () => (
    <OptionLinks
      aria-label="Bring a team from"
      options={[
        {
          value: "long",
          title: "A_provider_with_a_name_that_never_breaks_anywhere_at_all",
          tag: "Recommended for most teams",
          description: "A long line of words under the title that has to wrap inside a narrow column of the list.",
          side: "One sign-in for every agent",
          onSelect: fn(),
        },
      ]}
    />
  ),
};
