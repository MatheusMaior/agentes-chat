import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, desc, type Executor, eq, inArray, isNull, ne, schema, sql } from "@agenteschat/db";
import type { Agent } from "./agents";
import { answersAppSql } from "./app-answers";
import { audienceError, canTalkTo, managesAgent, speakerOf } from "./audience";
import { caches } from "./cache";
import { wordsOf } from "./confidential";
import { getChannelCached } from "./context";
import { sha256 } from "./crypto";
import { ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishChannelEvent, publishPlaceVisited, publishUserEvent } from "./events";
import { followsThreadSql, threadReadAtSql } from "./follows";
import { landedAfterSql } from "./message-place";
import { type PreviewMeta, previewMediaKind, previewMeta, readableBody } from "./message-preview";
import { agentsTalkSql, quietNoticeSql } from "./notices";
import { readConversationNotifications, resolveNotifications, unaskedGroup } from "./notifications";
import { can, getMembership, type Membership, requirePermission } from "./organizations";
import { isRightHand } from "./right-hand";
import { accountInUse, closedRefusal } from "./standing";

const { channels, channelMembers, channelReads, messages, agents, users, organizationMembers } = schema;

export type DmTarget = { userId: string } | { agentId: string };

const keyOf = (participants: string[]) => [...new Set(participants)].sort().join("|");

/** The people a DM's key names (`u:` participants), none in a DM between agents. */
export const dmPeople = (dmKey: string | null) =>
  (dmKey ?? "").split("|").flatMap((p) => (p.startsWith("u:") ? [p.slice(2)] : []));

/**
 * The refusal for a person whose roles lack `dm_agents` writing to an agent in a DM (ADR 0085 addendum of 2026-12-02),
 * null when they may. Their right hand is never kept out, and agents still write to them (`openPersonAgentDm`).
 */
export function noDmRefusal(
  membership: Pick<Membership, "permissions">,
  agent: Pick<Agent, "id" | "name" | "builtin">,
): ForbiddenError | null {
  if (isRightHand(agent) || can(membership, "dm_agents")) return null;
  return new ForbiddenError(
    `Your roles don't include direct conversations with agents. Call ${agent.name} in a channel, where the team follows along.`,
    "audience.no_dm",
    { agentId: agent.id, agentName: agent.name },
  );
}

/** `noDmRefusal` for a message a person writes in a channel: thrown in their DM with an agent, nothing elsewhere. */
export async function requireDmWriter(
  db: Executor,
  orgId: string,
  membership: Pick<Membership, "permissions">,
  channel: { kind: string; dmKey: string | null },
) {
  if (channel.kind !== "dm" || can(membership, "dm_agents")) return;
  const agentId = (channel.dmKey ?? "")
    .split("|")
    .find((p) => p.startsWith("a:"))
    ?.slice(2);
  if (!agentId) return;
  const [agent] = await db
    .select({ id: agents.id, name: agents.name, builtin: agents.builtin })
    .from(agents)
    .where(and(eq(agents.orgId, orgId), eq(agents.id, agentId)));
  const refusal = agent && noDmRefusal(membership, agent);
  if (refusal) throw refusal;
}

/** Of these people, the ones who are members of the workspace and not blocked. */
async function presentPeople(db: Executor, orgId: string, userIds: string[]) {
  if (userIds.length === 0) return [];
  const rows = await db
    .select({ userId: organizationMembers.userId })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .where(and(eq(organizationMembers.orgId, orgId), inArray(organizationMembers.userId, userIds), accountInUse));
  return rows.map((r) => r.userId);
}

async function readmit(db: Executor, orgId: string, channelId: string, userIds: string[]) {
  if (userIds.length === 0) return;
  const back = await db
    .insert(channelMembers)
    .values(userIds.map((userId) => ({ orgId, channelId, userId })))
    .onConflictDoNothing()
    .returning({ id: channelMembers.id });
  if (back.length) caches.channelMembers.delete(`${orgId}:${channelId}`);
}

/**
 * An existing DM, opened again: the people its key names who are members of the workspace again come back into it.
 * Removal takes someone out of their DMs and a DM can't be joined, so without this a person invited back would find
 * every old DM closed to them for good.
 */
