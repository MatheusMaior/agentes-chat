import type { ApiClient } from "@agenteschat/client";
import { ADA_ID, ENG_ID, type FakeState, ORG_ID, seedDm } from "../../test/fake-api";
import { notification } from "../../test/fakes/notifications";

/**
 * Ada's merge as a real one comes: the pull request and its repository in the tool's values, and her reason (an
 * approval card's title, where it acts and its why).
 */
export function realMerge(state: FakeState) {
  const merge = state.approvals.find((a) => a.id === "ap-merge");
  if (merge) {
    merge.params = { owner: "agentes-chat", repo: "app", pullNumber: 42, merge_method: "squash" };
    merge.why = "Fixes the magic link sign-in. All 214 tests passed.";
  }
  return state;
}

/** In Ada's DM while her request waits in a named thread in #eng. */
export function threadApproval(state: FakeState) {
  seedDm(state, { type: "agent", id: ADA_ID }, { body: "I found the cause of the sign-in bug." });
  for (const m of state.messages) if (m.id === "msg-card") m.threadId = "m-1";
  for (const a of state.approvals) if (a.id === "ap-merge") a.threadId = "m-1";
  return realMerge(state);
}

/** Two cards in separate threads. The merge is addressed to the reader, the deployment to another approver. */
export function threadApprovalsInChannel(s: FakeState) {
  const state = threadApproval(s);
  const merge = state.approvals.find((a) => a.id === "ap-merge");
  const deploy = state.approvals.find((a) => a.id === "ap-deploy");
  const card = state.messages.find((m) => m.id === "msg-card");
  if (!merge || !deploy || !card) throw new Error("Missing approval fixture");
  state.notifications = [
    notification({
      id: "merge",
      kind: "approval",
      waiting: true,
      actors: [{ type: "agent", id: ADA_ID }],
      source: { channelId: ENG_ID, threadId: "m-1", messageId: card.id, approvalId: merge.id },
      latest: { title: merge.title },
    }),
  ];
  deploy.threadId = "m-2";
  deploy.messageId = "second-card";
  state.messages.push({
    ...card,
    id: deploy.messageId,
    threadId: deploy.threadId,
    author: { type: "agent", id: deploy.agentId },
    agentRunId: deploy.runId,
    body: deploy.title,
    meta: { approvalId: deploy.id },
  });
  return state;
}

export async function nameApprovalThread(api: ApiClient) {
  await api.chat.post(ORG_ID, ENG_ID, { threadId: "m-1", openThread: true, body: "How did the tests go?" });
  await api.threads.update(ORG_ID, "m-1", {
    title: "Fix sign-in after the release of the mobile app and restore expired sessions",
  });
}
