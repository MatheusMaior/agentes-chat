import type { ApiClient, Message } from "@agenteschat/client";
import { ADA_ID, ENG_ID, type FakeState, NOW, ORG_ID } from "../fake-api";

const ago = (minutes: number) => new Date(NOW.getTime() - minutes * 60_000).toISOString();
const said = (id: string, by: string, body: string, minutes: number, extra: Partial<Message> = {}): Message => ({
  id,
  channelId: ENG_ID,
  threadId: null,
  author: by === ADA_ID ? { type: "agent", id: ADA_ID } : { type: "person", id: by },
  body,
  mentionedAgentIds: [],
  agentRunId: null,
  createdAt: ago(minutes),
  ...extra,
});

const PLAN = Array.from(
  { length: 14 },
  (_, i) =>
    `${i + 1}. Region ${i + 1}: move the traffic to the new gateway, watch the error rate for a full hour, then switch the old one off. Whoever is on call writes the numbers down here before going on to the next region, and calls the team if anything looks off.`,
).join("\n");
const LONG = `Rollout plan for the new gateway.\n\n${PLAN}\n\nWe start on Tuesday at 9 AM.`;

/** #eng with one message of each kind: edited once, edited many times, a very long one, and deleted with replies. */
export function withMessageChanges(state: FakeState): FakeState {
  state.approvals = [];
  state.messages = [
    said("gone-root", "u-joao", "Message deleted", 58, { deleted: true, meta: {} }),
    said("gone-reply-1", ADA_ID, "The staging numbers are in the shared sheet.", 57, { threadId: "gone-root" }),
    said("gone-reply-2", "u-walter", "Thanks, reading them now.", 56, { threadId: "gone-root" }),
    said("theirs", "u-joao", "The status page is ready for review.", 44, { editedAt: ago(43) }),
    said("theirs-next", "u-joao", "I left two notes in the draft for Ana.", 43, { editedAt: ago(41) }),
    said("long", "u-walter", LONG, 30, { editedAt: ago(28) }),
    said("agent", ADA_ID, "Noted. I'll watch the error rate from the first region on.", 27),
    said("many", "u-walter", "Release moved to **Thursday at 10 AM**, @joao tells the customers before noon.", 9, {
      editedAt: ago(2),
    }),
    said("mine-gone", "u-walter", "Message deleted", 6, { deleted: true, meta: {} }),
    said("mine-gone-reply", "u-joao", "Already answered in the other channel.", 5, { threadId: "mine-gone" }),
    said("mine", "u-walter", "I'll write the release notes this afternoon.", 1),
  ];
  state.messageVersions = {
    theirs: [{ body: "The status page is redy for review.", at: ago(44) }],
    "theirs-next": [{ body: "I left a note in the draft.", at: ago(43) }],
    long: [{ body: LONG.replace("Tuesday at 9 AM", "Monday at 9 AM"), at: ago(30) }],
    many: [
      { body: "Release moved to **Thursday**, @joao tells the customers before noon.", at: ago(5) },
      { body: "Release moved to **Thursday**, @joao tells the customers.", at: ago(7) },
      { body: "Release moved to Wednesday, @joao tells the customers.", at: ago(8) },
      { body: "Release is on Wednesday.", at: ago(9) },
    ],
  };
  return state;
}

/** The threads under these messages, as the server lists them once somebody replied. */
export async function openThreads(api: ApiClient, ids = ["gone-root", "mine-gone"]) {
  const threads = api.threads as never as { openByReply: (org: string, root: string, at: string) => Promise<void> };
  for (const id of ids) await threads.openByReply(ORG_ID, id, NOW.toISOString());
}