async function reopenDm(
  db: Executor,
  orgId: string,
  dm: { id: string; dmKey: string | null; archivedAt: Date | null },
) {
  if (dm.archivedAt) await db.update(channels).set({ archivedAt: null }).where(eq(channels.id, dm.id));
  await readmit(db, orgId, dm.id, await presentPeople(db, orgId, dmPeople(dm.dmKey)));
}

/**
 * A person opens a DM the other one started: until now their list left it out (`listDms`), from here on it holds it.
 * The read sits where the DM began, so it marks nothing read. True when it joined their list just now.
 */
async function openedByTheOther(
  db: Executor,
  orgId: string,
  dm: { id: string; createdAt: Date; createdByUserId: string | null },
  userId: string,
) {
  if (dm.createdByUserId === userId) return false;
  const seen = await db
    .insert(channelReads)
    .values({ orgId, channelId: dm.id, userId, lastReadAt: dm.createdAt })
    .onConflictDoNothing()
    .returning({ userId: channelReads.userId });
  return seen.length > 0;
}

/**
 * Someone joining the workspace again goes back into their old DMs whose other people are all still in it, so a
 * colleague writing in the old DM from the sidebar reaches them without anyone opening it anew.
 */
export async function restoreDms(db: Executor, orgId: string, userId: string) {
  const dms = await db
    .select({ id: channels.id, dmKey: channels.dmKey })
    .from(channels)
    .where(and(eq(channels.orgId, orgId), eq(channels.kind, "dm"), sql`${channels.dmKey} like ${`%u:${userId}%`}`));
  for (const dm of dms) {
    const named = dmPeople(dm.dmKey);
    if (!named.includes(userId)) continue;
    const present = await presentPeople(db, orgId, named);
    if (present.length === named.length) await readmit(db, orgId, dm.id, named);
  }
}

/**
 * Opens a direct conversation with a person or an agent (creates it the
 * first time). A DM is a private channel of kind `dm` with exactly its
 * participants; nobody else can join or read it. In a DM with an agent, the
 * agent answers every message from the person (no router).
 */
export async function openDm(
  db: Database,
  actorId: string,
  orgId: string,
  target: DmTarget,
  options: { pubsub?: PubSub } = {},
) {
  const membership = await requirePermission(db, actorId, orgId, "post");
  let other: string;
  let blockedAgent: Agent | null = null;
  let noDm: ForbiddenError | null = null;
  if ("userId" in target) {
    if (target.userId === actorId) throw new ValidationError("Pick someone else");
    if (!(await getMembership(db, target.userId, orgId)))
      throw new NotFoundError("That person is not in this organization");
    other = `u:${target.userId}`;
  } else {
    const [agent] = await db
      .select()
      .from(agents)
      .where(and(eq(agents.id, target.agentId), eq(agents.orgId, orgId), isNull(agents.archivedAt)));
    if (!agent) throw new NotFoundError("Agent not found");
    // Who manages the agent opens it anyway (its composer says why it won't answer and offers to let them in); a
    // private agent stays closed to who merely holds "Editar qualquer agente" (ADR 0085 addendum of 2026-11-17).
    if (!canTalkTo(agent, actorId, speakerOf(membership)) && !managesAgent(agent, actorId, membership))
      blockedAgent = agent;
    noDm = noDmRefusal(membership, agent);
    other = `a:${target.agentId}`;
  }
  const dmKey = keyOf([`u:${actorId}`, other]);
  const existing = async () =>
    (
      await db
        .select()
        .from(channels)
        .where(and(eq(channels.orgId, orgId), eq(channels.dmKey, dmKey)))
    )[0];
  const found = await existing();
  // Being deleted, the workspace opens the DMs it has as they are, bringing nobody back, and starts none (ADR 0088 §7).
  const closed = closedRefusal(membership.standing);
  if (closed) {
    if (!found) throw closed;
    return found;
  }
  // A new DM with an agent this person can't talk to isn't started (unless they manage agents); an old one stays readable.
  if (!found && blockedAgent) throw await audienceError(db, blockedAgent, actorId);
  if (!found && noDm) throw noDm;
  if (found) await reopenDm(db, orgId, found);
  const created = found
    ? null
    : await db.transaction(async (tx) => {
        const [channel] = await tx
          .insert(channels)
          .values({
            orgId,
            name: `dm-${sha256(`${orgId}|${dmKey}`).slice(0, 20)}`,
            visibility: "private",
            kind: "dm",
            dmKey,
            createdByUserId: actorId,
          })
          .onConflictDoNothing()
          .returning();
        if (!channel) return null;
        await tx.insert(channelMembers).values({ orgId, channelId: channel.id, userId: actorId });
        await tx
          .insert(channelMembers)
          .values(
            "userId" in target
              ? { orgId, channelId: channel.id, userId: target.userId }
              : { orgId, channelId: channel.id, agentId: target.agentId },
          );
        return channel;
      });
  if (created && "agentId" in target) caches.scopes.deletePrefix(`${orgId}:${target.agentId}:visible`);
  const channel = found ?? created ?? (await existing()); // a concurrent open won the race
  if (!channel) throw new Error("could not open the conversation");
  // In my list on my other devices, before anyone writes in it. Never the other's: it reaches them with its first
  // message (`channel.activity`), an unused DM being noise there.
  if (created || found?.archivedAt || ("userId" in target && (await openedByTheOther(db, orgId, channel, actorId))))
    await publishUserEvent(options.pubsub, orgId, actorId, { type: "channels.changed" });
  return channel;
}

