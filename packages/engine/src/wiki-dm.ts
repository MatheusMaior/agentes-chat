import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, schema, sql } from "@agenteschat/db";
import { deliverNotice, publishDelivery } from "./delivery";
import { openPersonAgentDm } from "./dms";
import { asksAsPerson } from "./message-origin";

const { channels, messages } = schema;

/** What the channel's run is told in place of the page: never its title or text. */
export const RESTRICTED_HERE =
  "Part of what was asked is restricted: not everyone in this conversation may see it, so its text isn't available to you here. The person who asked gets the whole answer in your DM with them, right away, and is notified there; that DM only answers and makes a change they asked to that restricted part, so anything else they asked you to do is yours to do here. Here, answer only what you can without it, and don't say that it's restricted or that you're answering by DM. If nothing is left to do or answer here, pass. Don't guess what it says.";

/**
 * The same, where no DM takes the question (a DM of its own, an agent's message): the page is there, only not here, so
 * the run stops asking for it instead of reading it as missing and trying again.
 */
export const RESTRICTED_NOT_HERE =
  "Part of what was asked is restricted: not everyone in this conversation may see it, so its text isn't available to you here, and asking for it again here gets the same answer. Don't guess what it says: answer only what you can without it, and say in one short line that it's restricted and that the person who needs it can ask you in your DM with them.";

export interface HeldRun {
  orgId: string;
  agentId: string;
  channelId: string;
  runId: string;
  triggerMessageId: string;
}

/**
 * The person who asked may see what their conversation may not (ADR 0023 addendum): their question goes to the agent's
 * DM with them, where only the two read, and the run it wakes answers there. The server decides this, not the agent:
 * the channel's run never holds the text. Only for a person's own message, so a chain of agents or a routine doesn't
 * open a DM nobody asked for, and once per run. The DM's run only answers (`RunAuthority.answerOnly`): the channel's
 * run still does what was asked, so the two never both act on one request. That run says why it answers there and, when
 * more was asked, that the rest goes on where they asked (addendum of 2026-12-18). Reports whether the person will get
 * a DM.
 */
export async function sendHeldToDm(deps: { db: Database; pubsub?: PubSub }, run: HeldRun): Promise<boolean> {
  const { db } = deps;
  const [asked] = await db
    .select({
      authorType: messages.authorType,
      authorUserId: messages.authorUserId,
      body: messages.body,
      origin: messages.origin,
      meta: messages.meta,
      hop: messages.hop,
      stretchId: messages.stretchId,
      where: channels.name,
      kind: channels.kind,
    })
    .from(messages)
    .innerJoin(channels, eq(channels.id, messages.channelId))
    .where(and(eq(messages.orgId, run.orgId), eq(messages.id, run.triggerMessageId)));
  if (asked?.authorType !== "person" || !asked.authorUserId || asked.kind === "dm") return false;
  const userId = asked.authorUserId;
  const where = asked.where ? `#${asked.where}` : "that conversation";
  const delivered = await db.transaction(async (tx) => {
    const dm = await openPersonAgentDm(tx, run.orgId, userId, run.agentId);
    const [sent] = await tx
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, run.orgId),
          eq(messages.channelId, dm.id),
          sql`${messages.meta}->'notice'->'refs'->>'heldFrom' = ${run.runId}`,
        ),
      )
      .limit(1);
    if (sent) return null;
    return deliverNotice(tx, {
      orgId: run.orgId,
      agentId: run.agentId,
      channelId: dm.id,
      threadId: null,
      hop: asked.hop,
      stretchId: asked.stretchId,
      // A kind the apps already keep out of the conversation: people see the answer, not this.
      notice: {
        kind: "agent_note",
        from: "the person in this DM",
        text: `They asked this in ${asked.where ? where : "another conversation"}: "${asked.body}"\nThe answer uses restricted wiki content that someone in ${where} may not see, a person or an agent there, so it comes here, where only you two read. Open with a few words on why you answer here: it uses a page not everyone in ${where} may see. Then answer them in full. If they asked to change that restricted page, change it here. Anything else they asked, your run in ${where} does, not this one: if they asked for more than an answer, say in a few words that the rest goes on there, so they follow it and any approval it needs there. Say nothing more of how this works, such as what you can't do from here.`,
        // `personId` makes this run theirs and answer-only, `heldIn` where the page is hidden (`messageRoot`).
        refs: {
          runId: run.runId,
          heldFrom: run.runId,
          heldIn: run.channelId,
          personId: userId,
          ...(asksAsPerson(asked) ? {} : { relayed: "1" }),
        },
      },
    });
  });
  if (delivered) await publishDelivery(deps.pubsub, delivered);
  return true;
}
