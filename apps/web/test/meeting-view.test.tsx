import { afterEach, describe, expect, mock, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  type Artifact,
  type CallMeetingCard,
  closeAllLiveRooms,
  createMeetingClient,
  DESKTOP_CLOSE,
  type MeetingSession,
} from "@agenteschat/client";
import type { CallMember } from "@agenteschat/client/lib/call-store";
import { FakeLiveServer } from "@agenteschat/client/live/testing";
import { agentClientId, SYSTEM, spreadsheetFromData } from "@agenteschat/live";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { I18nextProvider } from "react-i18next";
import { type CallMedia, CallMediaContext, type CallMediaOptions, type ConnectCallMedia } from "@/calls/media";
import { createI18n } from "@/i18n";
import { onMeetingView } from "@/meeting/handle";
import { MeetingCamera, TALK_ENDS_MS } from "@/meeting/MeetingCamera";
import { MeetingStageRoot } from "@/meeting/MeetingStage";
import { settle } from "./render";

mock.module("@novnc/novnc", () => ({
  default: class extends EventTarget {
    disconnect() {}
  },
}));

/** The two pages an outside meeting's guest films: its agent's face, and what the meeting is shown. */

afterEach(() => {
  cleanup();
  closeAllLiveRooms();
  delete window.__agentesMeeting;
  window.history.replaceState(null, "", "/");
});

const ORG = "00000000-0000-4000-8000-000000000001";
const LODI = "00000000-0000-4000-8000-0000000000a1";
const NORA = "00000000-0000-4000-8000-0000000000a2";
const FILE = "00000000-0000-4000-8000-0000000000f1";
const ME = "u:meet_m1";

const card = (shown: CallMeetingCard["shown"] = null): CallMeetingCard => ({
  v: 1,
  meetingId: "m1",
  callId: "c1",
  agentId: LODI,
  byUserId: "u1",
  platform: "meet",
  state: "in",
  reason: null,
  shown,
  asks: [],
  startedAt: "2026-12-22T10:00:00.000Z",
  stateAt: "2026-12-22T10:01:00.000Z",
  joinedAt: "2026-12-22T10:01:00.000Z",
  endedAt: null,
  againUntil: null,
});
const session = (shown: CallMeetingCard["shown"] = null): MeetingSession => ({
  orgId: ORG,
  identity: ME,
  meeting: card(shown),
  locale: "en",
  agent: { id: LODI, name: "Lodi", appearance: { color: "sky" }, camera: { scene: "attic" } },
  join: { kind: "sfu", iceServers: [], expiresAt: "2026-12-22T13:00:00.000Z" },
});

const member = (identity: string, over: Partial<CallMember> = {}): CallMember => ({
  identity,
  kind: identity.startsWith("a:") ? "agent" : "person",
  id: identity.slice(2),
  speaking: false,
  micOn: true,
  cameraOn: true,
  screenOn: false,
  activity: null,
  voice: null,
  hand: null,
  quiet: false,
  ...over,
});

