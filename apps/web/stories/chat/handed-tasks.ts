import type { ApiClient, Message, WorkView } from "@agenteschat/client";
import { ADA_ID, ATLAS_ID, type FakeState, LODI_ID, NOW, withRightHand } from "../../test/fake-api";
import { workOf } from "./background-work";
import { said } from "./said";
import { onlyInEng, setTask } from "./taken-task";

const ada = { type: "agent", id: ADA_ID } as const;
const atlas = { type: "agent", id: ATLAS_ID } as const;
const lodi = { type: "agent", id: LODI_ID } as const;
const walter = { type: "person", id: "u-walter" } as const;
const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();

/** One request that Lodi split into three tasks: one at work, one waiting on Walter, one done. */
export function handedTasks() {
  let messages: Message[] = [];
  const hand = async (api: ApiClient, number: number, title: string, fields: Partial<WorkView>) => {
    const agentId = fields.agentId ?? ADA_ID;
    const channelId = `task-${number}`;
    const rootId = `task-${number}-root`;
    const issue = await setTask(api, number, (i) => ({
      title,
      status: fields.status === "done" ? "done" : "in_progress",
      assignees: [agentId === ATLAS_ID ? atlas : ada],
      work: null,
      backgroundWork: workOf(`work-${number}`, 20, {
        title,
        channelId,
        threadId: rootId,
        homeThreadId: rootId,
        issue: { id: i.id, number },
        ...fields,
      }),
    }));
    return { issueId: issue.id, number, title, agentId, channelId, rootId };
  };
  return {
    state: (s: FakeState) => {
      const state = onlyInEng(withRightHand(s), [
        said("launch-request", walter, "@lodi Get the spring launch ready: the page, the email and the prices.", 21, {
          mentionedAgentIds: [LODI_ID],
        }),
      ]);
      messages = state.messages;
      return state;
    },
    prepare: async (api: ApiClient) => {
      const tasks = [
        await hand(api, 129, "Build the spring launch page", {
          status: "live",
          state: "working",
          finishedAt: null,
          lastUpdate: { text: "The page is up on the test site. Checking it on a phone now.", at: ago(2), seq: 2 },
        }),
        await hand(api, 130, "Write the launch email", {
          agentId: ATLAS_ID,
          status: "live",
          state: "waiting_input",
          finishedAt: null,
          question: {
            text: "Who should get the launch email?",
            messageId: "launch-question",
            requestedForUserId: "u-walter",
          },
        }),
        await hand(api, 131, "Compare our prices with three competitors", {
          agentId: ATLAS_ID,
          finishedAt: ago(8),
          resultMessageId: "prices-result",
          result: { text: "We are 8% cheaper than two of them. The table is in the task.", messageId: "prices-result" },
        }),
      ];
      messages.push(said("launch-plan", lodi, "On it. I split it in three.", 20, { meta: { tasks } }));
    },
  };
}
