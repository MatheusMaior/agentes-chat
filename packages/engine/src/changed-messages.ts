import { and, type Executor, eq, inArray, schema, sql } from "@agenteschat/db";
import { runAuthorityById, strangerMail } from "./authority";
import { stubOf } from "./confidential";
import { cutText } from "./format";
import { forwardedNote, forwardedOf, wordsGone } from "./forwarded";
import { relayedPersonMessage } from "./message-origin";
import { askedFromOutside } from "./outsider";
import { inChannelRun } from "./run-scope";
import type { AgentRun } from "./runs";
import { neutralizeUntrusted } from "./untrusted";

const { agentRuns, agentRunSteps, messages, messageVersions, users } = schema;

/**
 * What an agent is told of messages that changed after it read them (ADR 0336 §9). A run reads its conversation once and
 * a computer's session goes on from one run to the next, so neither sees an edit, a delete or an Undo by itself. Each
 * change is told once: the step that keeps it (`toldChanges`) is what says so, whichever process told it.
 */

/** One change to a message (`message_versions`) a run hasn't been told of. */
export interface MessageChange {
  id: string;
  kind: "edit" | "delete" | "restore";
  messageId: string;
  /** What it passes on was deleted or came back (`followSources`), not the message itself. */
  passedOn: boolean;
}

/** How a run ended whose message was deleted before it began (its `continuation` step's `rule`): Undo asks it again. */
export const MESSAGE_DELETED = "message_deleted";

/** The step that says a run was told of these. One sent to it that came back is read only now, as any that joins it. */
export const toldStep = (changes: MessageChange[], told: ToldChanges) => ({
  toldChanges: changes.map((c) => c.id),
  ...(told.joined.length > 0 ? { steeredMessageIds: told.joined } : {}),
});

/** Messages whose changes are told at once; the next step reads on. */
export const CHANGES_PAGE = 20;

/** Spelled out: a one-table select renders its columns unqualified. */
const own = sql`"agent_runs"`;

const idList = (ids: string[]) => sql`${`{${ids.join(",")}}`}::uuid[]`;

/**
 * SQL, read beside a run's trigger, before its history: the changes since the run was made to what is there up to the
 * trigger. The history read next has them, so they are no news to the run (`untoldChanges`, `inContext`).
 */
export const changedBefore = (run: Pick<AgentRun, "createdAt">) => sql<string[]>`array(
  select v.id from ${messageVersions} v
  where v.org_id = "messages".org_id and v.channel_id = "messages".channel_id
    and v.created_at > ${run.createdAt.toISOString()}::timestamptz and v.message_created_at <= "messages".created_at)`;

/**
 * SQL, read beside a run's inbox: the changes it hasn't been told of, oldest first. To messages of its conversation
 * that it read (there when it started, or read as they came) or wrote, and those its agent's run here before it read
 * and that changed since; an earlier run that never had a turn read nothing. A message deleted before the run it was
 * sent to read it is read here once it is back. `inContext`: made after the run, yet before it read its history
 * (`changedBefore`), so only what the run before it had read is told of them.
 *
 * Read at every step, and almost always empty. The planner can't tell: it guesses a range on `created_at` that comes
 * from the run at a third of the table, and joins the whole of `messages` to it. So the channel's changes of the last
 * day come first (`offset 0` and the `limit`s keep each part apart), and all else is looked up by id for those alone.
 */
