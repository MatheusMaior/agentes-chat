import { expect, test } from "bun:test";
import { ApiError, type Message } from "@agenteschat/client";
import { formatTime } from "@agenteschat/client/lib/format";
import { fakeVoiceCalls } from "../../../web/test/fakes/calls";
import { controls, press, seedState, settle, show, until, words } from "../render";

const { EventLine } = await import("../../src/features/chat/EventLine");

const AT = new Date(Date.now() - 60_000).toISOString();

const line = (from: string): Message => ({
  ...(seedState().messages[0] as Message),
  id: "msg-missed",
  channelId: "dm-u-joao",
  author: { type: "person", id: from },
  body: "Verpasster Anruf",
  createdAt: AT,
  meta: {
    bodyCode: "call_missed",
    callMissed: { v: 1, callId: "call-1", from: { kind: "person", id: from, name: "x" } },
    notice: { kind: "call_missed" },
  } as Message["meta"],
});
const draw = async (from: string, { calls = true, canWrite = true, answers = Promise.resolve() } = {}) => {
  const state = seedState();
  if (calls) state.voiceCalls = fakeVoiceCalls();
  const started: string[] = [];
  await show(<EventLine message={line(from)} gap={0} canWrite={canWrite} />, {
    state,
    // The phone's own calls (`phoneCallsShape`); placing one ends there: no media here.
    server: (api) =>
      void Object.assign(api.calls, {
        addAgent: () => {},
        start: async (_: string, channelId: string) => {
          started.push(channelId);
          await answers;
          throw new ApiError(409, "call.retry", "The call ended while it started, try again");
        },
      }),
  });
  await settle();
  return started;
};

test("who missed it reads Missed call and its time, and Call back calls", async () => {
  const started = await draw("u-joao");
  expect(words()).toContain("Missed call");
  expect(words()).toContain(formatTime("en", AT));
  await until(() => expect(controls()).toEqual(["Call back"]));
  await press("Call back");
  expect(started).toEqual(["dm-u-joao"]);
});

test("while the call starts, Call back shows it and takes no second press", async () => {
  let answer = () => {};
  const started = await draw("u-joao", { answers: new Promise<void>((done) => (answer = done)) });
  await until(() => expect(controls()).toEqual(["Call back"]));
  await press("Call back");
  expect(controls()).toEqual(["Call back (off)"]);
  expect(started).toEqual(["dm-u-joao"]);
  answer();
  await until(() => expect(controls()).toEqual(["Call back"]));
});

test("who called reads the other side of the same line", async () => {
  await draw("u-walter");
  expect(words()).toContain("No answer");
  await until(() => expect(controls()).toEqual(["Call again"]));
});

test("no way to call where calls are off", async () => {
  await draw("u-joao", { calls: false });
  expect(words()).toContain("Missed call");
  expect(controls()).toEqual([]);
});

test("nor for who can't write here", async () => {
  await draw("u-joao", { canWrite: false });
  await settle();
  expect(controls()).toEqual([]);
});
