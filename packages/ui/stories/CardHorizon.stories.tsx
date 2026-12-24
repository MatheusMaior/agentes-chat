import type { Meta, StoryObj } from "@storybook/react-vite";
import { type ReactNode, useRef } from "react";
import { CardHorizon } from "../src/components/CardHorizon";

function HorizonCard({
  color,
  height,
  children,
}: {
  color?: "sky" | "rose" | "green";
  height: number;
  children: ReactNode;
}) {
  const content = useRef<HTMLDivElement>(null);
  return (
    <div
      style={{
        position: "relative",
        isolation: "isolate",
        overflow: "hidden",
        width: 320,
        maxWidth: "100%",
        boxSizing: "border-box",
        // At least this tall: a card grows with what it holds, so its words are never cut at its foot.
        minHeight: height,
        padding: 16,
        border: "1px solid var(--line, #ddd)",
        borderRadius: 12,
        background: "var(--raised, #fff)",
      }}
    >
      <CardHorizon content={content} color={color} />
      <div ref={content}>{children}</div>
    </div>
  );
}

const meta = {
  title: "Kit/Agents/CardHorizon",
  component: CardHorizon,
  parameters: { layout: "centered" },
  args: { content: { current: null } },
} satisfies Meta<typeof CardHorizon>;

export default meta;
type Story = StoryObj<typeof meta>;

export const RoomToSpare: Story = {
  name: "Room to spare",
  render: () => (
    <HorizonCard height={260}>
      <strong>Ada</strong>
      <p>Nothing scheduled for today.</p>
    </HorizonCard>
  ),
};
export const Colors: Story = {
  render: () => (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: 16 }}>
      <HorizonCard color="rose" height={200}>
        <strong>Atlas</strong>
        <p>Answers in #support.</p>
      </HorizonCard>
      <HorizonCard color="green" height={200}>
        <strong>Lodi</strong>
        <p>Plans the week.</p>
      </HorizonCard>
    </div>
  ),
};
export const FullCard: Story = {
  name: "Full card (draws nothing)",
  render: () => (
    <HorizonCard height={96}>
      <strong>Ada</strong>
      <p>Reviewing the Acme launch checklist with Walter and waiting on João&apos;s answer.</p>
    </HorizonCard>
  ),
};
