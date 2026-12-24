import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { AgentCamera } from "../src/components/AgentCamera";
import { Checkbox, CheckboxPill, Radio, RadioCard, RadioGroup, RadioPicture } from "../src/components/Checkbox";
import { Chip } from "../src/components/Chip";

const meta = {
  title: "Kit/Forms/Checkbox",
  component: Checkbox,
  subcomponents: { CheckboxPill, RadioGroup, Radio, RadioCard, RadioPicture },
  parameters: { layout: "centered" },
  args: { checked: false, onCheckedChange: fn(), "aria-label": "Select Ada" },
} satisfies Meta<typeof Checkbox>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Unchecked: Story = {};
export const Checked: Story = { args: { checked: true } };
export const Indeterminate: Story = { args: { checked: "indeterminate" } };
export const Disabled: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 12 }}>
      <Checkbox checked={false} disabled aria-label="Off" />
      <Checkbox checked disabled aria-label="On" />
      <Checkbox checked="indeterminate" disabled aria-label="Some" />
    </div>
  ),
};
export const Pills: Story = {
  render: () => (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
      <CheckboxPill id="pill-eng" checked onCheckedChange={fn()}>
        #eng
      </CheckboxPill>
      <CheckboxPill id="pill-design" checked={false} onCheckedChange={fn()}>
        #design
      </CheckboxPill>
      <CheckboxPill id="pill-off" checked disabled onCheckedChange={fn()}>
        #archive
      </CheckboxPill>
      <CheckboxPill id="pill-some" checked="indeterminate" onCheckedChange={fn()}>
        #everything
      </CheckboxPill>
    </div>
  ),
};
export const LongPill: Story = {
  name: "Long pill",
  render: () => (
    <div style={{ width: 220 }}>
      <CheckboxPill id="pill-long" checked onCheckedChange={fn()}>
        Acme Calendar: read events, create events and invite guests on behalf of Walter
      </CheckboxPill>
    </div>
  ),
};
export const Radios: Story = {
  render: () => (
    <RadioGroup value="b" onValueChange={fn()} aria-label="Key">
      <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
        <Radio value="a" aria-label="First" />
        <Radio value="b" aria-label="Second" />
        <Radio value="c" aria-label="Third, disabled" disabled />
      </div>
    </RadioGroup>
  ),
};
export const RadioCards: Story = {
  name: "Radio cards",
  render: () => (
    <RadioGroup
      value="own"
      onValueChange={fn()}
      aria-label="Key"
      style={{ display: "grid", gap: 8, width: 380, maxWidth: "calc(100vw - 48px)" }}
    >
      <RadioCard
        value="own"
        id="rc-own"
        checked
        title="Use my own key"
        description="Billed by the provider, to you."
        detail="Key in use: ends in 4f2a"
      />
      <RadioCard
        value="platform"
        id="rc-platform"
        checked={false}
        title="Use the Acme plan"
        description="No key to manage."
        aside={<Chip>Recommended</Chip>}
      />
      <RadioCard
        value="soon"
        id="rc-soon"
        checked={false}
        disabled
        title="Sign in with Atlas Cloud"
        description="Not available yet."
        aside={<Chip>Soon</Chip>}
      />
    </RadioGroup>
  ),
};
export const LongRadioCard: Story = {
  name: "Long radio card",
  render: () => (
    <RadioGroup value="x" onValueChange={fn()} aria-label="Key" style={{ width: 300, maxWidth: "calc(100vw - 48px)" }}>
      <RadioCard
        value="x"
        id="rc-long"
        checked
        title="A_provider_account_name_without_any_break_that_keeps_going_and_going"
        description="A description that is long enough to wrap over several lines inside a narrow card, to see where it stops."
        aside={<Chip>Recommended for everyone</Chip>}
      />
    </RadioGroup>
  ),
};

/** Pictures to choose from (an agent's camera rooms): the chosen one checked in its corner, a long name wrapping. */
export const RadioPictures: Story = {
  parameters: { layout: "padded" },
  render: () => (
    <RadioGroup
      value="cafe"
      onValueChange={fn()}
      aria-label="Room"
      style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(144px, 1fr))", gap: 12, maxWidth: 640 }}
    >
      {[
        ["office", "Home office"],
        ["cafe", "Café"],
        ["lighthouse", "Lighthouse"],
        ["desert", "Desert camp at dusk, with a very long name that wraps"],
      ].map(([id, name]) => (
        <RadioPicture
          key={id}
          value={id as string}
          title={name}
          picture={<AgentCamera scene={id as string} color="teal" still label={name as string} />}
        />
      ))}
    </RadioGroup>
  ),
};
