import { ADA_ID, ENG_ID, type FakeState } from "../../test/fake-api";
import { lineOf } from "./open-page";

/** A teammate, the viewer and an agent take turns. */
export function groupedMessages(state: FakeState) {
  const teammate = { type: "person", id: "u-joao" } as const;
  const me = { type: "person", id: "u-walter" } as const;
  const ada = { type: "agent", id: ADA_ID } as const;
  const person = state.members.find((member) => member.userId === teammate.id);
  if (person) person.name = "João Albuquerque de Almeida Santa Cruz";
  const receipts = { seenBy: [ADA_ID], pickedBy: [], handled: [] };
  state.messages = [
    lineOf("joined", ENG_ID, teammate, "", 8, {
      meta: { notice: { kind: "joined", text: "Joined", refs: { members: "person:u-joao", by: me.id } } },
    }),
    lineOf("invite", ENG_ID, teammate, "How did the invitation turn out?", 6),
    lineOf("blue", ENG_ID, teammate, "I’d love to see the blue version.", 5.8),
    lineOf("ready", ENG_ID, me, "It’s ready!", 5, { receipts }),
    lineOf("share", ENG_ID, me, "Ada, can you share it here?", 4.8, { receipts }),
    lineOf("date", ENG_ID, ada, "I made the date bigger and kept the title on one line.", 4),
    lineOf("details", ENG_ID, ada, "**Open Sky** · May 18 at 3 pm", 3.9, {
      reactions: [{ reaction: "❤️", count: 2, userIds: [me.id, teammate.id] }],
    }),
    lineOf("done", ENG_ID, me, "That’s the one. I love the sky!", 3, { receipts }),
  ];
  return state;
}
