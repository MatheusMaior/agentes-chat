import { type CallView, createRecorderClient, type RecorderSession } from "@agenteschat/client";
import type { Caption } from "@agenteschat/client/lib/call-faces";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { I18nextProvider } from "react-i18next";
import { CallMediaContext, type ConnectCallMedia } from "@/calls/media";
import { loadI18n } from "@/i18n";
import { RecordingViewRoot, recorderApi, recorderQueryClient, seedRecorderSession } from "@/recorder/RecordingView";
import { NOW } from "../app";
import { onPage } from "../plays";

const meta = {
  title: "Web/Calls/Recording view",
  // The recorder films a 1280 by 720 page: one size, in each theme.
  tags: ["fixed-size"],
  parameters: { layout: "fullscreen", covers: { files: ["recorder/RecordingView.tsx", "recorder/boot.tsx"] } },
} satisfies Meta;
export default meta;

const ORG = "00000000-0000-4000-8000-000000000001";
const CHANNEL = "00000000-0000-4000-8000-0000000000c2";
// The capture's clock stands at the fake workspace's NOW: the call began 12 minutes before, its recording 8.
const STARTED = new Date(NOW.getTime() - 12 * 60_000 - 4_000).toISOString();
const RECORDING_FROM = new Date(NOW.getTime() - 8 * 60_000 - 31_000).toISOString();
const people = [
  { id: "u-ana", name: "Ana Example", image: null },
  { id: "u-bo", name: "Bo Example", image: null },
];
const agents = [
  {
    id: "00000000-0000-4000-8000-0000000000a1",
    name: "Ada",
    handle: "ada",
    role: "Dev",
    appearance: { color: "sky" },
    cameraScene: "attic",
  },
  {
    id: "00000000-0000-4000-8000-0000000000a2",
    name: "Atlas",
    handle: "atlas",
    role: "Ops",
    appearance: { color: "mint" },
    cameraScene: "lounge",
  },
  {
    id: "00000000-0000-4000-8000-0000000000a3",
    name: "Iris",
    handle: "iris",
    role: "QA",
    appearance: { color: "rose" },
  },
];

const call: CallView = {
  id: "call-standup",
  channelId: CHANNEL,
  kind: "channel",
  state: "live",
  startedAt: STARTED,
  endedAt: null,
  endReason: null,
  participants: [
    ...people.map((p) => ({ kind: "person" as const, id: p.id, state: "in" as const, voice: null })),
    ...agents.map((a) => ({ kind: "agent" as const, id: a.id, state: "in" as const, voice: "on" as const })),
  ],
  recording: { id: "rec-1", startedAt: RECORDING_FROM, state: "recording" },
};

const session: RecorderSession = {
  recordingId: "rec-1",
  orgId: ORG,
  locale: "en",
  theme: "dark",
  captions: true,
  call,
  channel: { id: CHANNEL, kind: "channel", title: "standup" },
  people,
  agents,
  join: { kind: "sfu", iceServers: [], expiresAt: "2026-12-15T13:00:00.000Z" },
};

const person = (id: string, on: Partial<CallMember>): CallMember => ({
  identity: `u:${id}`,
  kind: "person",
  id,
  speaking: false,
  micOn: true,
  cameraOn: false,
  screenOn: false,
  activity: null,
  voice: null,
  hand: null,
  quiet: false,
  ...on,
});

/** Ana on camera, Bo sharing a screen, Ada speaking and Atlas thinking in their own rooms, Iris listening. */
const members: CallMember[] = [
  person("u-ana", { cameraOn: true }),
  person("u-bo", { screenOn: true, micOn: false }),
  ...agents.map<CallMember>((a, i) => ({
    identity: `a:${a.id}`,
    kind: "agent",
    id: a.id,
    speaking: i === 0,
    micOn: true,
    cameraOn: i < 2,
    screenOn: false,
    activity: i === 0 ? "speaking" : i === 1 ? "thinking" : "listening",
    voice: "on",
    hand: null,
    quiet: false,
  })),
];

const captions: Caption[] = [
  { id: "c1", speaker: "u:u-ana", text: "Ada, where are we on the deploy?", final: true, lang: "en" },
  {
    id: "c2",
    speaker: `a:${agents[0]?.id}`,
    text: "It went out at ten. Error rates are flat.",
    final: false,
    lang: "en",
  },
];

/** The room as media gives it, still: no picture in a camera or a screen here, the tiles say whose they are. */
const media: ConnectCallMedia = async (_join, { on }) => {
  queueMicrotask(() => {
    on.members(members);
    for (const c of captions) on.caption(c);
  });
  return {
    setMic: async () => {},
    setCamera: async () => {},
    setScreen: async () => {},
    setBackground: async () => {},
    previewCamera: async () => () => {},
    setCameraDevice: async () => {},
    attachVideo: () => () => {},
    level: () => ({ current: 0.35 }),
    setVolume: () => {},
    setHand: async () => {},
    setAgentCamera: async () => {},
    disconnect: () => {},
  };
};

/** Answers the recorder's routes only: its events stay open and quiet. */
const client = createRecorderClient("recorder", async () => new Response(new ReadableStream(), { status: 200 }));

/**
 * What the recording films: the call's real stage with no controls, two people (a camera, a screen) and three agents
 * on their skies, captions, the recording mark, the call's name and clock. The catalog pictures it in both themes.
 */
export const RecordingView: StoryObj = {
  // Seeded as the page's boot does, before the view draws.
  loaders: [
    async () => {
      const queryClient = recorderQueryClient();
      const api = recorderApi(client);
      seedRecorderSession(queryClient, api, session);
      return { i18n: await loadI18n("en"), queryClient, api };
    },
  ],
  render: (_args, { loaded }) => (
    <div style={{ width: 1280, height: 720, overflow: "hidden" }}>
      <I18nextProvider i18n={loaded.i18n}>
        <CallMediaContext.Provider value={media}>
          <RecordingViewRoot
            session={session}
            client={client}
            api={loaded.api}
            queryClient={loaded.queryClient}
            onSession={() => {}}
          />
        </CallMediaContext.Provider>
      </I18nextProvider>
    </div>
  ),
  play: async () => void (await onPage("[data-recording-view] .ac-rec-mark")),
};
