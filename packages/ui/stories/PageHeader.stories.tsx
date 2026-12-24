import type { Meta, StoryObj } from "@storybook/react-vite";
import { fn } from "storybook/test";
import { Button } from "../src/components/Button";
import { PageHeader } from "../src/components/PageHeader";
import { Segmented } from "../src/components/Segmented";

const meta = {
  title: "Kit/Layout/PageHeader",
  component: PageHeader,
  parameters: { layout: "padded" },
  args: { title: "Agents", meta: "5 agents in Acme" },
} satisfies Meta<typeof PageHeader>;

export default meta;
type Story = StoryObj<typeof meta>;

export const TitleAndMeta: Story = { name: "Title and meta" };
export const TitleOnly: Story = { name: "Title only", args: { meta: undefined } };
export const Count: Story = { args: { meta: undefined, count: "2 unread" } };
export const TitleHint: Story = {
  name: "Title and visibility",
  args: {
    title: "Launch",
    meta: undefined,
    hint: { name: "Who can see this", icon: "globe", text: "Everyone in Acme" },
    actions: <Button>Share</Button>,
  },
};
export const WrappedTitleHint: Story = {
  name: "Visibility after a wrapped title",
  args: {
    title: "Support and customer success goals for this quarter",
    meta: undefined,
    hint: { name: "Who can see this", icon: "lock", text: "Only you" },
  },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 320 }}>
        <Story />
      </div>
    ),
  ],
};
export const MetaLoading: Story = { name: "Meta loading", args: { meta: false } };
export const WithActions: Story = {
  name: "With actions",
  args: {
    actions: (
      <>
        <Button>Import</Button>
        <Button variant="primary">New agent</Button>
      </>
    ),
  },
};
export const WithLead: Story = {
  name: "With lead",
  args: {
    title: "Support",
    lead: (
      <Button variant="ghost" size="sm">
        Back
      </Button>
    ),
    count: "12 messages",
  },
};
export const MetaActions: Story = {
  name: "Meta actions",
  args: { meta: "Last 7 days", metaActions: <Button size="sm">Filter</Button> },
};
export const WithBar: Story = {
  name: "With bar",
  args: {
    actions: <Button variant="primary">New agent</Button>,
    children: (
      <Segmented
        label="View"
        value="all"
        onValueChange={fn()}
        options={[
          { value: "all", label: "All" },
          { value: "mine", label: "Mine" },
        ]}
      />
    ),
  },
};
export const Level2: Story = { name: "Level 2", args: { level: 2, title: "Members", meta: "Who can sign in" } };
export const LongTitle: Story = {
  name: "Long title",
  args: {
    title: "The shared support mailbox of the Acme team that Ada, Atlas and Lodi read together",
    meta: "A very long line that explains what this page is for and keeps going past the edge of the header",
    count: "1,284 open",
    actions: <Button variant="primary">New conversation</Button>,
  },
};
