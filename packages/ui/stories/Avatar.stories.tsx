import type { Meta, StoryObj } from "@storybook/react-vite";
import { gradientOf } from "../src/agent/engine.js";
import { Avatar, AvatarStack } from "../src/components/Avatar";
import { encodeRecipe, PORTRAIT_MARK, randomPerson } from "../src/person/engine.js";
import { TEAM_NIGHT } from "../src/sky/math";

// A drawn portrait travels as a photo address with its recipe after the mark; seeded, so the face never changes.
const portrait = (seed: string) => `https://example.com/p.png${PORTRAIT_MARK}${encodeRecipe(randomPerson(seed))}`;

const row = { display: "flex", gap: 12, alignItems: "center", flexWrap: "wrap" } as const;

const meta = {
  title: "Kit/Identity/Avatar",
  component: Avatar,
  subcomponents: { AvatarStack },
  parameters: { layout: "centered" },
  args: { name: "Walter" },
} satisfies Meta<typeof Avatar>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Initials: Story = {};
export const Portrait: Story = { args: { imageUrl: portrait("Walter") } };
export const Agent: Story = { args: { kind: "agent", name: "Ada" } };
export const AgentLooks: Story = {
  name: "Agent looks",
  render: () => (
    <div style={row}>
      <Avatar kind="agent" name="Ada" appearance={{ color: "sky", eyes: "round", accessory: "none" }} />
      <Avatar kind="agent" name="Atlas" appearance={{ color: "violet", eyes: "dots", accessory: "hat" }} />
      <Avatar kind="agent" name="Lodi" appearance={{ color: "amber", eyes: "happy" }} />
      <Avatar kind="agent" name="Ada" appearance={{ color: "#2f9e6b", eyes: "wide" }} />
    </div>
  ),
};
export const Sizes: Story = {
  render: () => (
    <div style={{ display: "grid", gap: 12 }}>
      {(["person", "agent"] as const).map((kind) => (
        <div key={kind} style={row}>
          {(["xs", "sm", "md", "lg", "xl"] as const).map((size) => (
            <Avatar key={size} kind={kind} size={size} name={kind === "agent" ? "Ada" : "João"} />
          ))}
        </div>
      ))}
    </div>
  ),
};
export const Fill: Story = {
  render: () => (
    <div style={row}>
      {[24, 44, 76].map((side) => (
        <span key={side} style={{ display: "inline-flex", width: side, height: side }}>
          <Avatar size="fill" kind={side === 44 ? "person" : "agent"} name={side === 44 ? "João" : "Ada"} />
        </span>
      ))}
      <span style={{ display: "inline-flex", width: 32, height: 32 }}>
        <Avatar size="fill" kind="agent" name="Atlas" state="writing" />
      </span>
    </div>
  ),
};
export const AgentStates: Story = {
  name: "Agent states",
  render: () => (
    <div style={row}>
      {(["idle", "thinking", "writing", "waiting", "sleeping"] as const).map((state) => (
        <Avatar key={state} kind="agent" size="lg" name="Ada" state={state} />
      ))}
    </div>
  ),
};
/**
 * Unframed on a ground of its own that stays one lightness in either theme (a cover's light glow, the team's night):
 * the ink beside its body, the headset's band and the zz, follows that ground. Asleep, the band keeps clear of the zz.
 */
export const OwnGround: Story = {
  name: "On its own ground",
  render: () => (
    <div style={row}>
      {(["light", "dark"] as const).map((ground) => (
        <div
          key={ground}
          style={{
            ...row,
            padding: "32px 24px 16px",
            borderRadius: 12,
            background: ground === "light" ? gradientOf("violet")[0] : TEAM_NIGHT[2],
          }}
        >
          {(["idle", "sleeping"] as const).map((state) => (
            <Avatar
              key={state}
              kind="agent"
              size="lg"
              framed={false}
              ground={ground}
              state={state}
              name="Iris"
              appearance={{ color: "violet", eyes: "round", accessory: "headset" }}
            />
          ))}
        </div>
      ))}
    </div>
  ),
};
export const Presence: Story = {
  render: () => (
    <div style={row}>
      {(["online", "away", "busy", "offline", "hidden"] as const).map((presence) => (
        <Avatar key={presence} name="Walter" presence={presence} presenceLabel={presence} />
      ))}
      <Avatar kind="agent" name="Ada" presence="working" />
      <Avatar kind="agent" name="Atlas" presence="waiting" />
    </div>
  ),
};
export const Badge: Story = { args: { badge: "12" } };
/** In a call, while its voice is heard: the ring follows the face's shape. */
export const Speaking: Story = {
  render: () => (
    <div style={row}>
      {(["xs", "sm", "md"] as const).map((size) => (
        <Avatar key={size} size={size} name="Walter" speaking />
      ))}
      {(["xs", "sm", "md"] as const).map((size) => (
        <Avatar key={size} kind="agent" size={size} name="Ada" speaking />
      ))}
    </div>
  ),
};
export const Stack: Story = {
  render: () => (
    <AvatarStack>
      <Avatar size="sm" name="Walter" imageUrl={portrait("Walter")} />
      <Avatar size="sm" name="João" />
      <Avatar size="sm" kind="agent" name="Ada" />
    </AvatarStack>
  ),
};
/** Agents at work together (the working row): each in its tile and its aura, cut out past the light. */
export const StackAtWork: Story = {
  render: () => (
    <AvatarStack framed>
      <Avatar size="sm" kind="agent" name="Nina" running appearance={{ color: "teal", eyes: "round" }} />
      <Avatar
        size="sm"
        kind="agent"
        name="Theo"
        running
        appearance={{ color: "graphite", eyes: "round", accessory: "headphones" }}
      />
      <Avatar
        size="sm"
        kind="agent"
        name="Maya"
        running
        appearance={{ color: "rose", eyes: "happy", accessory: "hat" }}
      />
    </AvatarStack>
  ),
};
export const LongName: Story = { name: "Long name", args: { name: "Maximiliano Bartholomew Featherstonehaugh" } };
