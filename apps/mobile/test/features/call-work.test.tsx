import { afterAll, afterEach, expect, mock, test } from "bun:test";
import { type Artifact, closeAllLiveRooms } from "@agenteschat/client";
import { LIVE_CLOSE } from "@agenteschat/live/protocol";
import { useEffect, useState } from "react";
import { ADA_ID, ORG_ID, on, phone, press, show, until } from "../render";

mock.module("../../src/features/live-files/spreadsheet/SheetGrid", () => ({
  SheetGrid: () => <p>what the file says</p>,
  GridBones: () => <p>loading</p>,
}));
const { fakeLiveOf } = await import("../../../web/test/fake-api");
const { CallWorkRow, CallWorkView, useStageWork } = await import("../../src/features/calls/CallWork");

let socketTo: (url: string) => unknown = () => null;
const { WebSocket } = globalThis;
globalThis.WebSocket = function PhoneSocket(url: string) {
  return socketTo(url);
} as never;
afterAll(() => {
  globalThis.WebSocket = WebSocket;
});
afterEach(() => closeAllLiveRooms());

let adding: Promise<Artifact>;
function Stage() {
  const [fileId, setFileId] = useState("");
  useEffect(() => {
    void adding.then((file) => setFileId(file.id));
  }, []);
  const work = useStageWork(fileId ? { agentId: ADA_ID, fileId, kind: "spreadsheet" } : null);
  return work ? <CallWorkView work={work} /> : <p>the tiles</p>;
}

test("a file on the call's stage this person may no longer open: its contents go at once, then the tiles come back", async () => {
  let live: ReturnType<typeof fakeLiveOf.get>;
  const { api } = await show(<Stage />, {
    server: (made) => {
      live = fakeLiveOf.get(made);
      if (!live) return;
      socketTo = live.server.socketFactory();
      adding = live.addFile(ORG_ID, { kind: "spreadsheet", title: "Forecast" });
    },
  });
  const file = await adding;
  await until(() => expect(on().getByText("what the file says")).toBeTruthy());

  let answer: () => void = () => undefined;
  const refused = new Promise<void>((resolve) => {
    answer = resolve;
  });
  api.artifacts.get = async () => {
    await refused;
    throw Object.assign(new Error("no access"), { status: 404 });
  };
  live?.server.closeSockets(file.id, LIVE_CLOSE.forbidden);
  await until(() => expect(on().queryByText("what the file says")).toBeNull());
  answer();
  await until(() => expect(on().getByText("the tiles")).toBeTruthy());
});

test("a document or slides worked on in the call are a row to open them by, never a loading picture", async () => {
  for (const kind of ["document", "slides"] as const) {
    await show(<Work kind={kind} />, {
      server: (made) => {
        const live = fakeLiveOf.get(made);
        if (!live) return;
        socketTo = live.server.socketFactory();
        adding = live.addFile(ORG_ID, { kind, title: `The ${kind}` });
      },
    });
    const file = await adding;
    await until(() => expect(on().getByText(`The ${kind}`)).toBeTruthy());
    expect(on().queryByText("loading")).toBeNull();
    await press("Open the file");
    expect(JSON.stringify(phone.opened.at(-1))).toContain(file.id);
  }
});

function Work({ kind }: { kind: "document" | "slides" }) {
  const [fileId, setFileId] = useState("");
  useEffect(() => {
    void adding.then((file) => setFileId(file.id));
  }, []);
  return fileId ? <CallWorkRow work={{ agentId: ADA_ID, fileId, kind }} /> : null;
}