/**
 * The DM between a person and an agent, opened by the agent (`send_dm`): created the first time with
 * both as members, the same conversation the person opens with `openDm`. Who may talk to the agent
 * isn't checked: the agent may write to anyone in the organization; the person's replies only get an
 * answer when they may talk to it.
 */
export async function openPersonAgentDm(db: Executor, orgId: string, userId: string, agentId: string) {
  const dmKey = personAgentDmKey(userId, agentId);
  const existing = async () =>
    (
      await db
        .select()
        .from(channels)
        .where(and(eq(channels.orgId, orgId), eq(channels.dmKey, dmKey)))
    )[0];
  const found = await existing();
  if (found) {
    await reopenDm(db, orgId, found);
    return found;
  }
  const [channel] = await db
    .insert(channels)
    .values({
      orgId,
      name: `dm-${sha256(`${orgId}|${dmKey}`).slice(0, 20)}`,
      visibility: "private",
      kind: "dm",
      dmKey,
    })
    .onConflictDoNothing()
    .returning();
  if (channel) {
    await db.insert(channelMembers).values([
      { orgId, channelId: channel.id, userId },
      { orgId, channelId: channel.id, agentId },
    ]);
    caches.scopes.deletePrefix(`${orgId}:${agentId}:visible`);
    return channel;
  }
  const raced = await existing(); // a concurrent open won the race
  if (!raced) throw new Error("could not open the conversation");
  return raced;
}

/** The DM key of a conversation between a person and an agent. */
export const personAgentDmKey = (userId: string, agentId: string) => keyOf([`u:${userId}`, `a:${agentId}`]);

/** The DM two people have already, if any: never opened for them here. */
export const peopleDmOf = (db: Executor, orgId: string, a: string, b: string) =>
  db
    .select({ id: channels.id, kind: channels.kind })
    .from(channels)
    .where(
      and(eq(channels.orgId, orgId), eq(channels.dmKey, keyOf([`u:${a}`, `u:${b}`])), isNull(channels.archivedAt)),
    );

/** The DM key of a conversation between two agents (`ask_agent`, ADR 0034): no person in it. */
export const agentDmKey = (a: string, b: string) => keyOf([`a:${a}`, `a:${b}`]);

/** A DM between agents only: no person reads it, so nobody there can answer a question. */
export const isAgentOnlyDm = (channel: { kind: string; dmKey: string | null }) =>
  channel.kind === "dm" && channel.dmKey !== null && !channel.dmKey.includes("u:");

/** The run's conversation is a DM between agents only (`isAgentOnlyDm`). */
export async function inAgentOnlyDm(ctx: { db: Executor; orgId: string; channelId: string }) {
  const channel = await getChannelCached(ctx.db as Database, ctx.orgId, ctx.channelId);
  return Boolean(channel && isAgentOnlyDm(channel));
}

