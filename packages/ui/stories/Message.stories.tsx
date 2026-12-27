import type { Meta, StoryObj } from "@storybook/react-vite";
import type { CSSProperties, ReactNode } from "react";
import { Avatar } from "../src/components/Avatar";
import { Mention } from "../src/components/Mention";
import {
  DayDivider,
  Message,
  MessageBubbleEnd,
  type MessageLook,
  MessageLookContext,
  type MessageProps,
  MessageText,
  MessageTimeUnder,
} from "../src/components/Message";
import { Card } from "../src/components/Surfaces";
import { VoicePlayer, type VoicePlayerLabels } from "../src/components/VoicePlayer";
import { Reaction, Reactions } from "../src/components/Work";
import { Icon } from "../src/icons/Icon";

const walter = <Avatar name="Walter" />;
const ada = <Avatar kind="agent" name="Ada" appearance={{ color: "violet", eyes: "happy" }} />;
const readMark = (
  <span className="ac-receipt__check" role="img" aria-label="Read">
    <Icon name="checks" />
  </span>
);

const look = (style: MessageLook["style"], extra: Partial<MessageLook> = {}): MessageLook => ({
  style,
  tone: "light",
  mine: "#5b6ee1",
  names: true,
  ...extra,
});

const inLook = (value: MessageLook) => (Story: () => ReactNode) => (
  <MessageLookContext.Provider value={value}>
    <Story />
  </MessageLookContext.Provider>
);

const meta = {
  title: "Kit/Chat/Message",
  component: Message,
  subcomponents: { MessageText, MessageTimeUnder, MessageBubbleEnd, DayDivider, MessageLookContext },
  parameters: { layout: "padded" },
  decorators: [
    (Story) => (
      <div style={{ maxWidth: 560 }}>
        <Story />
      </div>
    ),
  ],
  args: {
    avatar: walter,
    author: "Walter",
    time: "9:41 AM",
    meta: "Tuesday, October 14 at 9:41 AM",
    children: <MessageText>Can someone look at the Acme renewal numbers before lunch?</MessageText>,
  },
} satisfies Meta<typeof Message>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
export const FromAgent: Story = {
  name: "From an agent",
  args: {
    agent: true,
    avatar: ada,
    author: "Ada",
    children: (
      <MessageText>
        On it, <Mention>@Walter</Mention>. I will post the numbers here in a few minutes.
      </MessageText>
    ),
  },
};
export const Grouped: Story = {
  render: (args) => (
    <>
      <Message {...args} />
      <Message {...args} grouped avatar={undefined} time="9:42 AM">
        <MessageText>Also the Acme Labs ones, if you have a minute.</MessageText>
      </Message>
    </>
  ),
};
export const Own: Story = {
  args: { own: true, children: <MessageText>I will send them over after the call.</MessageText> },
};
export const OwnRun: Story = {
  name: "Own run",
  render: (args) => (
    <>
      <Message {...args} own run="start" time="9:44 AM">
        <MessageText>First thing.</MessageText>
      </Message>
      <Message {...args} own grouped run="mid" time="9:44 AM">
        <MessageText>Second thing.</MessageText>
      </Message>
      <Message {...args} own grouped run="end" time="9:45 AM" aside={readMark}>
        <MessageText>And the last one.</MessageText>
      </Message>
    </>
  ),
};
export const Sending: Story = {
  args: {
    own: true,
    status: { icon: "clock", label: "Sending…" },
    children: <MessageText>Sending this one.</MessageText>,
  },
};
export const WithQuote: Story = {
  name: "With quote",
  args: {
    agent: true,
    avatar: ada,
    author: "Ada",
    quote: "Walter: Can someone look at the Acme renewal numbers…",
    children: <MessageText>Renewal is at 94%, up from 91% last quarter.</MessageText>,
  },
};
export const Streaming: Story = {
  args: {
    agent: true,
    avatar: ada,
    author: "Ada",
    streaming: true,
    children: <MessageText>Looking at the numbers and</MessageText>,
  },
};
export const Waiting: Story = {
  args: { agent: true, avatar: ada, author: "Ada", waiting: true, children: <MessageText>{""}</MessageText> },
};
export const WithNoteAndMark: Story = {
  name: "With note, mark and aside",
  args: {
    agent: true,
    avatar: ada,
    author: "Ada",
    note: { label: "joined the conversation", tip: "Nobody asked Ada, but the topic is hers." },
    mark: (
      <span role="img" aria-label="From email">
        ✉
      </span>
    ),
    aside: "Read by Walter",
    foot: "Edited",
  },
};
const edited = { label: "Edited", onOpen: () => {} };
/** On the name's line; after the words of a row that shows no time. */
export const Edited: Story = {
  render: (args) => (
    <>
      <Message {...args} edited={edited} />
      <Message {...args} edited={edited} grouped />
    </>
  ),
};
/** Under my last row, beside its time. */
export const EditedMine: Story = { args: { own: true, edited } };
export const EditedInABubble: Story = {
  decorators: [inLook(look("bubbles"))],
  render: (args) => (
    <>
      <Message {...args} timeText="9:41 AM" edited={edited} />
      <Message {...args} timeText="9:41 AM" edited={edited} own aside={readMark} />
    </>
  ),
};
export const EditedInCompact: Story = { args: { edited }, decorators: [inLook(look("compact"))] };
export const StatusOnHead: Story = {
  name: "Status on the header line",
  args: { agent: true, avatar: ada, author: "Ada", status: { icon: "clock", label: "Searching the drive…" } },
};
export const Stacked: Story = {
  args: {
    agent: true,
    avatar: ada,
    author: "Ada",
    stacked: true,
    children: (
      <>
        <MessageText>I need your approval to merge this change.</MessageText>
        <div className="ac-msgcard" style={{ padding: 12 }}>
          Approval card goes here
        </div>
      </>
    ),
  },
};
export const Entering: Story = { args: { entering: true } };
export const LongText: Story = {
  name: "Long text",
  args: {
    author: "Walter with an exceedingly long display name that has to go somewhere",
    time: "Yesterday at 11:58 PM",
    children: (
      <MessageText>
        An unbreakable string: https://example.com/a/very/long/address/that/does/not/break/at/all/anywhere/in/the/line.
        And then a long paragraph that keeps going so the row has to wrap over several lines before it is done, which is
        what a real message from a real person often does when they have a lot to say about the renewal.
      </MessageText>
    ),
  },
};

