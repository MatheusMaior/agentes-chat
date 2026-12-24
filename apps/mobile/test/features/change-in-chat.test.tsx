import { expect, test } from "bun:test";
import type { AgentAction, Proposal } from "@agenteschat/client";
import { live, message, openChat } from "../chat";
import { ADA_ID, ATLAS_ID, controls, ENG_ID, seedState, settle, words } from "../render";

test("a change undone from its receipt somewhere else: the open card says so, with no Undo left on it", async () => {
  const state = seedState();
  const at = new Date().toISOString();
  const change = {
    id: "p-role",
    agentId: ADA_ID,
    proposedByAgentId: ATLAS_ID,
    target: { type: "agent_role", agentId: ADA_ID },
    title: "Update Ada's role",
    why: "Asked for here.",
    evidence: [],
    before: "Dev",
    after: "Reviewer",
    status: "accepted",
    reviewed: true,
    undoable: true,
    createdAt: at,
    decidedAt: at,
  } as unknown as Proposal;
  state.proposals = [change];
  const receipt: AgentAction = {
    id: "act-role",
    kind: "agent.settings_changed",
    agentId: ATLAS_ID,
    messageId: "m-card",
    requestedByUserId: "u-walter",
    target: { type: "agent", id: ADA_ID, title: "Ada" },
    params: { proposalId: change.id, agentName: "Ada", fields: ["role"] },
    createdAt: at,
    undoableUntil: new Date(Date.now() + 3_600_000).toISOString(),
    undoneAt: null,
    undoneByUserId: null,
    redoneAt: null,
  };
  const card = message({
    id: "m-card",
    author: { type: "agent", id: ATLAS_ID },
    body: "Done.",
    meta: { memoryUpdates: [{ action: "proposed", itemId: change.id, text: "", proposalIds: [change.id] }] },
    actions: [receipt],
  });
  state.messages = [card];
  await openChat({ state });
  expect(controls()).toContain("Undo");
  Object.assign(change, {
    status: "undone",
    undoable: false,
    undoneBy: { userId: "u-joao", name: "João" },
    undoneAt: at,
  });
  await live(ENG_ID, {
    type: "message.actions",
    channelId: ENG_ID,
    messageId: card.id,
    threadId: null,
    actions: [{ ...receipt, undoneAt: at, undoneByUserId: "u-joao" }],
  } as never);
  await settle();
  expect(controls()).not.toContain("Undo");
  expect(words()).toContain("Undone by João");
});
