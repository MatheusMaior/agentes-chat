import type { CallRecapCard, CallView, Message } from "@agenteschat/client";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { userEvent, waitFor, within } from "storybook/test";
import { type FakeState, seedDm } from "../../test/fake-api";
import { type FakeRoom, fakeMediaRooms, fakeVoiceCalls } from "../../test/fakes/calls";
import { ADA_ID, ATLAS_ID, ENG_ID, GENERAL_ID, goTo, NOW, ORG_ID, screen, serverSays } from "../app";
import { dialogOpen, onPage, press } from "../plays";

const meta = {
  title: "Web/Calls/Calls",
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      files: [
        "calls/CallOverlays.tsx",
        "calls/CallStage.tsx",
        "calls/ConversationCall.tsx",
        "calls/RecapCard.tsx",
        "calls/VoiceCallsCard.tsx",
        "calls/VoiceRoster.tsx",
        "calls/CallTile.tsx",
        "calls/CallButton.tsx",
        "calls/presence.tsx",
      ],
    },
  },
} satisfies Meta;
export default meta;

const ENG = `/org/${ORG_ID}/c/${ENG_ID}`;
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

const call = (channelId: string, agents: string[], extra: CallView["participants"] = []): CallView => ({
  id: `call-${channelId}`,
  channelId,
  kind: channelId.startsWith("dm-") ? "dm" : "channel",
  state: "live",
  startedAt: at(-3),
  endedAt: null,
  endReason: null,
  participants: [
    { kind: "person", id: "u-maya", state: "in", voice: null },
    ...agents.map((id) => ({ kind: "agent" as const, id, state: "in" as const, voice: "on" as const })),
    ...extra,
  ],
});

/** #eng is a voice channel with a call going on: Maya, Ada and Atlas in it. */
const standup =
  (room: FakeRoom = {}, extra: CallView["participants"] = [], agents = [ADA_ID, ATLAS_ID]) =>
  (s: FakeState) => {
    const eng = s.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = true;
    s.voiceCalls = fakeVoiceCalls({ room, live: [call(ENG_ID, agents, extra)] });
    return s;
  };

const speaking: FakeRoom = {
  speaking: [`a:${ADA_ID}`],
  activity: { [`a:${ADA_ID}`]: "speaking", [`a:${ATLAS_ID}`]: "thinking" },
  captions: [
    { id: "k1", speaker: "u:u-maya", text: "Ada, what failed in the last deploy?", final: true, lang: "en" },
    {
      id: "k2",
      speaker: `a:${ADA_ID}`,
      text: "The migration step timed out on a table lock.",
      final: false,
      lang: "en",
    },
  ],
};

/** A voice channel before I join: the call's people under it in the sidebar, Join over the chat. */
export const VoiceChannel: StoryObj = screen(ENG, { state: standup() });

/** Many in the call: the bar's faces overlap as every group of faces does, five then "+N". */
export const VoiceChannelCrowded: StoryObj = screen(ENG, {
  state: standup(
    {},
    ["u-walter", "u-joao", "u-guest-1", "u-guest-2", "u-guest-3", "u-guest-4"].map((id) => ({
      kind: "person" as const,
      id,
      state: "in" as const,
      voice: null,
    })),
  ),
});

/** A voice channel with no call going on: the card says no one is in it, with Start a call (the header names it). */
export const VoiceChannelEmpty: StoryObj = screen(ENG, {
  state: (s) => {
    const eng = s.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = true;
    s.voiceCalls = fakeVoiceCalls();
    return s;
  },
});

/** In the call: every tile, Ada speaking with captions, Atlas thinking. */
export const Stage: StoryObj = screen(ENG, {
  state: standup(speaking),
  play: async () => press("Join"),
});