export const LookLeft: Story = {
  name: "Look: left",
  decorators: [inLook(look("left"))],
  render: (args) => (
    <>
      <Message {...args} />
      <Message {...args} own time="9:45 AM">
        <MessageText>Mine, drawn like anyone's.</MessageText>
      </Message>
    </>
  ),
};
export const LookBubbles: Story = {
  name: "Look: bubbles",
  decorators: [inLook(look("bubbles"))],
  render: (args) => (
    <>
      <Message {...args} />
      <Message {...args} agent avatar={ada} author="Ada">
        <MessageText>Renewal is at 94%.</MessageText>
      </Message>
      <Message {...args} own time="9:45 AM">
        <MessageText>Thanks, Ada.</MessageText>
      </Message>
    </>
  ),
};
export const GroupedBubbles: Story = {
  name: "Look: grouped bubbles in a channel",
  decorators: [inLook(look("bubbles"))],
  render: (args) => (
    <>
      <Message {...args} run="start">
        <MessageText>How did the invitation turn out?</MessageText>
      </Message>
      <Message {...args} grouped run="end">
        <MessageText>I’d love to see the blue version.</MessageText>
      </Message>
      <Message {...args} own run="start" aside={readMark}>
        <MessageText>It’s ready!</MessageText>
      </Message>
      <Message {...args} own grouped run="mid" aside={readMark}>
        <MessageText>I just sent the file.</MessageText>
      </Message>
      <Message {...args} own grouped run="end" aside={readMark}>
        <MessageText>Ada, can you share it here?</MessageText>
      </Message>
      <Message {...args} agent avatar={ada} author="Ada" time="9:45 AM" run="start">
        <MessageText>I made the date bigger and kept the title on one line.</MessageText>
      </Message>
      <Message {...args} agent avatar={ada} author="Ada" time="9:45 AM" grouped run="end">
        <MessageText>Here’s the new version.</MessageText>
      </Message>
      <Message {...args} own time="9:46 AM" aside={readMark}>
        <MessageText>That’s the one!</MessageText>
      </Message>
    </>
  ),
};
export const CardInBubbles: Story = {
  name: "A work update above reactions",
  decorators: [inLook(look("bubbles", { tone: "ink" }))],
  render: (args) => (
    <Message {...args} agent avatar={ada} author="Ada" bubbleTail>
      <MessageText>I’ll check the renewal numbers.</MessageText>
      <Card
        className="ac-msgcard--bubble"
        style={{ padding: "var(--bubble-card-y) var(--bubble-x)", width: "var(--bubble-w)" }}
      >
        <strong>In the background</strong>
        <div style={{ color: "var(--muted)" }}>Working · 2 min</div>
      </Card>
      <MessageBubbleEnd />
      <Reactions label="Reactions">
        <Reaction label="Eyes, one person" count={1}>
          👀
        </Reaction>
      </Reactions>
    </Message>
  ),
};

export const FileInBubbles: Story = {
  name: "A file with no words, its time under it",
  decorators: [inLook(look("bubbles", { tone: "ink" }))],
  render: (args) => (
    <Message {...args} author="João" timeText="9:45 AM" bare timeUnder>
      <Card style={{ padding: "var(--space-3)", width: "var(--bubble-w)" }}>
        <strong>plan.pdf</strong>
      </Card>
      <MessageTimeUnder />
    </Message>
  ),
};

/**
 * A card's time shows on hover in the margin across from it: beside the longest time a language writes, beside a part
 * wider than a card, and beside mine. The narrowest column gives that room to the card and shows no time.
 */
