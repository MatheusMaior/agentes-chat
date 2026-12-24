import { afterAll, beforeEach, expect, test } from "bun:test";
import { closeAllLiveRooms, type LiveRoom } from "@agenteschat/client";
import type { FakeLiveServer } from "@agenteschat/client/live/testing";
import { initLiveDoc, LOCAL } from "@agenteschat/live";
import { cleanup } from "../../../../packages/ui/node_modules/@testing-library/react";
import { fakeLiveOf } from "../../../web/test/fake-api";
import { disk } from "../disk";
import { show, until } from "../render";

const { useLiveDoc } = await import("../../src/features/live-files/shared/useLiveDoc");
const { keptChangesFor } = await import("../../src/features/live-files/shared/kept");

/** The phone's socket: it takes the address and the session's headers, as React Native's does. */
let socketTo: (url: string) => unknown = () => null;
const { WebSocket } = globalThis;
globalThis.WebSocket = function PhoneSocket(url: string) {
  return socketTo(url);
} as never;
afterAll(() => {
  globalThis.WebSocket = WebSocket;
});
beforeEach(() => disk.clear());

const FILE = "sheet-1";
let room: LiveRoom | null = null;
function OpenFile() {
  room = useLiveDoc(FILE).room;
  return null;
}
/** The app opened on the file, on a server that has it as it was made. */
async function open() {
  let server: FakeLiveServer | undefined;
  await show(<OpenFile />, {
    server: (api) => {
      server = fakeLiveOf.get(api)?.server;
      server?.addFile(FILE, {
        kind: "spreadsheet",
        init: (doc) => initLiveDoc(doc, "spreadsheet", { sheetName: "A" }),
      });
      if (server) socketTo = server.socketFactory();
    },
  });
  if (!server) throw new Error("no live server");
  await until(() => expect(room?.state.loaded).toBe(true));
  return server;
}
const close = () => {
  cleanup();
  closeAllLiveRooms();
};
const write = (text: string) => room?.doc.transact(() => room?.doc.getMap("sheets").set("note", text), LOCAL);
const noteIn = (doc: LiveRoom["doc"] | undefined) => doc?.getMap("sheets").get("note");

test("what I wrote in a live file offline outlives the app being closed: it is back next time, sent, then let go", async () => {
  const server = await open();
  server.offline = true;
  server.closeSockets();
  write("Total: 4");
  await until(() => expect(disk.size).toBe(1));
  const [first] = disk.values();
  write("Total: 40");
  await until(() => expect([...disk.values()]).not.toEqual([first]));
  // In the app's own documents: the system clears the cache when it needs room.
  expect([...disk.keys()][0]).toStartWith("file:///documents/");
  close();

  const later = await open();
  expect(noteIn(room?.doc)).toBe("Total: 40");
  await until(() => expect(noteIn(later.file(FILE).doc)).toBe("Total: 40"));
  await until(() => expect(disk.size).toBe(0));
  close();
});

test("each server's own: the same file id on another one never gets them", () => {
  const [here, there] = [keptChangesFor("https://a.example.com"), keptChangesFor("https://b.example.com")];
  here.write(FILE, new Uint8Array([1, 2]));
  expect([here.read(FILE), there.read(FILE)]).toEqual([new Uint8Array([1, 2]), null]);
  here.write(FILE, null);
  expect(here.read(FILE)).toBeNull();
});
