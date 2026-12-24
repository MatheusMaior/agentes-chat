import { afterEach, describe, expect, test } from "bun:test";
import { setupDom } from "@agenteschat/ui/testing/dom";

setupDom();

import {
  type Artifact,
  type CallView,
  closeAllLiveRooms,
  createRecorderClient,
  type LiveKind,
  type RecorderSession,
} from "@agenteschat/client";
import { FakeLiveServer } from "@agenteschat/client/live/testing";
import {
  addElement,
  addShape,
  addSlide,
  agentClientId,
  markdownToBlocks,
  SYSTEM,
  spreadsheetFromData,
  writeDocument,
} from "@agenteschat/live";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { I18nextProvider } from "react-i18next";
import type * as Y from "yjs";
import { CallMediaContext, type ConnectCallMedia } from "@/calls/media";
import { createI18n } from "@/i18n";
import { RecordingViewRoot, recorderApi, recorderQueryClient, seedRecorderSession } from "@/recorder/RecordingView";
import { settle } from "./render";

/** A call's recording films the file an agent works in with the app's own editors, reaching only the recorder's routes. */

afterEach(() => {
  cleanup();
  closeAllLiveRooms();
  delete window.__agentesRecorder;
});

const ORG = "00000000-0000-4000-8000-000000000001";
const CHANNEL = "00000000-0000-4000-8000-0000000000c2";
const ADA = "00000000-0000-4000-8000-0000000000a1";
const FILE = "00000000-0000-4000-8000-0000000000f1";
const PICTURE = "00000000-0000-4000-8000-0000000000b1";

const connect: ConnectCallMedia = async (_join, options) => {
  queueMicrotask(() =>
    options.on.members([
      {
        identity: `a:${ADA}`,
        kind: "agent",
        id: ADA,
        speaking: false,
        micOn: true,
        cameraOn: false,
        screenOn: false,
        activity: null,
        voice: "on",
        hand: null,
        quiet: false,
      },
    ]),
  );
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

/** Past the first wait before a read is asked again. */
const WAIT = { timeout: 4000 };

/** The recording of a call where Ada works in a file of `kind`. */
async function film(kind: LiveKind, fill: (doc: Y.Doc) => void, { restarting = false } = {}) {
  const server = new FakeLiveServer();
  server.addFile(FILE, { kind, mode: "view" });
  server.edit(FILE, fill);
  server.setPeer(FILE, agentClientId("run-1", ADA), { user: { kind: "agent", id: ADA }, mode: "editing" });
  const call: CallView = {
    id: "call-eng",
    channelId: CHANNEL,
    kind: "channel",
    state: "live",
    startedAt: "2026-12-15T10:00:00.000Z",
    endedAt: null,
    endReason: null,
    participants: [{ kind: "agent", id: ADA, state: "in", voice: "on" }],
    work: { agentId: ADA, fileId: FILE, kind },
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
    people: [],
    agents: [{ id: ADA, name: "Ada", handle: "ada", role: "Dev", appearance: { color: "sky" } }],
    join: { kind: "sfu", iceServers: [], expiresAt: "2026-12-15T13:00:00.000Z" },
  };
  window.__agentesRecorder = { token: "secret" };
  const refused = { now: false };
  // What the recorder's route answers (`GET /api/recorder/v1/files/{id}`).
  const artifact: Artifact = {
    id: FILE,
    kind,
    title: "Q4 plan",
    version: 1,
    channelId: null,
    threadId: null,
    createdBy: { type: "agent", id: ADA },
    updatedBy: { type: "agent", id: ADA },
    createdAt: "2026-12-15T10:00:00.000Z",
    updatedAt: "2026-12-15T10:00:00.000Z",
    audience: { kind: "workspace" },
    untrusted: false,
    canEdit: false,
  };
  const asked: string[] = [];
  const client = createRecorderClient("secret", async (url) => {
    asked.push(url);
    const file = `/api/recorder/v1/files/${FILE}`;
    if (url.startsWith(file) && refused.now) return Response.json({ error: { code: "x" } }, { status: 404 });
    if (url === file && restarting) {
      restarting = false;
      return new Response("", { status: 502 });
    }
    if (url === file) return Response.json(artifact);
    if (url === `${file}/live`) return Response.json(server.state(FILE));
    if (url === `${file}/fonts`) return Response.json({ fonts: [] });
    return new Response(new ReadableStream({ start: () => {} }), { status: 200 });
  });
  const filming = { ...client, socket: server.socketFactory() };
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
  );
  await settle(8);
  await act(() => server.settle());
  const work = await waitFor(() => {
    const region = document.querySelector<HTMLElement>('.call-work[aria-label="Ada working in Q4 plan"]');
    if (!region?.querySelector(`.lf-editor[data-kind="${kind}"]`)) throw new Error("no file on the stage");
    return region;
  }, WAIT);
  return { server, work, asked, refused };
}

