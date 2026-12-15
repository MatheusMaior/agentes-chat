import type { Approval } from "@agenteschat/client";
import { ADA_ID, ENG_ID, type FakeState, withChatPrefs } from "../../test/fake-api";
import { lineOf } from "./open-page";

/** Four separate decisions from one speaker, close together. Only the last is for me to decide. */
export function requestConversation(state: FakeState) {
  const base = state.approvals.find((a) => a.id === "ap-merge");
  if (!base) throw new Error("Missing sample approval");
  withChatPrefs(state, { channelStyle: "bubbles" });
  state.messages = state.messages.filter((m) => m.channelId !== ENG_ID);
  state.approvals = [];
  const ada = { type: "agent", id: ADA_ID } as const;
  const me = state.me?.user.id ?? "";
  const request = (minutes: number, summary: string, fields: Partial<Approval>) => {
    const id = `request-${minutes}`;
    const message = lineOf(`card-${minutes}`, ENG_ID, ada, "", minutes, { meta: { approvalId: id } });
    state.messages.push(message);
    state.approvals.push({
      ...base,
      id,
      runId: `run-${id}`,
      messageId: message.id,
      createdAt: message.createdAt,
      title: summary,
      tool: "request_approval",
      scope: "",
      detail: summary,
      params: { summary, details: summary },
      canDecide: false,
      ...fields,
    });
  };
  request(12, "Send the weekly report to the support team", {
    approvers: { label: "Rui Almeida, Jo Castro and Marina Lima", requestedByUserId: null, requesterDecides: false },
  });
  request(8, "Publish the price list", {
    status: "refused",
    reason: "Please check the annual plan first.",
    decidedByUserId: me,
    decidedAt: base.createdAt,
  });
  request(4, "Update the annual plan", { status: "approved", decidedByUserId: me, decidedAt: base.createdAt });
  request(1, "Publish the revised price list", { canDecide: true });
  return state;
}
