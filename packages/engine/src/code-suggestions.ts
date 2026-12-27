import type { PubSub } from "@agenteschat/adapters";
import { and, type Database, eq, schema, sql } from "@agenteschat/db";
import { requireChannelAccess } from "./channels";
import { type CodeSessionDeps, type CodeSessionView, createCodeSession } from "./code-sessions";
import { publishDelivery } from "./delivery";
import { ConflictError, ForbiddenError, NotFoundError } from "./errors";
import { publishChannelEvent } from "./events";
import { getMessage, type Message } from "./messages";
import type { Notice } from "./notices";
import { deliverNoticeToRun } from "./run-resume";

const { agentRuns, messages, users } = schema;

/*
 * A code session suggested in the chat (ADR 0215 §11). An agent's reply carried the suggestion
 * (`meta.codeSuggestion`), the person's card with "Abrir sessão" and "Fazer aqui": the session opens with the person's
 * own words as its first message, posted as them; "Fazer aqui" tells the agent to go on in the conversation. Only the
 * person who asked decides. Agents no longer suggest one (ADR 0215 §11, addendum of 2026-12-13): the tool is gone, and
 * what is here answers the cards already in conversations.
 */

/** The tool agents used to suggest one, as old transcripts name it. */
export const SUGGEST_CODE_SESSION_TOOL = "suggest_code_session";

/** A call of the tool, by its name as a computer brain's bridge or the gateway recorded it. */
export const isSuggestCodeSession = (name: string) =>
  name === SUGGEST_CODE_SESSION_TOOL || name.endsWith(`__${SUGGEST_CODE_SESSION_TOOL}`);

/** Waiting for the person; being opened (a second click finds it taken); opened as a session; kept in the chat. */
export type CodeSuggestionStatus = "pending" | "opening" | "opened" | "here";

/** `meta.codeSuggestion` on the agent's reply. */
export interface CodeSuggestion {
  id: string;
  agentId: string;
  /** `owner/name` on GitHub, or a project's name on the agent's computer. */
  repo: string;
  title: string;
  /** What the session starts with: the words of the message the run answered. */
  request: string;
  requestMessageId: string;
  /** The person who asked: the one who decides. */
  askerId: string;
  status: CodeSuggestionStatus;
  sessionId?: string;
  /** Who decided, and when. */
  by?: string;
  at?: string;
}

const STATUSES: readonly CodeSuggestionStatus[] = ["pending", "opening", "opened", "here"];

export function codeSuggestionOf(meta: unknown): CodeSuggestion | null {
  const v = (meta as { codeSuggestion?: unknown } | null)?.codeSuggestion as Record<string, unknown> | undefined;
  if (!v || typeof v !== "object") return null;
  const text = (k: string) => (typeof v[k] === "string" ? (v[k] as string) : "");
  const status = STATUSES.find((s) => s === v.status);
  if (!status || !text("id") || !text("agentId") || !text("repo") || !text("askerId") || !text("requestMessageId"))
    return null;
  return {
    id: text("id"),
    agentId: text("agentId"),
    repo: text("repo"),
    title: text("title"),
    request: text("request"),
    requestMessageId: text("requestMessageId"),
    askerId: text("askerId"),
    status,
    ...(text("sessionId") ? { sessionId: text("sessionId") } : {}),
    ...(text("by") ? { by: text("by") } : {}),
    ...(text("at") ? { at: text("at") } : {}),
  };
}

// ── The person's decision ────────────────────────────────────────────────────

/** The suggestion on `messageId`, still waiting, for the person who asked (and can see its conversation). */
async function pendingFor(db: Database, userId: string, orgId: string, messageId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(messageId))
    throw new NotFoundError("Suggestion not found", "code_session.suggestion_gone");
  const message = await getMessage(db, orgId, messageId);
  const suggestion = message ? codeSuggestionOf(message.meta) : null;
  if (!message || !suggestion) throw new NotFoundError("Suggestion not found", "code_session.suggestion_gone");
  await requireChannelAccess(db, userId, orgId, message.channelId);
  if (suggestion.askerId !== userId)
    throw new ForbiddenError("Only who asked decides this suggestion", "code_session.suggestion_not_yours");
  if (suggestion.status !== "pending")
    throw new ConflictError("This suggestion was answered already", "code_session.suggestion_gone");
  return { message, suggestion };
}

/** Moves the suggestion on `message` from `from` to `patch`, or nothing when it isn't `from` any more. */
async function setSuggestion(
  db: Database,
  message: Message,
  from: CodeSuggestionStatus,
  patch: Partial<Record<keyof CodeSuggestion, string | null>>,
): Promise<CodeSuggestion | null> {
  const [row] = await db
    .update(messages)
    .set({
      meta: sql`jsonb_set(${messages.meta}, '{codeSuggestion}', (${messages.meta}->'codeSuggestion') || ${JSON.stringify(patch)}::jsonb)`,
    })
    .where(
      and(
        eq(messages.id, message.id),
        eq(messages.orgId, message.orgId),
        eq(messages.channelId, message.channelId),
        sql`${messages.meta}->'codeSuggestion'->>'status' = ${from}`,
      ),
    )
    .returning({ meta: messages.meta });
  return row ? codeSuggestionOf(row.meta) : null;
}