/**
 * Opens the private conversation between two agents (creates it the first
 * time): a `dm` channel with both agents as its only members. Where one
 * agent consults another; no person is a member.
 */
export async function openAgentDm(db: Executor, orgId: string, a: string, b: string) {
  const dmKey = agentDmKey(a, b);
  const existing = async () =>
    (
      await db
        .select()
        .from(channels)
        .where(and(eq(channels.orgId, orgId), eq(channels.dmKey, dmKey)))
    )[0];
  const found = await existing();
  if (found) {
    if (found.archivedAt) await db.update(channels).set({ archivedAt: null }).where(eq(channels.id, found.id));
    return found;
  }
  const [channel] = await db
    .insert(channels)
    .values({
      orgId,
      name: `dm-${sha256(`${orgId}|${dmKey}`).slice(0, 20)}`,
      visibility: "private",
      kind: "dm",
      dmKey,
    })
    .onConflictDoNothing()
    .returning();
  if (channel) {
    await db.insert(channelMembers).values([
      { orgId, channelId: channel.id, agentId: a },
      { orgId, channelId: channel.id, agentId: b },
    ]);
    return channel;
  }
  const raced = await existing(); // a concurrent open won the race
  if (!raced) throw new Error("could not open the conversation");
  return raced;
}

export interface DmSummary {
  channelId: string;
  with: { type: "person" | "agent"; id: string; name: string; handle: string | null };
  lastMessage: {
    id: string;
    /** The latest activity can be a reply, even when opening the DM leads to the main timeline. */
    threadId?: string;
    body: string;
    /** What the app needs to show a server-written body in the reader's language; null for a plain message. */
    meta: PreviewMeta | null;
    /** A GIF or a sticker sent with no text (ADR 0091): the app says which where `body` is empty; else null. */
    mediaKind: "gif" | "sticker" | "voice" | null;
    createdAt: Date;
    authorType: string;
    /** Written by the reader: the lists say "You:" before it. */
    mine: boolean;
  } | null;
  unread: number;
  /** Where the unread starts: when I last read it; null when I never did. */
  lastReadAt: Date | null;
  /** False until I first open it (no read of mine yet): the right hand waves on that first visit (ADR 0137 §6). */
  everRead: boolean;
  /** When the DM began: where it sorts until its first message. */
  openedAt: Date;
}

/**
 * My direct conversations, newest activity first (one with no message yet sorts by when it began, so a new one is on
 * top), with unread counts. An empty DM the other person opened isn't one yet: it shows with its first message, or
 * once I open it myself. A DM with an agent always shows. `only`: that one DM, as the list has it (`POST /dms`).
 */
