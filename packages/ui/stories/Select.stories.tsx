import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { Avatar } from "../src/components/Avatar";
import { Field } from "../src/components/Field";
import { ProviderLogo } from "../src/components/ProviderLogo";
import { ChosenValue, Select } from "../src/components/Select";
import { Icon } from "../src/icons/Icon";

const meta = {
  title: "Kit/Forms/Select",
  component: Select,
  subcomponents: { ChosenValue },
  parameters: { layout: "padded" },
  args: {
    value: "member",
    onValueChange: fn(),
    "aria-label": "Role",
    options: [
      { value: "owner", label: "Owner", description: "Everything, billing included" },
      { value: "admin", label: "Admin", description: "People, agents and settings" },
      { value: "member", label: "Member" },
      { value: "guest", label: "Guest", disabled: true, hint: "Not on this plan" },
    ],
  },
  decorators: [
    (Story) => (
      <div style={{ width: 280, minHeight: 320 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Select>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Placeholder: Story = { args: { value: undefined, placeholder: "Choose a role" } };
export const Small: Story = { args: { size: "sm" } };
export const Disabled: Story = { args: { disabled: true } };
export const Open: Story = {
  play: async ({ canvasElement }) => {
    await userEvent.click(within(canvasElement).getByRole("combobox"));
    await expect(await within(document.body).findByRole("listbox")).toBeVisible();
  },
};
export const LeadingAndGroups: Story = {
  name: "Groups and leading marks",
  args: {
    value: "atlas",
    options: [
      { value: "ada", label: "Ada", group: "Agents", leading: <Avatar kind="agent" name="Ada" size="sm" /> },
      { value: "atlas", label: "Atlas", group: "Agents", leading: <Avatar kind="agent" name="Atlas" size="sm" /> },
      { value: "walter", label: "Walter", group: "People", leading: <Avatar name="Walter" size="sm" /> },
      { value: "new", label: "New category", action: true, leading: <Icon name="plus" size={16} /> },
    ],
  },
  play: Open.play,
};
/** Marks before every option, a line under some names: one without takes their room, its mark beside its name. */
export const MarksAndDescriptions: Story = {
  name: "Marks, a line under some names",
  args: {
    value: "",
    options: [
      { value: "", label: "All accounts", leading: <Icon name="layers" size={16} /> },
      {
        value: "team",
        label: "Team Claude",
        description: "Team · on the MacBook",
        leading: <ProviderLogo id="claude_code" size="xs" />,
      },
      { value: "chatgpt", label: "ChatGPT", description: "Plus", leading: <ProviderLogo id="codex" size="xs" /> },
      { value: "api", label: "API key", leading: <Icon name="key" size={16} /> },
    ],
  },
  play: Open.play,
};
export const EmptyValueOption: Story = {
  name: "An option with an empty value",
  args: {
    value: "",
    options: [
      { value: "", label: "Nobody" },
      { value: "ada", label: "Ada" },
    ],
  },
};
export const SmallOpen: Story = { name: "Small, open", args: { size: "sm" }, play: Open.play };
export const AlignEnd: Story = {
  name: "List aligned to the end",
  args: {
    align: "end",
    options: [{ value: "member", label: "Member, wider than its trigger" }],
  },
  decorators: [
    (Story) => (
      <div style={{ width: 120, marginInlineStart: 160 }}>
        <Story />
      </div>
    ),
  ],
  play: Open.play,
};
export const LongLabel: Story = {
  name: "Long label",
  args: {
    value: "long",
    options: [
      {
        value: "long",
        label: "Averyveryveryverylongroledescriptionwithnospacesthatnevergetsshorter",
        description: "Everything Acme, João and Walter can do together",
      },
    ],
  },
};
export const WrappingLabel: Story = {
  args: {
    value: "agent",
    wrap: true,
    options: [
      {
        value: "agent",
        label: "Atlas for customer support and weekly operations reports",
        leading: <Avatar kind="agent" name="Atlas" size="sm" />,
      },
    ],
  },
};
export const InField: Story = {
  name: "Inside a Field, with a hint",
  render: (args) => (
    <Field label="Role" hint={{ name: "About roles", text: "Roles decide what a person can change." }}>
      <Select {...args} />
    </Field>
  ),
};
export const RenderedValue: Story = {
  name: "Custom trigger value",
  args: { renderValue: (option) => <strong>{option.label.toUpperCase()}</strong> },
};
