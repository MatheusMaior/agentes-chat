import { eq, schema } from "@agenteschat/db";
import type { workConversation } from "./work-conversation";

type WorkConversation = Awaited<ReturnType<typeof workConversation>>;

/** A work's cards and how people answer them, over the test's own conversation. */
export function cardHelpers(fixture: () => WorkConversation) {
  const quote = (id: string, replyTo: string, body: string) =>
    fixture().read<{ id: string }>(`/channels/${id}/messages`, { json: { body, replyTo } });

  const setThreads = (replyInThreads: boolean) =>
    fixture().read(`/channels/${fixture().channelId}`, { method: "PATCH", json: { replyInThreads } });

  const cards = () =>
    fixture().t.db.select().from(schema.agentQuestions).where(eq(schema.agentQuestions.orgId, fixture().orgId));

  return { quote, setThreads, cards };
}
