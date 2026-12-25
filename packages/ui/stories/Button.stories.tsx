import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { BusyRow, Button, SwapLabel } from "../src/components/Button";

const meta = {
  title: "Kit/Actions/Button",
  component: Button,
  subcomponents: { BusyRow, SwapLabel },
  parameters: { layout: "centered" },
  args: { children: "Save changes", onClick: fn() },
} satisfies Meta<typeof Button>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const Primary: Story = { args: { variant: "primary" } };
export const Agent: Story = { args: { variant: "agent", children: "Ask Ada" } };
export const Danger: Story = { args: { variant: "danger", children: "Delete channel" } };
export const Ghost: Story = { args: { variant: "ghost", icon: "search", children: "Search" } };
export const Link: Story = { args: { variant: "link", children: "Edit" } };
/** A block of the page's own words that opens what it says: no box, no type or color of its own. */
export const Bare: Story = { args: { variant: "bare", children: "Waiting for its plan · back at 18:00" } };
export const Small: Story = { args: { size: "sm" } };
export const Large: Story = { args: { size: "lg", variant: "primary", children: "Create workspace" } };
export const WithIcon: Story = { name: "With icon", args: { icon: "plus", children: "New channel" } };
export const IconOnly: Story = {
  name: "Icon only",
  args: { icon: "more", iconOnly: true, "aria-label": "More options", children: undefined },
};
export const Keys: Story = { args: { variant: "primary", children: "Send", kbd: ["⌘", "↵"] } };
/** Off, the main action keeps its face, faded with its keys, and its width: it doesn't move when it turns on. */
export const KeysOff: Story = {
  name: "Keys, off",
  args: { variant: "primary", children: "Create task", kbd: ["Ctrl", "↵"], disabled: true },
};
export const Loading: Story = { args: { variant: "primary", loading: true } };
export const Disabled: Story = { args: { disabled: true } };
export const Block: Story = { parameters: { layout: "padded" }, args: { block: true, variant: "primary" } };
export const LongLabel: Story = {
  name: "Long label",
  render: (args) => (
    <div style={{ width: 200, maxWidth: "100%" }}>
      <Button {...args} />
    </div>
  ),
  args: { children: "Invite everyone from the Acme workspace to this channel right now" },
};

