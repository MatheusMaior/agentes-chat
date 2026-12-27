import type { CallRecapCard, CallRecordingCard, CallView, Message } from "@agenteschat/client";
import { CALL_AUDIO_KEY } from "@agenteschat/client/lib/call-audio";
import { RECORD_CONFIRMED_KEY } from "@agenteschat/client/lib/call-store";
import {
  agentClientId,
  colIds,
  renameSheet,
  rowIds,
  SYSTEM,
  setValues,
  sheetIds,
  sheetLocale,
} from "@agenteschat/live";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { type FakeState, fakeLiveOf, seedDm } from "../../test/fake-api";
import { type FakeRoom, fakeMediaRooms, fakeVoiceCalls } from "../../test/fakes/calls";
import { ADA_ID, ATLAS_ID, ENG_ID, GENERAL_ID, goTo, NOW, ORG_ID, screen, serverSays } from "../app";
import { dialogOpen, onPage, openMenu, press } from "../plays";
import { openNav } from "../shell/shell";
import "./mini-arrangement-b.css";

const meta = {
  title: "Web/Calls/Calls",
  parameters: {
    covers: {
      route: "/org/$orgId/c/$channelId",
      files: [
        "calls/CallOverlays.tsx",
        "calls/CallPage.tsx",
        "calls/CallStage.tsx",
        "calls/CallWork.tsx",
        "calls/ConversationCall.tsx",
        "calls/MissedCall.tsx",
        "calls/RecapCard.tsx",
        "calls/RecordingCard.tsx",
        "calls/recording.tsx",
        "calls/VoiceCallsCard.tsx",
        "calls/CameraCard.tsx",
        "calls/VoiceRoster.tsx",
        "calls/CallTile.tsx",
        "calls/CameraPanel.tsx",
        "calls/CallButton.tsx",
        "calls/presence.tsx",
        "calls/VoicePanel.tsx",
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

/** A voice channel with no call going on: no bar over the chat; the header's call button starts one. */
export const VoiceChannelEmpty: StoryObj = screen(ENG, {
  state: (s) => {
    const eng = s.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = true;
    s.voiceCalls = fakeVoiceCalls();
    return s;
  },
});

/** Presses a control of the call's bar: its own button, or its line in the ⋯ of a bar too narrow to show it. */
async function barPress(name: string) {
  const bar = within(await onPage(".call-page .ac-call-controls"));
  const button = bar.queryByRole("button", { name });
  if (button) return userEvent.click(button);
  const more = bar.getByRole("button", { name: "More options" });
  await waitFor(() => expect(more).toBeEnabled(), { timeout: 5000 });
  await userEvent.click(more);
  const menu = within(await within(document.body).findByRole("menu", {}, { timeout: 5000 }));
  await userEvent.click(menu.queryByRole("menuitemcheckbox", { name }) ?? menu.getByRole("menuitem", { name }));
}

/** In the call: every tile, Ada speaking with captions (turned on: they start off), Atlas thinking. */
export const Stage: StoryObj = screen(ENG, {
  state: standup(speaking),
  play: async () => {
    await press("Join");
    await barPress("Captions");
  },
});

/** Someone shares a screen: it takes the stage's main tile, everyone else in the strip under it. */
export const ScreenShared: StoryObj = screen(ENG, {
  state: standup({ screens: ["u:u-maya"] }),
  play: async () => press("Join"),
});

/** Left while the call goes on: the conversation offers to join it again, with who is in it. */
export const LeftWhileLive: StoryObj = screen(ENG, {
  state: standup(),
  play: async () => {
    await press("Join");
    await press("Leave");
    await onPage(".call-strip");
  },
});

/**
 * The camera's chevron open over the controls: my preview for me alone while the camera is off, which camera, then
 * the backgrounds (none, blurred, the product's pictures).
 */
export const CameraPanel: StoryObj = screen(ENG, {
  state: standup(),
  play: async () => {
    await press("Join");
    await press("Camera settings");
    await dialogOpen("Camera settings");
  },
});

/** The microphone's chevron open over the controls: which microphone with its level, which speaker, noise suppression. */
export const MicPanel: StoryObj = screen(ENG, {
  state: standup(),
  play: async () => {
    await press("Join");
    await press("Microphone settings");
    await dialogOpen("Microphone settings");
  },
});

/** Joining while the media connects: my tile and who the call says is in it, each with the loader, never a blank stage. */
export const Connecting: StoryObj = screen(ENG, {
  state: standup({ hang: true }),
  play: async () => {
    await press("Join");
    await onPage("[data-call-identity]");
  },
});

/** My own tile says what only I can know: my camera reaches nobody (it was on), or my connection is weak. */
export const MyTileWarnings: StoryObj = screen(ENG, {
  state: standup(),
  play: async () => {
    await press("Join");
    await onPage("[data-call-identity]");
    fakeMediaRooms.at(-1)?.link({ poor: true, cameraStuck: false });
    await onPage(".ac-call-tile__chip");
  },
});

/** Talking with the microphone off: a toast says so, with Unmute. */
export const MutedSpeech: StoryObj = screen(ENG, {
  state: standup(),
  play: async () => {
    await press("Join");
    await press("Mute");
    fakeMediaRooms.at(-1)?.mutedSpeech();
    await onPage(".ac-toast");
  },
});

/**
 * A DM call on its page, Ada in it, beside the chat on a wide screen: the stage is taller than wide there and on a
 * phone-wide page, so the two tiles stack one under the other.
 */
export const DmCallBesideChat: StoryObj = screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
  state: (s) => {
    const dm = seedDm(
      s,
      { type: "agent", id: ADA_ID },
      { ago: 3, body: "The 10:15 deploy failed at the migration step." },
    );
    s.voiceCalls = fakeVoiceCalls({
      live: [{ ...call(dm, []), participants: [{ kind: "agent", id: ADA_ID, state: "in", voice: "on" }] }],
    });
    return s;
  },
  play: async () => {
    await press("Call Ada");
    await waitFor(
      () => {
        if (document.querySelectorAll("main.call-page .ac-call-tile").length !== 2)
          throw new Error("not two tiles yet");
      },
      { timeout: 5000 },
    );
  },
});

/** A person's uploaded photo, wider than tall like most: its tile still shows it whole in the middle. */
const PHOTO = `data:image/svg+xml;base64,${btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="300"><rect width="400" height="300" fill="#9bb7c9"/><circle cx="200" cy="120" r="56" fill="#e8b58f"/><path d="M96 300c8-70 52-104 104-104s96 34 104 104z" fill="#3d5a73"/></svg>',
)}`;

/** The call's view the live-work story gives its file to, once the fake server has the file. */
let workCall: CallView | null = null;

/**
 * Live work (B10): Ada edits the forecast in the call, and it takes the stage, following her selection, everyone in a
 * strip of small tiles under it; she asks the room whether they see it.
 */
export const LiveWork: StoryObj = screen(ENG, {
  state: (s: FakeState) => {
    const eng = s.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.voice = true;
    const joao = s.members.find((m) => m.userId === "u-joao");
    if (joao) joao.image = PHOTO;
    workCall = call(ENG_ID, [ADA_ID, ATLAS_ID], [{ kind: "person", id: "u-joao", state: "in", voice: null }]);
    s.voiceCalls = fakeVoiceCalls({
      room: {
        micOff: ["u:u-joao"],
        speaking: [`a:${ADA_ID}`],
        activity: { [`a:${ADA_ID}`]: "working" },
        captions: [
          {
            id: "w1",
            speaker: "u:u-maya",
            text: "Ada, can you add next month to the forecast?",
            final: true,
            lang: "en",
          },
          {
            id: "w2",
            speaker: `a:${ADA_ID}`,
            text: "Are you seeing it? Next month comes to $22,101 at this quarter's growth.",
            final: false,
            lang: "en",
          },
        ],
      },
      live: [workCall],
    });
    return s;
  },
  prepare: async (api) => {
    const live = fakeLiveOf.get(api);
    if (!live || !workCall) throw new Error("no live fake");
    const file = await live.addFile(ORG_ID, {
      kind: "spreadsheet",
      title: "Q4 forecast",
      init: (doc) => {
        const sheet = sheetIds(doc)[0] as string;
        renameSheet(doc, sheet, "Forecast", SYSTEM);
        setValues(
          doc,
          { sheet, row: 0, col: 0 },
          [
            ["Plan", "Seats", "Price", "MRR"],
            ["Starter", "412", "12", "4944"],
            ["Team", "238", "29", "6902"],
            ["Business", "61", "79", "4819"],
            ["Enterprise", "9", "420", "3780"],
            ["Total", "720", "", "20445"],
            ["", "", "", ""],
            ["Next month", "", "", "22101"],
          ],
          sheetLocale("en-US"),
          SYSTEM,
        );
      },
    });
    workCall.work = { agentId: ADA_ID, fileId: file.id, kind: "spreadsheet" };
    const doc = live.server.file(file.id).doc;
    const sheet = sheetIds(doc)[0] as string;
    const rows = rowIds(doc, sheet);
    const cols = colIds(doc, sheet);
    live.server.setPeer(file.id, agentClientId("run-1", ADA_ID), {
      user: { kind: "agent", id: ADA_ID },
      mode: "editing",
      sel: {
        sheet: { sheet, r1: rows[7] as string, c1: cols[3] as string, r2: rows[7] as string, c2: cols[3] as string },
      },
    });
  },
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
  play: async () => {
    await press("Join");
    await barPress("Captions");
  },
});

/** The captions dragged as tall as they go (End on their top edge), Maya and Walter talking at once: each their own run. */
export const CaptionsTall: StoryObj = screen(ENG, {
  state: standup({
    ...speaking,
    captions: longTalk.map((text, i) => ({
      id: `tall-${i}`,
      speaker: i < longTalk.length / 2 ? "u:u-maya" : "u:u-walter",
      text,
      final: i < longTalk.length - 1,
      lang: "en",
    })),
  }),
  play: async () => {
    await press("Join");
    await barPress("Captions");
    (await onPage(".call-captions-grip")).focus();
    await userEvent.keyboard("{End}");
  },
});

/** The month's voice time is used up: the muted mark on each agent, with why and when it comes back. */
export const VoiceCapped: StoryObj = screen(ENG, {
  state: standup({ capped: true }),
  play: async () => press("Join"),
});

/** An agent just added: its tile rings until it is really in, never counted before. */
export const AgentRinging: StoryObj = screen(ENG, {
  state: standup({}, [{ kind: "agent", id: ATLAS_ID, state: "joining", voice: "on" }], [ADA_ID]),
  play: async () => press("Join"),
});

/** Each agent's room, as Settings › Camera chose it. */
const rooms = (s: FakeState) => {
  for (const [id, scene] of [
    [ADA_ID, "cafe"],
    [ATLAS_ID, "servers"],
  ])
    for (const a of s.agents) if (a.id === id) a.cameraScene = scene;
  return s;
};

/** Agents on camera (on by default): Ada in the café laughing at a joke, Atlas in the server room waving hello. */
export const AgentCameras: StoryObj = screen(ENG, {
  state: (s) => rooms(standup({ reactions: { [`a:${ADA_ID}`]: "laugh", [`a:${ATLAS_ID}`]: "hello" } })(s)),
  play: async () => press("Join"),
});

/** Someone turned Atlas's camera off: its face on its sky again, Ada still on camera. */
export const AgentCameraOff: StoryObj = screen(ENG, {
  state: (s) => rooms(standup({ cameraOff: [`a:${ATLAS_ID}`] })(s)),
  play: async () => press("Join"),
});

/**
 * Raised hands, the pixel hand: Ada raised hers on camera (her hand beside her head, first in line), Atlas with its
 * camera off raised its own on its sky tile (second), João third. Each tile's corner and the sidebar carry the hand in
 * its owner's tones with the place in line.
 */
export const RaisedHands: StoryObj = screen(ENG, {
  state: (s) =>
    rooms(
      standup(
        {
          hands: { [`a:${ADA_ID}`]: 1, [`a:${ATLAS_ID}`]: 2, "u:u-joao": 3 },
          cameraOff: [`a:${ATLAS_ID}`],
          speaking: ["u:u-maya"],
        },
        [{ kind: "person", id: "u-joao", state: "in", voice: null }],
      )(s),
    ),
  play: async () => press("Join"),
});

/** Ada and Atlas share the channel and both work from office rooms: one office, each camera from its own desk. */
const sharedOffice = (room: FakeRoom) => (s: FakeState) => {
  standup(room)(s);
  for (const a of s.agents) {
    if (a.id === ADA_ID) a.cameraScene = "open";
    if (a.id === ATLAS_ID) a.cameraScene = "tidy";
  }
  for (const c of s.voiceCalls?.live ?? []) for (const p of c.participants) if (p.kind === "agent") p.office = ADA_ID;
  return s;
};

/** The shared office: Ada at her desk with Atlas behind at his, typing; in Atlas's camera, Ada behind him. */
export const SharedOffice: StoryObj = screen(ENG, {
  state: sharedOffice({}),
  play: async () => press("Join"),
});

/** Ada asked Atlas something: she walked over and stands at his desk, her own chair empty; he turns to her. */
export const SharedOfficeWalk: StoryObj = screen(ENG, {
  state: sharedOffice({
    walks: { [`a:${ADA_ID}`]: { to: `a:${ATLAS_ID}`, ago: 6000 } },
    speaking: [`a:${ATLAS_ID}`],
    activity: { [`a:${ATLAS_ID}`]: "speaking" },
  }),
  play: async () => press("Join"),
});

/** An agent tile's right click: its menu, with its camera off for everyone among what can be done to it. */
export const AgentCameraMenu: StoryObj = screen(ENG, {
  state: (s) => rooms(standup()(s)),
  play: async () => {
    await press("Join");
    await within(document.body).findAllByRole("img", { name: /Atlas/ }, { timeout: 5000 });
    const tile = document.querySelector<HTMLElement>(`[data-call-identity="a:${ATLAS_ID}"] .ac-call-tile`);
    if (!tile) throw new Error("no tile for Atlas");
    const box = tile.getBoundingClientRect();
    tile.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: box.left + 40, clientY: box.top + 40 }));
  },
});

