import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type CallView, createRecorderClient, type RecorderSession } from "@agenteschat/client";
import type { CallMember } from "@agenteschat/client/lib/call-store";
// @ts-expect-error @babel/core ships no types
import { transformSync } from "@babel/core";
import { act, cleanup, render } from "@testing-library/react";
import { reactCompilerPreset } from "@vitejs/plugin-react";
import { I18nextProvider } from "react-i18next";
import { CallMediaContext, type ConnectCallMedia } from "@/calls/media";
import { createI18n } from "@/i18n";
import { RecordingViewRoot, recorderApi, recorderQueryClient, seedRecorderSession } from "@/recorder/RecordingView";
import { screen, settle } from "./render";

afterEach(() => {
  cleanup();
  delete window.__agentesRecorder;
});

const ORG = "00000000-0000-4000-8000-000000000001";
const CHANNEL = "00000000-0000-4000-8000-0000000000c2";
const people = [
  { id: "u-ana", name: "Ana Example", image: null },
  { id: "u-bo", name: "Bo Example", image: null },
];
const SCENES = ["attic", "lounge", null];
const agents = ["Ada", "Atlas", "Iris"].map((name, i) => ({
  id: `00000000-0000-4000-8000-0000000000a${i + 1}`,
  name,
  handle: name.toLowerCase(),
  role: "Dev",
  appearance: { color: ["sky", "mint", "rose"][i] },
  cameraScene: SCENES[i],
}));

