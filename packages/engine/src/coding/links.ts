import { redactCommon } from "@agenteschat/adapters";
import { and, type Database, eq, inArray, or, schema, sql } from "@agenteschat/db";
import { UUID } from "../authority";
import { caches } from "../cache";
import { channelAudienceSql, requireChannelAccess } from "../channels";
import { ConflictError, ForbiddenError } from "../errors";
import { publishChannelEvent } from "../events";
import { cutText } from "../format";
import { parseChannelNames } from "../messages";
import { can } from "../organizations";
import { adminChannelSql } from "../task-access";
import { type CodingDeps, ownSessionSources } from "./access";
import type { CodingSession } from "./provider";
import type { CodingRef } from "./refs";
import { cleanLine, type SessionApp, type SessionSource } from "./source";
import { type CodingLink, sessionAppOf } from "./steps";
import type { CodingAction } from "./tasks";
import { visibleCodingTask } from "./visibility";

const { channelMembers, channels, codingLinks: links, codingTasks: tasks } = schema;

/** One of the person's own sessions, as the `#` menu lists it. */
export interface OwnCodingSession {
  connectionId: string;
  id: string;
  handle: string;
  title: string;
  project: string;
  state: CodingSession["state"];
  updatedAt: string;
  app: SessionApp;
}

const KEEP_MS = 10 * 60_000;
/** The sessions just listed: picking one and sending the message asks the app nothing again. */
const recent = new Map<string, { until: number; session: OwnCodingSession }>();
const keyOf = (connectionId: string, id: string) => `${connectionId}:${id}`;

/** `#refactor-the-login`: words of the title, as a reference takes them (2 to 32 of `a-z0-9-`, never digits alone). */
export function sessionHandle(title: string) {
  const slug = title
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const short =
    slug.length > 32 ? slug.slice(0, slug.lastIndexOf("-", 32) > 12 ? slug.lastIndexOf("-", 32) : 32) : slug;
  const name = short.replace(/-+$/, "");
  if (name.length < 2) return "session";
  return /[a-z]/.test(name) ? name : `session-${name}`.slice(0, 32).replace(/-+$/, "");
}

/** The person's sessions in the apps they connected. `connected` false: nothing to offer, and nothing to say. */
export async function ownCodingSessions(deps: CodingDeps, actorId: string, orgId: string, query: string) {
  const sources = await ownSessionSources(deps, actorId, orgId);
  const lists = await Promise.all(
    sources.map(async ({ id: connectionId, source: { app, list } }) => {
      // One app that is off must not hide the others'.
      const found = await list(query.trim()).catch(() => []);
      return found.map((s): OwnCodingSession => {
        const title = cleanLine(s.title, 120) || app.name;
        return { ...s, connectionId, app, title, handle: sessionHandle(title), project: cleanLine(s.project, 200) };
      });
    }),
  );
  const now = Date.now();
  for (const [key, { until }] of recent) if (until < now) recent.delete(key);
  const urgency = { waiting: 0, working: 1 } as Record<string, number>;
  const sessions = lists
    .flat()
    .sort((a, b) => (urgency[a.state] ?? 2) - (urgency[b.state] ?? 2) || b.updatedAt.localeCompare(a.updatedAt));
  // `#name` is a channel's before it is a session's.
  const taken = await channelsNamed(deps.db, actorId, orgId, [...new Set(sessions.map((s) => s.handle))]);
  for (const session of sessions) {
    if (taken.has(session.handle)) session.handle = `${session.handle.slice(0, 24).replace(/-+$/, "")}-session`;
    recent.set(`${actorId}:${keyOf(session.connectionId, session.id)}`, { until: now + KEEP_MS, session });
  }
  return { connected: sources.length > 0, sessions };
}

export interface CodingRefInput {
  handle: string;
  connectionId: string;
  sessionId: string;
}

/**
 * The sessions a message names with `#`, shown to its conversation: `meta.codingRefs`, handle → its id, title and app.
 * Only the person's own, and never under a channel's name. One the conversation already has stays the same session.
 */
