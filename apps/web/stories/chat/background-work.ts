import type { AgentQuestion, WorkView } from "@agenteschat/client";
import { ADA_ID, ENG_ID, type FakeState, NOW, withChatPrefs } from "../../test/fake-api";
import { lineOf } from "./open-page";

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** Ada's background work `id`, begun `minutes` before the fake clock's now. Over a minute later unless `fields` say. */
export const workOf = (id: string, minutes: number, fields: Partial<WorkView> & { title: string }): WorkView => ({
  id,
  agentId: ADA_ID,
  channelId: ENG_ID,
  status: "done",
  state: null,
  how: "agent",
  anchorMessageId: id,
  threadId: null,
  homeThreadId: null,
  runId: `run-${id}`,
  requestedByUserId: "u-walter",
  startedAt: ago(minutes),
  finishedAt: ago(minutes - 1),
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
});

/** Four separate turns, each with its own request, result or status. Keep over five minutes between turns. */
export function workConversation(state: FakeState) {
  withChatPrefs(state, { channelStyle: "bubbles" });
  state.approvals = [];
  state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
  const agent = { type: "agent", id: ADA_ID } as const;
  const job = (id: string, said: string, minutes: number, fields: Partial<WorkView>) =>
    lineOf(id, ENG_ID, agent, said, minutes, { longWork: workOf(id, minutes, { title: said, ...fields }) });
  state.messages.push(
    {
      ...job("import", "I'll check the source files.", 22, {
        title: "Source files",
        status: "failed",
        errorCode: "run.no_ai",
      }),
      reactions: [{ reaction: "👀", count: 1, userIds: ["u-joao"] }],
    },
    job("covers", "I'll make the six covers and let you know here.", 16, {
      title: "Cover designs",
      resultMessageId: "covers-ready",
    }),
    lineOf("covers-ready", ENG_ID, agent, "The six covers are ready.", 15),
    job("schedule", "I’ll prepare the announcement.", 9, {
      title: "Launch announcement",
      status: "live",
      state: "waiting_input",
      finishedAt: null,
      question: { text: "Who should get the announcement?", messageId: "recipients" },
    }),
    lineOf("recipients", ENG_ID, agent, "", 8, {
      agentRunId: "run-schedule",
      meta: {
        questionId: "who",
        question: {
          id: "who",
          agentId: ADA_ID,
          runId: "run-schedule",
          channelId: ENG_ID,
          threadId: null,
          messageId: "recipients",
          text: "Who should get the announcement?",
          choices: ["Everyone", "The design team"],
          status: "open",
          answer: null,
          answeredByUserId: null,
        },
      },
    }),
    job("export", "I'll prepare the print versions.", 2, {
      status: "live",
      title: "Print versions",
      state: "working",
      finishedAt: null,
      startedAt: new Date(Date.now() - 120_000).toISOString(),
      lastUpdate: { text: "Checking the page sizes.", at: ago(1), seq: 1 },
    }),
  );
  return state;
}

/** At work with its card further up: what it posted after it, and the answer, came below. The last row says it works. */
export function workFurtherUp(state: FakeState) {
  workConversation(state);
  const agent = { type: "agent", id: ADA_ID } as const;
  state.messages = state.messages.filter((m) => m.channelId !== ENG_ID || m.id === "export");
  state.messages.push(
    lineOf("draft", ENG_ID, agent, "The front and the back are laid out. The inside pages come next.", 1),
    lineOf("answer", ENG_ID, { type: "person", id: "u-walter" }, "Yes, go ahead.", 1),
  );
  return state;
}

/** A question moved after it was asked. The main card still opens it, even with a long job title. */
export function workInThread(state: FakeState) {
  workConversation(state);
  const job = state.messages.find((m) => m.id === "schedule")?.longWork;
  const card = state.messages.find((m) => m.id === "recipients");
  const question = card?.meta?.question as AgentQuestion | undefined;
  if (!job || !card || !question) throw new Error("Missing the work and its pending question");
  job.title = "Print versions for the launch announcement in every language";
  job.homeThreadId = job.anchorMessageId;
  job.threadId = job.anchorMessageId;
  card.threadId = job.anchorMessageId;
  question.threadId = job.anchorMessageId;
  return state;
}