export async function listDms(db: Database, actorId: string, orgId: string, only?: string): Promise<DmSummary[]> {
  await requirePermission(db, actorId, orgId, "read");
  const mine = await db
    .select({ id: channels.id, createdAt: channels.createdAt, createdByUserId: channels.createdByUserId })
    .from(channels)
    .innerJoin(channelMembers, and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, actorId)))
    .where(
      and(
        eq(channels.orgId, orgId),
        eq(channels.kind, "dm"),
        isNull(channels.archivedAt),
        only ? eq(channels.id, only) : undefined,
      ),
    );
  if (mine.length === 0) return [];
  const ids = mine.map((c) => c.id);
  // Each DM's newest message that shows, read backwards from its end (`(channel_id, created_at)`): never a DM's whole
  // history, sorted to keep one row.
  const newest = db
    .select({
      channelId: messages.channelId,
      id: messages.id,
      threadId: messages.threadId,
      body: messages.body,
      meta: messages.meta,
      createdAt: messages.createdAt,
      authorType: messages.authorType,
      authorUserId: messages.authorUserId,
    })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        sql`${messages.channelId} = dm.id`,
        isNull(messages.deletedAt),
        // A routine's call is hidden in the chat (only the agent's answer shows), so not the preview either.
        sql`not (${messages.authorType} = 'person' and ${messages.meta}->'routine' is not null)`,
        // Nor what only its agent reads, nor a receipt like a stopped task (ADR 0128).
        sql`not ${quietNoticeSql(sql`${messages.meta}`)}`,
        sql`not ${agentsTalkSql(sql`${messages.meta}`)}`,
        // An agent's sticker or GIF after its own reply (ADR 0091) is part of that reply: the reply is the preview.
        sql`${messages.meta}->>'mediaAfter' is null`,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1)
    .as("newest");
  const [others, reads, last, unreadRows] = await Promise.all([
    db
      .select({
        channelId: channelMembers.channelId,
        userId: channelMembers.userId,
        agentId: channelMembers.agentId,
        userName: users.name,
        agentName: agents.name,
        agentHandle: agents.handle,
      })
      .from(channelMembers)
      .leftJoin(users, eq(users.id, channelMembers.userId))
      .leftJoin(agents, eq(agents.id, channelMembers.agentId))
      .where(
        and(
          inArray(channelMembers.channelId, ids),
          sql`(${channelMembers.userId} is null or ${channelMembers.userId} <> ${actorId})`,
        ),
      ),
    db
      .select()
      .from(channelReads)
      .where(and(inArray(channelReads.channelId, ids), eq(channelReads.userId, actorId))),
    db
      .select({
        channelId: newest.channelId,
        id: newest.id,
        threadId: newest.threadId,
        body: newest.body,
        meta: newest.meta,
        createdAt: newest.createdAt,
        authorType: newest.authorType,
        authorUserId: newest.authorUserId,
      })
      .from(sql`unnest(${`{${ids.join(",")}}`}::uuid[]) as dm(id)`)
      .crossJoinLateral(newest),
    // Every DM's unread count in one query (each against my own read of it, or the beginning where I never read it),
    // not one query per DM: the list is read on every app load, and has a DM per agent and per person.
    db
      .select({ channelId: messages.channelId, n: sql<number>`count(*)::int` })
      .from(messages)
      .leftJoin(channelReads, and(eq(channelReads.channelId, messages.channelId), eq(channelReads.userId, actorId)))
      .where(
        and(
          eq(messages.orgId, orgId),
          inArray(messages.channelId, ids),
          isNull(messages.deletedAt),
          sql`(${messages.authorUserId} is null or ${messages.authorUserId} <> ${actorId})`,
          sql`not ${quietNoticeSql(sql`${messages.meta}`)}`,
          landedAfterSql(messages, sql`coalesce(${channelReads.lastReadAt}, 'epoch'::timestamptz)`),
          // A thread's reply by the channels' rule: only in one I follow or that mentions me, and haven't read there
          // (reading the thread clears it here too).
          sql`(${messages.threadId} is null or ((${actorId} = any(${messages.mentionedUserIds})
              or ${followsThreadSql(orgId, actorId, sql`${messages.threadId}`)})
            and ${landedAfterSql(messages, threadReadAtSql(orgId, actorId, sql`${messages.threadId}`))}))`,
          // Nor one more unread (ADR 0091): it is silent, as what my own AI app asked for and reads is for me (ADR 0071).
          sql`${messages.meta}->>'mediaAfter' is null`,
          sql`not ${answersAppSql(sql`${messages.meta}`, actorId)}`,
        ),
      )
      .groupBy(messages.channelId),
  ]);
  const readAt = new Map(reads.map((r) => [r.channelId, r.lastReadAt]));
  const unread = new Map(unreadRows.map((r) => [r.channelId, r.n]));
  const lastBy = new Map(last.map((m) => [m.channelId, m]));
  return mine
    .flatMap((c) => {
      const o = others.find((x) => x.channelId === c.id);
      if (!o) return [];
      const m = lastBy.get(c.id);
      if (!m && o.userId && c.createdByUserId !== actorId && !readAt.has(c.id)) return [];
      return [
        {
          channelId: c.id,
          with: o.agentId
            ? { type: "agent" as const, id: o.agentId, name: o.agentName ?? "", handle: o.agentHandle }
            : { type: "person" as const, id: o.userId ?? "", name: o.userName ?? "", handle: null },
          lastMessage: m
            ? {
                id: m.id,
                ...(m.threadId && { threadId: m.threadId }),
                body: readableBody(
                  wordsOf(m.body, m.meta as Record<string, unknown> | null),
                  m.meta as Record<string, unknown> | null,
                ).slice(0, 200),
                meta: previewMeta(m.meta as Record<string, unknown> | null),
                mediaKind: previewMediaKind(m.body, m.meta as Record<string, unknown> | null),
                createdAt: m.createdAt,
                authorType: m.authorType,
                mine: m.authorUserId === actorId,
              }
            : null,
          unread: unread.get(c.id) ?? 0,
          lastReadAt: readAt.get(c.id) ?? null,
          everRead: readAt.has(c.id),
          openedAt: c.createdAt,
          sortAt: m?.createdAt ?? c.createdAt,
        },
      ];
    })
    .sort((a, b) => b.sortAt.getTime() - a.sortAt.getTime())
    .map(({ sortAt: _, ...dm }) => dm);
}