export async function linkCodingSessions(
  deps: CodingDeps,
  actorId: string,
  orgId: string,
  channelId: string,
  body: string,
  refs: readonly CodingRefInput[],
): Promise<Record<string, CodingRef>> {
  const { db } = deps;
  const written = new Set(refs.length ? parseChannelNames(body) : []);
  const named = refs.filter(({ handle }) => written.has(handle.toLowerCase())).slice(0, 5);
  if (!named.length) return {};
  const { membership } = await requireChannelAccess(db, actorId, orgId, channelId);
  if (!can(membership, "post")) throw new ForbiddenError();
  const handles = named.map((ref) => ref.handle.toLowerCase());
  const taken = await channelsNamed(db, actorId, orgId, handles);
  const linked: Record<string, CodingRef> = {};
  for (const ref of named) {
    const handle = ref.handle.toLowerCase();
    if (taken.has(handle)) continue;
    // The message matters more than its chip: without the app, `#name` stays the words it is.
    const session = await linkSession(deps, actorId, orgId, channelId, ref).catch(() => null);
    if (session) linked[handle] = session;
  }
  return linked;
}

/** Which of these names the channels this person sees have: a channel they can't see is never given away. */
async function channelsNamed(db: Database, userId: string, orgId: string, names: string[]) {
  if (!names.length) return new Set<string>();
  const rows = await db
    .select({ name: channels.name })
    .from(channels)
    .leftJoin(channelMembers, and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, userId)))
    .where(
      and(
        eq(channels.orgId, orgId),
        eq(channels.kind, "channel"),
        inArray(channels.name, names),
        or(
          eq(channels.visibility, "public"),
          eq(channelMembers.userId, userId),
          channelAudienceSql("channels", sql`${userId}`),
          adminChannelSql(orgId, userId),
        ),
      ),
    );
  return new Set(rows.map((c) => c.name));
}

async function linkSession(
  deps: CodingDeps,
  actorId: string,
  orgId: string,
  channelId: string,
  { connectionId, sessionId }: CodingRefInput,
): Promise<CodingRef | null> {
  const { db } = deps;
  const [own] = await ownSessionSources(deps, actorId, orgId, connectionId);
  if (!own) throw new ForbiddenError();
  // An agent of this conversation started it: its task is already the session people know here.
  const [task] = await db
    .select({ id: tasks.id, title: tasks.title })
    .from(tasks)
    .where(
      and(
        eq(tasks.orgId, orgId),
        eq(tasks.channelId, channelId),
        eq(tasks.targetId, connectionId),
        sql`${tasks.session}->>'id' = ${sessionId}`,
        visibleCodingTask,
      ),
    )
    .limit(1);
  const { app, can, open } = own.source;
  if (task) return { ...task, app };
  const seen = recent.get(`${actorId}:${keyOf(connectionId, sessionId)}`)?.session;
  const session: CodingSession = seen
    ? { id: sessionId, state: seen.state }
    : await open().read({ id: sessionId, state: "working" });
  const [row] = await db
    .insert(links)
    .values({
      orgId,
      channelId,
      connectionId,
      sharedBy: actorId,
      provider: app.id ?? "mcp",
      app: { name: app.name, icon: app.icon, can },
      remoteId: sessionId,
      title: seen?.title ?? app.name,
      project: seen?.project ?? "",
      state: session.state,
      session,
      // Read in full the first time someone looks at it.
      updatedAt: new Date(0),
    })
    .onConflictDoUpdate({
      target: [links.orgId, links.channelId, links.connectionId, links.remoteId],
      set: {
        app: { name: app.name, icon: app.icon, can },
        ...(seen && { title: seen.title, project: seen.project }),
      },
    })
    .returning({ id: links.id, title: links.title });
  caches.codingSessionsHere.delete(`${orgId}:${channelId}`);
  return row ? { ...row, app } : null;
}

/** A linked session, for whoever is in the conversation it was mentioned in. */
export async function codingLinkFor(db: Database, actorId: string, orgId: string, id: string) {
  const link = UUID.test(id) ? await findCodingLink(db, orgId, id) : undefined;
  if (link) await requireChannelAccess(db, actorId, orgId, link.channelId);
  return link;
}

/** Whether this conversation has a session to read: only then do agents get the tool that reads one. */
export const hasCodingSessions = (db: Database, orgId: string, channelId: string) =>
  caches.codingSessionsHere.getOrLoad(`${orgId}:${channelId}`, async () => {
    const [linked, started] = await Promise.all([
      db
        .select({ id: links.id })
        .from(links)
        .where(and(eq(links.orgId, orgId), eq(links.channelId, channelId)))
        .limit(1),
      db
        .select({ id: tasks.id })
        .from(tasks)
        .where(and(eq(tasks.orgId, orgId), eq(tasks.channelId, channelId)))
        .limit(1),
    ]);
    return linked.length + started.length > 0;
  });

