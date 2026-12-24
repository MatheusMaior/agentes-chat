import { expect, test } from "bun:test";
import { applyChannelEvent, emptyStreams, type WorkView } from "@agenteschat/client";
import { ADA_ID, ENG_ID, phone, press, show, words } from "../render";
import { longWork, message } from "./fixtures";

const { RowPartContext } = await import("../../src/features/chat/look");
const { MessageWorkLine, WorkingRunsContext } = await import("../../src/features/chat/WorkLine");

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
        <MessageWorkLine message={{ ...row, longWork: own }} canMove={false} />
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
