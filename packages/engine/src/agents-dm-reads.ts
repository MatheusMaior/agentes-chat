import { and, type Database, type Executor, eq, inArray, ne, schema, sql } from "@agenteschat/db";
import { feedingBrief, mailFed, messageRoot, type RunAuthority, runAuthorityById } from "./authority";
import { getChannelCached } from "./context";
import { isAgentOnlyDm } from "./dms";
import { routineCreatorOf } from "./requester";
import { isMailRoomKey, isRoutineRoomKey } from "./routine-brief";

const { messages } = schema;

/** An email's reader: its room, and whether a member writes there (`MailRoot`). */
const mailReader = (conversation: string) => `mail:${conversation}`;

/**
 * Whom a run in the agents' DM or an email's room works for, as its reads there are keyed: the person behind it, else
 * the email conversation it answers, else the creator of the routine it runs for (`routine:<id>`: never their own
 * person, so a routine's work and its creator's consultations stay apart), else null (nobody).
 */
export const readerOf = (authority: RunAuthority): string | null => {
  if (authority.personId) return authority.personId;
  // A member who has left reads nothing of either conversation.
  if (mailFed(authority)) return mailReader(authority.senderLeft ? "left" : authority.mail.conversation);
  const creator = routineCreatorOf(authority);
  return creator ? `routine:${creator}` : null;
};

/** `readerOf` for the run that made a message (`messageRoot`). */
export async function readerOfMessage(db: Executor, orgId: string, messageId: string): Promise<string | null> {
  const root = await messageRoot(db, orgId, messageId);
  if (root.kind === "person") return root.personId;
  if (root.kind === "app") return root.mail ? mailReader(root.mail.conversation) : null;
  if (root.kind === "agent") return null;
  const creator = (await feedingBrief(db, orgId, root))?.creatorUserId;
  return creator ? `routine:${creator}` : null;
}

/** `readerOf` by run id; null without a run. */
export const readerOfRun = async (db: Executor, orgId: string, runId: string | null | undefined) =>
  runId ? readerOf(await runAuthorityById(db, orgId, runId)) : null;

/** Summaries keep only their last 200 source ids (`summaries.ts`), so one this long may cover more than it names. */
const SUMMARY_SOURCES_KEPT = 200;

/**
 * What a run in the agents' DM may read of that DM (ADR 0053 §9). Every person's consultations between two agents
 * land in the one DM, so explicit reads there (search hits, memories, summaries, past steps, files) keep only what
 * was made for the same reader as the run (`readerOf`), as its history does (`forSamePerson` in `context.ts`); a null
 * reader matches only what nobody is behind. An email's room is read the same way, but a member's run reads all of it:
 * a stranger's never reads a member's emails there, nor anything the agent wrote, whose words are its own thinking and
 * may come from a run that looked inside: what was sent is in its email tools. In the agents' DM it reads no line the
 * server wrote for people (`bodyCode`), which name computers, plans and whose they are. Null when `channelId` is neither
 * (a routine's room has its own rule), or all of it may be read. `readerOfCaller` is asked only for one of the two.
 */
export async function agentsDmReads(
  db: Executor,
  orgId: string,
  channelId: string,
  readerOfCaller: () => Promise<string | null>,
) {
  const channel = await getChannelCached(db as Database, orgId, channelId);
  if (!channel || !isAgentOnlyDm(channel) || isRoutineRoomKey(channel.dmKey)) return null;
  const reader = await readerOfCaller().catch(() => null);
  const mailRoom = isMailRoomKey(channel.dmKey);
  if (mailRoom && reader === mailReader(`${channelId}:member`)) return null;
  const stranger = reader?.startsWith("mail:") && !reader.endsWith(":member");
  const people = new Map<string, Promise<string | null>>();
  const personOf = (messageId: string) => {
    let found = people.get(messageId);
    if (!found) {
      found = readerOfMessage(db, orgId, messageId);
      people.set(messageId, found);
    }
    return found;
  };
  const runs = new Map<string, Promise<string | null>>();
  const ofRun = async (runId: string) => {
    let found = runs.get(runId);
    if (!found) {
      found = readerOfRun(db, orgId, runId);
      runs.set(runId, found);
    }
    return (await found) === reader;
  };
  /** Every message exists and was made for the same person; none at all proves nothing. */
  const ofMessages = async (ids: string[]) => {
    const unique = [...new Set(ids)];
    if (unique.length === 0) return false;
    const found = await db
      .select({ id: messages.id })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          inArray(messages.id, unique),
          !stranger
            ? undefined
            : mailRoom
              ? ne(messages.authorType, "agent")
              : sql`${messages.meta}->>'bodyCode' is null`,
        ),
      );
    if (found.length !== unique.length) return false;
    return (await Promise.all(unique.map(personOf))).every((p) => p === reader);
  };
  return {
    channelId,
    ofMessages,
    /**
     * A memory or summary from this DM only when every message it came from was; one from elsewhere passes. A
     * summary or profile that may cover more messages than it names (a period's, a capped thread's, an entity's, which
     * names those of its newest note) never does.
     */
    item: (item: { kind: string; channelIds: string[]; sourceIds: string[] }) => {
      if (!item.channelIds.includes(channelId)) return Promise.resolve(true);
      if (
        item.kind === "period_summary" ||
        item.kind === "entity_profile" ||
        (item.kind === "thread_summary" && item.sourceIds.length >= SUMMARY_SOURCES_KEPT)
      )
        return Promise.resolve(false);
      return ofMessages(item.sourceIds);
    },
    ofRun,
  };
}

/** `agentsDmReads` for a run in its own conversation. */
export const readsOfRun = (db: Executor, run: { id: string; orgId: string; channelId: string }) =>
  agentsDmReads(db, run.orgId, run.channelId, () => readerOfRun(db, run.orgId, run.id));

export type AgentsDmReads = NonNullable<Awaited<ReturnType<typeof agentsDmReads>>>;