export async function findCodingLink(db: Database, orgId: string, id: string) {
  const [link] = await db
    .select()
    .from(links)
    .where(and(eq(links.orgId, orgId), eq(links.id, id)));
  return link;
}

/** Into the app as the person the session belongs to, while they are still in the conversation they showed it to. */
export async function linkProvider(deps: CodingDeps, link: CodingLink): Promise<ReturnType<SessionSource["open"]>> {
  const { membership } = await requireChannelAccess(deps.db, link.sharedBy, link.orgId, link.channelId);
  if (!can(membership, "post")) throw new ForbiddenError();
  const [own] = await ownSessionSources(deps, link.sharedBy, link.orgId, link.connectionId);
  if (!own) throw new ForbiddenError();
  return own.source.open();
}

const reading = new Map<string, Promise<unknown>>();
const every = (link: CodingLink) => (link.state === "working" ? 10_000 : 60_000);

/** Nobody polls a mentioned session: it is read when someone looks at it, once for everyone. */
export async function refreshCodingLink(deps: CodingDeps, link: CodingLink, now = false) {
  if (!now && Date.now() - link.updatedAt.getTime() < every(link)) return link;
  let read = reading.get(link.id);
  if (!read) {
    read = (async () => {
      const provider = await linkProvider(deps, link);
      await saveLink(deps, link, await provider.read(link.session));
    })()
      .catch(() =>
        // Shown as it was last seen, and tried again only when its time comes.
        deps.db.update(links).set({ state: "disconnected", updatedAt: new Date() }).where(eq(links.id, link.id)),
      )
      .finally(() => reading.delete(link.id));
    reading.set(link.id, read);
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([read, new Promise((done) => (timer = setTimeout(done, 2500)))]);
  clearTimeout(timer);
  return (await findCodingLink(deps.db, link.orgId, link.id)) ?? link;
}

async function saveLink({ db, pubsub }: CodingDeps, link: CodingLink, session: CodingSession) {
  const text = session.text && cutText(redactCommon(session.text.replaceAll("\0", "").trim()), 8000);
  const kept = { ...session, ...(text && { text }) };
  const [saved] = await db
    .update(links)
    .set({ session: kept, state: session.state, updatedAt: new Date() })
    .where(and(eq(links.orgId, link.orgId), eq(links.id, link.id)))
    .returning();
  // At rest nobody asks about it: whoever has it on screen hears that it moved.
  if (saved && saved.state !== link.state)
    await publishChannelEvent(pubsub, {
      type: "coding.session",
      channelId: saved.channelId,
      sessionId: saved.id,
    }).catch(() => {});
  return saved;
}

/** In the shape of a task's card (`codingCard`): the apps draw both alike. Only its own person steers it. */
export function codingLinkCard(link: CodingLink, actorId: string) {
  const { session, state, app } = link;
  const mine = link.sharedBy === actorId;
  const text = session.text ?? null;
  return {
    id: link.id,
    kind: "link" as const,
    threadId: null,
    provider: link.provider,
    app: sessionAppOf(link),
    title: link.title,
    project: link.project,
    targetLabel: null,
    branch: session.branch ?? null,
    changes: null,
    state,
    waitingFor: state !== "waiting" ? null : text ? ("answer" as const) : ("app" as const),
    text,
    url: session.url ?? null,
    prUrl: session.prUrl ?? null,
    prState: link.prState,
    ci: link.ci,
    canControl: mine && app.can.includes("send"),
    canStop: mine && app.can.includes("stop"),
    canMerge: false,
    startedAt: link.createdAt.toISOString(),
    tracksSteps: app.can.includes("steps"),
    updatedAt: link.updatedAt.toISOString(),
  };
}

export async function controlCodingLink(deps: CodingDeps, actorId: string, link: CodingLink, input: CodingAction) {
  if (link.sharedBy !== actorId) throw new ForbiddenError();
  if (input.action === "refresh") return codingLinkCard(await refreshCodingLink(deps, link, true), actorId);
  const provider = await linkProvider(deps, link);
  let session: CodingSession;
  try {
    session =
      input.action === "send"
        ? await provider.send(link.session, input.prompt, Bun.randomUUIDv7())
        : await provider.stop(link.session);
  } catch {
    throw new ConflictError("The coding app did not confirm this change. Refresh before trying again");
  }
  const saved = await saveLink(deps, link, session);
  return codingLinkCard(saved ?? link, actorId);
}
