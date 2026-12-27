import { type Database, rowsOf, type SQL, schema, sql } from "@agenteschat/db";
import { answersAppOf, answersAppSql } from "./app-answers";
import { readableChannelIds } from "./channels";
import { wordsOf } from "./confidential";
import { type PreviewMeta, previewMediaKind, previewMeta, readableBody } from "./message-preview";
import { hasRepliesSql, replyExcerpt } from "./messages";
import { quietNoticeSql, threadActivitySql } from "./notices";
import { requirePermission } from "./organizations";
import { workThreadTitleSql } from "./threads";

const {
  channels,
  channelReads,
  threadReads,
  agentWorks,
  messages,
  channelMembers,
  users,
  agents,
  threads,
  issues,
  artifacts,
  codeSessions,
} = schema;

/** How far back "Continuar de onde parou" looks: the 30 days also bound the partitions of `messages` it reads. */
export const RECENTS_DAYS = 30;
export const RECENTS_MAX = 20;
/**
 * A thread open beside its channel keeps reading both: a channel read this close to a thread's in it is the thread's
 * visit, not one of its own.
 */
const BESIDE_THREAD_MS = 2 * 60_000;
/** A write and a read this close are one visit, told as the write ("você respondeu"). */
const SAME_VISIT_MS = 2 * 60_000;

type Meta = Record<string, unknown> | null;
type Kind = "channel" | "dm" | "thread" | "task" | "file" | "code";

/** One place I was (`GET …/recents`): a conversation, a thread, or the chat of a task, a file or a code session. */
export interface RecentPlace {
  kind: Kind;
  channelId: string;
  /** A thread's root message; null for every other kind. */
  threadId: string | null;
  /** The thread's, task's, file's or session's title; a channel's name; null for a DM (`with` names it). */
  title: string | null;
  /** Where a thread lives: its channel's name, or null in a DM (`with` names it). */
  channelName: string | null;
  /** The other one of a DM, or of the DM a thread lives in. */
  with: { type: "person" | "agent"; id: string; name: string } | null;
  issueNumber: number | null;
  artifactId: string | null;
  codeSessionId: string | null;
  /** My last action there. */
  at: string;
  did: "wrote" | "read";
  lastMessage: {
    author: { type: "person" | "agent" | "app"; id: string | null };
    excerpt: string;
    meta: PreviewMeta | null;
    mediaKind: string | null;
    createdAt: string;
    mine: boolean;
  } | null;
  /** Someone wrote there after my last action. */
  unread: boolean;
}

interface Visit {
  channel_id: string;
  root_id: string | null;
  kind: Kind;
  at: Date | string;
  wrote_at: Date | string | null;
}

/**
 * The places I was in the last `RECENTS_DAYS`, newest action first, on every device: where I read (`channel_reads`,
 * `thread_reads`) or wrote. Anyone else's activity never moves a place. Only what I can still read (as
 * `readableChannelIds`), so a channel I left or a task taken from me drops out. "Marcar como lida" counts as a visit
 * too: the read tables can't tell them apart.
 */
