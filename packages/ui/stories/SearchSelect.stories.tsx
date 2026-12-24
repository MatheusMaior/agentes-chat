import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, fn, userEvent, within } from "storybook/test";
import { Avatar } from "../src/components/Avatar";
import { Field } from "../src/components/Field";
import { SearchSelect } from "../src/components/SearchSelect";
import type { SelectOption } from "../src/components/Select";
import { Icon } from "../src/icons/Icon";

const MODELS: SelectOption[] = [
  { value: "atlas-large", label: "Atlas Large", description: "Best for long work", group: "Atlas" },
  { value: "atlas-small", label: "Atlas Small", description: "Fast and cheap", group: "Atlas" },
  { value: "lodi-1", label: "Lodi 1", description: "Writes and plans", group: "Lodi" },
  { value: "lodi-mini", label: "Lodi Mini", group: "Lodi", disabled: true },
  { value: "ada-vision", label: "Ada Vision", description: "Reads images", group: "Ada" },
];

const PEOPLE: SelectOption[] = ["Walter", "João", "Ada"].map((name) => ({
  value: name.toLowerCase(),
  label: name,
  description: `${name.toLowerCase()}@example.com`,
  leading: <Avatar name={name} size="sm" />,
}));

const meta = {
  title: "Kit/Forms/SearchSelect",
  component: SearchSelect,
  parameters: { layout: "centered" },
  args: {
    value: "atlas-small",
    onValueChange: fn(),
    options: MODELS,
    placeholder: "Pick a model",
    "aria-label": "Model",
    labels: {
      search: "Search models",
      searchPlaceholder: "Search models",
      empty: "No models yet",
      list: "Models",
    },
  },
  decorators: [
    (Story) => (
      <div style={{ width: 280, minHeight: 380 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof SearchSelect>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Closed: Story = {};
export const Open: Story = { args: { defaultOpen: true } };
export const Placeholder: Story = { args: { value: undefined } };
export const Disabled: Story = { args: { disabled: true } };
/** A settings row's control: the 32 trigger, as `Select size="sm"`. */
export const Small: Story = { args: { size: "sm" } };
export const SmallOpen: Story = { name: "Small open", args: { size: "sm", defaultOpen: true } };
export const WithLeadingFaces: Story = {
  name: "With leading faces",
  args: { options: PEOPLE, value: "ada", defaultOpen: true },
};
export const WithFooter: Story = {
  name: "With footer",
  args: {
    defaultOpen: true,
    footer: (close) => (
      <button type="button" className="ac-menu__item" onClick={close}>
        <Icon name="plus" />
        <span className="ac-menu__label">Add a model</span>
      </button>
    ),
  },
};
export const NoOptions: Story = {
  name: "No options",
  args: { options: [], value: undefined, defaultOpen: true },
};
export const NothingFound: Story = {
  name: "Nothing found",
  args: { defaultOpen: true },
  play: async () => {
    const page = within(document.body);
    await userEvent.type(await page.findByRole("combobox", { name: "Search models" }), "zzz");
    await expect(await page.findByText("Nothing found for “zzz”.")).toBeVisible();
  },
};
export const InAField: Story = {
  name: "In a field",
  render: (args) => (
    <Field label="Model" example="Used by every agent in Acme">
      <SearchSelect {...args} />
    </Field>
  ),
};
export const InvalidInAField: Story = {
  name: "Invalid in a field",
  render: (args) => (
    <Field label="Model" error="Pick a model to continue">
      <SearchSelect {...args} value={undefined} />
    </Field>
  ),
};
export const LongLabels: Story = {
  name: "Long labels",
  args: {
    value: "long",
    defaultOpen: true,
    options: [
      {
        value: "long",
        label: "Atlas Large with an extremely long name that goes on and on without any reason to stop",
        description: "A very-long-unbreakable-description-without-any-space-to-wrap-at-all-in-the-row",
        group: "A group with a very long heading that also does not stop soon",
      },
      ...MODELS,
    ],
  },
};