const ROW = { display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" as const };

export const Variants: Story = {
  parameters: { layout: "padded" },
  render: (args) => (
    <div style={ROW}>
      <Button {...args}>Default</Button>
      <Button {...args} variant="primary">
        Primary
      </Button>
      <Button {...args} variant="agent">
        Ask Ada
      </Button>
      <Button {...args} variant="danger">
        Delete
      </Button>
      <Button {...args} variant="ghost">
        Ghost
      </Button>
      <Button {...args} variant="link">
        Link
      </Button>
    </div>
  ),
};
export const VariantsDisabled: Story = {
  name: "Variants disabled",
  parameters: { layout: "padded" },
  render: (args) => (
    <div style={ROW}>
      <Button {...args} disabled>
        Default
      </Button>
      <Button {...args} variant="primary" disabled>
        Primary
      </Button>
      <Button {...args} variant="agent" disabled>
        Ask Ada
      </Button>
      <Button {...args} variant="danger" disabled>
        Delete
      </Button>
      <Button {...args} variant="ghost" disabled>
        Ghost
      </Button>
      <Button {...args} variant="link" disabled>
        Link
      </Button>
    </div>
  ),
};
export const VariantsLoading: Story = {
  name: "Variants loading",
  parameters: { layout: "padded" },
  render: (args) => (
    <div style={ROW}>
      <Button {...args} loading>
        Default
      </Button>
      <Button {...args} variant="agent" loading>
        Ask Ada
      </Button>
      <Button {...args} variant="danger" loading>
        Delete
      </Button>
      <Button {...args} variant="ghost" loading>
        Ghost
      </Button>
    </div>
  ),
};
/** A row with one job at a time: while a button works, the others are off. */
export const RowBusy: Story = {
  name: "Row with one working",
  parameters: { layout: "padded" },
  render: (args) => (
    <div style={ROW}>
      <BusyRow>
        <Button {...args}>Skip Atlas</Button>
        <Button {...args} loading>
          Use walter@example.com anyway
        </Button>
        <Button {...args} variant="primary" icon="refresh">
          Try again
        </Button>
      </BusyRow>
    </div>
  ),
};
export const Sizes: Story = {
  parameters: { layout: "padded" },
  render: (args) => (
    <div style={{ display: "grid", gap: 16, justifyItems: "start" }}>
      {(["sm", "md", "lg"] as const).map((size) => (
        <div key={size} style={ROW}>
          <Button {...args} size={size} icon="plus">
            {{ sm: "Small", md: "Medium", lg: "Large" }[size]}
          </Button>
          <Button {...args} size={size} iconOnly icon="more" aria-label={`More ${size}`} {...{ children: undefined }} />
        </div>
      ))}
    </div>
  ),
};
export const AgentWithIcon: Story = {
  name: "Agent with icon",
  args: { variant: "agent", icon: "search", children: "Ask Atlas to search" },
};
export const IconOnlyDisabled: Story = {
  name: "Icon only disabled",
  args: { icon: "more", iconOnly: true, disabled: true, "aria-label": "More options", children: undefined },
};
export const IconOnlyLoading: Story = {
  name: "Icon only loading",
  args: {
    variant: "primary",
    icon: "send",
    iconOnly: true,
    loading: true,
    "aria-label": "Sending",
    children: undefined,
  },
};
export const AsLink: Story = {
  name: "As child",
  args: { variant: "primary", asChild: true, children: <a href="https://example.com">Open the Acme report</a> },
};
export const AsLinkDisabled: Story = {
  name: "As child disabled",
  args: {
    variant: "primary",
    asChild: true,
    disabled: true,
    children: <a href="https://example.com">Open the Acme report</a>,
  },
};
export const BlockLoading: Story = {
  name: "Block loading",
  parameters: { layout: "padded" },
  args: { block: true, variant: "primary", loading: true, children: "Creating workspace" },
};
export const LongLabelWithIconAndKeys: Story = {
  name: "Long label with icon and keys",
  render: (args) => (
    <div style={{ width: 240 }}>
      <Button {...args} />
    </div>
  ),
  args: {
    variant: "primary",
    icon: "send",
    kbd: ["⌘", "↵"],
    children: "Send the whole thread to everyone in Acme Industries",
  },
};
export const UnbreakableLabel: Story = {
  name: "Unbreakable label",
  render: (args) => (
    <div style={{ width: 160, maxWidth: "100%" }}>
      <Button {...args} />
    </div>
  ),
  args: { children: "walter.joao.ada.atlas.lodi@example.com" },
};
export const WrapsAName: Story = {
  name: "Wraps a name",
  render: (args) => (
    <div style={{ width: 240 }}>
      <Button {...args} />
    </div>
  ),
  args: {
    variant: "primary",
    size: "sm",
    wrap: true,
    children: "Open the page of Billing and Collections for Latin America",
  },
};
export const WrapsAnUnbreakableName: Story = {
  name: "Wraps an unbreakable name",
  render: (args) => (
    <div style={{ width: 240 }}>
      <Button {...args} />
    </div>
  ),
  args: {
    variant: "primary",
    size: "sm",
    wrap: true,
    children: "Open #customer-escalations-latin-america-and-the-caribbean",
  },
};
/** A quiet link in a line of words, a name someone set as its words: it wraps by words within the line's width. */
export const LinkWrapsAName: Story = {
  name: "Link wraps a name",
  render: (args) => (
    <p style={{ width: 240, margin: 0 }}>
      Ada · 2 h · <Button {...args} />
    </p>
  ),
  args: {
    variant: "link",
    wrap: true,
    className: "ac-link--muted",
    children: "Members of #customer-escalations-latin-america-and-the-caribbean",
  },
};
export const SwapLabels: Story = {
  name: "Swap label",
  render: () => (
    <div style={ROW}>
      <Button>
        <SwapLabel label="Copy link" alt="Copied" showAlt={false} icon="copy" altIcon="check" />
      </Button>
      <Button>
        <SwapLabel label="Copy link" alt="Copied" showAlt icon="copy" altIcon="check" />
      </Button>
    </div>
  ),
};
// One under the other: a held button shrinks a little on purpose, which in a row would read as a gap and a height off.
const STATES = { display: "grid", gap: 8, justifyItems: "start" } as const;

/** Hover, keyboard focus and press, forced by the pseudo-states addon on the buttons each one names. */
export const States: Story = {
  parameters: {
    layout: "padded",
    pseudo: {
      hover: ["#hover-default", "#hover-primary", "#hover-ghost"],
      focusVisible: ["#focus-default"],
      active: ["#active-primary"],
    },
  },
  render: (args) => (
    <div style={STATES}>
      <Button {...args} id="hover-default">
        Hover
      </Button>
      <Button {...args} id="hover-primary" variant="primary">
        Hover
      </Button>
      <Button {...args} id="hover-ghost" variant="ghost">
        Hover
      </Button>
      <Button {...args} id="focus-default">
        Focus
      </Button>
      <Button {...args} id="active-primary" variant="primary">
        Pressed
      </Button>
    </div>
  ),
};
/** Toggles that are on (`aria-pressed`): a plain one pushed in, a ghost one on its plate, a main action on its face. */
export const TogglesOn: Story = {
  name: "Toggles on",
  parameters: { layout: "padded" },
  render: (args) => (
    <div style={ROW}>
      <Button {...args} icon="grid" aria-pressed>
        Organize
      </Button>
      <Button {...args} variant="ghost" icon="grid" aria-pressed>
        Organize
      </Button>
      <Button {...args} variant="primary" icon="check" aria-pressed>
        Done
      </Button>
    </div>
  ),
};
/** The same toggles under the pointer, then held down: each keeps its words readable on its face. */
export const TogglesOnHoveredAndHeld: Story = {
  name: "Toggles on, hovered and held",
  parameters: {
    layout: "padded",
    pseudo: {
      hover: ["#on-hover-default", "#on-hover-ghost", "#on-hover-primary"],
      active: ["#on-held-default", "#on-held-ghost", "#on-held-primary"],
    },
  },
  render: (args) => (
    <div style={STATES}>
      <Button {...args} id="on-hover-default" icon="grid" aria-pressed>
        Hover
      </Button>
      <Button {...args} id="on-hover-ghost" variant="ghost" icon="grid" aria-pressed>
        Hover
      </Button>
      <Button {...args} id="on-hover-primary" variant="primary" icon="check" aria-pressed>
        Hover
      </Button>
      <Button {...args} id="on-held-default" icon="grid" aria-pressed>
        Held
      </Button>
      <Button {...args} id="on-held-ghost" variant="ghost" icon="grid" aria-pressed>
        Held
      </Button>
      <Button {...args} id="on-held-primary" variant="primary" icon="check" aria-pressed>
        Held
      </Button>
    </div>
  ),
};