export async function listRecents(
  db: Database,
  userId: string,
  orgId: string,
  limit = RECENTS_MAX,
): Promise<RecentPlace[]> {
  await requirePermission(db, userId, orgId, "read");
  const since = new Date(Date.now() - RECENTS_DAYS * 86_400_000).toISOString();
  // ponytail: channel_reads and thread_reads have no index by person; add (user_id, last_read_at) if this list slows.
  // A person can read a work thread just before its only request goes back, even on another device.
  // Count the visit in the original chat before grouping and suppressing nearby channel reads.
  // Keep explicit threads and every thread with a discussion. Never rewrite a person's read receipts.
  const visits = rowsOf<Visit>(
    await db.execute(sql`with mine as (
        select channel_id, null::uuid as root_id, last_read_at as at, false as wrote from ${channelReads}
          where org_id = ${orgId}::uuid and user_id = ${userId} and last_read_at > ${since}::timestamptz
        union all
        select r.channel_id, case when exists (
            select 1 from ${agentWorks} w
            where w.org_id = r.org_id and w.channel_id = r.channel_id and w.anchor_message_id = r.root_message_id
              and w.home_thread_id is null and not w.own_thread and w.how <> 'handed'
              and not exists (select 1 from ${threads} t where t.org_id = r.org_id and t.channel_id = r.channel_id
                and t.root_message_id = r.root_message_id)
              and not exists (select 1 from ${messages} reply where reply.org_id = r.org_id
                and reply.channel_id = r.channel_id and reply.thread_id = r.root_message_id and reply.deleted_at is null
                and ${threadActivitySql(sql`reply.meta`)})
          ) then null else r.root_message_id end, r.last_read_at, false from ${threadReads} r
          where r.org_id = ${orgId}::uuid and r.user_id = ${userId} and r.last_read_at > ${since}::timestamptz
        union all
        select channel_id, thread_id, max(created_at), true from ${messages}
          where org_id = ${orgId}::uuid and author_user_id = ${userId} and created_at > ${since}::timestamptz
            and deleted_at is null
          group by channel_id, thread_id
      )
      select m.channel_id, case when c.kind in ('task', 'file', 'code') then null else m.root_id end as root_id,
        c.kind, max(m.at) as at, max(m.at) filter (where m.wrote) as wrote_at
      from mine m join ${channels} c on c.id = m.channel_id and c.org_id = ${orgId}::uuid and c.archived_at is null
      group by 1, 2, 3
      order by 4 desc
      limit ${limit * 4}`),
  );
  const readable = await readableChannelIds(
    db,
    orgId,
    userId,
    visits.map((v) => v.channel_id),
  );
  const ms = (v: Date | string) => new Date(v).getTime();
  const threadAt = new Map<string, number[]>();
  for (const v of visits) if (v.root_id) threadAt.set(v.channel_id, [...(threadAt.get(v.channel_id) ?? []), ms(v.at)]);
  const places = visits
    .filter((v) => readable.has(v.channel_id))
    .filter(
      (v) => v.root_id || !(threadAt.get(v.channel_id) ?? []).some((t) => Math.abs(t - ms(v.at)) < BESIDE_THREAD_MS),
    )
    .slice(0, limit);
  if (places.length === 0) return [];

  const ids = [...new Set(places.map((p) => p.channel_id))];
  const roots = places.flatMap((p) => (p.root_id ? [p.root_id] : []));
  const idList = `{${ids.join(",")}}`;
  // A place's newest message that shows (as `listDms`): a thread's replies, a channel's own line (not its threads'), the
  // whole chat of a task, a file or a session.
  const newest = (only: SQL) => sql`select * from (
        (select m.body, m.meta, m.created_at, m.author_type, m.author_user_id, m.author_agent_id from ${messages} m
          where p.root_id is not null and m.org_id = ${orgId}::uuid and m.thread_id = p.root_id
            and m.deleted_at is null and ${threadActivitySql(sql`m.meta`)} and ${only}
          order by m.created_at desc limit 1)
        union all
        (select m.body, m.meta, m.created_at, m.author_type, m.author_user_id, m.author_agent_id from ${messages} m
          where p.root_id is null and m.org_id = ${orgId}::uuid and m.channel_id = p.channel_id
            and (p.whole or m.thread_id is null) and m.deleted_at is null
            and not (m.author_type = 'person' and m.meta->'routine' is not null)
            and not ${quietNoticeSql(sql`m.meta`)} and m.meta->>'mediaAfter' is null and ${only}
          order by m.created_at desc limit 1)) x order by created_at desc limit 1`;
  const [named, peers, rootRows, tasks, files, sessions, lasts] = await Promise.all([
    db.execute(sql`select id, name from ${channels} where id = any(${idList}::uuid[])`),
    db.execute(sql`select cm.channel_id, cm.user_id, cm.agent_id, u.name as user_name, a.name as agent_name
      from ${channelMembers} cm left join ${users} u on u.id = cm.user_id left join ${agents} a on a.id = cm.agent_id
      join ${channels} c on c.id = cm.channel_id and c.kind = 'dm'
      where cm.channel_id = any(${idList}::uuid[]) and (cm.user_id is null or cm.user_id <> ${userId})`),
    roots.length === 0
      ? []
      : db.execute(sql`select r.id, r.body, r.meta, coalesce(t.title, ${workThreadTitleSql(sql`r`)}) as title from ${messages} r
          left join ${threads} t on t.org_id = r.org_id and t.root_message_id = r.id
          where r.org_id = ${orgId}::uuid and r.id = any(${`{${roots.join(",")}}`}::uuid[])
            -- A thread that goes on without its first message is still a place, by its own title.
            and (r.deleted_at is null or (t.title is not null and ${hasRepliesSql(orgId, sql`r.id`)}))`),
    db.execute(sql`select conversation_channel_id as channel_id, number, title from ${issues}
      where org_id = ${orgId}::uuid and conversation_channel_id = any(${idList}::uuid[])`),
    db.execute(sql`select conversation_channel_id as channel_id, id, title from ${artifacts}
      where org_id = ${orgId}::uuid and conversation_channel_id = any(${idList}::uuid[]) and deleted_at is null`),
    db.execute(sql`select channel_id, id, title from ${codeSessions}
      where org_id = ${orgId}::uuid and channel_id = any(${idList}::uuid[]) and archived_at is null`),
    // An answer to my own AI app is no news for me (`answersAppOf`): the one before it, since my visit, may be.
    db.execute(sql`select p.channel_id, p.root_id, lm.*, nm.created_at as news_at, nm.author_user_id as news_user_id
      from unnest(
        ${`{${places.map((p) => p.channel_id).join(",")}}`}::uuid[],
        ${`{${places.map((p) => p.root_id ?? "NULL").join(",")}}`}::uuid[],
        ${`{${places.map((p) => p.kind === "task" || p.kind === "file" || p.kind === "code").join(",")}}`}::boolean[],
        ${`{${places.map((p) => `"${new Date(p.at).toISOString()}"`).join(",")}}`}::timestamptz[]
      ) as p(channel_id, root_id, whole, at)
      cross join lateral (${newest(sql`true`)}) lm
      left join lateral (${newest(sql`${answersAppSql(sql`lm.meta`, userId)} and m.created_at > p.at
        and not ${answersAppSql(sql`m.meta`, userId)}`)}) nm on true`),
  ]);

  const nameOf = new Map(rowsOf<{ id: string; name: string }>(named).map((r) => [r.id, r.name]));
  const peerOf = new Map(
    rowsOf<{
      channel_id: string;
      user_id: string | null;
      agent_id: string | null;
      user_name: string | null;
      agent_name: string | null;
    }>(peers).map((r) => [
      r.channel_id,
      r.agent_id
        ? { type: "agent" as const, id: r.agent_id, name: r.agent_name ?? "" }
        : { type: "person" as const, id: r.user_id ?? "", name: r.user_name ?? "" },
    ]),
  );
  const rootOf = new Map(
    rowsOf<{ id: string; body: string; meta: Meta; title: string | null }>(rootRows).map((r) => [
      r.id,
      r.title || replyExcerpt(readableBody(wordsOf(r.body, r.meta), r.meta), 120),
    ]),
  );
  const taskOf = new Map(
    rowsOf<{ channel_id: string; number: number; title: string }>(tasks).map((r) => [r.channel_id, r]),
  );
  const fileOf = new Map(
    rowsOf<{ channel_id: string; id: string; title: string }>(files).map((r) => [r.channel_id, r]),
  );
  const sessionOf = new Map(
    rowsOf<{ channel_id: string; id: string; title: string }>(sessions).map((r) => [r.channel_id, r]),
  );
  const lastOf = new Map(
    rowsOf<{
      channel_id: string;
      root_id: string | null;
      body: string;
      meta: Meta;
      created_at: Date | string;
      author_type: "person" | "agent" | "app";
      author_user_id: string | null;
      author_agent_id: string | null;
      news_at: Date | string | null;
      news_user_id: string | null;
    }>(lasts).map((r) => [`${r.channel_id}:${r.root_id ?? ""}`, r]),
  );

  return places.flatMap((p): RecentPlace[] => {
    const task = p.kind === "task" ? taskOf.get(p.channel_id) : undefined;
    const file = p.kind === "file" ? fileOf.get(p.channel_id) : undefined;
    const session = p.kind === "code" ? sessionOf.get(p.channel_id) : undefined;
    const rootTitle = p.root_id ? rootOf.get(p.root_id) : undefined;
    // A thread whose root is gone, or a chat whose task, file or session is: nothing to go back to.
    if (p.root_id ? rootTitle === undefined : (p.kind === "task" && !task) || (p.kind === "file" && !file)) return [];
    if (p.kind === "code" && !session) return [];
    const inDm = p.kind === "dm";
    const last = lastOf.get(`${p.channel_id}:${p.root_id ?? ""}`);
    const at = ms(p.at);
    const wroteAt = p.wrote_at ? ms(p.wrote_at) : null;
    const lastAt = last ? ms(last.created_at) : 0;
    const mine = last?.author_user_id === userId;
    return [
      {
        kind: p.root_id ? "thread" : (p.kind as Kind),
        channelId: p.channel_id,
        threadId: p.root_id,
        title:
          rootTitle ??
          task?.title ??
          file?.title ??
          session?.title ??
          (inDm ? null : (nameOf.get(p.channel_id) ?? null)),
        channelName: p.root_id && !inDm ? (nameOf.get(p.channel_id) ?? null) : null,
        with: inDm ? (peerOf.get(p.channel_id) ?? null) : null,
        issueNumber: task ? Number(task.number) : null,
        artifactId: file?.id ?? null,
        codeSessionId: session?.id ?? null,
        at: new Date(at).toISOString(),
        did: wroteAt !== null && at - wroteAt < SAME_VISIT_MS ? "wrote" : "read",
        lastMessage: last
          ? {
              author: {
                type: last.author_type,
                id: last.author_type === "agent" ? last.author_agent_id : last.author_user_id,
              },
              excerpt: replyExcerpt(readableBody(wordsOf(last.body, last.meta), last.meta)),
              meta: previewMeta(last.meta),
              mediaKind: previewMediaKind(last.body, last.meta),
              createdAt: new Date(lastAt).toISOString(),
              mine,
            }
          : null,
        unread:
          answersAppOf(last?.meta) === userId
            ? Boolean(last?.news_at) && last?.news_user_id !== userId
            : Boolean(last) && !mine && lastAt > at,
      },
    ];
  });
}
