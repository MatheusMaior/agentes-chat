import type { WorkView } from "@agenteschat/client";
import { ADA_ID, ENG_ID, type FakeState, NOW, withChatPrefs } from "../../test/fake-api";
import { lineOf } from "./open-page";

/** A short result between messages, an error and a longer live update, on the phone and the web. */
export function workConversation(state: FakeState) {
  withChatPrefs(state, { channelStyle: "bubbles" });
  state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
  const agent = { type: "agent", id: ADA_ID } as const;
  const at = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
  const job = (id: string, title: string, minutes: number, fields: Partial<WorkView>) => {
    const longWork: WorkView = {
      id,
      agentId: ADA_ID,
      channelId: ENG_ID,
      title,
      status: "done",
      state: null,
      how: "agent",
      anchorMessageId: id,
      threadId: null,
      homeThreadId: null,
      runId: `run-${id}`,
      requestedByUserId: "u-walter",
      startedAt: at(minutes),
      finishedAt: at(minutes - 1),
      nextUpdateAt: null,
      lastUpdate: null,
      plan: [],
      issue: null,
      resultMessageId: null,
      queuePosition: null,
      pausedUntil: null,
      canceledByUserId: null,
      errorCode: null,
      ...fields,
    };
    return lineOf(id, ENG_ID, agent, title, minutes, { longWork });
  };
  state.messages.push(
    {
      ...job("import", "I'll check the source files.", 15, { status: "failed", errorCode: "run.no_ai" }),
      reactions: [{ reaction: "👀", count: 1, userIds: ["u-joao"] }],
    },
    job("covers", "I'll make the six covers and let you know here.", 9, { resultMessageId: "covers-ready" }),
    lineOf("covers-ready", ENG_ID, agent, "The six covers are ready.", 8),
    job("export", "I'll prepare the print versions.", 2, {
      status: "live",
      state: "working",
      finishedAt: null,
      startedAt: new Date(Date.now() - 120_000).toISOString(),
      lastUpdate: { text: "Checking the page sizes.", at: at(1), seq: 1 },
    }),
  );
  return state;
}