const call: CallView = {
  id: "call-eng",
  channelId: CHANNEL,
  kind: "channel",
  state: "live",
  startedAt: "2026-12-15T10:00:00.000Z",
  endedAt: null,
  endReason: null,
  participants: [
    ...people.map((p) => ({ kind: "person" as const, id: p.id, state: "in" as const, voice: null })),
    ...agents.map((a) => ({ kind: "agent" as const, id: a.id, state: "in" as const, voice: "on" as const })),
  ],
  recording: { id: "rec-1", startedAt: "2026-12-15T10:05:00.000Z", state: "recording" },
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

/** The room: Ana on camera, Bo sharing a screen, three agents, Ada speaking; Ada and Atlas in their own rooms. */
const members: CallMember[] = [
  {
    identity: "u:u-ana",
    kind: "person",
    id: "u-ana",
    speaking: false,
    micOn: true,
    cameraOn: true,
    screenOn: false,
    activity: null,
    voice: null,
    hand: null,
    quiet: false,
  },
  {
    identity: "u:u-bo",
    kind: "person",
    id: "u-bo",
    speaking: false,
    micOn: false,
    cameraOn: false,
    screenOn: true,
    activity: null,
    voice: null,
    hand: null,
    quiet: false,
  },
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

/** A recorder file as the production build compiles it (vite.config.ts): TSX parsed as written, then the React Compiler. */
function built(file: string): string {
  const path = new URL(`../src/recorder/${file}`, import.meta.url).pathname;
  return transformSync(readFileSync(path, "utf8"), {
    filename: path,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ["typescript", "jsx"] },
    presets: [reactCompilerPreset().preset],
  })?.code;
}

describe("the recording view", () => {
  test("as built, the page seeds the people and agents before it draws them", () => {
    // The compiler drops a hook's side effect whose value is unused: the seeding lives in the boot, outside React.
    const view = built("RecordingView.tsx");
    const root = view.slice(view.indexOf("export function RecordingViewRoot(")).split("\n}\n")[0];
    expect(root).toContain("_c("); // compiled: its values sit in the compiler's memo cache
    expect(root).not.toContain("seedRecorderSession");
    expect(built("boot.tsx")).toMatch(/seedRecorderSession\(queryClient, api, s\);\s+view\.render\(/);
  });

  test("the call's real stage with no controls, the mark, every member, and no request outside the recorder's routes", async () => {
    const asked: string[] = [];
    const browserFetch = globalThis.fetch;
    const strays: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      strays.push(String(input));
      return new Response("{}");
    }) as typeof fetch;
    let joined: { identity?: unknown; join?: unknown } = {};
    const connect: ConnectCallMedia = async (join, options) => {
      joined = { identity: (options as { identity?: unknown }).identity, join };
      queueMicrotask(() => options.on.members(members));
      return {
        setMic: async () => {
          throw new Error("the recording view never publishes");
        },
        setCamera: async () => {},
        setScreen: async () => {},
        setBackground: async () => {},
        previewCamera: async () => () => {},
        setCameraDevice: async () => {},
        attachVideo: () => () => {},
        level: () => ({ current: 0.4 }),
        setVolume: () => {},
        setHand: async () => {},
        setAgentCamera: async () => {},
        disconnect: () => {},
      };
    };
    window.__agentesRecorder = { token: "secret" };
    const client = createRecorderClient("secret", async (url) => {
      asked.push(url);
      // The events stay open, saying nothing, for the whole test.
      return new Response(new ReadableStream({ start: () => {} }), { status: 200 });
    });
    const queryClient = recorderQueryClient();
    const api = recorderApi(client);
    seedRecorderSession(queryClient, api, session);
    try {
      render(
        <I18nextProvider i18n={createI18n("en")}>
          <CallMediaContext.Provider value={connect}>
            <RecordingViewRoot
              session={session}
              client={client}
              api={api}
              queryClient={queryClient}
              onSession={() => {}}
            />
          </CallMediaContext.Provider>
        </I18nextProvider>,
      );
      await settle(8);
      await act(() => new Promise((r) => setTimeout(r, 50)));
      const view = document.querySelector("[data-recording-view]");
      expect(view?.textContent).toContain("standup");
      // Every member on their tile, by their names; no tile is "You".
      expect(document.querySelectorAll("[data-call-identity]")).toHaveLength(5);
      for (const name of ["Ana Example", "Bo Example", "Ada", "Atlas", "Iris"])
        expect(view?.textContent).toContain(name);
      expect(view?.textContent).not.toContain("You");
      expect(view?.textContent).not.toContain("Person");
      // Each agent with its camera on in its own room.
      const rooms = [...document.querySelectorAll('[aria-label*="\'s camera: "]')].map((el) =>
        el.getAttribute("aria-label"),
      );
      expect(rooms).toHaveLength(2);
      expect(rooms[0]).toStartWith("Ada's camera: ");
      expect(rooms[1]).toStartWith("Atlas's camera: ");
      expect(rooms[0]?.split(": ")[1]).not.toBe(rooms[1]?.split(": ")[1]);
      expect(view?.textContent).toContain("Bo Example is sharing the screen");
      // The recording mark, as everyone in the call sees it.
      expect(view?.querySelector(".ac-rec-mark")?.textContent).toContain("Recording");
      // Nothing to press.
      expect(screen().queryAllByRole("button")).toHaveLength(0);
      // Joined as the recorder, through the media options every backend reads.
      expect(joined.identity).toBe("r:rec-1");
      expect(window.__agentesRecorder?.ready).toBe(true);
      expect(asked.every((url) => url.startsWith("/api/recorder/v1/"))).toBe(true);
      expect(asked).toContain("/api/recorder/v1/events");
      expect(strays).toEqual([]);
    } finally {
      globalThis.fetch = browserFetch;
    }
  });

  test("a tile that fails to draw never blanks the film", async () => {
    let disconnected = 0;
    const connect: ConnectCallMedia = async (_join, options) => {
      queueMicrotask(() => options.on.members(members));
      return {
        setMic: async () => {},
        setCamera: async () => {},
        setScreen: async () => {},
        setBackground: async () => {},
        previewCamera: async () => () => {},
        setCameraDevice: async () => {},
        // Ana's camera: a tile whose drawing throws.
        attachVideo: () => {
          throw new Error("a tile that fails to draw");
        },
        level: () => ({ current: 0 }),
        setVolume: () => {},
        setHand: async () => {},
        setAgentCamera: async () => {},
        disconnect: () => {
          disconnected += 1;
        },
      };
    };
    window.__agentesRecorder = { token: "secret" };
    const client = createRecorderClient(
      "secret",
      async () => new Response(new ReadableStream({ start: () => {} }), { status: 200 }),
    );
    const queryClient = recorderQueryClient();
    const api = recorderApi(client);
    seedRecorderSession(queryClient, api, session);
    const quiet = console.error;
    console.error = () => {};
    try {
      render(
        <I18nextProvider i18n={createI18n("en")}>
          <CallMediaContext.Provider value={connect}>
            <RecordingViewRoot
              session={session}
              client={client}
              api={api}
              queryClient={queryClient}
              onSession={() => {}}
            />
          </CallMediaContext.Provider>
        </I18nextProvider>,
      );
      await settle(8);
      await act(() => new Promise((r) => setTimeout(r, 50)));
    } finally {
      console.error = quiet;
    }
    // The page and its media stay: the film keeps the call's name and sound.
    expect(document.querySelector("[data-recording-view]")?.textContent).toContain("standup");
    expect(disconnected).toBe(0);
  });

  test("an agent sharing its computer is filmed as its face with its chip", async () => {
    const sharing = members.map((m) =>
      m.identity === `a:${agents[2]?.id}`
        ? { ...m, screenOn: true }
        : m.kind === "person"
          ? { ...m, cameraOn: false, screenOn: false }
          : m,
    );
    const connect: ConnectCallMedia = async (_join, options) => {
      queueMicrotask(() => options.on.members(sharing));
      return {
        setMic: async () => {},
        setCamera: async () => {},
        setScreen: async () => {},
        setBackground: async () => {},
        previewCamera: async () => () => {},
        setCameraDevice: async () => {},
        attachVideo: () => () => {},
        level: () => ({ current: 0 }),
        setVolume: () => {},
        setHand: async () => {},
        setAgentCamera: async () => {},
        disconnect: () => {},
      };
    };
    window.__agentesRecorder = { token: "secret" };
    const client = createRecorderClient(
      "secret",
      async () => new Response(new ReadableStream({ start: () => {} }), { status: 200 }),
    );
    const queryClient = recorderQueryClient();
    const api = recorderApi(client);
    seedRecorderSession(queryClient, api, session);
    render(
      <I18nextProvider i18n={createI18n("en")}>
        <CallMediaContext.Provider value={connect}>
          <RecordingViewRoot
            session={session}
            client={client}
            api={api}
            queryClient={queryClient}
            onSession={() => {}}
          />
        </CallMediaContext.Provider>
      </I18nextProvider>,
    );
    await settle(8);
    await act(() => new Promise((r) => setTimeout(r, 50)));
    const view = document.querySelector("[data-recording-view]");
    expect(document.querySelectorAll("[data-call-identity]")).toHaveLength(5);
    expect(view?.textContent).toContain("Iris is sharing the screen");
    expect(view?.querySelector(".call-agent-screen")).toBeNull();
  });
});
