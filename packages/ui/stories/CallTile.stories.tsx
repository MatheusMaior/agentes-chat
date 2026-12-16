import type { Meta, StoryObj } from "@storybook/react-vite";
import type { AgentColorName } from "../src/agent/engine.js";
import { Avatar } from "../src/components/Avatar";
import { CallTile, type CallTileState } from "../src/components/CallTile";
import { CallTileSky } from "../src/components/CallTileSky";

const sky = (color: AgentColorName, state?: CallTileState) => <CallTileSky color={color} state={state} level={voice} />;
const ada = <Avatar kind="agent" name="Ada" size="fill" framed={false} appearance={{ color: "sky", eyes: "round" }} />;
const voice = { current: 0.2 };

const meta = {
  title: "Kit/Calls/CallTile",
  component: CallTile,
  parameters: { layout: "centered" },
  // The tile takes its size from the call's grid: a 16:9 cell as wide as the stage gives it (`parameters.cell`, 360 by
  // default). A story that draws its own grid sets `cell: false`: Storybook stacks a story's decorators in the meta's.
  decorators: [
    (Story, { parameters }) =>
      parameters.cell === false ? (
        <Story />
      ) : (
        <div
          style={{ width: `min(${parameters.cell ?? 360}px, 100vw - 32px)`, aspectRatio: "16 / 9", display: "grid" }}
        >
          <Story />
        </div>
      ),
  ],
  args: { name: "Ada", face: ada, backdrop: sky("sky", "listening"), color: "sky" },
} satisfies Meta<typeof CallTile>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Listening: Story = { args: { state: "listening" } };
export const Speaking: Story = {
  args: {
    state: "speaking",
    speaking: true,
    backdrop: sky("sky", "speaking"),
    face: (
      <Avatar
        kind="agent"
        name="Ada"
        size="fill"
        framed={false}
        appearance={{ color: "sky", eyes: "round" }}
        level={voice}
        gaze={[-0.6, 0.1]}
      />
    ),
  },
};
export const Thinking: Story = {
  args: {
    state: "thinking",
    chip: "Thinking",
    backdrop: sky("sky", "thinking"),
    face: <Avatar kind="agent" name="Ada" size="fill" framed={false} state="thinking" appearance={{ color: "sky" }} />,
  },
};
export const Reconnecting: Story = { args: { state: "listening", dropped: { words: "Reconnecting", trying: true } } };
export const CouldntReconnect: Story = {
  name: "Couldn't reconnect",
  args: { state: "listening", dropped: { words: "Couldn't reconnect", trying: false } },
};
export const Joining: Story = {
  args: { state: "joining", chip: "Ada will join in a moment", backdrop: sky("sky", "joining") },
};
export const VoiceTimeUsedUp: Story = {
  name: "Voice time used up",
  args: {
    state: "listening",
    muted:
      "Voice time for this month is used up. Ada still listens, takes notes and answers in the chat. Voice comes back on January 1.",
  },
};
export const Person: Story = {
  args: {
    name: "Walter (you)",
    face: <Avatar name="Walter Demo" size="fill" />,
    backdrop: undefined,
    color: undefined,
  },
};
export const PersonSpeakingMuted: Story = {
  name: "Person, muted",
  args: {
    name: "Maya",
    face: <Avatar name="Maya Demo" size="fill" />,
    backdrop: undefined,
    color: undefined,
    muted: "Muted",
  },
};
export const Camera: Story = {
  args: {
    name: "Walter (you)",
    face: <Avatar name="Walter Demo" size="fill" />,
    video: <div style={{ background: "linear-gradient(160deg, #c9d1db, #7d8899)" }} />,
  },
};
export const LongNames: Story = {
  name: "Long names, narrow tile",
  parameters: { cell: 200 },
  args: {
    name: "Maximiliana Wolfeschlegelsteinhausenberger",
    state: "joining",
    chip: "Maximiliana Wolfeschlegelsteinhausenberger will join in a moment",
    muted: "Muted",
  },
};
export const Stage: Story = {
  name: "A stage of six",
  parameters: { cell: false, layout: "padded" },
  // Three across, two on a phone.
  render: () => (
    <div
      style={{
        width: 960,
        maxWidth: "100%",
        display: "grid",
        gridTemplateColumns: "repeat(auto-fit, minmax(max(150px, (100% - 24px) / 3), 1fr))",
        gap: 12,
      }}
    >
      {[
        { name: "Walter (you)", face: <Avatar name="Walter Demo" size="fill" /> },
        {
          name: "Ada",
          face: ada,
          backdrop: sky("sky", "speaking"),
          color: "sky",
          state: "speaking",
          speaking: true,
        },
        { name: "Maya", face: <Avatar name="Maya Demo" size="fill" />, muted: "Muted" },
        {
          name: "Atlas",
          face: <Avatar kind="agent" name="Atlas" size="fill" framed={false} appearance={{ color: "violet" }} />,
          backdrop: sky("violet", "listening"),
          color: "violet",
          state: "listening",
        },
        {
          name: "Lodi",
          face: (
            <Avatar
              kind="agent"
              name="Lodi"
              size="fill"
              framed={false}
              state="thinking"
              appearance={{ color: "amber" }}
            />
          ),
          backdrop: sky("amber", "thinking"),
          color: "amber",
          state: "thinking",
          chip: "Thinking",
        },
        { name: "João", face: <Avatar name="João Demo" size="fill" /> },
      ].map((t) => (
        <div key={t.name} style={{ aspectRatio: "16 / 9", display: "grid" }}>
          <CallTile {...(t as Parameters<typeof CallTile>[0])} />
        </div>
      ))}
    </div>
  ),
};
