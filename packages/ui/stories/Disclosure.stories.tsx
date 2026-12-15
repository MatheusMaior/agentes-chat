import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ComponentProps, useId, useState } from "react";
import { fn } from "storybook/test";
import { Avatar } from "../src/components/Avatar";
import { Disclosure } from "../src/components/Disclosure";

const meta = {
  title: "Kit/Layout/Disclosure",
  component: Disclosure,
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div style={{ width: 420, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
  args: {
    summary: "Advanced",
    children: <p style={{ margin: 0 }}>Retry failed runs up to three times, then ask Walter.</p>,
  },
} satisfies Meta<typeof Disclosure>;

export default meta;
// Storybook otherwise requires the external trigger's controls on the self-contained folds as well.
type Story = StoryObj<Partial<ComponentProps<typeof Disclosure>>>;

export const Closed: Story = {};
export const Open: Story = { args: { defaultOpen: true } };

function CardSection() {
  const [open, setOpen] = useState(true);
  const id = useId();
  return (
    <section className="ac-card wg wg--fixed">
      <div className="wg__head">
        <h2 className="wg__title">
          <Disclosure
            className="wg__toggle"
            summary="Recent conversations"
            controls={id}
            open={open}
            onOpenChange={setOpen}
          />
        </h2>
        <a href="#conversations">View all</a>
      </div>
      <div id={id} hidden={!open} style={{ padding: "var(--space-4)" }}>
        The team meeting moved to Friday.
      </div>
    </section>
  );
}
export const SeparateBody: Story = { render: () => <CardSection /> };
export const WithReset: Story = {
  name: "With back to defaults",
  args: { defaultOpen: true, reset: { label: "Back to defaults", onReset: fn() } },
};
export const ResetDisabled: Story = {
  name: "Back to defaults disabled",
  args: { defaultOpen: true, reset: { label: "Back to defaults", onReset: fn(), disabled: true } },
};
export const ListRow: Story = {
  name: "List row",
  args: {
    summary: "Acme workspace",
    face: <Avatar size="sm" name="Acme" />,
    meta: "3 agents, 12 people",
    end: "Active",
    defaultOpen: true,
  },
};
export const ListRowClosed: Story = {
  name: "List row closed",
  args: {
    summary: "Atlas",
    face: <Avatar size="sm" kind="agent" name="Atlas" />,
    meta: "Reads the repository",
    end: "2",
  },
};
export const LongText: Story = {
  name: "Long text",
  args: {
    summary: "Advanced settings for the quarterly reconciliation routine of the Acme finance workspace",
    defaultOpen: true,
    children: (
      <p style={{ margin: 0 }}>
        averyveryveryveryverylongunbrokenstringwithnospacesatallthatkeepsgoingpastthewidthofthecolumn@example.com
      </p>
    ),
    face: <Avatar size="sm" name="Maximiliano Bartholomew" />,
    meta: "Runs every weekday at 09:00 and waits for João to approve each step before it continues",
    end: "Waiting for approval",
  },
};
