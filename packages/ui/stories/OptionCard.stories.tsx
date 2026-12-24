import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Avatar } from "../src/components/Avatar";
import { OptionCard } from "../src/components/Surfaces";

const meta = {
  title: "Kit/Forms/OptionCard",
  component: OptionCard,
  args: {
    pressed: false,
    onClick: fn(),
    children: (
      <span className="ac-option__text">
        <span className="ac-option__title">Support agent</span>
        <span className="ac-option__desc">Answers customer questions from the Acme help center.</span>
      </span>
    ),
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 320 }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof OptionCard>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Pressed: Story = { args: { pressed: true } };
const agent = (
  <span className="ac-option__text">
    <span className="ac-option__title ac-who" data-lead="">
      <Avatar kind="agent" name="Ada" size="sm" />
      <b>Ada</b>
    </span>
    <span className="ac-option__desc">Answers customer questions from the Acme help center.</span>
  </span>
);
export const Agent: Story = { args: { agent: true, children: agent } };
export const AgentPressed: Story = { name: "Agent, pressed", args: { agent: true, pressed: true, children: agent } };
export const Stacked: Story = { args: { stacked: true } };
export const Disabled: Story = { args: { disabled: true } };
export const LongText: Story = {
  name: "Long text",
  args: {
    children: (
      <span className="ac-option__text">
        <span className="ac-option__title">
          An agent role with an exceedingly long title that has to wrap somewhere
        </span>
        <span className="ac-option__desc">
          A description with an unbreakable string: https://example.com/a/very/long/address/that/does/not/break/at/all
        </span>
      </span>
    ),
  },
};
