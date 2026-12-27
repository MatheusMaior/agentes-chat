import { and, desc, type Executor, eq, gte, inArray, isNull, lt, schema } from "@agenteschat/db";
import { appLocale } from "@agenteschat/i18n/locale";
import {
  accountablePerson,
  fedByRoutine,
  messageRoot,
  mixedWidget,
  personOfMessage,
  type RunAuthority,
  runAuthority,
  runAuthorityById,
  transcriptKeys,
} from "./authority";
import { ownBodySql, ownTyped } from "./message-origin";
import type { Audience } from "./task-access";
import type { ToolContext } from "./tools/types";
import type { WikiActor } from "./wiki";

const { agentRuns, messages, users } = schema;

/**
 * The person a tool call acts for (ADR 0053): the person behind its run (`authority.ts`), or null when
 * nobody is (a routine's run, an unattended one). A call without a run (a mission task's) acts for the
 * person behind the message it was given, if any. It never grants anything: the tool still checks
 * that person's permissions and the agent's own scopes.
 */
export async function personBehindCall(
  ctx: Pick<ToolContext, "orgId" | "runId" | "triggerMessageId"> & { db: Executor },
): Promise<string | null> {
  return (await callAuthority(ctx))?.personId ?? null;
}

/**
 * The person behind the call when the request reached it in their own words (`ownTyped`, ADR 0250): typed in our apps,
 * or sent through a connection holding `manage`. Who may teach the agent, set a standing rule or routine, or have
 * something approved ahead. Null when their request was relayed (a send-only connection or token, a forwarded chat):
 * the run still works for them (`personBehindCall`), within their permissions.
 */
export async function typedPersonBehindCall(
  ctx: Pick<ToolContext, "orgId" | "runId" | "triggerMessageId"> & { db: Executor },
): Promise<string | null> {
  const authority = await callAuthority(ctx);
  return authority && !authority.relayed ? authority.personId : null;
}

/** Whether the person behind the call's request was relayed, not their own words (`typedPersonBehindCall`). */
export async function relayedRequest(
  ctx: Pick<ToolContext, "orgId" | "runId" | "triggerMessageId"> & { db: Executor },
): Promise<boolean> {
  return (await callAuthority(ctx))?.relayed === true;
}

/** What a tool answers when a `relayedRequest` asks for a standing change (ADR 0250). */
export const relayedRefusal = () => ({
  content:
    "Not done: this request was relayed, not typed in agentes.chat (sent through a connection that may only send messages, or forwarded from another chat), so someone else's words may be in it. Such a message can't change how agents work, set a rule or a routine, or approve anything ahead. Answer it otherwise; if the person wants this, they ask for it in agentes.chat, or through a connection allowed to manage.",
  isError: true,
  data: { code: "request.relayed" },
});

/** `personBehindCall` with how their request came. */
export async function callAuthority(
  ctx: Pick<ToolContext, "orgId" | "runId" | "triggerMessageId"> & { db: Executor },
): Promise<{ personId: string; relayed?: true; apart?: true } | null> {
  const [run] = ctx.runId
    ? await ctx.db
        .select({
          id: agentRuns.id,
          orgId: agentRuns.orgId,
          triggerMessageId: agentRuns.triggerMessageId,
          background: agentRuns.background,
          transcript: transcriptKeys("steeredBy"),
        })
        .from(agentRuns)
        .where(and(eq(agentRuns.orgId, ctx.orgId), eq(agentRuns.id, ctx.runId)))
    : [];
  const root = run
    ? await runAuthority(ctx.db, run)
    : ctx.triggerMessageId
      ? await messageRoot(ctx.db, ctx.orgId, ctx.triggerMessageId)
      : null;
  return root?.kind === "person" ? root : null;
}

/** How far back a person's own lines join the message that called the agent (`triggerPerson`). */
const SPLIT_MESSAGE_MS = 2 * 60_000;

/**
 * Who wrote the message this run answers, when a person did in their own words (`ownTyped`, ADR 0250): one posted with
 * a token, sent through an AI app (ADR 0119) or bridged from an outside chat is content, not their words.
 * One request split over several messages ("from now on, do X", then "@agent") is one message: the body starts with
 * their own typed lines right before it, in the same place, nobody else's between, that started no run themselves.
 */
export async function triggerPerson(
  ctx: Pick<ToolContext, "orgId" | "triggerMessageId"> & { db: Executor },
): Promise<{ id: string; body: string } | null> {
  const fields = {
    authorType: messages.authorType,
    userId: messages.authorUserId,
    meta: messages.meta,
    origin: messages.origin,
    body: ownBodySql(),
  };
  const [m] = await ctx.db
    .select({ ...fields, channelId: messages.channelId, threadId: messages.threadId, createdAt: messages.createdAt })
    .from(messages)
    .where(and(eq(messages.orgId, ctx.orgId), eq(messages.id, ctx.triggerMessageId)));
  if (!m || !ownTyped(m) || !m.userId) return null;
  const before = await ctx.db
    .select({ ...fields, id: messages.id })
    .from(messages)
    .where(
      and(
        eq(messages.orgId, ctx.orgId),
        eq(messages.channelId, m.channelId),
        m.threadId ? eq(messages.threadId, m.threadId) : isNull(messages.threadId),
        isNull(messages.deletedAt),
        lt(messages.id, ctx.triggerMessageId),
        gte(messages.createdAt, new Date(m.createdAt.getTime() - SPLIT_MESSAGE_MS)),
      ),
    )
    .orderBy(desc(messages.id))
    .limit(5);
  const started = before.length
    ? await ctx.db
        .select({ id: agentRuns.triggerMessageId })
        .from(agentRuns)
        .where(
          and(
            eq(agentRuns.orgId, ctx.orgId),
            inArray(
              agentRuns.triggerMessageId,
              before.map((p) => p.id),
            ),
          ),
        )
    : [];
  const answered = new Set(started.map((r) => r.id));
  const lines: string[] = [];
  for (const p of before) {
    if (answered.has(p.id) || p.userId !== m.userId || !ownTyped(p)) break;
    lines.unshift(p.body);
  }
  return { id: m.userId, body: [...lines, m.body].join("\n\n") };
}

