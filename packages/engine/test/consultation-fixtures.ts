import { asc, schema } from "@agenteschat/db";
import { type ModelRequest, systemText } from "@agenteschat/providers";
import { createAgent, postPersonMessage } from "../src";
import type { Fixture } from "./fixtures";

export const lastText = (req: ModelRequest) => JSON.stringify(req.messages.at(-1)?.content);

/** The consulted agent's run: its prompt says it is in a conversation between agents. */
export const inAgentDm = (req: ModelRequest) =>
  systemText(req.system).includes("A private conversation between agents");

/**
 * @dev asks @infra on "deploy" and carries on (it never waits); @infra answers from its DM; the
 * answer comes back as a notice and @dev relays what it heard.
 */
export const consultReply = (infraSays: (req: ModelRequest) => ReturnType<typeof answer>) => (req: ModelRequest) => {
  if (inAgentDm(req)) return infraSays(req);
  const last = lastText(req);
  const heard = /your question to @infra\]: ([^"\\]+)/.exec(last);
  if (heard) return { chunks: [`Relaying: ${heard[1]}`] };
  if (last.includes("tool_result"))
    return { chunks: ["Asked @infra how staging is deployed; I'll tell you when it answers."] };
  if (last.includes("deploy"))
    return {
      chunks: [],
      toolUses: [{ name: "ask_agent", input: { agent: "@infra", question: "How is staging deployed?" } }],
    };
  return { chunks: ["ok"] };
};

export const answer = (text: string) => ({ chunks: [text] });

/** @infra, the messages and the consultations of these tests, over the test's own fixture. */
export function consultationHelpers(fixture: () => Fixture) {
  const post = (body: string) =>
    postPersonMessage(
      { db: fixture().db, pubsub: fixture().pubsub },
      fixture().owner.id,
      fixture().org.id,
      fixture().general.id,
      { body },
    );

  /** In the order they were asked: a table read with no order follows where its rows happen to sit. */
  const consultations = () =>
    fixture()
      .db.select()
      .from(schema.agentConsultations)
      .orderBy(asc(schema.agentConsultations.createdAt), asc(schema.agentConsultations.id));

  const runs = () => fixture().db.select().from(schema.agentRuns);

  async function addInfra() {
    return createAgent(
      fixture().db,
      fixture().owner.id,
      fixture().org.id,
      {
        name: "Infra",
        handle: "infra",
        role: "Infrastructure",
        instructions: "You run the servers.",
        credentialId: fixture().credential.id,
        audienceMode: "everyone",
      },
      { model: "claude-sonnet-5-5" },
    );
  }

  return { post, consultations, runs, addInfra };
}
