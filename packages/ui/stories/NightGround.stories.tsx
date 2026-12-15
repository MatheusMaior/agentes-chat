import type { Meta, StoryObj } from "@storybook/react-vite";
import type { CSSProperties } from "react";
import { NightGround } from "../src/components/NightGround";

/*
 * The night fills its parent, under everything else there: the parent is positioned and makes its own stacking context,
 * as the full screen's dialog does. In it, as there, a screen on its stage, the line of words under it and the dock.
 */
const room: CSSProperties = {
  position: "relative",
  isolation: "isolate",
  display: "flex",
  flexDirection: "column",
  width: 720,
  maxWidth: "100%",
  height: 460,
  overflow: "hidden",
  background: "var(--screen-bg)",
};
const stage: CSSProperties = { flex: 1, display: "grid", placeItems: "center", padding: "var(--space-4)" };
const screen: CSSProperties = {
  width: "min(100%, 480px)",
  aspectRatio: "1280 / 900",
  borderRadius: 10,
  background: "var(--raised)",
};
const line: CSSProperties = {
  textAlign: "center",
  color: "var(--on-dark-soft)",
  fontSize: "var(--text-sm)",
  lineHeight: "22px",
};
const dock: CSSProperties = {
  alignSelf: "center",
  width: 280,
  height: 48,
  margin: "var(--space-2) 0 var(--space-4)",
  borderRadius: 18,
  background: "var(--on-dark-plate)",
};

const meta = {
  title: "Kit/Art/NightGround",
  component: NightGround,
  parameters: { layout: "centered" },
  args: {
    color: "rose",
    mode: "working",
    words: (host) => host.querySelector("[data-words]"),
    clear: (host) => [...host.querySelectorAll("[data-held]")],
  },
  render: (args) => (
    <div style={room}>
      <NightGround {...args} />
      <div style={stage}>
        <div style={screen} data-held />
      </div>
      <div style={line} data-words>
        <span data-held>Opening the browser › Searching the docs</span>
      </div>
      <div style={dock} data-held />
    </div>
  ),
} satisfies Meta<typeof NightGround>;

export default meta;
type Story = StoryObj<typeof meta>;

/** The agent at work: its dawn breathes behind the dock and a few of the team rise at the sides. */
export const Working: Story = {};
/** Waiting: fewer of the team, rising slower. */
export const Idle: Story = { args: { mode: "idle", color: "teal" } };
/** A person holds the computer: graphite and still, no agents, no light. */
export const Held: Story = { args: { mode: "held" } };
/** Every agent color's night, side by side. */
export const Colors: Story = {
  render: (args) => (
    <div style={{ display: "flex", flexWrap: "wrap", gap: 8, maxWidth: 760 }}>
      {(["sky", "indigo", "violet", "rose", "amber", "green", "teal", "graphite"] as const).map((color) => (
        <div key={color} style={{ ...room, width: 180, height: 120 }}>
          <NightGround {...args} color={color} mode="idle" />
        </div>
      ))}
    </div>
  ),
};
/** A phone's width: the screen takes it all, and the team rises only where there is room. */
export const Narrow: Story = {
  render: (args) => (
    <div style={{ ...room, width: 390, maxWidth: "100%", height: 700 }}>
      <NightGround {...args} />
      <div style={stage}>
        <div style={screen} data-held />
      </div>
      <div style={line} data-words>
        <span data-held>Opening the browser</span>
      </div>
      <div style={{ ...dock, width: 320 }} data-held />
    </div>
  ),
};