/** The message this run answers is the own words of the person it works for: what a rule or Push harder needs. */
export async function askedInOwnWords(
  ctx: Pick<ToolContext, "orgId" | "runId" | "triggerMessageId"> & { db: Executor },
) {
  const [author, person] = await Promise.all([triggerPerson(ctx), personBehindCall(ctx)]);
  return author !== null && author.id === person;
}

/** The person's language for the lines written for them (a template's text, the weekly check's name). */
export async function personLocale(db: Executor, userId: string | null, preferred?: string | null) {
  const [row] = userId ? await db.select({ locale: users.locale }).from(users).where(eq(users.id, userId)) : [];
  return appLocale([preferred, row?.locale], true) ?? "en";
}

/**
 * The language of a line the server writes in a chat as an agent (a device wait, a task's end, a long work's update):
 * the person it works for, else the one behind its run (who asked, or a routine's creator), else English.
 */
export async function lineLocale(db: Executor, orgId: string, person: string | null, runId: string | null) {
  if (person || !runId) return personLocale(db, person);
  return personLocale(db, accountablePerson(await runAuthorityById(db, orgId, runId)));
}

/** `visible_to` of the tools that make something people read (ADR 0151). */
export const visibleToField = {
  enum: ["conversation", "requester", "everyone"],
  description:
    "Who sees it. Default conversation: the workspace from a public channel, the people here from a DM or private channel. requester: only who asked. everyone: when they want the whole team to see it.",
};

/**
 * `visible_to` as the tool's write takes it; undefined leaves it to the conversation. With nobody behind the run,
 * nobody asked for it to reach further than where it was made. A routine's creator may only narrow it: a run its report
 * woke sits in a conversation whose private text is no routine's to publish.
 */
export async function chosenAudience(
  ctx: Pick<ToolContext, "orgId" | "runId" | "triggerMessageId"> & { db: Executor },
  choice: unknown,
): Promise<Audience | undefined> {
  if (choice !== "requester" && choice !== "everyone") return undefined;
  const person = (await personBehindCall(ctx)) ?? (choice === "requester" ? await routineCreatorOfCall(ctx) : null);
  if (!person) return undefined;
  return choice === "everyone" ? { mode: "everyone" } : { mode: "people", userIds: [person] };
}

/** The person behind a message (`personOfMessage`): its author, or the person behind the run that wrote it. */
export const personBehindRun = (db: Executor, orgId: string, triggerMessageId: string): Promise<string | null> =>
  personOfMessage(db, orgId, triggerMessageId);

/**
 * Whose rooms and agents a routine reaches (ADR 0053 §2, amended 2026-10-31): its creator's. It posts
 * only where they can post and wakes only agents they can talk to, and still never acts as them (no files of
 * theirs, nothing in their name). The same for a run its work or report woke (`fedByRoutine`: a tell_agent's
 * run in the agents' DM, the run its report wakes), so one hop never reaches further. Null for any other run, and for a
 * widget's update that carries someone else's words (`mixedWidget`).
 */
export const routineCreatorOf = (authority: RunAuthority): string | null =>
  actingRoutineOf(authority)?.creatorUserId ?? null;

/** The brief of a routine whose creator is still there (whose reach it has); null otherwise. */
const actingRoutineOf = (authority: RunAuthority) => {
  const brief = authority.kind !== "person" && fedByRoutine(authority) ? (authority.brief ?? null) : null;
  return brief?.creatorUserId && !mixedWidget(authority) ? brief : null;
};

/** `actingRoutineOf` for a call's run. */
export async function actingRoutineOfCall(ctx: Pick<ToolContext, "orgId" | "runId"> & { db: Executor }) {
  return ctx.runId ? actingRoutineOf(await runAuthorityById(ctx.db, ctx.orgId, ctx.runId)) : null;
}

/** `routineCreatorOf` for a call's run. */
export async function routineCreatorOfCall(ctx: Pick<ToolContext, "orgId" | "runId"> & { db: Executor }) {
  return (await actingRoutineOfCall(ctx))?.creatorUserId ?? null;
}

/**
 * Whose wiki a run reads with (ADR 0023 addendum): the person behind it, or a routine's creator, whose reach it has.
 * Nobody for the rest, and then no page limited to people.
 */
export const wikiPersonOf = (authority: RunAuthority): string | null =>
  authority.personId ?? routineCreatorOf(authority);

/**
 * The agent of a tool call, as the wiki sees it (see `WikiActor`). For what every member reads, nobody's and nowhere: no
 * page limited to people, and none said to be hidden from the conversation.
 */
export async function wikiActorOfCall(
  ctx: Pick<ToolContext, "orgId" | "runId" | "triggerMessageId" | "agentId" | "channelId" | "everyMember"> & {
    db: Executor;
  },
): Promise<WikiActor> {
  if (ctx.everyMember) return { type: "agent", agentId: ctx.agentId, requestedByUserId: null, channelId: null };
  const person = await personBehindCall(ctx);
  const requestedByUserId = person ?? (await routineCreatorOfCall(ctx));
  return { type: "agent", agentId: ctx.agentId, requestedByUserId, channelId: ctx.channelId };
}
