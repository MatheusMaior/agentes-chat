import type { Meta, StoryObj } from "@storybook/react-vite";
import type { AgentColorName } from "../src/agent/engine.js";
import { AgentCamera } from "../src/components/AgentCamera";
import { Avatar } from "../src/components/Avatar";
import { Button } from "../src/components/Button";
import { CallTile, CallTileNotice, type CallTileState } from "../src/components/CallTile";
import { CallTileSky } from "../src/components/CallTileSky";
import { HandFace } from "../src/components/PixelHand";

const sky = (color: AgentColorName, state?: CallTileState) => <CallTileSky color={color} state={state} level={voice} />;
const ada = <Avatar kind="agent" name="Ada" size="fill" framed={false} appearance={{ color: "sky", eyes: "round" }} />;
const voice = { current: 0.2 };

const meta = {
  title: "Kit/Calls/CallTile",
  component: CallTile,
  subcomponents: { CallTileNotice },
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
/** A longer job it took on from the call: the same aura round the tile, its own words. */
export const Working: Story = {
  args: {
    state: "working",
    chip: "Working",
    backdrop: sky("sky", "working"),
    face: <Avatar kind="agent" name="Ada" size="fill" framed={false} state="thinking" appearance={{ color: "sky" }} />,
  },
};
/** A raised hand at the top, the ⋯ at the other corner (shown here as on a touch screen). */
export const HandRaised: Story = {
  name: "Hand raised, with its menu",
  args: {
    name: "Maya",
    face: <Avatar name="Maya Demo" size="fill" />,
    backdrop: undefined,
    color: undefined,
    hand: "Hand raised",
    actions: <Button size="sm" variant="ghost" iconOnly icon="more" aria-label="Actions for Maya" />,
  },
};
/** Turned down on this device only, and stopped from speaking for everyone. */
export const SilencedAndQuiet: Story = {
  name: "Muted for me, and stopped",
  args: {
    state: "listening",
    silenced: "Muted for you",
    muted: "Stopped from speaking. Ada still listens and answers in the chat.",
    hand: "Hand raised",
  },
};
export const Ringing: Story = {
  args: { state: "ringing", chip: "Ringing", backdrop: sky("sky", "ringing") },
};
export const VoiceTimeUsedUp: Story = {
  name: "Voice time used up",
  args: {
    state: "listening",
    muted:
      "Voice time for this month is used up. Ada still listens, takes notes and answers in the chat. Voice comes back on January 1.",
  },
};
export const Notice: Story = {
  name: "Why it can't answer",
  args: { state: "listening", notice: <CallTileNotice icon="alert" words="Claude is signed out" /> },
};
export const NoticeNarrow: Story = {
  name: "Why it can't answer, on a narrow tile",
  parameters: { cell: 150 },
  args: { state: "listening", notice: <CallTileNotice plain icon="clock" words="Out of plan usage until 6:20 PM" /> },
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
/** A shared screen: its name and what it is in a band under the picture, whose own foot stays whole. */
export const SharedScreen: Story = {
  args: {
    name: "Maya Demo",
    foot: "under",
    chip: "Sharing their screen",
    face: <Avatar name="Maya Demo" size="fill" />,
    video: <div style={{ background: "linear-gradient(160deg, #c9d1db, #7d8899)" }} />,
  },
};
/** Someone who just joined, before the workspace's lists have them: a bar where the name goes. */
export const Naming: Story = { args: { name: "Agent", naming: true, state: "listening" } };
/** An agent's camera: its room, its face in it, listening. */
export const AgentCameraOn: Story = {
  name: "Agent camera",
  args: { state: "listening", video: <AgentCamera scene="office" color="sky" label="Ada's camera: Home office" /> },
};
/** Praised: a big smile with hearts, frozen mid-reaction for the picture. */
export const AgentCameraReacting: Story = {
  name: "Agent camera, reacting",
  args: {
    state: "listening",
    video: <AgentCamera scene="cafe" color="sky" still reaction={{ id: "smile", key: 1 }} label="Ada's camera: Café" />,
  },
};
export const AgentCameraThinking: Story = {
  name: "Agent camera, thinking",
  args: {
    state: "thinking",
    chip: "Thinking",
    video: <AgentCamera scene="servers" color="sky" mode="thinking" still label="Ada's camera: Server room" />,
  },
};
export const AgentCameraSpeaking: Story = {
  name: "Agent camera, speaking",
  args: {
    state: "speaking",
    speaking: true,
    video: (
      <AgentCamera
        scene="night-desk"
        color="sky"
        mode="speaking"
        level={voice}
        label="Ada's camera: Desk by the city at night"
      />
    ),
  },
};
/** Its hand up on camera: the pixel hand beside its head, its face glancing at it, first in line at the corner. */
export const AgentCameraHand: Story = {
  name: "Agent camera, hand raised",
  args: {
    state: "listening",
    hand: "Ada raised a hand, number 1 in line",
    handPlace: 1,
    handColor: "sky",
    video: <AgentCamera scene="tidy" color="sky" handUp still label="Ada's camera: Tidy office" />,
  },
};
/** Camera off, hand up: the same hand comes up from behind its face on the sky tile. */
export const AgentHandCameraOff: Story = {
  name: "Camera off, hand raised",
  args: {
    state: "listening",
    hand: "Atlas raised a hand, number 2 in line",
    handPlace: 2,
    handColor: "amber",
    backdrop: sky("amber"),
    face: (
      <HandFace up color="amber">
        <Avatar
          kind="agent"
          name="Atlas"
          size="fill"
          framed={false}
          gaze={[0.35, -0.35]}
          appearance={{ color: "amber", eyes: "round" }}
        />
      </HandFace>
    ),
  },
};
/** A person's hand: the chip's hand in amber, third in line. */
export const PersonHand: Story = {
  name: "A person's hand, third in line",
  args: {
    name: "Maya",
    face: <Avatar name="Maya Demo" size="fill" />,
    backdrop: undefined,
    color: undefined,
    hand: "Maya raised a hand, number 3 in line",
    handPlace: 3,
  },
};
/** Six agents, six rooms, three of them reacting: one loop draws them all. */
export const AgentCameraStage: Story = {
  name: "A stage of agent cameras",
  parameters: { cell: false, layout: "padded" },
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
      {(
        [
          ["Ada", "sky", "office", "hello"],
          ["Atlas", "violet", "servers", null],
          ["Juno", "rose", "design", "laugh"],
          ["Rio", "amber", "tidy", null],
          ["Lia", "green", "cafe", "thumbs"],
          ["Iris", "teal", "observatory", null],
        ] as const
      ).map(([name, color, scene, reaction]) => (
        <div key={name} style={{ aspectRatio: "16 / 9", display: "grid" }}>
          <CallTile
            name={name}
            color={color}
            state="listening"
            face={null}
            video={
              <AgentCamera
                scene={scene}
                color={color}
                still
                reaction={reaction ? { id: reaction, key: 1 } : null}
                label={`${name}'s camera`}
              />
            }
          />
        </div>
      ))}
    </div>
  ),
};
export const LongNames: Story = {
  name: "Long names, narrow tile",
  parameters: { cell: 200 },
  args: {
    name: "Maximiliana Wolfeschlegelsteinhausenberger",
    state: "ringing",
    chip: "Ringing",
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