const longTalk = [
  "Morning. Ada, what failed in the last deploy?",
  "The migration step timed out on a table lock held by the nightly report.",
  "Can we move the report an hour earlier?",
  "Yes. I can also add a lock timeout so a deploy fails fast instead of waiting.",
  "Do both. Atlas, anything on the release notes?",
  "The draft is ready. Two items still need a screenshot.",
  "I'll send those after lunch.",
];

/** A long talk with captions on: the lines scroll in their box, the newest at the bottom, each with its speaker's face. */
export const CaptionsLong: StoryObj = screen(ENG, {
  state: standup({
    ...speaking,
    captions: longTalk.map((text, i) => ({
      id: `long-${i}`,
      speaker: i === 0 ? "u:u-walter" : i % 3 === 0 ? "u:u-maya" : i % 3 === 1 ? `a:${ADA_ID}` : `a:${ATLAS_ID}`,
      text,
      final: i < longTalk.length - 1,
      lang: "en",
    })),
  }),
  play: async () => press("Join"),
});

/** The month's voice time is used up: the muted mark on each agent, with why and when it comes back. */
export const VoiceCapped: StoryObj = screen(ENG, {
  state: standup({ capped: true }),
  play: async () => press("Join"),
});

/** An agent waiting for a voice: it says it will join in a moment, never that anything is full. */
export const AgentJoining: StoryObj = screen(ENG, {
  state: standup({}, [{ kind: "agent", id: ATLAS_ID, state: "joining", voice: "on" }], [ADA_ID]),
  play: async () => press("Join"),
});

/** More agents for "Invite an agent": a long name and role among them, as Ada's but their own. */
const moreAgents = (s: FakeState) => {
  const ada = s.agents.find((a) => a.id === ADA_ID);
  if (!ada) return;
  const more = [
    ["Bea", "Support"],
    ["Caio", "Sales"],
    ["Dara", "Research"],
    ["Maximiliano Bartholomew Fitzgerald", "Customer support for the enterprise accounts in Europe and Asia"],
  ] as const;
  more.forEach(([name, role], i) => {
    s.agents.push({
      ...ada,
      id: `00000000-0000-4000-8000-00000000d${String(i).padStart(3, "0")}`,
      name,
      handle: name.split(" ")[0]?.toLowerCase() ?? "",
      role,
    });
  });
};

/** #eng's call with only Atlas in it, and more agents in the workspace to invite. */
const toInvite = (s: FakeState) => {
  moreAgents(s);
  return standup({}, [], [ATLAS_ID])(s);
};

const openInvite = async () => {
  await onPage(".ac-msg");
  await press("Join");
  await press("Invite an agent");
  return dialogOpen("Invite an agent");
};

/** Invite an agent: the agents not in the call yet, each the kit's list row, a search over them. */
export const InviteAgent: StoryObj = screen(ENG, { state: toInvite, play: async () => void (await openInvite()) });

/** The search narrows the rows by name and role. */
export const InviteAgentSearch: StoryObj = screen(ENG, {
  state: toInvite,
  play: async () => {
    const dialog = await openInvite();
    await userEvent.type(within(dialog).getByRole("searchbox", { name: "Search agents" }), "sup");
  },
});

/** While Maximiliano is being invited: his row stays, off with the others, the loader at the end of his name's line
 * however far his long role wraps. */
export const InviteAgentInviting: StoryObj = screen(ENG, {
  state: toInvite,
  prepare: (api) => {
    api.calls.inviteAgent = () => new Promise(() => {});
  },
  writes: 1,
  play: async () => {
    const dialog = await openInvite();
    await userEvent.click(within(dialog).getByRole("button", { name: /^Maximiliano/ }));
  },
});

/** Every agent is in the call already: the dialog says so, with no search. */
export const InviteAgentAllHere: StoryObj = screen(ENG, {
  state: standup(),
  play: async () => void (await openInvite()),
});

/** The call keeps going in a small window while I read another channel. */
export const MiniWindow: StoryObj = screen(ENG, {
  state: standup(speaking),
  play: async (context) => {
    await press("Join");
    await goTo(context as never, `/org/${ORG_ID}/c/${GENERAL_ID}`);
  },
});

