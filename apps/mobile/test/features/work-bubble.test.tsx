import { expect, test } from "bun:test";
import { applyChannelEvent, emptyStreams, type Message, type WorkView } from "@agenteschat/client";
import type { WorkMove } from "@agenteschat/client/lib/long-work";
import { QueryClient } from "@tanstack/react-query";
import { ADA_ID, ENG_ID, ORG_ID, phone, press, show, words } from "../render";
import { longWork, message } from "./fixtures";

const { RowPartContext } = await import("../../src/features/chat/look");
const { MessageWorkLine, WorkingRunsContext } = await import("../../src/features/chat/WorkLine");
const { messageActionsOf } = await import("../../src/features/chat/sheets");
const { default: i18n } = await import("i18next");

const update = { text: "Read the list", at: new Date().toISOString(), seq: 1 };
const asks = { state: "waiting_input" as const, question: { text: "Send them now?", messageId: "q1" } };
/** Its run as this phone hears it: a search going on, out of the conversation's own rows. */
const run = { channelId: ENG_ID, threadId: null, runId: "r1", agentId: ADA_ID };
const heard = (...tools: (string | null)[]) =>
  [
    ...tools.map((tool) => ({ type: "agent.tool", ...run, tool, toolUseId: "a" })),
    { type: "agent.idle", ...run, background: true },
  ].reduce((streams, event) => applyChannelEvent(streams, event as never), emptyStreams).aside;
const searching = heard("web_search");

/** The bubble in the message the work was asked in, with what its run is heard to do. */
const bubble = (work: Partial<WorkView>, runs: typeof searching = {}) => {
  const row = message({ id: "m1", channelId: ENG_ID });
  const own = longWork({ agentId: ADA_ID, channelId: ENG_ID, lastUpdate: update, ...work });
  return show(
    <RowPartContext.Provider value={0}>
      <WorkingRunsContext.Provider value={runs}>
        <MessageWorkLine message={{ ...row, longWork: own }} />
      </WorkingRunsContext.Provider>
    </RowPartContext.Provider>,
  );
};

test("long work in its message says what it asks, else its step, else its last update", async () => {
  const said = async (work: Partial<WorkView>, runs?: typeof searching) => {
    await bubble(work, runs);
    return ["Send them now?", "Searching the web", "Searched the web", "Read the list"].filter((text) =>
      words().includes(text),
    );
  };
  expect(await said({}, searching)).toEqual(["Searching the web"]);
  expect(await said({}, heard("web_search", null))).toEqual(["Searched the web"]);
  expect(await said({})).toEqual(["Read the list"]);
  expect(await said({ threadId: "t1", ...asks }, searching)).toEqual(["Send them now?"]);
});

test("a tap opens what matters most: its result, what it waits on, its task, then where it works", async () => {
  const opens = async (work: Partial<WorkView>) => {
    await bubble(work);
    await press(/Move the reminders|In the background/);
    return JSON.stringify(phone.opened);
  };
  const issue = { id: "i5", number: 5 };
  expect(await opens({ issue, status: "done", state: null, resultMessageId: "done1" })).toContain("done1");
  expect(await opens({ issue, threadId: "t1" })).toBe(`["/issues/5"]`);
  expect(await opens({ threadId: "t1" })).toContain("thread=t1");
});

test("whoever asked takes the work's updates to a thread and back from its message's menu", () => {
  const moves: WorkMove[] = [];
  const onMoveWork = (change: WorkMove) => moves.push(change);
  /** The menu's word for it, picked. */
  const pick = (work: Partial<WorkView>, more: Partial<Message> = {}, screen: object = {}, meId = "u-walter") => {
    const held = message({ id: "m1", channelId: ENG_ID, longWork: longWork(work), ...more });
    const action = messageActionsOf(
      { message: held, canMission: false, inThread: false, onMoveWork, ...screen } as never,
      (then) => then?.(),
      { t: i18n.t, qc: new QueryClient(), orgId: ORG_ID, meId, dir: { nameOf: () => "" } } as never,
    )
      .groups.flat()
      .find((a) => a.key === "work");
    action?.onPress?.();
    return action?.label;
  };
  const inside = { inThread: true };
  const inItsThread = { threadId: "m1", homeThreadId: "m1" };
  expect(pick({})).toBe("Post updates in a thread");
  expect(pick(inItsThread, {}, inside)).toBe("Post updates in the chat");
  expect(moves).toMatchObject([
    { runId: "r1", inThread: true },
    { runId: "r1", inThread: false },
  ]);
  // Someone else's work, where nothing can be written, a reply, and a message only some people read.
  expect(pick({}, {}, {}, "u-bia")).toBeUndefined();
  expect(pick({}, {}, { onMoveWork: undefined })).toBeUndefined();
  expect(pick({}, { threadId: "m0" }, inside)).toBeUndefined();
  expect(pick({}, { meta: { confidential: true } as never })).toBeUndefined();
  expect(moves).toHaveLength(2);
});
