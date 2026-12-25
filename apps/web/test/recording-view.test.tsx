import { afterEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import { type CallView, createRecorderClient, type RecorderSession } from "@agenteschat/client";
import type { CallMember } from "@agenteschat/client/lib/call-store";
// @ts-expect-error @babel/core ships no types
import { transformSync } from "@babel/core";
import { environmentManager } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { reactCompilerPreset } from "@vitejs/plugin-react";
import type { ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { CallMediaContext, type ConnectCallMedia } from "@/calls/media";
import { createI18n } from "@/i18n";
import { RecordingViewRoot, recorderApi, recorderQueryClient, seedRecorderSession } from "@/recorder/RecordingView";
import { screen, settle } from "./render";

/** noVNC, connected when the test says: only its picture matters to the film. */
class FakeRfb {
  static connect = () => {};
  readonly canvas = document.createElement("canvas");
  constructor(el: HTMLElement) {
    this.canvas.toDataURL = () => "data:image/jpeg;base64,AAAA";
    el.appendChild(this.canvas);
  }
  addEventListener(type: string, listener: (e: object) => void) {
    if (type === "connect") FakeRfb.connect = () => listener({});
  }
  disconnect() {
    this.canvas.remove();
  }
}
mock.module("@novnc/novnc", () => ({ default: FakeRfb }));

const server = environmentManager.isServer();
afterEach(() => {
  cleanup();
  environmentManager.setIsServer(() => server);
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

// The recorder's page is 720 tall (its `#root` fills it): a stage left to the content's height has no room for a
// shared screen's main tile, which takes only the room it is given.
const Page = ({ children }: { children: ReactNode }) => <div style={{ height: 720 }}>{children}</div>;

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
        { wrapper: Page },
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
      expect(view?.querySelector(".call-tile-slot[data-main]")?.textContent).toBe("Bo ExampleSharing their screen");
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

  test("cameras and screens drawn before the media connected still show once it does", async () => {
    const attached: string[] = [];
    const connect: ConnectCallMedia = async (_join, options) => {
      // A room event brings the members while the media is still connecting: their tiles draw first.
      options.on.members(members);
      await new Promise((r) => setTimeout(r, 30));
      return {
        setMic: async () => {},
        setCamera: async () => {},
        setScreen: async () => {},
        setBackground: async () => {},
        previewCamera: async () => () => {},
        setCameraDevice: async () => {},
        attachVideo: (identity, source) => {
          attached.push(`${identity} ${source}`);
          return () => {};
        },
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
      { wrapper: Page },
    );
    await settle(8);
    await act(() => new Promise((r) => setTimeout(r, 80)));
    expect(attached.sort()).toEqual(["u:u-ana camera", "u:u-bo screen"]);
  });

  test("a guest brought into a direct call while it is filmed has their name from the first ring", async () => {
    const connect: ConnectCallMedia = async (_join, options) => {
      queueMicrotask(() => options.on.members(members.slice(0, 2)));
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
    let happens = (_event: { type: string }) => {};
    const client = {
      ...createRecorderClient("secret", async () => new Response("{}")),
      events: async (listener: typeof happens) => {
        happens = listener;
      },
    };
    const direct: CallView = { ...call, id: "call-dm", kind: "dm", participants: call.participants.slice(0, 2) };
    const ringing: CallView = {
      ...direct,
      participants: [
        ...direct.participants,
        { kind: "person", id: "u-caio", state: "ringing", voice: null, guest: true },
        // Gone and no longer of the workspace: no answer names them, and none is asked for.
        { kind: "person", id: "u-gone", state: "left", voice: null },
      ],
    };
    const queryClient = recorderQueryClient();
    const api = recorderApi(client);
    let asked = 0;
    // The server's answer, seeded and drawn as the page's boot does.
    const again = () => {
      asked += 1;
      const guest = { id: "u-caio", name: "Caio Example", image: null };
      queueMicrotask(() => page.rerender(film({ ...session, call: ringing, people: [...people, guest] })));
    };
    const film = (s: RecorderSession) => {
      seedRecorderSession(queryClient, api, s);
      return (
        <I18nextProvider i18n={createI18n("en")}>
          <CallMediaContext.Provider value={connect}>
            <RecordingViewRoot session={s} client={client} api={api} queryClient={queryClient} onSession={again} />
          </CallMediaContext.Provider>
        </I18nextProvider>
      );
    };
    const page = render(film({ ...session, call: direct }), { wrapper: Page });
    await settle(8);
    await act(async () => happens({ type: "call.updated", call: ringing } as never));
    await settle(8);
    const tile = document.querySelector('[data-call-identity="u:u-caio"]');
    expect(tile?.textContent).toContain("Caio Example");
    await act(async () => happens({ type: "call.updated", call: ringing } as never));
    expect(asked).toBe(1);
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
        { wrapper: Page },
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

  test("an agent sharing its computer is filmed showing it, through the recording's own grant", async () => {
    const sharing = members.map((m) =>
      m.identity === `a:${agents[2]?.id}`
        ? { ...m, screenOn: true }
        : m.kind === "person"
          ? { ...m, cameraOn: false, screenOn: false }
          : m,
    );
    let says: Parameters<ConnectCallMedia>[1]["on"]["caption"] = () => {};
    let room: Parameters<ConnectCallMedia>[1]["on"]["members"] = () => {};
    const connect: ConnectCallMedia = async (_join, options) => {
      queueMicrotask(() => options.on.members(sharing));
      room = options.on.members;
      says = options.on.caption;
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
    // The query library loaded before this file's DOM and took it for a server, where nothing is asked again by itself.
    environmentManager.setIsServer(() => false);
    const asked: string[] = [];
    const running = {
      available: true,
      reason: null as string | null,
      detail: null,
      running: true,
      startedAt: null,
      controllerUserId: null,
      handoff: null,
      viewers: 0,
      canControl: false,
      held: false,
      browserOnDesktop: true,
    };
    const client = createRecorderClient("secret", async (url) => {
      asked.push(url);
      if (url.startsWith("/api/recorder/v1/desktop/")) return new Response(JSON.stringify(running), { status: 200 });
      return new Response(new ReadableStream({ start: () => {} }), { status: 200 });
    });
    const sockets: string[] = [];
    let socket = new EventTarget();
    let happens = (_event: { type: string }) => {};
    const filming = {
      ...client,
      events: async (listener: typeof happens) => {
        happens = listener;
      },
      socket: (url: string) => {
        sockets.push(url);
        socket = new EventTarget();
        return socket as unknown as ReturnType<typeof client.socket>;
      },
    };
    const queryClient = recorderQueryClient();
    const api = recorderApi(client);
    seedRecorderSession(queryClient, api, session);
    render(
      <I18nextProvider i18n={createI18n("en")}>
        <CallMediaContext.Provider value={connect}>
          <RecordingViewRoot
            session={session}
            client={filming}
            api={api}
            queryClient={queryClient}
            onSession={() => {}}
          />
        </CallMediaContext.Provider>
      </I18nextProvider>,
      { wrapper: Page },
    );
    await settle(8);
    await act(() => new Promise((r) => setTimeout(r, 100)));
    const view = document.querySelector("[data-recording-view]");
    expect(document.querySelectorAll("[data-call-identity]")).toHaveLength(5);
    // Its picture isn't up yet: no main place, and the call's name over the tiles.
    expect(view?.querySelector(".call-tile-slot[data-main]")).toBeNull();
    expect(view?.querySelector("[data-beside]")).toBeNull();
    expect(view?.querySelector(".call-agent-screen")).not.toBeNull();
    expect(asked).toContain(`/api/recorder/v1/desktop/${agents[2]?.id}`);
    expect(asked.every((url) => url.startsWith("/api/recorder/v1/"))).toBe(true);
    expect(sockets).toHaveLength(1);
    expect(sockets[0]).toContain("/api/desktop?");
    expect(sockets[0]).toContain(`agentId=${agents[2]?.id}`);
    expect(sockets[0]).toContain("mode=watch");
    // A person of the call takes control of it: the film shows who, where they point and each click.
    const [person, agent] = [session.people[0], agents[2]];
    const participants = session.call.participants.map((p) =>
      p.id === agent?.id ? { ...p, controlledBy: person?.id } : p,
    );
    await act(async () => FakeRfb.connect());
    // Up, it has the film's height: the name, the people and the captions stand beside it.
    expect(view?.querySelector(".call-tile-slot[data-main]")?.getAttribute("data-call-identity")).toBe(
      `a:${agents[2]?.id}`,
    );
    expect(view?.querySelector(".call-stage")?.getAttribute("data-beside")).toBe("");
    expect(view?.querySelector(".call-stage[data-beside] + .rec-view__head")?.textContent).toContain("standup");
    // The newest caption first in the page, for its box to fill from the foot and drop whole ones past its top.
    await act(async () => {
      for (const n of [1, 2, 3]) says({ id: `c${n}`, speaker: "u:u-ana", text: `Line ${n}`, final: true, lang: "en" });
    });
    expect([...(view?.querySelectorAll(".call-captions__words") ?? [])].map((l) => l.textContent)).toEqual([
      "Ana Example Line 3",
      "Ana Example Line 2",
      "Ana Example Line 1",
    ]);
    await act(async () => happens({ type: "call.updated", call: { ...session.call, participants } } as never));
    await settle(4);
    await act(async () =>
      happens({
        type: "call.desktop.pointer",
        callId: session.call.id,
        agentId: agent?.id,
        userId: person?.id,
        // The server chose the place it films, whatever seat this page would have read.
        shared: true,
        x: 0.5,
        y: 0.5,
        act: "click",
      } as never),
    );
    expect(view?.querySelector(".call-tile-slot[data-main] .ac-call-tile__control")?.textContent).toBe(
      `${person?.name} is in control`,
    );
    expect(view?.querySelector(".lf-cur__tag")?.textContent).toBe(person?.name);
    expect(view?.querySelector(".brw-cur-ring")).not.toBeNull();
    expect(view?.querySelector(".call-tile-slot[data-main] button")).toBeNull();

    // The agent turns to work that isn't the call's: its face, until seconds after that ends.
    const main = () => view?.querySelector(".call-tile-slot[data-main]");
    Object.assign(running, { available: false, reason: "busy_elsewhere" });
    await act(async () => {
      socket.dispatchEvent(Object.assign(new Event("close"), { code: 4403, reason: "not_shown" }));
    });
    await settle(8);
    expect(main()).toBeNull();
    expect(sockets).toHaveLength(1);
    Object.assign(running, { available: true, reason: null });
    await waitFor(() => expect(sockets).toHaveLength(2), { timeout: 8_000 });
    await act(async () => FakeRfb.connect());
    expect(main()).not.toBeNull();

    // Shared again later, it opens on nothing it showed before: that picture may be of what the film may not show now.
    await act(async () => room(sharing.map((m) => ({ ...m, screenOn: false }))));
    await act(async () => room(sharing));
    await settle(8);
    expect(view?.querySelector(".call-agent-screen .dsk")?.getAttribute("data-state")).toBe("connecting");
    expect(view?.querySelector(".dsk-still")).toBeNull();
  }, 20_000);
});