/**
 * This tab's call drops the way the media library says it: Reconnecting… and, with `gaveUp`, past the rejoin limit at
 * once (the page's clock moved two minutes on for the moment it gives up): Couldn't reconnect.
 */
async function dropCall(join: () => Promise<void>, gaveUp = false) {
  const before = fakeMediaRooms.length;
  await join();
  await waitFor(() => {
    if (fakeMediaRooms.length <= before) throw new Error("not in the call yet");
  });
  const room = fakeMediaRooms.at(-1);
  room?.status("reconnecting");
  if (gaveUp) {
    const now = Date.now;
    Date.now = () => now() + 3 * 60_000;
    try {
      room?.status("lost");
    } finally {
      Date.now = now;
    }
  }
  await onPage(".call-drop, .call-drop-line");
}

/** The connection dropped: Reconnecting… with its time over the tiles, each dimmed under the loader; captions kept. */
export const Reconnecting: StoryObj = screen(ENG, {
  state: standup(speaking),
  play: () => dropCall(() => press("Join")),
});

/** Two minutes on and still down: Couldn't reconnect, with Leave and Try again. */
export const CouldntReconnect: StoryObj = screen(ENG, {
  state: standup(speaking),
  play: () => dropCall(() => press("Join"), true),
});

/** The call as a bar over a DM: Reconnecting… and its time in the clock's place. */
export const ReconnectingBar: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: (s) => {
    seedDm(s, { type: "agent", id: ADA_ID }, { ago: 3, body: "The 10:15 deploy failed at the migration step." });
    s.voiceCalls = fakeVoiceCalls();
    return s;
  },
  play: () => dropCall(() => press("Call Ada")),
});

/** The small window while reading elsewhere, after it gave up: Couldn't reconnect with Try again beside Leave. */
export const MiniWindowCouldntReconnect: StoryObj = screen(ENG, {
  state: standup(speaking),
  play: async (context) => {
    await dropCall(() => press("Join"), true);
    await goTo(context as never, `/org/${ORG_ID}/c/${GENERAL_ID}`);
    await onPage(".call-mini .call-drop-line");
  },
});

/** A DM with Ada: the header's call button starts the call as a bar over the chat. */
export const DmCall: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: (s) => {
    seedDm(s, { type: "agent", id: ADA_ID }, { ago: 3, body: "The 10:15 deploy failed at the migration step." });
    s.voiceCalls = fakeVoiceCalls();
    return s;
  },
  play: async () => press("Call Ada"),
});

/** Someone calls me: Decline or Answer. */
export const Ringing: StoryObj = screen(ENG, {
  state: (s) => {
    s.voiceCalls = fakeVoiceCalls();
    return s;
  },
  play: async (context) => {
    // The page behind first: rung before it loaded, a take showed the dialog over an empty page.
    await onPage(".ac-msg");
    serverSays(context as never, "user", {
      type: "call.ringing",
      callId: "call-ring",
      channelId: GENERAL_ID,
      from: { kind: "agent", id: ATLAS_ID },
    });
    await dialogOpen("Atlas is calling");
  },
});

/** A person calls me in a DM: their face rings, "Voice call" under who calls. */
export const RingingPerson: StoryObj = screen(ENG, {
  state: (s) => {
    s.voiceCalls = fakeVoiceCalls();
    seedDm(s, { type: "person", id: "u-joao" }, { ago: 8, body: "Got a minute for the release notes?" });
    return s;
  },
  play: async (context) => {
    await onPage(".ac-msg");
    serverSays(context as never, "user", {
      type: "call.ringing",
      callId: "call-ring-dm",
      channelId: "dm-u-joao",
      from: { kind: "person", id: "u-joao" },
    });
    await dialogOpen(/is calling/);
  },
});

/**
 * Who is in a call, seen from #general: João and Ada in #eng's call ("In a call in #eng"), Atlas in a DM's call that
 * is never named ("In a call").
 */