/**
 * Marks a channel (or DM) read up to now for me. In a DM between people the other one hears it
 * (`channel.read`): their app says "Visto" under the last message I read. An agent's answers outside its threads
 * (`agent_reply`) and what the right hand wrote there by itself are seen, so they leave the inbox and never push
 * (ADR 0071); what else was said to me there is read (`readConversationNotifications`). An answer in a thread waits
 * for that thread to be opened (`markThreadRead`): the conversation's own view doesn't show it.
 */
export async function markChannelRead(
  db: Database,
  actorId: string,
  orgId: string,
  channelId: string,
  at = new Date(),
  pubsub?: PubSub,
) {
  const [member] = await db
    .select({ id: channelMembers.id, kind: channels.kind })
    .from(channelMembers)
    .innerJoin(channels, eq(channels.id, channelMembers.channelId))
    .where(
      and(eq(channelMembers.orgId, orgId), eq(channelMembers.channelId, channelId), eq(channelMembers.userId, actorId)),
    );
  if (!member) throw new NotFoundError("Channel not found");
  await db
    .insert(channelReads)
    .values({ orgId, channelId, userId: actorId, lastReadAt: at })
    .onConflictDoUpdate({ target: [channelReads.channelId, channelReads.userId], set: { lastReadAt: at } });
  // By place, not group key: a long work's end files its reply under `work_end:<id>`.
  await resolveNotifications({ db, pubsub }, orgId, {
    place: { channelId, threadId: null },
    userIds: [actorId],
    kind: "agent_reply",
  });
  await resolveNotifications({ db, pubsub }, orgId, { groupKeyPrefix: unaskedGroup(channelId), userIds: [actorId] });
  await readConversationNotifications({ db, pubsub }, orgId, actorId, { channelId }, at);
  const read = { type: "channel.read" as const, channelId, userId: actorId, lastReadAt: at.toISOString() };
  if (member.kind === "dm") await publishChannelEvent(pubsub, read);
  // My other devices: the conversation stops looking unread there too.
  await publishUserEvent(pubsub, orgId, actorId, read);
  await publishPlaceVisited(pubsub, orgId, actorId, { channelId, threadId: null, at });
}

/**
 * "Mark as unread": my read of a channel (or DM) moves back to just before its newest message someone else wrote, so
 * that message, and whatever landed after it, counts as unread again. With no such message nothing changes (false).
 * My other devices hear `channel.read` with the new mark. The others in a DM hear nothing and keep their "Visto": how
 * far I had read stays (`seenAt`, which `dmReads` says), as a read receipt is never taken back.
 */
