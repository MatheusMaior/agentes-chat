import type { Meta, StoryObj } from "@storybook/react-vite";
import type { CSSProperties, ReactNode } from "react";
import { Button } from "../src/components/Button";
import { Fill, type LayoutGap, Row, Stack } from "../src/components/Stack";

const meta = {
  title: "Kit/Layout/Stack",
  component: Stack,
  subcomponents: { Row, Fill },
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div style={{ width: 420, maxWidth: "100%" }}>
        <Story />
      </div>
    ),
  ],
} satisfies Meta<typeof Stack>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A drawn box, so the picture shows where each child sits and the gaps between them. */
const Tile = ({ children, style }: { children?: ReactNode; style?: CSSProperties }) => (
  <span
    style={{
      padding: "var(--space-2) var(--space-3)",
      border: "1px solid var(--line-strong)",
      borderRadius: "var(--radius-sm)",
      background: "var(--surface-sunken)",
      overflowWrap: "anywhere",
      ...style,
    }}
  >
    {children}
  </span>
);
const NAMES = ["Walter", "João", "Ada", "Atlas", "Lodi"];
const tiles = (names: string[]) => names.map((name) => <Tile key={name}>{name}</Tile>);
const many = Array.from({ length: 40 }, (_, i) => `Item ${i + 1}`);
const LONG_WORD = "acmequarterlyplanningreviewwithwalterjoaoadaatlasandlodinote";
const GAPS: LayoutGap[] = [1, 2, 3, 4, 6, 8, "form", "field"];
const Zero = () => <span style={{ width: 0, height: 0 }} />;

export const Default: Story = { args: { children: tiles(NAMES.slice(0, 3)) } };
export const Gaps: Story = {
  render: () => (
    <Row gap={6} align="start" wrap rowGap={6}>
      {GAPS.map((gap) => (
        <Stack key={gap} gap={gap}>
          {tiles([`gap ${gap}`, "Ada", "Atlas"])}
        </Stack>
      ))}
    </Row>
  ),
};
export const OneChild: Story = { name: "One child", args: { children: <Tile>Walter</Tile> } };
export const FortyChildren: Story = { name: "Forty children", args: { gap: 1, children: tiles(many) } };
export const LongWord: Story = {
  name: "Long word",
  args: { children: [<Tile key="w">{LONG_WORD}</Tile>, <Tile key="a">Ada</Tile>] },
};
export const ZeroSizeChild: Story = {
  name: "Zero-size child",
  args: { children: [<Tile key="w">Walter</Tile>, <Zero key="z" />, <Tile key="a">Ada</Tile>] },
};
export const Aligned: Story = {
  render: () => (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))", gap: 8 }}>
      {(["start", "center", "end", "stretch"] as const).map((align) => (
        <Stack key={align} align={align} gap={2}>
          {tiles([align, "Ada"])}
        </Stack>
      ))}
    </div>
  ),
};

export const RowDefault: Story = { name: "Row", render: () => <Row>{tiles(NAMES.slice(0, 3))}</Row> };
export const RowWithFill: Story = {
  name: "Row with fill",
  render: () => (
    <Row gap={2}>
      <Tile>Ada</Tile>
      <Fill>
        <Tile style={{ display: "block" }}>Reads the Acme planning channel every morning</Tile>
      </Fill>
      <Button size="sm">Open</Button>
    </Row>
  ),
};
export const RowJustified: Story = {
  name: "Row justified",
  render: () => (
    <Stack gap={4}>
      {(["start", "between", "end"] as const).map((justify) => (
        <Row key={justify} justify={justify} gap={2}>
          {tiles([justify, "Ada", "Atlas"])}
        </Row>
      ))}
    </Stack>
  ),
};
export const RowAligned: Story = {
  name: "Row aligned",
  render: () => (
    <Stack gap={4}>
      {(["center", "start", "baseline", "end"] as const).map((align) => (
        <Row key={align} align={align} gap={2}>
          <Tile style={{ paddingBlock: "var(--space-4)" }}>{align}</Tile>
          <Tile>Ada</Tile>
          <Tile>Atlas</Tile>
        </Row>
      ))}
    </Stack>
  ),
};
export const RowLongWord: Story = {
  name: "Row long word",
  render: () => (
    <Row gap={2}>
      <Tile>Ada</Tile>
      <Fill>
        <Tile style={{ display: "block" }}>{LONG_WORD}</Tile>
      </Fill>
      <Button size="sm">Open</Button>
    </Row>
  ),
};
export const RowWrap: Story = {
  name: "Row wrap at 390",
  render: () => (
    <div style={{ width: 390, maxWidth: "100%" }}>
      <Row gap={2} wrap rowGap={2}>
        {tiles(many)}
      </Row>
    </div>
  ),
};
/** A fill never takes a line of its own in a wrapping row: it is squeezed to what its line leaves. */
export const RowWrapWithFill: Story = {
  name: "Row wrap with fill",
  render: () => (
    <div style={{ width: 390, maxWidth: "100%" }}>
      <Row gap={2} wrap rowGap={2}>
        <Tile>Ada</Tile>
        <Fill>
          <Tile style={{ display: "block" }}>Reads the Acme plan</Tile>
        </Fill>
        <Button size="sm">Open</Button>
        <Button size="sm">Mute</Button>
      </Row>
    </div>
  ),
};
export const RowRightToLeft: Story = {
  name: "Row right to left",
  render: () => (
    <Row gap={2} dir="rtl">
      <Tile>Ada</Tile>
      <Fill>
        <Tile style={{ display: "block" }}>Reads the Acme planning channel</Tile>
      </Fill>
      <Button size="sm">Open</Button>
    </Row>
  ),
};
export const RowZeroSizeChild: Story = {
  name: "Row zero-size child",
  render: () => (
    <Row gap={2}>
      <Tile>Walter</Tile>
      <Zero />
      <Tile>Ada</Tile>
    </Row>
  ),
};