/** The meeting's routes: `events` stays open for `say`, `over` refuses its token from then on. */
function server(files: (url: string) => Response | null = () => null) {
  const asked: string[] = [];
  let stream: ReadableStreamDefaultController<Uint8Array> | null = null;
  const state = { over: false };
  const client = createMeetingClient("secret", async (url) => {
    asked.push(url);
    if (state.over) return Response.json({ error: { code: "meeting.token" } }, { status: 401 });
    if (url === "/api/meeting/v1/session") return Response.json(session());
    if (url === "/api/meeting/v1/events")
      return new Response(
        new ReadableStream<Uint8Array>({
          start: (c) => {
            stream = c;
          },
        }),
        { status: 200 },
      );
    return files(url) ?? new Response("", { status: 404 });
  });
  return {
    client,
    asked,
    state,
    say: async (data: object) => {
      await act(async () => {
        stream?.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(data)}\n\n`));
        await new Promise((r) => setTimeout(r, 0));
      });
    },
  };
}

const page = (view: ReactNode) => render(<I18nextProvider i18n={createI18n("en")}>{view}</I18nextProvider>);
const frames = () => act(() => new Promise((r) => setTimeout(r, 60)));

describe("the page a meeting's guest opens", () => {
  test("only its own address, and only with the token the guest put there", () => {
    window.history.replaceState(null, "", "/meeting/m1?view=camera");
    expect(onMeetingView()).toBe(false);
    window.__agentesMeeting = { token: "secret", title: "Shown" };
    expect(onMeetingView()).toBe(true);
    window.history.replaceState(null, "", "/org/o1/meeting/");
    expect(onMeetingView()).toBe(false);
  });
});

describe("the camera", () => {
  /** Each join the page makes, with what it was given; `mic: false` is a join whose microphone didn't open. */
  function joins(mics: boolean[] = []) {
    const made: { options: CallMediaOptions; left: boolean }[] = [];
    const connect: ConnectCallMedia = async (_join, options) => {
      const one = { options, left: false };
      made.push(one);
      options.on.members([member(ME, { micOn: mics[made.length - 1] ?? true }), member(`a:${LODI}`)]);
      return {
        level: () => ({ current: 0 }),
        disconnect: () => {
          one.left = true;
        },
      } as unknown as CallMedia;
    };
    return { made, connect };
  }
  const camera = (connect: ConnectCallMedia, s: ReturnType<typeof server>) => {
    window.__agentesMeeting = { token: "secret", title: "Shown" };
    page(
      <CallMediaContext.Provider value={connect}>
        <MeetingCamera session={session()} client={s.client} />
      </CallMediaContext.Provider>,
    );
  };

  test("its face from the first frame, saying it is an AI, ready once the meeting's sound goes into the call as it is", async () => {
    const s = server();
    const { made, connect } = joins();
    let open = () => {};
    const gate = new Promise<void>((r) => {
      open = r;
    });
    camera(async (join, options) => {
      await gate;
      return connect(join, options);
    }, s);
    await frames();
    const view = document.querySelector('[data-meeting-view="camera"]');
    expect(view?.querySelector("canvas")?.getAttribute("aria-label")).toStartWith("Lodi's camera: ");
    expect(view?.textContent).toBe("Lodi · AI · listening");
    expect(window.__agentesMeeting?.ready).toBeUndefined();
    open();
    await waitFor(() => expect(window.__agentesMeeting?.ready).toBe(true));
    expect(made[0]?.options).toMatchObject({ identity: ME, callId: "c1", rawSound: true });
    // Its voice and face reach the media session from the meeting's own events.
    const heard: string[] = [];
    made[0]?.options.events((e) => heard.push(e.type));
    await s.say({ type: "call.room", callId: "c1", events: [] });
    expect(heard).toEqual(["call.room"]);
    expect(s.asked.every((url) => url.startsWith("/api/meeting/v1/"))).toBe(true);
  });

  test("a microphone that didn't open or a connection lost for good: the page takes its place in the call again", async () => {
    const s = server();
    const { made, connect } = joins([false]);
    camera(connect, s);
    await frames();
    expect(made[0]?.left).toBe(true);
    expect(window.__agentesMeeting?.ready).toBeUndefined();
    await waitFor(() => expect(made).toHaveLength(2), { timeout: 3000 });
    await frames();
    expect(window.__agentesMeeting?.ready).toBe(true);
    // The library's own reconnecting isn't a drop.
    await act(async () => made[1]?.options.on.status("reconnecting"));
    expect(made[1]?.left).toBe(false);
    await act(async () => made[1]?.options.on.status("gone"));
    await waitFor(() => expect(made).toHaveLength(3), { timeout: 3000 });
    expect(window.__agentesMeeting?.ended).toBeUndefined();
  });

  test("the guest's microphone and camera follow the agent: open while it answers, and only once asked", async () => {
    const s = server();
    const { made, connect } = joins();
    camera(connect, s);
    await frames();
    const guest = () => [window.__agentesMeeting?.talking ?? false, window.__agentesMeeting?.camera];
    const now = (over: Partial<CallMember> | null) =>
      act(async () => made[0]?.options.on.members([member(ME), ...(over ? [member(`a:${LODI}`, over)] : [])]));
    const later = () => act(() => new Promise((r) => setTimeout(r, TALK_ENDS_MS + 50)));

    await now({ cameraOn: false, activity: "listening" });
    await later();
    expect(guest()).toEqual([false, false]);
    // Before its first sound, and until its last one has played.
    await now({ cameraOn: false, activity: "thinking" });
    expect(guest()).toEqual([true, false]);
    await now({ cameraOn: false, activity: "listening", speaking: true });
    await later();
    expect(guest()).toEqual([true, false]);
    await now({ cameraOn: true, activity: "listening" });
    expect(guest()).toEqual([true, true]);
    await later();
    expect(guest()).toEqual([false, true]);
    // A pause between two sentences never closes it.
    await now({ activity: "speaking" });
    await now({ activity: "listening" });
    await now({ activity: "speaking" });
    await later();
    expect(guest()).toEqual([true, true]);
    // Gone from the call, or the call lost, in the middle of a word.
    await now(null);
    await later();
    expect(guest()).toEqual([false, true]);
    await now({ activity: "speaking" });
    await act(async () => made[0]?.options.on.status("gone"));
    await later();
    expect(guest()).toEqual([false, true]);
  });

  test("the meeting over, or its token refused: the guest is told to leave and the voice stops", async () => {
    const s = server();
    const { made, connect } = joins();
    camera(connect, s);
    await frames();
    await s.say({ type: "ended" });
    await waitFor(() => expect(window.__agentesMeeting?.ended).toBe(true));
    expect(made[0]?.left).toBe(true);
    cleanup();

    const refused = server();
    refused.state.over = true;
    camera(joins().connect, refused);
    await waitFor(() => expect(window.__agentesMeeting?.ended).toBe(true));
  });
});

describe("the stage", () => {
  /** An agent's screen on its way: its socket never opens. */
  const sockets: EventTarget[] = [];
  const opening = () => {
    const socket = Object.assign(new EventTarget(), { readyState: 0, send() {}, close() {} });
    sockets.push(socket);
    return socket as never;
  };
  async function stage() {
    const live = new FakeLiveServer();
    live.addFile(FILE, { kind: "spreadsheet", mode: "view" });
    live.edit(FILE, (doc) =>
      spreadsheetFromData(
        doc,
        { sheets: [{ name: "Sheet 1", rows: 5, cols: 3, cells: [{ r: 0, c: 0, v: "Total" }] }] },
        SYSTEM,
      ),
    );
    const artifact = { id: FILE, kind: "spreadsheet", title: "Plan", version: 1, canEdit: false } as Partial<Artifact>;
    const s = server((url) => {
      const file = `/api/meeting/v1/files/${FILE}`;
      if (url === file) return Response.json(artifact);
      if (url === `${file}/live`) return Response.json(live.state(FILE));
      if (url === `${file}/fonts`) return Response.json({ fonts: [] });
      if (url.startsWith(`/api/meeting/v1/desktop/${NORA}`)) return Response.json(screen);
      if (url === `/api/meeting/v1/agents/${NORA}`) return Response.json({ id: NORA, name: "Nora" });
      return null;
    });
    window.__agentesMeeting = { token: "secret", title: "Shown" };
    // The agent's screen as the server says it is now.
    const screen = { available: false, reason: "busy_elsewhere", running: true, held: false, controllerUserId: null };
    page(<MeetingStageRoot session={session()} client={{ ...s.client, socket: live.socketFactory(opening) }} />);
    await settle(4);
    const show = (shown: CallMeetingCard["shown"]) => s.say({ type: "meeting.changed", meeting: card(shown) });
    const view = document.querySelector<HTMLElement>('[data-meeting-view="stage"]');
    if (!view) throw new Error("no stage");
    return { ...s, live, view, show, screen };
  }

  test("a file shown fills the page under its title and who works in it, with nothing to press, until it stops", async () => {
    const s = await stage();
    expect(s.view.childElementCount).toBe(0);
    expect(window.__agentesMeeting?.showing).toBe(false);

    await s.show({ kind: "file", id: FILE });
    await waitFor(
      async () => {
        await act(() => s.live.settle());
        expect(s.view.textContent).toContain("Total");
      },
      { timeout: 4000 },
    );
    await frames();
    expect(window.__agentesMeeting?.showing).toBe(true);
    expect(s.view.querySelector("header")?.textContent).toBe("Plan");
    expect(s.view.querySelectorAll("header button, .lf-island")).toHaveLength(0);

    // An agent comes to change it: named from the meeting's own route, which nobody asked before.
    await act(async () => {
      s.live.setPeer(FILE, agentClientId("run-1", NORA), { user: { kind: "agent", id: NORA }, mode: "editing" });
      await s.live.settle();
    });
    await waitFor(() => expect(s.view.querySelector("header")?.textContent).toBe("PlanNora is editing"));

    await s.show(null);
    await frames();
    expect(s.view.childElementCount).toBe(0);
    expect(window.__agentesMeeting?.showing).toBe(false);
    expect(window.__agentesMeeting?.ended).toBeUndefined();
    expect(s.asked.every((url) => url.startsWith("/api/meeting/v1/"))).toBe(true);

    await s.say({ type: "ended" });
    await waitFor(() => expect(window.__agentesMeeting?.ended).toBe(true));
  });

  test("an agent's screen is covered, saying so, while it works on something else, and is its live view otherwise", async () => {
    const s = await stage();
    const shown = { kind: "screen", id: NORA } as const;
    await s.show(shown);
    await waitFor(() => expect(s.view.textContent).toBe("Nora's screenNora is busy with something else"));
    await frames();
    // Still shared: what people there see is the window saying it, not a share that comes and goes.
    expect(window.__agentesMeeting?.showing).toBe(true);
    expect(s.view.querySelector(".call-agent-screen")).toBeNull();

    await s.show(null);
    Object.assign(s.screen, { available: true, reason: null });
    await s.show(shown);
    await waitFor(() => expect(s.view.querySelector(".call-agent-screen")).not.toBeNull());
    expect(s.view.textContent).not.toContain("busy");
  });

  test("a screen closed for a moment in someone's hands, over before the page could ask why, opens again by itself", async () => {
    const { setTimeout: real } = globalThis;
    globalThis.setTimeout = ((run: () => void, ms?: number) => real(run, ms === 5000 ? 40 : ms)) as typeof setTimeout;
    try {
      const s = await stage();
      Object.assign(s.screen, { available: true, reason: null });
      sockets.length = 0;
      await s.show({ kind: "screen", id: NORA });
      await waitFor(() => expect(sockets).toHaveLength(1));
      await act(async () => {
        sockets[0]?.dispatchEvent(
          new CloseEvent("close", { code: DESKTOP_CLOSE.hidden, reason: "someone_in_control" }),
        );
      });
      await waitFor(() => expect(sockets).toHaveLength(2));
    } finally {
      globalThis.setTimeout = real;
    }
  });
});