export async function markChannelUnread(
  db: Database,
  actorId: string,
  orgId: string,
  channelId: string,
  pubsub?: PubSub,
): Promise<boolean> {
  const [member] = await db
    .select({ id: channelMembers.id })
    .from(channelMembers)
    .where(
      and(eq(channelMembers.orgId, orgId), eq(channelMembers.channelId, channelId), eq(channelMembers.userId, actorId)),
    );
  if (!member) throw new NotFoundError("Channel not found");
  // A message the unread counts count (`listChannels`, `listDms`): on the timeline, not mine, no notice, no media after,
  // no answer to my own AI app.
  const [newest] = await db
    .select({ createdAt: messages.createdAt })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, orgId),
        eq(messages.channelId, channelId),
        isNull(messages.threadId),
        isNull(messages.deletedAt),
        sql`(${messages.authorUserId} is null or ${messages.authorUserId} <> ${actorId})`,
        sql`not ${quietNoticeSql(sql`${messages.meta}`)}`,
        sql`${messages.meta}->>'mediaAfter' is null`,
        sql`not ${answersAppSql(sql`${messages.meta}`, actorId)}`,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(1);
  if (!newest) return false;
  // Read back cut to milliseconds (Postgres keeps microseconds): a millisecond before it still lies before it.
  const at = new Date(newest.createdAt.getTime() - 1);
  await db
    .insert(channelReads)
    .values({ orgId, channelId, userId: actorId, lastReadAt: at })
    .onConflictDoUpdate({
      target: [channelReads.channelId, channelReads.userId],
      set: { lastReadAt: at, seenAt: sql`greatest(${channelReads.seenAt}, ${channelReads.lastReadAt})` },
    });
  await publishUserEvent(pubsub, orgId, actorId, {
    type: "channel.read",
    channelId,
    userId: actorId,
    lastReadAt: at.toISOString(),
  });
  return true;
}

/**
 * Mutes (or unmutes) a channel for me: it never looks unread to me, though a mention of me still counts. My other
 * devices hear `channel.muted`. Not a DM: its lists count every unread message, muted or not.
 */
export async function setChannelMuted(
  db: Database,
  actorId: string,
  orgId: string,
  channelId: string,
  muted: boolean,
  pubsub?: PubSub,
) {
  const [member] = await db
    .select({ id: channelMembers.id, joinedAt: channelMembers.createdAt, kind: channels.kind })
    .from(channelMembers)
    .innerJoin(channels, eq(channels.id, channelMembers.channelId))
    .where(
      and(eq(channelMembers.orgId, orgId), eq(channelMembers.channelId, channelId), eq(channelMembers.userId, actorId)),
    );
  if (!member) throw new NotFoundError("Channel not found");
  if (member.kind === "dm") throw new ValidationError("Only a channel can be muted", "channel.mute_dm");
  // Never read yet: the new row reads from my joining (listChannels' fallback), so muting marks nothing read.
  await db
    .insert(channelReads)
    .values({ orgId, channelId, userId: actorId, muted, lastReadAt: member.joinedAt })
    .onConflictDoUpdate({ target: [channelReads.channelId, channelReads.userId], set: { muted } });
  await publishUserEvent(pubsub, orgId, actorId, { type: "channel.muted", channelId, muted });
}

/**
 * Where the other people of my DM stopped reading ("Visto"). Only in a DM: a channel never shows
 * who read what. Empty for a DM with an agent (its receipts say it).
 */
export async function dmReads(
  db: Database,
  actorId: string,
  orgId: string,
  channelId: string,
): Promise<{ userId: string; lastReadAt: string }[]> {
  const [member] = await db
    .select({ kind: channels.kind })
    .from(channelMembers)
    .innerJoin(channels, eq(channels.id, channelMembers.channelId))
    .where(
      and(eq(channelMembers.orgId, orgId), eq(channelMembers.channelId, channelId), eq(channelMembers.userId, actorId)),
    );
  if (!member) throw new NotFoundError("Channel not found");
  if (member.kind !== "dm") return [];
  const rows = await db
    .select({ userId: channelReads.userId, lastReadAt: channelReads.lastReadAt, seenAt: channelReads.seenAt })
    .from(channelReads)
    .where(and(eq(channelReads.orgId, orgId), eq(channelReads.channelId, channelId), ne(channelReads.userId, actorId)));
  return rows.map((r) => ({
    userId: r.userId,
    lastReadAt: (r.seenAt && r.seenAt > r.lastReadAt ? r.seenAt : r.lastReadAt).toISOString(),
  }));
}

/** The agents of a DM other than the author (who answers without a mention). */
export async function dmAgents(db: Database, orgId: string, channelId: string) {
  return db
    .select({ id: agents.id })
    .from(channelMembers)
    .innerJoin(agents, eq(agents.id, channelMembers.agentId))
    .innerJoin(channels, eq(channels.id, channelMembers.channelId))
    .where(
      and(
        eq(channelMembers.orgId, orgId),
        eq(channelMembers.channelId, channelId),
        eq(channels.kind, "dm"),
        isNull(agents.archivedAt),
      ),
    );
}