const cells = (value: string) => ({
  sheets: [{ name: "Sheet 1", rows: 5, cols: 3, cells: [{ r: 0, c: 0, v: value }] }],
});

describe("a file in the recording", () => {
  test("the agent's canvas, its changes as they come and its pictures, with nothing of ours to press", async () => {
    const { server, work, asked } = await film("canvas", (doc) => {
      addShape(doc, { type: "note", x: 0, y: 0, w: 200, h: 200, text: [{ runs: [{ text: "First draft" }] }] }, SYSTEM);
      addShape(doc, { type: "image", asset: PICTURE, nw: 80, nh: 60, x: 300, y: 0, w: 80, h: 60 }, SYSTEM);
    });
    await waitFor(() => expect(work.textContent).toContain("First draft"));
    // A picture's tag can't carry the secret: it asks the recorder's own address.
    expect(work.querySelector("img[draggable]")?.getAttribute("src")).toBe(
      `/api/recorder/v1/files/${FILE}/assets/${PICTURE}`,
    );
    await act(async () => {
      server.edit(FILE, (doc) => {
        addShape(
          doc,
          { type: "note", x: 0, y: 300, w: 200, h: 200, text: [{ runs: [{ text: "Second draft" }] }] },
          SYSTEM,
        );
      });
      await server.settle();
    });
    await waitFor(() => expect(work.textContent).toContain("Second draft"));
    expect(work.querySelector(".call-work__acts")).toBeNull();
    expect(work.querySelector(".lf-island")).toBeNull();
    expect(asked.every((url) => url.startsWith("/api/recorder/v1/"))).toBe(true);
  });

  const kinds: [LiveKind, (doc: Y.Doc) => void][] = [
    ["spreadsheet", (doc) => spreadsheetFromData(doc, cells("Total"), SYSTEM)],
    [
      "slides",
      (doc) =>
        void addElement(
          doc,
          addSlide(doc, { layout: "blank" }, SYSTEM),
          { type: "text", box: { x: 40, y: 40, w: 400, h: 80 }, text: "Total" },
          SYSTEM,
        ),
    ],
    ["document", (doc) => void writeDocument(doc, markdownToBlocks("Total of the year"), SYSTEM)],
  ];
  for (const [kind, fill] of kinds) {
    test(`the agent's ${kind}, drawn outside the app's router and toasts`, async () => {
      const { work } = await film(kind, fill);
      await waitFor(() => expect(work.textContent).toContain("Total"));
    });
  }

  test("a server restarting as the file comes on the stage: the file is in the film once it answers", async () => {
    const { work } = await film("spreadsheet", (doc) => spreadsheetFromData(doc, cells("Total"), SYSTEM), {
      restarting: true,
    });
    await waitFor(() => expect(work.textContent).toContain("Total"));
  });

  test("the file closed to the recording: its contents go at once and the tiles come back", async () => {
    const { server, refused } = await film("spreadsheet", (doc) => spreadsheetFromData(doc, cells("Total"), SYSTEM));
    refused.now = true;
    await act(async () => {
      server.closeSockets(FILE, 4404);
      await server.settle();
    });
    expect(document.querySelector(".lf-editor")).toBeNull();
    await waitFor(() => expect(document.querySelector(".call-work")).toBeNull());
    expect(document.querySelector(`[data-call-identity="a:${ADA}"]`)).not.toBeNull();
  });
});