const inCalls = (s: FakeState) => {
  standup({}, [{ kind: "person", id: "u-joao", state: "in", voice: null }], [ADA_ID])(s);
  s.channelMembers[GENERAL_ID] = [
    { type: "person", id: "u-walter" },
    { type: "person", id: "u-joao" },
    { type: "agent", id: ADA_ID },
    { type: "agent", id: ATLAS_ID },
  ];
  const dm: CallView = {
    ...call("dm-someone-else", []),
    participants: [{ kind: "agent", id: ATLAS_ID, state: "in", voice: "on" }],
  };
  s.voiceCalls?.live.push(dm);
  return s;
};

/** The members column says who is in a call and which, naming a channel only, never a DM. */
export const InCallMembers: StoryObj = screen(`/org/${ORG_ID}/c/${GENERAL_ID}`, { state: inCalls });

/**
 * An agent's profile card while it is in a call: the call it is in, under its name. Opened from the members column, which
 * a phone-wide window folds into a sheet: pictured wide only.
 */
export const InCallProfile: StoryObj = {
  ...screen(`/org/${ORG_ID}/c/${GENERAL_ID}`, {
    state: inCalls,
    play: async () => {
      await press("Profile of Ada");
      await dialogOpen("Profile");
    },
  }),
  tags: ["fixed-size"],
};

const recap = (state: CallRecapCard["state"] = "posted"): CallRecapCard => ({
  v: 1,
  callId: "call-standup",
  title: "Standup",
  startedAt: at(-30),
  endedAt: at(-16),
  durationMs: 14 * 60_000,
  participants: [
    { kind: "person", id: "u-walter", name: "Walter" },
    { kind: "person", id: "u-maya", name: "Maya" },
    { kind: "agent", id: ADA_ID, name: "Ada" },
    { kind: "agent", id: ATLAS_ID, name: "Atlas" },
  ],
  actionItems: [
    {
      id: "i1",
      text: "Retry the migration and post the result",
      owner: { kind: "agent", id: ATLAS_ID },
      due: "10:40",
      taskNumber: state === "tasks_made" ? 128 : null,
    },
    {
      id: "i2",
      text: "Add a lock timeout check to deploys",
      owner: { kind: "agent", id: ADA_ID },
      due: null,
      taskNumber: state === "tasks_made" ? 129 : null,
    },
    {
      id: "i3",
      text: "Sign off the new app icons",
      owner: { kind: "person", id: "u-maya" },
      due: null,
      taskNumber: null,
    },
  ],
  decisions: ["Retry migration 0412 after the nightly report ends.", "The iOS release waits for the new icons."],
  sections: [{ title: "Deploy", text: "The 10:15 deploy failed on a table lock.", atMs: 65_000 }],
  words: 2140,
  state,
});

const withRecap = (state: CallRecapCard["state"]) => (s: FakeState) => {
  s.voiceCalls = fakeVoiceCalls({
    recaps: { "call-standup": recap(state) },
    transcripts: {
      "call-standup": [
        { speaker: `a:${ADA_ID}`, startMs: 12_000, endMs: 18_000, text: "The login fix is live.", lang: "en" },
        { speaker: "u:u-walter", startMs: 31_000, endMs: 35_000, text: "Great. Maya, anything blocking?", lang: "en" },
      ],
    },
  });
  s.messages.push({
    id: "m-recap",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ATLAS_ID },
    body: "Call recap: Standup",
    mentionedAgentIds: [],
    agentRunId: null,
    meta: { bodyCode: "call_recap", bodyParams: { name: "Standup" }, callRecap: recap(state) },
    createdAt: at(-15),
  } as Message);
  return s;
};

/** Pictured once the card is on the page: a slow machine draws the conversation late. */
const recapShown = async () => void (await onPage(".call-recap"));

