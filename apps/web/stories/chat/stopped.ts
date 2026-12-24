import { ADA_ID, ATLAS_ID, ENG_ID, type FakeState } from "../../test/fake-api";
import { lineOf } from "./open-page";

/**
 * Stopped replies: Atlas stopped after a few words by a teammate with a long name
 * (its line wraps under them), Ada stopped before she wrote (her line right under her name and time, where her words
 * would start, past her closed work on the name's line), then again in the same group (no name over it) before she
 * called anything, and Atlas asked again and stopped before he wrote, alone in his turn (his face on the name's line,
 * his line under his name).
 */
export function stoppedReplies(state: FakeState) {
  const me = { type: "person", id: "u-walter" } as const;
  const stop = { canceled: { byUserId: me.id } };
  const teammate = state.members.find((member) => member.userId === "u-joao");
  if (teammate) teammate.name = "João Albuquerque de Almeida Santa Cruz";
  state.messages = [
    lineOf("st-ask", ENG_ID, me, "@ada @atlas check why the 9 o'clock deploy failed.", 8, {
      mentionedAgentIds: [ADA_ID, ATLAS_ID],
    }),
    lineOf("st-atlas", ENG_ID, { type: "agent", id: ATLAS_ID }, "Reading the deploy log now.", 6, {
      agentRunId: "r-st-atlas",
      meta: { canceled: { byUserId: "u-joao" } },
    }),
    lineOf("st-ada", ENG_ID, { type: "agent", id: ADA_ID }, "", 5, { agentRunId: "r-st-ada", meta: stop }),
    lineOf("st-ada-2", ENG_ID, { type: "agent", id: ADA_ID }, "", 4.8, {
      agentRunId: "r-st-ada-2",
      meta: { ...stop, work: { steps: 0, calls: [] } },
    }),
    lineOf("st-again", ENG_ID, me, "@atlas try again from the last good build.", 4.5, {
      mentionedAgentIds: [ATLAS_ID],
    }),
    lineOf("st-atlas-2", ENG_ID, { type: "agent", id: ATLAS_ID }, "", 4, {
      agentRunId: "r-st-atlas-2",
      meta: stop,
    }),
  ];
  return state;
}