export const untoldChanges = (inContext: string[] = []) => {
  const before = sql`(v.created_at <= ${own}.created_at or v.id = any(${idList(inContext)}))`;
  return sql<MessageChange[]>`coalesce((
  select json_agg(json_build_object('id', c.id, 'kind', c.kind, 'messageId', c.message_id, 'passedOn', c.passed_on)
      order by c.created_at, c.id)
  from (select * from (
    select v.id, v.kind, v.message_id, v.created_at, v.meta ? 'passedOn' as passed_on,
      dense_rank() over (order by v.message_id) as nth
    from (select * from ${messageVersions} mv
      where mv.org_id = ${own}.org_id and mv.channel_id = ${own}.channel_id
        and mv.created_at > ${own}.created_at - interval '1 day'
      order by mv.created_at offset 0) v
    cross join lateral (select id, thread_id, meta, agent_run_id from ${messages}
      where org_id = v.org_id and id = v.message_id
        and created_at >= v.message_created_at and created_at < v.message_created_at + interval '1 millisecond'
      limit 1) m
    cross join lateral (
      select ${own}.id, ${own}.trigger_message_id, ${own}.created_at where not ${before}
      union all
      (select p.id, p.trigger_message_id, p.created_at from ${agentRuns} p
      where ${before} and p.org_id = ${own}.org_id and p.agent_id = ${own}.agent_id
        and p.channel_id = ${own}.channel_id and p.created_at < ${own}.created_at and not p.background
        and p.turns > 0
        and case when ${inChannelRun(own)} then ${inChannelRun(sql`p`)} else p.thread_root_id = ${own}.thread_root_id end
      order by p.created_at desc limit 1)
    ) r
    where (m.id = ${own}.thread_root_id or m.thread_id = ${own}.thread_root_id
        or (m.thread_id is null and ${inChannelRun(own)}))
      and ((v.created_at > r.created_at and (m.id = r.trigger_message_id or m.agent_run_id = r.id
          or v.message_created_at <= r.created_at))
        or exists (select 1 from ${agentRunSteps} s where s.run_id = r.id and s.created_at < v.created_at
          and s.kind = 'context' and s.data->'steeredMessageIds' ? m.id::text)
        or (v.kind = 'restore' and not v.meta ? 'passedOn' and m.meta->'steeredRunIds' ? r.id::text))
      and not exists (select 1 from ${agentRunSteps} s where s.run_id in (r.id, ${own}.id)
        and s.kind = 'context' and s.data->'toldChanges' ? v.id::text offset 0)
    ) told where nth <= ${CHANGES_PAGE}) c), '[]'::json)`;
};

/** The changes a step's `toldChanges` names. */
export const changesById = (db: Executor, orgId: string, ids: string[]): Promise<MessageChange[]> =>
  db
    .select({
      id: messageVersions.id,
      kind: messageVersions.kind,
      messageId: messageVersions.messageId,
      passedOn: sql<boolean>`${messageVersions.meta} ? 'passedOn'`,
    })
    .from(messageVersions)
    .where(and(eq(messageVersions.orgId, orgId), inArray(messageVersions.id, ids)))
    .orderBy(messageVersions.createdAt, messageVersions.id);

export interface ToldChanges {
  /** What the agent reads; null: nothing it needs to know. */
  text: string | null;
  /** The message the run answers is gone. */
  triggerGone: boolean;
  /** Messages sent to the run, beside its trigger, that are back with their words. */
  joined: string[];
}