/**
 * The recap card, posted with no sender (no face, name or time header over it, its time in its facts): action items
 * with owners first, decisions, Make tasks. Pictured on the narrowest and the widest phones too.
 */
export const Recap: StoryObj = {
  ...screen(ENG, { state: withRecap("posted"), play: recapShown }),
  tags: ["phone-widths"],
};

/**
 * The moment the call ends: the card is there at once, writing (who was in it and for how long), and fills in where it
 * stands. Its end is now: a card writing long after its call reads as failed.
 */
export const RecapWriting: StoryObj = screen(ENG, {
  state: (s) => {
    withRecap("writing")(s);
    const card = s.messages.find((m) => m.id === "m-recap")?.meta?.callRecap as CallRecapCard | undefined;
    if (card) Object.assign(card, { endedAt: new Date().toISOString(), actionItems: [], decisions: [], sections: [] });
    return s;
  },
});

/** The recap couldn't be written: it says so, and its button opens the transcript. */
export const RecapFailed: StoryObj = screen(ENG, {
  state: (s) => {
    withRecap("failed")(s);
    const card = s.messages.find((m) => m.id === "m-recap")?.meta?.callRecap as CallRecapCard | undefined;
    if (card) Object.assign(card, { actionItems: [], decisions: [], sections: [] });
    return s;
  },
});

/** Tasks made: each item names its task. */
export const RecapTasksMade: StoryObj = screen(ENG, { state: withRecap("tasks_made"), play: recapShown });

/**
 * The worst case: a long call name, nine people (six faces then "+3"), a long owner name and long items. The faces go
 * under the title when they don't fit beside it, the owner keeps the end of the item's first line.
 */
export const RecapCrowded: StoryObj = {
  ...screen(ENG, {
    state: (s) => {
      withRecap("tasks_made")(s);
      const msg = s.messages.find((m) => m.id === "m-recap");
      const card = msg?.meta?.callRecap as CallRecapCard | undefined;
      if (card) {
        card.title = "Quarterly planning with the infrastructure and mobile teams";
        card.participants = [
          ...card.participants,
          ...["Bartholomew Featherstonehaugh", "Chiara", "Dmitri", "Eun-ji", "Fatou"].map((name, i) => ({
            kind: "person" as const,
            id: `u-extra-${i}`,
            name,
          })),
        ];
        card.actionItems = [
          ...card.actionItems,
          {
            id: "i4",
            text: "Write down every step of the rollback for the payments service, with who to call at night and which dashboards to watch while it runs",
            owner: { kind: "person", id: "u-extra-0" },
            due: "Friday",
            taskNumber: 130,
          },
        ];
      }
      return s;
    },
    play: recapShown,
  }),
  tags: ["long-text", "phone-widths"],
};

/** A line the workspace posts itself, the month's voice time used up: no sender, its time in the pill. */
export const VoiceTimeLine: StoryObj = screen(ENG, {
  state: (s) => {
    s.messages.push({
      id: "m-capped",
      channelId: ENG_ID,
      threadId: null,
      author: { type: "agent", id: ATLAS_ID },
      body: "Voice time for this month is used up.",
      mentionedAgentIds: [],
      agentRunId: null,
      meta: { bodyCode: "call_voice_capped", bodyParams: { date: "2027-01-01" } },
      createdAt: at(-2),
    } as Message);
    return s;
  },
  play: async () => void (await onPage('[data-message-id="m-capped"]')),
});

/** The recap opened whole, on its Transcript tab. */
export const RecapTranscript: StoryObj = screen(ENG, {
  state: withRecap("posted"),
  play: async () => {
    await press("Open the recap");
    await dialogOpen("Standup");
    await press("Transcript", "tab");
  },
});

/** Ada's settings: Voice and calls, with a sample of each voice and how much the face reacts. */
export const AgentVoice: StoryObj = screen(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings`, {
  state: (s) => {
    s.voiceCalls = fakeVoiceCalls();
    const ada = s.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.voiceId = "v-warm";
    return s;
  },
});