/** Settings › Camera on the agent's page: every room by kind, the one in use checked and moving. */
export const AgentCameraSettings: StoryObj = screen(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=calls`, {
  state: (s) => {
    s.voiceCalls = fakeVoiceCalls();
    return rooms(s);
  },
  play: async () => {
    const head = await within(document.body).findByRole("heading", { name: "Camera" }, { timeout: 5000 });
    head.scrollIntoView({ block: "start" });
  },
});

/**
 * More agents and people for Invite: a long name and role among the agents, as Ada's but their own; a long-named
 * person outside #eng, whom inviting adds to it.
 */
const moreAgents = (s: FakeState) => {
  const ada = s.agents.find((a) => a.id === ADA_ID);
  const joao = s.members.find((m) => m.userId === "u-joao");
  if (joao)
    s.members.push({
      ...joao,
      userId: "u-anastasia",
      name: "Anastasia Konstantinopoulou-Vasquez",
      handle: "anastasia",
    });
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

/** #eng's call with only Atlas in it, more agents in the workspace to invite, and me managing #eng (I may add people). */
const toInvite = (s: FakeState) => {
  moreAgents(s);
  const eng = s.channels.find((c) => c.id === ENG_ID);
  if (eng) eng.can = { post: true, callAgents: true, manage: true };
  return standup({}, [], [ATLAS_ID])(s);
};

const openInvite = async () => {
  await onPage(".ac-msg");
  await press("Join");
  await barPress("Invite");
  return dialogOpen("Invite to the call");
};

const joao: CallView["participants"] = [{ kind: "person", id: "u-joao", state: "in", voice: null }];

/** In the call, and on a phone the sidebar's drawer open: the tree under #eng hangs from the taller row's icon there too. */
const joinWithDrawer = async () => {
  await press("Join");
  await openNav();
};

/** Joins (which opens the call's page, whose bar has every control), then reads #general: the sidebar's card shows. */
const joinAwayWithDrawer = async (context: unknown) => {
  await press("Join");
  await goTo(context as never, `/org/${ORG_ID}/c/${GENERAL_ID}`);
  await openNav();
};

/**
 * In the call, the sidebar's tree under #eng: Ada speaking (her branch in full colour, the ring on her face), my
 * microphone off while I share my screen, João's camera on. On a phone, with the drawer open.
 */
export const VoiceRosterMarks: StoryObj = screen(ENG, {
  state: standup({ ...speaking, micOff: ["u:u-walter"], screens: ["u:u-walter"], camera: ["u:u-joao"] }, joao),
  play: joinWithDrawer,
});

/**
 * In the call with a long list of channels above #eng, at a laptop's 800 px tall window: the list scrolls so the
 * call's tree shows whole above the call's panel at the sidebar's foot.
 */
export const VoiceRosterInSight: StoryObj = screen(ENG, {
  state: (s) => {
    for (let i = 1; i <= 14; i++) {
      const id = `00000000-0000-4000-8000-00000000f${String(i).padStart(3, "0")}`;
      s.channels.push({
        id,
        name: `design-${String(i).padStart(2, "0")}`,
        topic: "",
        visibility: "public",
        isMember: true,
        createdAt: "2026-09-01T10:00:00Z",
      });
      s.channelMembers[id] = [{ type: "person", id: "u-walter" }];
    }
    return standup(speaking, joao)(s);
  },
  play: async () => press("Join"),
});

/**
 * Not in the call: the tree still shows what João's device told the server (microphone off, screen shared, camera on).
 * On a phone, with the drawer open.
 */
export const VoiceRosterOutside: StoryObj = screen(ENG, {
  state: standup({}, [
    { kind: "person", id: "u-joao", state: "in", voice: null, micOn: false, cameraOn: true, screenOn: true },
  ]),
  play: openNav,
});

/**
 * Twelve in the call: the tree runs down every row, a long name wraps with its branch on its first line. On a phone,
 * with the drawer open.
 */
export const VoiceRosterCrowded: StoryObj = screen(ENG, {
  state: (s) => {
    moreAgents(s);
    const ada = s.agents.find((a) => a.id === ADA_ID);
    const more = ["Ivo", "Jana", "Kai", "Lena", "Milo"].map((name, i) => ({
      ...(ada as NonNullable<typeof ada>),
      id: `00000000-0000-4000-8000-00000000e${String(i).padStart(3, "0")}`,
      name,
      handle: name.toLowerCase(),
    }));
    if (ada) s.agents.push(...more);
    const agents = s.agents.filter((a) => a.id !== ADA_ID && a.id !== ATLAS_ID).map((a) => a.id);
    return standup({ speaking: [`a:${ATLAS_ID}`], micOff: ["u:u-joao"] }, joao, [ADA_ID, ATLAS_ID, ...agents])(s);
  },
  play: joinWithDrawer,
});

/**
 * Invite: the channel's people (and, for who may add them, everyone else, "Not in this channel yet"), then the agents
 * not in the call yet, each the kit's list row, a search over them.
 */
export const InviteAgent: StoryObj = screen(ENG, { state: toInvite, play: async () => void (await openInvite()) });

/** The search narrows the rows by name and role. */
export const InviteAgentSearch: StoryObj = screen(ENG, {
  state: toInvite,
  play: async () => {
    const dialog = await openInvite();
    await userEvent.type(within(dialog).getByRole("searchbox", { name: "Search people and agents" }), "sup");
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

/** João invited: his tile rings on the stage until he answers, and he is no longer offered. */
export const InvitePersonRinging: StoryObj = screen(ENG, {
  state: toInvite,
  play: async () => {
    const dialog = await openInvite();
    await userEvent.click(within(dialog).getByRole("button", { name: /^João/ }));
    await onPage('[data-call-identity="u:u-joao"]');
  },
});

/** Everyone is in the call already: the dialog says so, with no search. */
export const InviteAgentAllHere: StoryObj = screen(ENG, {
  state: standup({}, [{ kind: "person", id: "u-joao", state: "in", voice: null }]),
  play: async () => void (await openInvite()),
});

/**
 * A busy call: João raised his hand, Ada was stopped from speaking (it answers in the chat), Atlas works on a longer
 * job from the call and wears its aura round its tile.
 */
export const HandsAndWork: StoryObj = screen(ENG, {
  state: standup(
    {
      hands: { "u:u-joao": 1 },
      quiet: [`a:${ADA_ID}`],
      activity: { [`a:${ATLAS_ID}`]: "working" },
    },
    [{ kind: "person", id: "u-joao", state: "in", voice: null }],
  ),
  play: async () => press("Join"),
});

/** A tile's ⋯ open on Ada: stop speaking, mute for me, view profile, remove from the call. */
export const TileMenu: StoryObj = screen(ENG, {
  state: standup(),
  play: async () => {
    await press("Join");
    await openMenu("Actions for Ada");
  },
});

/** I speak: my caption line waits with my face and the loader until my words arrive. */
export const MyCaptionWaiting: StoryObj = screen(ENG, {
  state: standup({ speakingLater: ["u:u-walter"] }),
  play: async () => {
    await press("Join");
    await barPress("Captions");
  },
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

/** The small window grown: more faces, whoever speaks first (Atlas), snapped to the left side. */
export const MiniWindowLarge: StoryObj = screen(ENG, {
  state: standup({ speakingLater: [`a:${ATLAS_ID}`] }),
  play: async (context) => {
    localStorage.setItem("agentes.call.mini", JSON.stringify({ x: 16, y: 16, w: 520, h: 360 }));
    await press("Join");
    await goTo(context as never, `/org/${ORG_ID}/c/${GENERAL_ID}`);
  },
});

/**
 * The small window's other arrangement, pictured to compare: a title row (where and how long, pop out and back) over the
 * faces, the controls alone under them. The app ships the one above (MiniWindow): one bar, the ways out in the corner.
 */
export const MiniWindowArrangementB: StoryObj = screen(ENG, {
  state: standup(speaking),
  play: async (context) => {
    await press("Join");
    await goTo(context as never, `/org/${ORG_ID}/c/${GENERAL_ID}`);
    const mini = await onPage(".call-mini");
    mini.setAttribute("data-arrangement", "b");
  },
});

/** Nine more people in the workspace, by made-up names, for a crowded call. */
const GUESTS = [
  "Priya Nair",
  "Tomás Silva",
  "Lena Park",
  "Omar Haddad",
  "Kenji Mori",
  "Sofia Rossi",
  "Amara Obi",
  "Lukas Berg",
  "Mei Lin",
];
const crowd = (s: FakeState) => {
  const joao = s.members.find((m) => m.userId === "u-joao");
  if (joao)
    GUESTS.forEach((name, i) => {
      s.members.push({ ...joao, userId: `u-guest-${i}`, name, handle: name.split(" ")[0]?.toLowerCase() ?? "" });
    });
  return standup(
    { ...speaking, hands: { "u:u-guest-1": 1 } },
    GUESTS.map((_, i) => ({ kind: "person" as const, id: `u-guest-${i}`, state: "in" as const, voice: null })),
  )(s);
};

/** Twelve in the call on its page: more columns as the window grows; a phone-wide page shows six, the last "+N". */
export const CallPageCrowded: StoryObj = screen(ENG, { state: crowd, play: async () => press("Join") });

/** The call's people beside the tiles: raised hands first, in the order raised, then everyone with their marks. */
export const CallPagePeople: StoryObj = screen(ENG, {
  state: standup({ hands: { "u:u-joao": 2, [`a:${ATLAS_ID}`]: 1 }, activity: { [`a:${ATLAS_ID}`]: "thinking" } }, [
    { kind: "person", id: "u-joao", state: "in", voice: null },
  ]),
  play: async () => {
    await press("Join");
    await press("People");
  },
});

/** Five in the call: two rows, the last one's tiles centred under the first's. */
export const CallPageFive: StoryObj = screen(ENG, {
  state: standup({}, [{ kind: "person", id: "u-joao", state: "in", voice: null }]),
  play: async () => press("Join"),
});

/** View profile on Ada's tile: her page in the column beside the call, mute and leave still in reach. */
export const CallPageProfile: StoryObj = screen(ENG, {
  state: standup(),
  play: async () => {
    await press("Join");
    await openMenu("Actions for Ada");
    await press("View profile", "menuitem");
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

/** An agent of another workspace of mine calls: its own face, why, and that workspace. */
export const RingingWithReason: StoryObj = screen(ENG, {
  state: (s) => {
    s.voiceCalls = fakeVoiceCalls();
    return s;
  },
  play: async (context) => {
    await onPage(".ac-msg");
    serverSays(context as never, "user", {
      type: "call.ring",
      ringId: "00000000-0000-4000-8000-0000000000c3",
      callId: "call-rei",
      orgId: "00000000-0000-4000-8000-0000000000bb",
      orgName: "Northwind",
      channelId: "dm-rei",
      kind: "dm",
      from: {
        kind: "agent",
        id: "a-rei",
        name: "Rei",
        image: null,
        appearance: { color: "rose", eyes: "happy", accessory: "crown" },
      },
      reason: "Urgent: card payments have been failing in the store since 14:10, 38 orders lost",
      endsAt: new Date(Date.now() + 40_000).toISOString(),
    });
    await dialogOpen("Rei is calling");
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

/** Someone invited me to a channel's call I'm not in yet: who calls, "Voice call", never a place with no name. */
export const RingingInvited: StoryObj = screen(ENG, {
  state: (s) => {
    s.voiceCalls = fakeVoiceCalls();
    return s;
  },
  play: async (context) => {
    await onPage(".ac-msg");
    serverSays(context as never, "user", {
      type: "call.ringing",
      callId: "call-invited",
      channelId: "c-not-mine-yet",
      kind: "channel",
      from: { kind: "person", id: "u-joao" },
    });
    await dialogOpen(/is calling/);
  },
});

/** A call from another workspace of mine: who calls, by the name the ring brought, and the workspace under it. */
export const RingingElsewhere: StoryObj = screen(ENG, {
  state: (s) => {
    s.voiceCalls = fakeVoiceCalls();
    return s;
  },
  play: async (context) => {
    await onPage(".ac-msg");
    serverSays(context as never, "user", {
      type: "call.ring",
      ringId: "ring-elsewhere",
      callId: "call-elsewhere",
      orgId: "org-elsewhere",
      orgName: "Northwind Industries Holdings",
      channelId: "dm-elsewhere",
      kind: "dm",
      from: { kind: "person", id: "u-noor", name: "Aleksandra Wiśniewska-Kowalczyk", image: null },
      endsAt: new Date(Date.now() + 45_000).toISOString(),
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

/** No agent of the call had an AI to write it with: it says so, with one to connect and the transcript. */
export const RecapNoAi: StoryObj = screen(ENG, {
  state: (s) => {
    withRecap("failed")(s);
    const card = s.messages.find((m) => m.id === "m-recap")?.meta?.callRecap as CallRecapCard | undefined;
    const ai = { agentId: ADA_ID, code: "no_ai", reason: "no_key" };
    if (card) Object.assign(card, { actionItems: [], decisions: [], sections: [], ai });
    s.aiStatus = { any: true, agents: [{ agentId: ADA_ID, state: "no_ai" }] };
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

/** João's direct conversation, where a call `from` one of the two rang out. */
const missedCall = (from: string): StoryObj =>
  screen(`/org/${ORG_ID}/dm/person/u-joao`, {
    state: (s) => {
      s.voiceCalls = fakeVoiceCalls();
      s.messages.push({
        id: "m-missed",
        channelId: seedDm(s, { type: "person", id: "u-joao" }),
        threadId: null,
        author: { type: "person", id: from },
        body: "Missed call",
        mentionedAgentIds: [],
        agentRunId: null,
        meta: {
          bodyCode: "call_missed",
          callMissed: { v: 1, callId: "call-missed", from: { kind: "person", id: from, name: "João" } },
          notice: { kind: "call_missed" },
        },
        createdAt: at(-2),
      } as Message);
      return s;
    },
    play: async () => void (await onPage('[data-message-id="m-missed"]')),
  });

/** A call I missed: one line of the conversation's own, with Call back. */
export const MissedCallLine: StoryObj = missedCall("u-joao");

/** The same line as who called reads it: No answer, with Call again. */
export const NoAnswerLine: StoryObj = missedCall("u-walter");

/** What a call Ada placed left in my conversation with her: its own line, over what she called to say. */
const agentCallLeft = (how: "missed" | "declined" | "answered", closed = false): StoryObj =>
  screen(`/org/${ORG_ID}/dm/agent/${ADA_ID}`, {
    state: (s) => {
      s.voiceCalls = fakeVoiceCalls();
      s.messages.push({
        id: "m-agent-call",
        channelId: seedDm(s, { type: "agent", id: ADA_ID }),
        threadId: null,
        author: { type: "agent", id: ADA_ID },
        body: "The report is ready. Sales are up 12%, but two stores are missing. Shall I send it without them?",
        mentionedAgentIds: [],
        agentRunId: null,
        meta: {
          callMissed: {
            v: 1,
            callId: "call-ada",
            from: { kind: "agent", id: ADA_ID, name: "Ada" },
            to: { kind: "person", id: "u-walter", name: "Walter" },
            how,
            reason: "The report is ready",
            ...(how === "answered" ? {} : { words: "Call me when the report is ready" }),
          },
          ...(how === "answered" ? { bodyCode: "call_answered", notice: { kind: "call_answered" } } : {}),
          agentCall: { callId: "call-ada", personId: "u-walter", closed },
        },
        createdAt: at(-2),
      } as Message);
      return s;
    },
    play: async () => void (await onPage('[data-message-id="m-agent-call"]')),
  });

/** An agent's call I missed: when and why, Call back, and Don't call me for this. */
export const AgentCallMissed: StoryObj = agentCallLeft("missed");

/** One I declined, after Don't call me for this: Undo in its place. */
export const AgentCallClosed: StoryObj = agentCallLeft("declined", true);

/** One I answered and ended in a word, so with no recap: its line alone. */
export const AgentCallAnswered: StoryObj = agentCallLeft("answered");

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
export const AgentVoice: StoryObj = screen(`/org/${ORG_ID}/agents/${ADA_ID}?tab=settings&sec=calls`, {
  state: (s) => {
    s.voiceCalls = fakeVoiceCalls();
    const ada = s.agents.find((a) => a.id === ADA_ID);
    if (ada) ada.voiceId = "v-warm";
    return s;
  },
});

/** The call is being recorded: its row says so, as the server's `call.updated` does for everyone. */
const recorded =
  (room: FakeRoom = {}, channelId = ENG_ID) =>
  (s: FakeState) => {
    if (channelId === ENG_ID) standup(room)(s);
    else s.voiceCalls = fakeVoiceCalls({ room, live: [call(channelId, [ADA_ID, ATLAS_ID])] });
    const live = s.voiceCalls?.live[0];
    if (live) live.recording = { id: "rec-standup", startedAt: at(-1), state: "recording" };
    return s;
  };

/** Recording: the red mark in the call's header with its clock, and the bar's Record pressed (Stop recording). */
export const Recording: StoryObj = screen(ENG, {
  state: recorded(speaking),
  play: async () => {
    await press("Join");
    await onPage(".call-page__facts .ac-rec-mark");
  },
});

/** The first Record on a device asks: everyone in the call is told, and the video is saved in the conversation. */
export const RecordConfirm: StoryObj = screen(ENG, {
  state: standup(speaking),
  play: async () => {
    await press("Join");
    await barPress("Record");
    await dialogOpen("Record this call?");
  },
});

/** Record pressed, the recorder starting: the button waits, off, with the kit's loader; nobody is told yet. */
export const RecordStarting: StoryObj = screen(ENG, {
  state: (s) => {
    standup(speaking)(s);
    if (s.voiceCalls) s.voiceCalls.recordAnswer = "starting";
    localStorage.setItem(RECORD_CONFIRMED_KEY, "1");
    return s;
  },
  play: async () => {
    await press("Join");
    await barPress("Record");
  },
});

/** A voice channel being recorded, before I join: the sidebar's voice list and the card over the chat say so. */
export const VoiceChannelRecording: StoryObj = screen(ENG, { state: recorded() });

/** In a call in a text channel, the bar over the chat: the mark beside the call's time. */
export const RecordingBar: StoryObj = screen(`/org/${ORG_ID}/c/${GENERAL_ID}`, {
  state: recorded(speaking, GENERAL_ID),
  play: async () => {
    await press("Start a call");
    await onPage(".call-strip .ac-rec-mark");
  },
});

/** The small window while I read elsewhere: the mark under the call's name, beside its time. */
export const MiniWindowRecording: StoryObj = screen(ENG, {
  state: recorded(speaking),
  play: async (context) => {
    await press("Join");
    await goTo(context as never, `/org/${ORG_ID}/c/${GENERAL_ID}`);
    await onPage(".call-mini .ac-rec-mark");
  },
});

const recordingCard = (patch: Partial<CallRecordingCard> = {}): CallRecordingCard => ({
  v: 1,
  recordingId: "rec-standup",
  callId: "call-standup",
  title: "Standup",
  by: { kind: "person", id: "u-walter", name: "Walter" },
  startedAt: at(-47),
  endedAt: at(-15),
  durationMs: 32 * 60_000 + 10_000,
  state: "ready",
  artifactId: "f-recording",
  size: 280_000_000,
  width: 1920,
  height: 1080,
  reason: null,
  ...patch,
});

const withRecording = (card: CallRecordingCard) => (s: FakeState) => {
  s.voiceCalls = fakeVoiceCalls();
  s.messages.push({
    id: "m-recording",
    channelId: ENG_ID,
    threadId: null,
    author: { type: "agent", id: ATLAS_ID },
    body: "Call recording: Standup",
    mentionedAgentIds: [],
    agentRunId: null,
    meta: { bodyCode: "call_recording", bodyParams: { name: "Standup" }, callRecording: card },
    createdAt: at(-14),
  } as Message);
  return s;
};

const recordingShown = async () => void (await onPage(".call-recording"));

/** The recording's card, saved: the video in its 16:9 box, who recorded it and for how long, Download and Open. */
export const RecordingReady: StoryObj = {
  ...screen(ENG, { state: withRecording(recordingCard()), play: recordingShown }),
  tags: ["phone-widths"],
};

/** The moment it stops: the card is there at once, saving, its box already the video's size. */
export const RecordingSaving: StoryObj = screen(ENG, {
  state: withRecording(recordingCard({ state: "processing", artifactId: null, endedAt: new Date().toISOString() })),
  play: recordingShown,
});

/** It couldn't be saved: the card says why, in the same box. */
export const RecordingFailed: StoryObj = screen(ENG, {
  state: withRecording(recordingCard({ state: "failed", artifactId: null, reason: "upload" })),
  play: recordingShown,
});

/** The recap of a recorded call: one line per recording, with Watch. */
export const RecapRecorded: StoryObj = screen(ENG, {
  state: (s) => {
    withRecap("posted")(s);
    const card = s.messages.find((m) => m.id === "m-recap")?.meta?.callRecap as CallRecapCard | undefined;
    if (card)
      card.recordings = [
        { recordingId: "rec-standup", messageId: "m-recording", artifactId: "f-recording", durationMs: 1_930_000 },
      ];
    return s;
  },
  play: recapShown,
});

/** The recap of a Google Meet where somebody Lodi didn't recognise was refused: connect Google, for who it may have been. */
export const RecapConnectGoogle: StoryObj = {
  ...screen(ENG, {
    state: (s) => {
      withRecap("posted")(s);
      const card = s.messages.find((m) => m.id === "m-recap")?.meta?.callRecap as CallRecapCard | undefined;
      if (card) {
        Object.assign(card, { outside: true, endedAt: new Date().toISOString() });
        s.meetingGoogleOn = { [card.callId]: "recap" };
      }
      s.meetingGoogle = { available: true, signsIn: false, email: null, offer: true };
      return s;
    },
    play: recapShown,
  }),
  tags: ["phone-widths"],
};

/**
 * The voice panel at the sidebar's foot, out of a call: the person, then the microphone (muted here, in red) and the
 * sound, each with its chevron, then Settings. On a phone, with the drawer open.
 */
export const VoicePanel: StoryObj = screen(ENG, {
  state: (s) => {
    localStorage.setItem(CALL_AUDIO_KEY, JSON.stringify({ mic: false }));
    return standup()(s);
  },
  play: openNav,
});

/** In the call, the microphone's chevron: its devices, the system's first. */
export const VoicePanelDevices: StoryObj = screen(ENG, {
  state: standup(),
  play: async (context) => {
    await joinAwayWithDrawer(context);
    await openMenu("Microphone options");
  },
});

/** Joining: Connecting… over the person, its bars unlit, the camera and the screen waiting. */
export const VoicePanelConnecting: StoryObj = screen(ENG, {
  state: standup({ hang: true }),
  play: joinAwayWithDrawer,
});

/** In the call: Connected with three bars (42 ms round trip), the channel's name that opens it, Leave, the camera and the
 * screen; "In a call" under the person's name. */
export const VoicePanelConnected: StoryObj = screen(ENG, {
  state: standup(speaking),
  play: joinAwayWithDrawer,
});

/** Deafened in the call: the headphones and the microphone struck through in red; a slow connection's two bars. */
export const VoicePanelDeafened: StoryObj = screen(ENG, {
  state: standup({ ...speaking, rtt: 220 }),
  play: async (context) => {
    await joinAwayWithDrawer(context);
    await press("Mute what you hear");
  },
});

/** Worst case: a long name beside the controls (cut, said whole in its tip) and a long channel name, wrapped in the call's card. */
export const VoicePanelLongNames: StoryObj = screen(ENG, {
  state: (s) => {
    if (s.me) s.me.user = { ...s.me.user, name: "Maximiliana Bartholomew-Featherstonehaugh dos Santos" };
    const eng = s.channels.find((c) => c.id === ENG_ID);
    if (eng) eng.name = "engineering-platform-reliability-and-incident-review";
    return standup(speaking)(s);
  },
  play: joinAwayWithDrawer,
});
