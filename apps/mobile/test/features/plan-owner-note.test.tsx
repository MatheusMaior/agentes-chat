import { expect, test } from "bun:test";
import type { Agent } from "@agenteschat/client";
import { seedDm } from "../../../web/test/fake-api";
import {
  ATLAS_ID,
  asked,
  GENERAL_ID,
  meWithRole,
  ORG_ID,
  on,
  press,
  pressable,
  seedState,
  show,
  words,
} from "../render";
import { message } from "./fixtures";

const { AgentProfileScreen } = await import("../../src/features/agents/AgentProfileScreen");
const { ChatScreen } = await import("../../src/features/chat/ChatScreen");
const { UnavailableLines } = await import("../../src/features/chat/ReachLines");
const { TalkAskLines, TalkComposerHint } = await import("../../src/features/chat/TalkAsks");

const ONLY = "Atlas answers only João, with João's plan.";

/** Atlas answers me, but João's plan, which it thinks with, answers João alone. `mayOpen`: I may change that. */
function planOfJoao(mayOpen = false) {
  const state = seedState();
  meWithRole(state, []);
  const atlas = state.agents.find((a) => a.id === ATLAS_ID) as Agent;
  atlas.ownerUserId = "u-joao";
  atlas.brain = {
    kind: "claude_code",
    model: null,
    planOwnerOnly: { ownerUserId: "u-joao", canOpen: mayOpen, ...(mayOpen ? { accountId: "acc-joao" } : {}) },
  } as Agent["brain"];
  return { state, atlas };
}

/** The field to write in, where the conversation has one. */
const fields = () => on().queryAllByRole("textbox").length;

test("in its conversation: why it won't answer and the person to ask stand where I would write", async () => {
  const { state } = planOfJoao();
  const channelId = seedDm(state, { type: "agent", id: ATLAS_ID });
  state.messages = [];
  await show(<ChatScreen channelId={channelId} />, { state });
  expect(words()).toContain(ONLY);
  expect(fields()).toBe(0);
  await press("Ask João");
  expect(asked(state, "dms.open").at(-1)).toEqual([ORG_ID, { userId: "u-joao" }]);

  const open = planOfJoao();
  open.atlas.brain = { ...open.atlas.brain, planOwnerOnly: undefined } as Agent["brain"];
  seedDm(open.state, { type: "agent", id: ATLAS_ID });
  open.state.messages = [];
  await show(<ChatScreen channelId={channelId} />, { state: open.state });
  expect(words()).not.toContain("answers only");
  expect(fields()).toBe(1);
});

test("its page says the same, with the same way out", async () => {
  await show(<AgentProfileScreen id={ATLAS_ID} />, { state: planOfJoao().state });
  expect(words()).toContain(ONLY);
  expect(pressable("Ask João")).not.toBeNull();
});

const mine = (over = {}) =>
  message({
    id: "m-mine",
    channelId: GENERAL_ID,
    author: { type: "person", id: "u-walter" },
    body: "@atlas can you look?",
    mentionedAgentIds: [ATLAS_ID],
    receipts: { seenBy: [], pickedBy: [], handled: [], blocked: [ATLAS_ID] },
    ...over,
  });

test.each([
  ["over the field, before I send", (atlas: Agent) => <TalkComposerHint agents={[atlas]} />, false],
  ["under the message it won't answer", () => <TalkAskLines message={mine()} />, true],
])(
  "in a channel, %s: the plan's owner or an admin opens it after a second tap, anyone else asks",
  async (_, ui, sent) => {
    const theirs = planOfJoao();
    await show(ui(theirs.atlas), { state: theirs.state });
    expect(words()).toContain(ONLY);
    expect(pressable("Ask João")).not.toBeNull();
    expect(pressable("Let everyone use it")).toBeNull();

    const { state, atlas } = planOfJoao(true);
    await show(ui(atlas), { state });
    expect(words()).toContain(ONLY);
    await press("Let everyone use it");
    expect(asked(state, "machines.setAccountPermissions")).toEqual([]);
    await press("Cancel");
    await press("Let everyone use it");
    await press("Let everyone use it");
    expect(asked(state, "machines.setAccountPermissions")).toEqual([
      [ORG_ID, "acc-joao", { reply: { mode: "everyone", userIds: [], roleIds: [] } }],
    ]);
    expect(words()).toContain("Atlas answers everyone now.");
    expect(words().includes("Send your message again.")).toBe(sent);
  },
);

test("the server's live notice for its plan gives way to that line, any other notice stays", async () => {
  const { state } = planOfJoao();
  const notice = (code: string) => ({
    type: "agent.unavailable" as const,
    agentId: ATLAS_ID,
    channelId: GENERAL_ID,
    threadId: null,
    messageId: "m-mine",
    text: "Atlas does not answer you.",
    code,
  });
  await show(<UnavailableLines notices={[notice("audience.plan_owner_only")]} />, { state });
  expect(words()).toBe("");
  await show(<UnavailableLines notices={[notice("audience.nobody")]} />, { state });
  expect(words()).toContain("Atlas");
});

test("in a channel whose exceptions keep me from agents: my message says why, with nothing to ask", async () => {
  const { state } = planOfJoao();
  const channel = state.channels.find((c) => c.id === GENERAL_ID);
  if (channel) channel.can = { post: true, callAgents: false, manage: false };
  await show(<TalkAskLines message={mine()} />, { state });
  expect(words()).toBe("You can't call agents in this channel");
  expect(pressable("Ask João")).toBeNull();
});