export const CardTimesInBubbles: Story = {
  name: "Cards with no words, their time beside them",
  decorators: [inLook(look("bubbles", { tone: "ink", names: false, faces: false }))],
  parameters: { pseudo: { hover: [".ac-msg"] } },
  render: (args) => {
    const card = (words: string, style?: CSSProperties) => (
      <Card className="ac-msgcard" style={{ padding: "var(--space-3)", ...style }}>
        <strong>{words}</strong>
      </Card>
    );
    const row = (width: number, props: Partial<MessageProps>) => (
      <div style={{ maxWidth: width }}>
        <Message {...args} bare {...props} />
      </div>
    );
    return (
      <div style={{ display: "grid", gap: "var(--space-4)" }}>
        {row(440, { time: "12:48 AM", children: card("Share the Acme renewal plan with the whole finance team?") })}
        {row(440, { time: "오전 12:48", children: card("Share the Acme renewal plan with the whole finance team?") })}
        {row(560, {
          time: "12:48 AM",
          children: card("Renewals by month", { width: "100%", maxWidth: "var(--msg-card-w)" }),
        })}
        {row(440, { own: true, time: "12:48 AM", children: card("plan.pdf", { width: 240 }) })}
        {row(340, { time: "12:48 AM", children: card("Share the Acme renewal plan with the whole finance team?") })}
      </div>
    );
  },
};

export const LookBubblesNeutral: Story = {
  name: "Look: bubbles, neutral tone",
  decorators: [inLook(look("bubbles", { tone: "ink" }))],
  render: (args) => (
    <>
      <Message {...args} />
      <Message {...args} own time="9:45 AM">
        <MessageText>Thanks, Ada.</MessageText>
      </Message>
    </>
  ),
};
export const LookBubblesStrong: Story = {
  name: "Look: bubbles, strong tone, no names or faces",
  decorators: [inLook(look("bubbles", { tone: "strong", names: false, faces: false }))],
  render: (args) => (
    <>
      <Message {...args} />
      <Message {...args} own time="9:45 AM">
        <MessageText>Thanks, Ada.</MessageText>
      </Message>
    </>
  ),
};
const voiceLabels: VoicePlayerLabels = {
  play: "Play",
  pause: "Pause",
  seek: "Position",
  speed: (s) => `Speed ${s}`,
  expired: "No longer available",
  cantPlay: "The audio could not be played.",
  retry: "Try again",
  more: "See more",
  less: "Show less",
};
const peaks = Array.from({ length: 48 }, (_, i) => 0.15 + 0.8 * Math.abs(Math.sin(i * 0.7) * Math.cos(i * 0.23)));
const voice = (words: string, durationMs: number) => (
  <MessageText>
    <VoicePlayer
      src="/voice/walter.ogg"
      peaks={peaks}
      durationMs={durationMs}
      words={words}
      labels={voiceLabels}
      bubble
    />
  </MessageText>
);
/** A voice message in its bubble: the player, then what it says, whole, as the bubble's words. */
const voices = (args: MessageProps) => (
  <>
    <Message {...args} avatar={<Avatar name="João" />} author="João" time="9:41 AM">
      {voice("The 401s stopped after the rollback, I am checking the logs now.", 9_000)}
    </Message>
    <Message {...args} own time="9:45 AM" aside={readMark}>
      {voice("I will review the PR after lunch and let you know.", 12_000)}
    </Message>
    <Message {...args} own grouped time="9:46 AM" aside={readMark}>
      <MessageText>
        <div>Also this one, for the deploy.</div>
        <VoicePlayer src="/voice/walter-2.ogg" peaks={peaks} durationMs={4_000} labels={voiceLabels} bubble />
      </MessageText>
    </Message>
  </>
);
export const VoiceInBubbles: Story = {
  name: "Look: bubbles, voice messages",
  decorators: [inLook(look("bubbles", { tone: "ink" }))],
  render: voices,
};
export const VoiceComfortable: Story = {
  name: "Voice message of mine in a bubble",
  render: (args) => (
    <>
      <Message {...args} avatar={<Avatar name="João" />} author="João" time="9:41 AM">
        <VoicePlayer
          src="/voice/joao.ogg"
          peaks={peaks}
          durationMs={9_000}
          words="The 401s stopped after the rollback, I am checking the logs now."
          labels={voiceLabels}
        />
      </Message>
      <Message {...args} own time="9:45 AM">
        {voice("I will review the PR after lunch and let you know.", 12_000)}
      </Message>
    </>
  ),
};
export const LookCompact: Story = {
  name: "Look: compact",
  decorators: [inLook(look("compact"))],
  render: (args) => (
    <>
      <Message {...args} />
      <Message {...args} agent avatar={ada} author="Ada" time="9:42 AM">
        <MessageText>Renewal is at 94%.</MessageText>
      </Message>
    </>
  ),
};
export const Divider: Story = {
  name: "Day divider",
  render: (args) => (
    <>
      <DayDivider day="2026-10-13T00:00:00Z">Yesterday</DayDivider>
      <Message {...args} />
      <DayDivider day="2026-10-14T00:00:00Z">Today</DayDivider>
      <Message {...args} time="9:46 AM" />
    </>
  ),
};