const at = (d: Date) => `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;

const STOP =
  " Stop what it asked for, unless a step is half done. If you already did something for it, say what in one line; if not and nothing else waits for your answer, end your turn without writing anything.";

export type ToldRun = Pick<AgentRun, "id" | "orgId" | "agentId" | "channelId" | "triggerMessageId" | "threadRootId">;

/** These changes as the run reads them, each message as it is now. */
export async function changesText(db: Executor, run: ToldRun, changes: MessageChange[]): Promise<ToldChanges> {
  const told: ToldChanges = { text: null, triggerGone: false, joined: [] };
  if (changes.length === 0) return told;
  const authority = await runAuthorityById(db, run.orgId, run.id);
  // What a stranger's run reads can be asked out of it, and these are the words of people here.
  if (strangerMail(authority)) return told;
  const apart = (authority.kind === "person" && authority.apart === true) || (await askedFromOutside(db, run));
  const rows = await db
    .select({
      id: messages.id,
      threadId: messages.threadId,
      createdAt: messages.createdAt,
      authorType: messages.authorType,
      authorAgentId: messages.authorAgentId,
      origin: messages.origin,
      body: messages.body,
      meta: messages.meta,
      deletedAt: messages.deletedAt,
      name: users.name,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.authorUserId))
    .where(
      and(
        eq(messages.orgId, run.orgId),
        inArray(
          messages.id,
          changes.map((c) => c.messageId),
        ),
      ),
    );
  const byId = new Map(rows.map((m) => [m.id, m]));
  // An administrator may have deleted it: not who wrote it.
  const by = new Map(
    (
      await db
        .select({ id: messageVersions.id, name: users.name })
        .from(messageVersions)
        .innerJoin(users, eq(users.id, messageVersions.byUserId))
        .where(
          inArray(
            messageVersions.id,
            changes.map((c) => c.id),
          ),
        )
    ).map((v) => [v.id, v.name]),
  );
  const lines: string[] = [];
  for (const id of new Set(changes.map((c) => c.messageId))) {
    const m = byId.get(id);
    if (!m || (apart && m.id !== run.threadRootId && m.threadId !== run.threadRootId)) continue;
    const its = changes.filter((c) => c.messageId === id);
    const kinds = new Set(its.filter((c) => !c.passedOn).map((c) => c.kind));
    const passed = its.find((c) => c.passedOn);
    const author = m.name ?? "Someone";
    const who = by.get(its.filter((c) => !c.passedOn).at(-1)?.id ?? "") ?? author;
    const isTrigger = id === run.triggerMessageId;
    const steered = m.meta.steeredRunIds;
    const asked = isTrigger || (Array.isArray(steered) && steered.includes(run.id));
    const which = asked
      ? "a message you were working on"
      : m.authorAgentId === run.agentId
        ? "a message of yours"
        : "a message of this conversation";
    if (wordsGone(m)) {
      if (isTrigger) told.triggerGone = true;
      const what = m.deletedAt
        ? `${who} deleted ${which}, sent ${at(m.createdAt)}`
        : `What ${author} forwarded in ${which}, sent ${at(m.createdAt)}, was deleted since`;
      lines.push(`[${what}. Don't act on it or repeat what it said.${asked ? STOP : ""}]`);
      continue;
    }
    const back = kinds.has("restore") && !kinds.has("delete");
    // Deleted and back before it was told of either: nothing happened.
    if (!back && !kinds.has("edit") && !passed) continue;
    const shown = stubOf(m);
    const words = cutText(shown.body, 1500);
    const text = [relayedPersonMessage(m) ? neutralizeUntrusted(words) : words, forwardedNote(shown, { cutFor: id })]
      .filter(Boolean)
      .join("\n");
    if (back && asked && !isTrigger) told.joined.push(id);
    if (!back && passed) {
      const forwarded = forwardedOf(m.meta);
      const what = `${author} forwarded in ${which} (id ${id}, sent ${at(m.createdAt)})`;
      if (forwarded?.changedAt)
        lines.push(
          `[${forwarded.deleted ? "What" : "Part of what"} ${what} was deleted since. Don't act on that or repeat what it said. The rest stands, and now reads: ${text}]`,
        );
      else if (passed.kind === "restore") lines.push(`[What ${what} was deleted, and is back. It reads: ${text}]`);
    }
    if (!back && !kinds.has("edit")) continue;
    lines.push(
      back
        ? `[${who} brought back a message they had deleted (id ${id}).${asked ? " It counts again: do what it asks." : ""} It reads: ${text}]`
        : `[${who} edited a message (id ${id}). ${asked ? "Go by the new words" : "Take it into account; by itself it asks nothing new of you"}. It now reads: ${text}\nWhat it said before: expand ${id}]`,
    );
  }
  if (lines.length > 0) told.text = lines.join("\n\n");
  return told;
}
