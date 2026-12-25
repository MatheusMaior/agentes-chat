import { expect, test } from "bun:test";
import { applyChannelEvent, emptyStreams } from "@agenteschat/client";
import { ADA_ID, ENG_ID, show, words } from "../render";

const { WorkingLine } = await import("../../src/features/chat/LiveRows");

const run = { channelId: ENG_ID, threadId: null, runId: "r1", agentId: ADA_ID };
const looks = [
  { site: "www.guide.example", state: "done" },
  { site: "blog.example", state: "open" },
];

test("an agent reading the web: the line says how many sites, their names under it", async () => {
  const live = [
    { type: "agent.run", ...run, status: "running" },
    { type: "agent.tool", ...run, tool: "web_fetch", toolUseId: "w" },
    { type: "agent.web", ...run, toolUseId: "w", looks },
  ].reduce((streams, event) => applyChannelEvent(streams, event as never), emptyStreams);
  await show(<WorkingLine runs={Object.values(live.runs)} consults={[]} />);
  expect(words()).toContain("reading 2 sites…");
  expect(words()).toContain("guide.example");
  expect(words()).toContain("blog.example");
});