async function announce(pubsub: PubSub | undefined, message: Message, suggestion: CodeSuggestion) {
  if (!pubsub) return;
  await publishChannelEvent(pubsub, {
    type: "code.suggestion",
    channelId: message.channelId,
    threadId: message.threadId,
    messageId: message.id,
    suggestion,
  });
}

/** The run that suggested it, told what the person chose (`proposal_result`: only the agent reads it, the card says it). */
async function tellAgent(
  deps: { db: Database; pubsub?: PubSub },
  message: Message,
  notice: Notice,
  options: { wake: boolean },
) {
  if (!message.agentRunId) return;
  const [run] = await deps.db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, message.orgId), eq(agentRuns.id, message.agentRunId)));
  if (!run) return;
  const delivered = await deps.db.transaction((tx) => deliverNoticeToRun(tx, run, notice, options));
  await publishDelivery(deps.pubsub, delivered).catch(() => {});
}

const nameOf = async (db: Database, userId: string) =>
  (await db.select({ name: users.name }).from(users).where(eq(users.id, userId)))[0]?.name ?? "The person";

/**
 * "Abrir sessão": the session, made by the person who asked with their own words as its first message and the
 * suggestion's title, and the way back to this conversation. Taken first (`opening`), so a second click opens nothing;
 * a session that can't open leaves the suggestion waiting again, and the error says why.
 */
export async function openCodeSuggestion(
  deps: Parameters<typeof createCodeSession>[0],
  userId: string,
  orgId: string,
  messageId: string,
): Promise<CodeSessionView> {
  const { message, suggestion } = await pendingFor(deps.db, userId, orgId, messageId);
  const at = new Date().toISOString();
  const taken = await setSuggestion(deps.db, message, "pending", { status: "opening", by: userId, at });
  if (!taken) throw new ConflictError("This suggestion was answered already", "code_session.suggestion_gone");
  let session: CodeSessionView;
  try {
    // Their words were typed where the suggestion is: here they order nothing a second time.
    const postRequest: typeof deps.postRequest = (channelId, rootId, text) =>
      deps.postRequest(channelId, rootId, text, { untyped: true });
    session = await createCodeSession({ ...deps, postRequest }, userId, orgId, {
      agentId: suggestion.agentId,
      repo: suggestion.repo,
      text: suggestion.request,
      title: suggestion.title,
      from: { channelId: message.channelId, messageId: message.id, threadId: message.threadId },
    });
  } catch (error) {
    const back = await setSuggestion(deps.db, message, "opening", { status: "pending", by: null, at: null });
    if (back) await announce(deps.pubsub, message, back);
    throw error;
  }
  const opened = await setSuggestion(deps.db, message, "opening", { status: "opened", sessionId: session.id });
  if (opened) await announce(deps.pubsub, message, opened);
  await tellAgent(
    deps,
    message,
    {
      kind: "proposal_result",
      from: `Your suggestion of a code session «${suggestion.title}»`,
      text: `${await nameOf(deps.db, userId)} opened it: you work on it in that session now, not here.`,
      refs: { messageId: message.id, ...(message.agentRunId ? { runId: message.agentRunId } : {}) },
    },
    // Its work starts in the session (the request goes there); nothing runs here.
    { wake: false },
  );
  return session;
}

/** "Fazer aqui": the agent goes on in this conversation, told so; the card says who chose it. */
export async function keepCodeSuggestionHere(
  deps: { db: Database; pubsub?: PubSub },
  userId: string,
  orgId: string,
  messageId: string,
): Promise<CodeSuggestion> {
  const { message, suggestion } = await pendingFor(deps.db, userId, orgId, messageId);
  const kept = await setSuggestion(deps.db, message, "pending", {
    status: "here",
    by: userId,
    at: new Date().toISOString(),
  });
  if (!kept) throw new ConflictError("This suggestion was answered already", "code_session.suggestion_gone");
  await announce(deps.pubsub, message, kept);
  await tellAgent(
    deps,
    message,
    {
      kind: "proposal_result",
      from: `Your suggestion of a code session «${suggestion.title}»`,
      text: `${await nameOf(deps.db, userId)} chose to keep it here: make the change in this conversation.`,
      refs: { messageId: message.id, ...(message.agentRunId ? { runId: message.agentRunId } : {}) },
    },
    { wake: true },
  );
  return kept;
}
