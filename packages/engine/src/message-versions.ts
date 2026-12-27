import { and, type Executor, eq, schema } from "@agenteschat/db";
import { maskApiKeys } from "@agenteschat/providers/key-shapes";
import { maskSecrets } from "./context/items";
import type { Message } from "./messages";
import { redactCredentials } from "./tool-detail";

const { messageVersions } = schema;

/** An earlier version never shows what an edit may have taken out for safety. */
export const withoutSecrets = (text: string) => maskSecrets(maskApiKeys(redactCredentials(text), "•••"), "•••");

/**
 * What a message has said, its words now first, for who was found to read it (`messageVersionsOf`, an agent's `expand`).
 * Apart from `message-changes.ts`, which the agents' tools can't import without a cycle.
 */
export async function versionsOf(db: Executor, message: Pick<Message, "id" | "orgId" | "body" | "createdAt">) {
  const edits = await db
    .select({ body: messageVersions.body, until: messageVersions.createdAt })
    .from(messageVersions)
    .where(
      and(
        eq(messageVersions.orgId, message.orgId),
        eq(messageVersions.messageId, message.id),
        eq(messageVersions.kind, "edit"),
      ),
    )
    .orderBy(messageVersions.createdAt, messageVersions.id);
  // Each row holds what it said until then; what it said next was written at that moment.
  const said = [...edits.map((e) => withoutSecrets(e.body)), message.body];
  const at = [message.createdAt, ...edits.map((e) => e.until)];
  return said.map((body, i) => ({ body, at: (at[i] as Date).toISOString() })).reverse();
}
