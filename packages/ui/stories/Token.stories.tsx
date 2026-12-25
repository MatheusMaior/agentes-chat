import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Avatar } from "../src/components/Avatar";
import { Select } from "../src/components/Select";
import { Token, TokenList } from "../src/components/Token";

const meta = {
  title: "Kit/Forms/Token",
  component: Token,
  subcomponents: { TokenList },
  parameters: { layout: "centered" },
  args: { children: "walter@example.com", removeLabel: "Remove walter@example.com", onRemove: fn() },
} satisfies Meta<typeof Token>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const WithAvatar: Story = {
  name: "With avatar",
  args: { children: "Ada", leading: <Avatar kind="agent" name="Ada" size="xs" />, removeLabel: "Remove Ada" },
};
export const Small: Story = { args: { size: "sm" } };
export const NoRemove: Story = { name: "No remove button", args: { onRemove: undefined } };
export const Invalid: Story = { args: { state: "invalid", note: "check it", children: "walter@example" } };
export const Soft: Story = { args: { state: "soft", note: "already invited" } };
export const Done: Story = { args: { state: "done", note: "invited" } };
export const Fixed: Story = {
  args: { fixed: true, tip: "You are always in your own channel.", children: "Walter" },
};
export const Fresh: Story = { args: { fresh: true, children: "#acme-support" } };
export const WithChoice: Story = {
  name: "With choice",
  args: {
    choice: (
      <Select
        size="sm"
        aria-label="Role of joao@example.com"
        value="member"
        onValueChange={fn()}
        options={[
          { value: "member", label: "Member" },
          { value: "admin", label: "Admin" },
        ]}
      />
    ),
    children: "joao@example.com",
  },
};
export const LongLabel: Story = {
  name: "Long label",
  args: {
    children: "an.extremely.long.address.that.has.no.sensible.place.to.break@subdomain.example.com",
    state: "invalid",
    note: "check it",
  },
  decorators: [
    (Story) => (
      <div style={{ width: 280 }}>
        <Story />
      </div>
    ),
  ],
};
export const Whole: Story = {
  args: { whole: true, children: "bartholomew.fitzgerald@northwind-industries-holdings.example.com" },
  decorators: LongLabel.decorators,
};
export const List: Story = {
  render: () => (
    <TokenList label="Invitees">
      {["Walter", "João", "Ada", "Atlas", "Lodi"].map((name) => (
        <li key={name}>
          <Token removeLabel={`Remove ${name}`} onRemove={fn()}>
            {name}
          </Token>
        </li>
      ))}
    </TokenList>
  ),
};
