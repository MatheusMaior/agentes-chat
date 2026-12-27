import { GIF_ID_PATTERN, type GifProvider, type PubSub } from "@agenteschat/adapters";
import {
  and,
  asc,
  type Database,
  desc,
  type Executor,
  eq,
  gt,
  inArray,
  isNull,
  lt,
  ne,
  or,
  rowsOf,
  type SQL,
  schema,
  sql,
} from "@agenteschat/db";
import { isEveryoneWord, mentionsEveryone, unquoted } from "@agenteschat/i18n/everyone";
import { HANDLE_END } from "@agenteschat/tokens/handle-end";
import { CHANNEL_REF, channelRefNames } from "@agenteschat/ui/channel-refs";
import { plainLine } from "@agenteschat/ui/markdown";
import { type AgentActionView, actionsFor } from "./agent-actions";
import { currentHandles } from "./agents";
import { accountNameColumns, publicAccountName } from "./ai-accounts/name";
import { askedByAppOf } from "./app-asker";
import { type ArtifactDeps, fileFacts, withDeletedArtifacts } from "./artifacts";
import { audienceSql, notifyBlocked } from "./audience";
import { missionPrincipal, principalColumns, principalOfRun } from "./authority";
import { agentsAskedOnce, postRefusal, requireChannelAccess } from "./channels";
import { admitCodeMembers, codeAgentSql } from "./code-sessions";
import { visibleCodingTask } from "./coding/visibility";
import { CONFIDENTIAL_STUB, confidentialThreadSql, threadIsConfidential, unsealed } from "./confidential";
import { requireDmWriter } from "./dms";
import { ConflictError, NotFoundError, ValidationError } from "./errors";
import {
  type DecidedBy,
  decidedByOf,
  MENTION_NEEDED,
  publishChannelEvent,
  publishMessageCreated,
  publishPlaceVisited,
  publishUserEvent,
} from "./events";
import { cutText, cutTextEnd, inertLinks, splitMarkdown } from "./format";
import { dropForwardCopies, forwardParts, insertForwarding } from "./forward";
import { forwardedOf, wordsGone } from "./forwarded";
import { pictureSize } from "./image-size";
import {
  appAuthorOf,
  authorIdOf,
  INTEGRATION_DELIVERY_ATTEMPTS,
  INTEGRATION_DELIVERY_JOB,
  teamOnlySql,
} from "./integrations/author";
import { type EveryoneAnswer, everyoneShape, type Judge, personMentionAddressees } from "./judge";
import { PLATFORM_CAP } from "./limits";
import {
  admitFileAgents,
  ensureFileConversation,
  fileOfConversation,
  type LiveAskSelection,
  type LiveRef,
  liveRefFor,
  liveRefOf,
  talkFileOfRoot,
} from "./live/conversation";
import { wakeForRuns } from "./machine-wake";
import { isMediaAfterReply, isStickerMood, type MessageMedia, mediaOf, mediaSettings, type StickerMood } from "./media";
import { type MessageMemory, memoriesFor } from "./message-memories";
import { ownTyped } from "./message-origin";
import { inMillisecondOf } from "./message-place";
import { fileNamesOf, readableBody, voiceOf } from "./message-preview";
import { fold } from "./names-in";
import { agentOnlyNoticeSql, missedCallSql, missedCallText, quietNoticeSql, repliesCountSql } from "./notices";
import { can } from "./organizations";
import { maySql } from "./permissions";
import { welcomeReplied } from "./product-events";
import { afterReplyAnswered } from "./questions";
import { rightHandReaches } from "./right-hand";
import { routineBriefOf } from "./routine-brief";
import {
  askedBy,
  joinsRun,
  mainArrival,
  parkedLong,
  repliesInThreadSql,
  waitsOnUsage,
  workKeepsThread,
  workTakesPersonMessage,
} from "./run-scope";
import {
  computerWaitSql,
  KEPT_ON_HOLD,
  NO_AI,
  noAiDetail,
  noAiWhySql,
  outageParkedSql,
  passedSql,
  runErrorDetail,
  usageWaitSql,
} from "./runs";
import { accountInUse, closedRefusal } from "./standing";
import { afterSteered, othersRunsToStop, stopOthersRuns } from "./steering";
import type { Talker } from "./talker";
import {
  admitTaskAgents,
  conversationReaderSql,
  fileConversationReaderSql,
  taskAgentSql,
  taskReaderSql,
} from "./task-access";
import { WEB_USAGE_PROVIDER } from "./web-tools";
import { syncWikiLinks, withWikiLinks } from "./wiki-links";
import { type WorkView, workViews } from "./works";

export { stopChecksSettled } from "./steering";

const { messages, agents, channelMembers, channels, agentRuns, outbox, agentQuestions, threads } = schema;

export type Message = typeof messages.$inferSelect;

/** A message just written: an agent's text longer than one message also wrote `before` ahead of it (`insertLongAgentMessage`). */
export type PostedMessage = Message & { before?: Message[] };

/**
 * The longest message, in characters. The whole text is indexed for search as one `tsvector`, which Postgres caps at
 * 1 MB: 100,000 characters of short distinct words stay near 0.6 MB. A person's longer text goes as a file; an agent's
 * as several messages (`insertLongAgentMessage`).
 * Mirrored in packages/client/src/lib/message-length.ts.
 */
export const MAX_MESSAGE_LENGTH = 100_000;

export interface MessageView {
  id: string;
  channelId: string;
  threadId: string | null;
  /** An app's id is its `meta.app.id` (ADR 0251): its name, color and sender are in `meta.app`. */
  author: { type: "person" | "agent" | "app"; id: string | null };
  body: string;
  mentionedAgentIds: string[];
  /** People mentioned by handle (`@ana`) who are in the channel. */
  mentionedUserIds: string[];
  agentRunId: string | null;
  /** Structured attachments: `{ approvalId }`, `{ memoryUpdates }`, `{ clientId }`. */
  meta: Record<string, unknown>;
  /** The sender's own id for the optimistic copy (echoed back). */
  clientId: string | null;
  /** Which agents saw it and which answered (in message lists; no router scores). */
  receipts?: Receipts;
  /** Agent messages in lists: model, tokens and cost of the run that wrote it. */
  usage?: MessageUsage;
  /** Only in the sender's own POST response: agents that won't answer them, and why (never stored). */
  notices?: { agentId: string; text: string; code?: string; params?: Record<string, unknown> }[];
  /** Top-level messages with `include=replies`: thread summary and the latest replies. */
  replies?: { count: number; lastAt: string | null; latest: MessageView[] };
  /** In message lists: reactions (`+1`/`-1` or an emoji) and who reacted. */
  reactions?: ReactionCount[];
  /** People's messages: what agents saved to memory from them (the memory mark). */
  memories?: MessageMemory[];
  /** In message lists: `true` when pinned in its channel (absent: not pinned); live via `message.pinned`/`message.unpinned`. */
  pinned?: boolean;
  /**
   * Agents' messages in lists: the changes the agent made with it, as
   * receipts with Undo (ADR 0037 round 2); live via `message.actions`.
   */
  actions?: AgentActionView[];
  /** On a long work's anchor (`meta.longWork`, ADR 0121): its line, live via `agent.work`. */
  longWork?: WorkView;
  /** On the last message here of a run that handed work over (`handOverWork`): each work's line, live via `agent.work`. */
  handedWorks?: WorkView[];
  /** `meta.liveRef` as the chat reads it (ADR 0199): the live file the message is about and what was selected in it. */
  liveRef?: LiveRef;
  /** Only as just written: the parts of an agent's text too long for one message, posted ahead of this, its last. */
  before?: MessageView[];
  createdAt: string;
  /**
   * When its words last changed: its writer edited it (its earlier ones: `messageVersions`), or a routine's post of the
   * day was added to (`hand_off`). Null: as it was posted.
   */
  editedAt: string | null;
  /** It was deleted and its thread goes on (ADR 0336): no words and nothing it carried, only who wrote it and when. */
  deleted?: true;
}

export interface ReactionCount {
  reaction: string;
  /** People and agents together. */
  count: number;
  /** People who reacted. */
  userIds: string[];
  /** Agents who reacted (the `react` tool). */
  agentIds: string[];
}

/** Rows (oldest first) → one entry per reaction, in the order each was first given. */
export function groupReactions(rows: { reaction: string; userId: string | null; agentId: string | null }[]) {
  const out: ReactionCount[] = [];
  for (const row of rows) {
    let found = out.find((x) => x.reaction === row.reaction);
    if (!found) {
      found = { reaction: row.reaction, count: 0, userIds: [], agentIds: [] };
      out.push(found);
    }
    found.count += 1;
    if (row.userId) found.userIds.push(row.userId);
    else if (row.agentId) found.agentIds.push(row.agentId);
  }
  return out;
}

/** `meta.replyTo` of a quote reply: the message it answers, as it was when quoted. */
export interface ReplyRef {
  messageId: string;
  /** The quoted message's thread (null = main timeline). */
  threadId: string | null;
  author: { type: "person" | "agent" | "app"; id: string | null };
  authorName: string;
  excerpt: string;
  /** The quoted message's GIF, sticker (ADR 0091) or voice (ADR 0100): a quote of one with no text still says what it was. */
  mediaKind?: MessageMedia["kind"] | "voice";
  /** The original is gone: its words and author go with it. */
  deleted?: true;
}

export const REPLY_EXCERPT_LENGTH = 200;

/** One line of a message for a quote: its plain words, ~200 chars. */
export function replyExcerpt(body: string, max = REPLY_EXCERPT_LENGTH): string {
  const line = plainLine(body, max);
  return line.length > max ? `${cutText(line, max - 1).trimEnd()}…` : line;
}

/** Files a person may attach to one message. */
export const MAX_MESSAGE_ATTACHMENTS = 10;

/** What the app sends for a GIF or a sticker (ADR 0091): only what picks it; the rest is looked up. */
export type MessageMediaInput = { kind: "gif"; id: string } | { kind: "sticker"; agentId: string; mood: StickerMood };

/**
 * Why a GIF or sticker can't be sent: `message.media_off` (GIFs or stickers off here, or no GIF provider now) and
 * `message.media_not_found` (no such GIF at the workspace's rating, or no such agent here). The route answers 422.
 */
export const MEDIA_REFUSALS: readonly string[] = ["message.media_off", "message.media_not_found"];

/** Model and tokens of the run that wrote an agent message (no money: everyone in the channel sees it). */
export interface MessageUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  paidBy?: MessagePayer;
}

/**
 * Whose plan the run spent, by the name anyone may read (never an email); a null `plan`: the workspace's own API key.
 * `MessageUsage` leaves it out when neither is known (the server's own key, a key since deleted).
 */
export interface MessagePayer {
  plan: string | null;
  owner: string | null;
}

/** What a deleted message says where an app has no words of its own for `deleted`. */
export const DELETED_TEXT = "Message deleted";

/** A deleted message (ADR 0336), shown only where its thread goes on without it: who wrote it and when, no more. */
const deletedView = (m: Message): MessageView => ({
  id: m.id,
  channelId: m.channelId,
  threadId: m.threadId,
  author: { type: m.authorType, id: authorIdOf(m) },
  body: DELETED_TEXT,
  mentionedAgentIds: [],
  mentionedUserIds: [],
  // Of an agent's: its run would show its steps, and through them what it wrote.
  agentRunId: null,
  meta: {},
  clientId: null,
  deleted: true,
  createdAt: m.createdAt.toISOString(),
  editedAt: null,
});

/**
 * SQL: a message of `orgId` has a reply still there, so its thread goes on when it is deleted. A scalar read, not an
 * `exists`: after an `or`, Postgres may answer that one by hashing every reply of the server.
 */
export const hasRepliesSql = (orgId: string, id: SQL | typeof messages.id) =>
  sql`(select true from ${messages} lr where lr.org_id = ${orgId}::uuid and lr.thread_id = ${id}
    and lr.deleted_at is null limit 1) is not null`;

/** SQL: this row of `messages` still holds a thread: it is there, or it was deleted and its thread goes on (ADR 0336). */
export const holdsThreadSql = (orgId: string) =>
  sql`(${messages.deletedAt} is null or ${hasRepliesSql(orgId, messages.id)})`;

/** The first message of a thread that is there (`holdsThreadSql`), or null. */
export async function threadRoot(db: Executor, orgId: string, rootId: string): Promise<Message | null> {
  const [root] = await db
    .select()
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.id, rootId), isNull(messages.threadId), holdsThreadSql(orgId)));
  return root ?? null;
}

/** A message as the people who read its conversation see it: a sealed one with its words (`unsealed`, ADR 0190). */
export const messageView = (stored: PostedMessage): MessageView => {
  if (stored.deletedAt) return deletedView(stored);
  const m = unsealed(stored);
  const liveRef = liveRefOf(m.meta);
  return {
    ...(stored.before?.length ? { before: stored.before.map(messageView) } : {}),
    id: m.id,
    channelId: m.channelId,
    threadId: m.threadId,
    author: { type: m.authorType, id: authorIdOf(m) },
    body: m.body,
    mentionedAgentIds: m.mentionedAgentIds,
    mentionedUserIds: m.mentionedUserIds,
    agentRunId: m.agentRunId,
    meta: m.meta,
    clientId: typeof m.meta.clientId === "string" ? m.meta.clientId : null,
    ...(liveRef ? { liveRef } : {}),
    createdAt: m.createdAt.toISOString(),
    editedAt: m.editedAt?.toISOString() ?? null,
  };
};

export interface Receipts {
  seenBy: string[];
  pickedBy: string[];
  handled: {
    agentId: string;
    /** The run answering it: its own, the task it was steered into, or the run its answer resumed. */
    runId: string;
    status: "queued" | "running" | "waiting_approval" | "waiting_input" | "done" | "failed" | "canceled";
    /** `no_ai`: it failed for want of an AI to think with. */
    reason?: typeof NO_AI;
    /**
     * `failed` for another reason: why, for the app to word (`runErrorDetail`). With `no_ai`: why it had nothing to
     * think with (`noAiDetail`).
     */
    errorCode?: string;
    errorParams?: Record<string, string>;
    /** `waiting_input` parked on a provider outage: it retries by itself. */
    outage?: true;
    /** `waiting_input` for its computer: in line for room (`queued`) or for it to come back (`away`). */
    computer?: "queued" | "away" | "line" | "offline" | "reconnecting";
    /** `waiting_input` on its plan's limit or its budget: it answers when that renews. */
    usage?: "plan" | "budget";
    /** It ended without answering: passed and posted nothing, or canceled before it started. */
    passed?: true;
  }[];
  /** Agents it mentions that won't answer (they don't reply to this person, or a mission's agent). */
  blocked: string[];
  /** Agents it only mentions as part of the request to another agent: no run, by design (not blocked). */
  referenced?: string[];
  /** Routed to nobody: the organization had no AI connected. */
  noAi?: true;
  /** Routed to nobody: the workspace used up its platform AI for the month, so only @mentions start agents. */
  platformCap?: true;
  /** The router's step that picked (ADR 0074); absent for a decision made before the chain. */
  decidedBy?: DecidedBy;
  /** No step could read it and no rule fit: only a mention reaches an agent. */
  reason?: typeof MENTION_NEEDED;
}

/** `meta.referencedAgentIds`: agents a person's message only references (no run; see `classifyAddressees`). */
export const referencedOf = (meta: Record<string, unknown>) =>
  Array.isArray(meta.referencedAgentIds)
    ? meta.referencedAgentIds.filter((v): v is string => typeof v === "string")
    : [];

/**
 * Receipts for messages, from what is already stored: the routing decision
 * (candidates = seen), mentions, the runs each message triggered, the task in
 * progress it was steered into (`meta.steeredRunIds`) and the run its answer
 * resumed (`meta.answersQuestionId`). Router off or no candidates → empty receipts.
 */
export async function receiptsFor(db: Database, orgId: string, list: Message[]): Promise<Map<string, Receipts>> {
  const out = new Map<string, Receipts>();
  const ids = list.map((m) => m.id);
  if (ids.length === 0) return out;
  const steeredOf = (m: Message) =>
    Array.isArray(m.meta.steeredRunIds) ? m.meta.steeredRunIds.filter((v): v is string => typeof v === "string") : [];
  const questionOf = (m: Message) => (typeof m.meta.answersQuestionId === "string" ? m.meta.answersQuestionId : null);
  const steeredIds = [...new Set(list.flatMap(steeredOf))];
  const questionIds = [...new Set(list.map(questionOf).filter((v): v is string => v !== null))];
  const runFields = {
    id: schema.agentRuns.id,
    triggerMessageId: schema.agentRuns.triggerMessageId,
    agentId: schema.agentRuns.agentId,
    status: schema.agentRuns.status,
    error: schema.agentRuns.error,
    outage: outageParkedSql,
    computer: computerWaitSql,
    usage: usageWaitSql,
    passed: passedSql,
    noAiWhy: noAiWhySql,
  };
  const [decisions, runs, steeredRuns, answeredRuns] = await Promise.all([
    db
      .select({
        messageId: schema.routingDecisions.messageId,
        candidates: schema.routingDecisions.candidates,
        error: schema.routingDecisions.error,
        strategy: schema.routingDecisions.strategy,
        selected: schema.routingDecisions.selectedAgentIds,
      })
      .from(schema.routingDecisions)
      .where(and(eq(schema.routingDecisions.orgId, orgId), inArray(schema.routingDecisions.messageId, ids))),
    db
      .select(runFields)
      .from(schema.agentRuns)
      .where(and(eq(schema.agentRuns.orgId, orgId), inArray(schema.agentRuns.triggerMessageId, ids))),
    steeredIds.length
      ? db
          .select(runFields)
          .from(schema.agentRuns)
          .where(and(eq(schema.agentRuns.orgId, orgId), inArray(schema.agentRuns.id, steeredIds)))
      : Promise.resolve([]),
    questionIds.length
      ? db
          .select({ questionId: agentQuestions.id, ...runFields })
          .from(agentQuestions)
          .innerJoin(schema.agentRuns, eq(schema.agentRuns.id, agentQuestions.runId))
          .where(and(eq(agentQuestions.orgId, orgId), inArray(agentQuestions.id, questionIds)))
      : Promise.resolve([]),
  ]);
  const seen = new Map(decisions.map((d) => [d.messageId, d.candidates.map((c) => c.agentId)]));
  const noAi = new Set(decisions.filter((d) => d.error === NO_AI).map((d) => d.messageId));
  const capped = new Set(decisions.filter((d) => d.error === PLATFORM_CAP).map((d) => d.messageId));
  const strategyOf = new Map(decisions.map((d) => [d.messageId, d.strategy]));
  // An agent's mentions the judge was sure need nothing (`delegatedAgents`).
  const handedOff = new Map(
    decisions.filter((d) => d.strategy.startsWith("mention-")).map((d) => [d.messageId, d.selected]),
  );
  const steeredById = new Map(steeredRuns.map((r) => [r.id, r]));
  const answeredByQuestion = new Map(answeredRuns.map((r) => [r.questionId, r]));
  for (const m of list) {
    const answered = answeredByQuestion.get(questionOf(m) ?? "");
    const all = [
      ...runs.filter((r) => r.triggerMessageId === m.id),
      ...steeredOf(m).flatMap((id) => steeredById.get(id) ?? []),
      ...(answered ? [answered] : []),
    ];
    // One entry per agent (its own run first).
    const mine = all.filter((r, i) => all.findIndex((o) => o.agentId === r.agentId) === i);
    const picked = new Set(mine.map((r) => r.agentId));
    const seenBy = [...new Set([...(seen.get(m.id) ?? []), ...m.mentionedAgentIds, ...picked])];
    const selected = m.authorType === "agent" ? handedOff.get(m.id) : undefined;
    const referenced = (
      selected ? m.mentionedAgentIds.filter((id) => !selected.includes(id)) : referencedOf(m.meta)
    ).filter((id) => !picked.has(id));
    out.set(m.id, {
      seenBy,
      pickedBy: [...picked],
      handled: mine.map((r) => ({
        agentId: r.agentId,
        runId: r.id,
        // Asking its computer from the line it still waits, as `computer` says.
        status: r.computer === "queued" ? ("waiting_input" as const) : r.status,
        ...(r.error === NO_AI ? { reason: NO_AI, ...noAiDetail(r.noAiWhy?.code, r.noAiWhy?.model) } : {}),
        ...(r.status === "failed" && r.error !== NO_AI ? runErrorDetail(r.error) : {}),
        ...(r.outage ? { outage: true as const } : {}),
        ...(r.computer ? { computer: r.computer } : {}),
        ...(r.usage ? { usage: r.usage } : {}),
        ...(r.passed ? { passed: true as const } : {}),
      })),
      // A person's mention always starts, steers or resumes a run, unless that agent can't answer them
      // or the message only references it.
      blocked:
        m.authorType === "person"
          ? m.mentionedAgentIds.filter((id) => !picked.has(id) && !referenced.includes(id))
          : [],
      ...(referenced.length > 0 ? { referenced } : {}),
      ...(noAi.has(m.id) ? { noAi: true as const } : {}),
      ...(strategyOf.get(m.id) === KEPT_ON_HOLD ? { kept: true as const } : {}),
      ...(capped.has(m.id) ? { platformCap: true as const } : {}),
      ...decisionOf(strategyOf.get(m.id), m.authorUserId),
    });
  }
  return out;
}

/** What a routing decision's `strategy` tells a receipt: who picked, or that nobody could. */
function decisionOf(strategy: string | undefined, authorUserId: string | null): Pick<Receipts, "decidedBy" | "reason"> {
  if (strategy === undefined) return {};
  if (strategy === "none") return { reason: MENTION_NEEDED };
  const decidedBy = decidedByOf(strategy, authorUserId);
  return decidedBy ? { decidedBy } : {};
}

/** An `@handle` token: its handle is the second group. */
const MENTION_TOKEN = new RegExp(`(^|[^\\w@.])@([a-zA-Z0-9][a-zA-Z0-9_-]{1,31})${HANDLE_END}`, "g");

/** `@handle` tokens in a message, lower-cased and de-duplicated. Emails (`a@b.c`) and quoted lines (`> …`) are not mentions. */
export function parseMentionHandles(body: string): string[] {
  const found = new Set<string>();
  for (const match of unquoted(body).matchAll(MENTION_TOKEN)) {
    if (match[2]) found.add(match[2].toLowerCase());
  }
  return [...found];
}

/** Code and links, as the apps show them (a fence nobody closed runs to the end): what stands there stays as written. */
const CODE_OR_LINK = /```[\s\S]*?(?:```|$)|`[^`\n]+`|\[[^\]]*\]\([^)\s]*\)|https?:\/\/\S+/;

/** What stands around an `@Name`: no letter that would make it part of a word, an address, a package or a domain. */
const BEFORE_NAME = "(^|[^\\p{L}\\p{N}\\p{M}_@./])";
const AFTER_NAME = "(?![\\p{L}\\p{N}\\p{M}_@/-]|\\.[\\p{L}\\p{N}])";
/** One `@word` in any letters and accents, code and links aside. */
const ACCENTED_MENTION = new RegExp(
  `${CODE_OR_LINK.source}|${BEFORE_NAME}@([\\p{L}\\p{N}][\\p{L}\\p{N}\\p{M}_-]*)${AFTER_NAME}`,
  "gu",
);

/**
 * An agent's text with each `@Full Name` of a person among `members` as their `@handle`, its real mention: agents write
 * the names they read, and a mention is one word. Only the whole name, the longest one first, ignoring case. A name two
 * members share, or the full name of someone outside the conversation (`outsiders`), mentions nobody: it loses its @, or
 * `@Ana` of `@Ana Souza` would reach whoever holds that handle. A name that is also a member's handle already mentions
 * them, a person's handle written with its accents (`@João`) is that handle, and code, links and package scopes
 * (`@ana/kit`) stay as written.
 */
export function mentionsByName(
  body: string,
  members: { name: string | null; handle: string | null; person: boolean }[],
  outsiders: (string | null)[] = [],
): string {
  const key = (name: string) => name.trim().normalize("NFC").toLowerCase();
  const named = new Map<string, typeof members>();
  for (const m of members) {
    const name = key(m.name ?? "");
    if (name) named.set(name, [...(named.get(name) ?? []), m]);
  }
  // One word is a handle's business, whoever holds it.
  const elsewhere = outsiders.map((n) => key(n ?? "")).filter((n) => n.includes(" "));
  const handles = new Set(members.map((m) => m.handle));
  const people = new Set(members.flatMap((m) => (m.person && m.handle ? [m.handle] : [])));
  // `@João` for `@joao`: a mention is ASCII, so as written it would name nobody, or whoever is `@jo`.
  const accented = (word: string) => {
    const handle = fold(word);
    return handle !== word.toLowerCase() && people.has(handle) ? handle : undefined;
  };
  const byHandle = (text: string) =>
    text.replace(ACCENTED_MENTION, (whole, before: string | undefined, word: string | undefined) => {
      const handle = word && accented(word);
      return handle ? `${before}@${handle}` : whole;
    });
  if (named.size === 0 && elsewhere.length === 0) return byHandle(body);
  const names = [...new Set([...named.keys(), ...elsewhere].flatMap((n) => [n, n.normalize("NFD")]))]
    .sort((a, b) => b.length - a.length)
    .map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
    .join("|");
  const mention = new RegExp(`${CODE_OR_LINK.source}|${BEFORE_NAME}@(${names})${AFTER_NAME}`, "giu");
  const byName = body.replace(mention, (whole, before: string | undefined, written: string | undefined) => {
    if (written === undefined) return whole;
    const name = key(written);
    if (handles.has(name)) return whole;
    const [one, other] = named.get(name) ?? [];
    if (!one || other) return accented(written) ? whole : `${before}${written}`;
    return one.person && one.handle ? `${before}@${one.handle}` : whole;
  });
  return byHandle(byName);
}

/**
 * What a name can't hold to stand in for a mention: Markdown's characters, an @ (it would pass as another handle), a
 * heading's #, a line break or other control, and what reads as a link (`:`, `/`, a dot before a letter or digit).
 */
const MARKUP = /[*_~`[\]<>|\\@#:/]|[\p{C}\p{Zl}\p{Zp}]|\.[\p{L}\p{N}]/u;

/**
 * A text for an outside chat, where a mention is no chip: each `@handle` of a person or agent among `members` as their
 * name. A person's handle is theirs over an agent's. The @ stays where a name would mislead: a name two of `members`
 * share (ignoring case and accents' encoding), a name with Markdown's characters, a handle nobody holds or one with no
 * name, the mention of everyone, and code and links. The bounds are `parseMentionHandles`'s, so emails stay whole and
 * what follows the handle (`@nick's`, `@nick.`) stays.
 */
export function mentionsAsNames(
  body: string,
  members: { name: string | null; handle: string | null; person: boolean }[],
): string {
  if (!body.includes("@")) return body;
  const key = (name: string) => name.trim().normalize("NFC").toLowerCase();
  const holders = new Map<string, number>();
  for (const m of members) {
    const name = key(m.name ?? "");
    if (name) holders.set(name, (holders.get(name) ?? 0) + 1);
  }
  const nameOf = new Map<string, string>();
  // Agents first: a person holding the same handle writes over them.
  for (const m of [...members].sort((a, b) => Number(a.person) - Number(b.person))) {
    if (m.handle) nameOf.set(m.handle.toLowerCase(), m.name?.trim() ?? "");
  }
  const mention = new RegExp(`${CODE_OR_LINK.source}|(^|[^\\w@./])@([a-zA-Z0-9][a-zA-Z0-9_-]{1,31})${HANDLE_END}`, "g");
  return body.replace(mention, (whole, before: string | undefined, handle: string | undefined) => {
    if (handle === undefined || isEveryoneWord(handle)) return whole;
    const name = nameOf.get(handle.toLowerCase());
    return name && holders.get(key(name)) === 1 && !MARKUP.test(name) ? `${before}${name}` : whole;
  });
}

/** `mentionsByName` for a message going to `channelId`: its people and agents, an agent's message only. */
async function withNamedMentions(tx: Executor, input: NewMessage, body: string) {
  if (input.author.type !== "agent" || !/@\p{L}/u.test(body)) return body;
  const { organizationMembers, users } = schema;
  // ponytail: reads every member's name for such a message; filter by the text in SQL if a workspace's size calls for it.
  const people = await tx
    .select({ name: users.name, handle: organizationMembers.handle, here: channelMembers.userId })
    .from(organizationMembers)
    .innerJoin(users, eq(users.id, organizationMembers.userId))
    .leftJoin(
      channelMembers,
      and(eq(channelMembers.channelId, input.channelId), eq(channelMembers.userId, organizationMembers.userId)),
    )
    .where(eq(organizationMembers.orgId, input.orgId));
  const teammates = await tx
    .select({ name: agents.name, handle: agents.handle })
    .from(channelMembers)
    .innerJoin(agents, eq(agents.id, channelMembers.agentId))
    .where(and(eq(channelMembers.channelId, input.channelId), isNull(agents.archivedAt)));
  return mentionsByName(
    body,
    [
      ...people.filter((p) => p.here).map((p) => ({ ...p, person: true })),
      ...teammates.map((a) => ({ ...a, person: false })),
    ],
    people.filter((p) => !p.here).map((p) => p.name),
  );
}

/** The most names one message looks channels up by: in a script that runs on, a word gives one per letter. */
const MAX_CHANNEL_NAMES = 1000;

/**
 * `#name` channel references in a message, lower-cased and de-duplicated, outside code and links (they stay as
 * typed), by the rule the apps share (`CHANNEL_REF`).
 */
export function parseChannelNames(body: string): string[] {
  const prose = body
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]+`/g, " ")
    .replace(/\[[^\]]*\]\([^)\s]*\)|https?:\/\/\S+/g, " ");
  const found = new Set<string>();
  for (const match of prose.matchAll(CHANNEL_REF)) {
    for (const name of channelRefNames(match[2] ?? "")) found.add(name);
    if (found.size >= MAX_CHANNEL_NAMES) break;
  }
  return [...found].slice(0, MAX_CHANNEL_NAMES);
}

/**
 * `{ channelRefs }` for a new message's meta: each `#name` it writes → the channel's id (`{}` when none), so the link
 * survives a rename. Archived channels count (they show as archived). A private channel only when the message is
 * posted in it: `meta` reaches every reader, and only then are they all its members. Elsewhere its members' apps
 * match the channel by its current name.
 */
export function channelRefsSql(orgId: string, channelId: string, names: string[]) {
  // Names hold letters, digits, - and _ (`CHANNEL_REF`): safe as an array literal.
  return sql`coalesce((select jsonb_build_object('channelRefs', jsonb_object_agg(c.name, c.id)) from ${channels} c
      where c.org_id = ${orgId}::uuid and c.kind = 'channel' and c.name = any(${`{${names.join(",")}}`}::text[])
        and (c.visibility = 'public' or c.id = ${channelId}::uuid)
      having count(*) > 0), '{}'::jsonb)`;
}

/**
 * The org's agents an agent's text @mentions that aren't members of `channelId`: a mention reaches only members
 * (`insertMessageWithRuns`), so for them it is plain text that wakes nobody. Handles, lower case; never the author,
 * an archived agent or a handle a person holds (the @ is theirs). In a task's conversation (ADR 0145) the ones that see
 * the task join it first, as `insertMessageWithRuns` does, so they are reached; in a live file's (ADR 0199), the ones
 * that may work on the file.
 */
export async function unreachedAgents(
  db: Executor,
  input: { orgId: string; channelId: string; authorAgentId: string; body: string; handedTo?: string },
): Promise<string[]> {
  const handles = parseMentionHandles(input.body);
  if (handles.length === 0) return [];
  const current = await currentHandles(db, input.orgId, handles);
  await admitTaskAgents(db, input.orgId, input.channelId, { handles: current });
  await admitFileAgents(db, input.orgId, input.channelId, { handles: current });
  const rows = await db
    .select({ handle: agents.handle })
    .from(agents)
    .where(
      and(
        eq(agents.orgId, input.orgId),
        isNull(agents.archivedAt),
        inArray(agents.handle, handles),
        ne(agents.id, input.authorAgentId),
        sql`not exists (select 1 from ${channelMembers} cm
          where cm.channel_id = ${input.channelId}::uuid and cm.agent_id = ${agents.id})`,
        sql`not exists (select 1 from ${schema.organizationMembers} om
          where om.org_id = ${input.orgId}::uuid and om.handle = ${agents.handle})`,
        input.handedTo
          ? sql`not exists (select 1 from ${schema.agentConsultations} c
              where c.asker_run_id = ${input.handedTo}::uuid and c.target_agent_id = ${agents.id})`
          : undefined,
      ),
    );
  return rows.map((r) => r.handle).sort();
}

/** How much of the text around a mention `mentionedHere` gives: enough to read what the agent is told there. */
const MENTION_BEFORE = 120;
const MENTION_AFTER = 280;

/**
 * The agents an agent's text @mentions that its mention reaches (members of `channelId`), each with the words around
 * its last mention, where a question further down may be for it. Never the author, an archived agent or a handle a
 * person holds.
 */
export async function mentionedHere(
  db: Executor,
  input: { orgId: string; channelId: string; authorAgentId: string; body: string },
): Promise<string[]> {
  const written = parseMentionHandles(input.body);
  if (written.length === 0) return [];
  const current = await currentHandles(db, input.orgId, written);
  const rows = await db
    .select({ handle: agents.handle })
    .from(agents)
    .innerJoin(
      channelMembers,
      and(eq(channelMembers.agentId, agents.id), eq(channelMembers.channelId, input.channelId)),
    )
    .where(
      and(
        eq(agents.orgId, input.orgId),
        isNull(agents.archivedAt),
        inArray(agents.handle, current),
        ne(agents.id, input.authorAgentId),
        sql`not exists (select 1 from ${schema.organizationMembers} om
          where om.org_id = ${input.orgId}::uuid and om.handle = ${agents.handle})`,
      ),
    );
  const here = new Set(rows.map((r) => r.handle));
  const text = unquoted(input.body);
  const lastAt = new Map<string, number>();
  for (const m of text.matchAll(MENTION_TOKEN)) if (m[2]) lastAt.set(m[2].toLowerCase(), m.index + (m[1]?.length ?? 0));
  return written.flatMap((handle, i) => {
    if (!here.has(current[i] ?? handle)) return [];
    const at = lastAt.get(handle) ?? 0;
    const around = cutTextEnd(text.slice(0, at), MENTION_BEFORE) + cutText(text.slice(at), MENTION_AFTER);
    return [`@${handle}: ${around.replace(/\s+/g, " ").trim()}`];
  });
}

/**
 * The people an agent's text @mentions who hear nothing of it: members it names by handle, or by a full name
 * (`withNamedMentions` drops that @ of someone outside), who don't read `channelId` (a mention notifies only them,
 * `insertMessageWithRuns`: its members, an administrator in a channel, a task's or a live file's reader in its
 * conversation). Their handles, lower case; never a blocked account or one waiting for its deletion.
 */
export async function unreachedPeople(
  db: Executor,
  input: { orgId: string; channelId: string; body: string },
): Promise<string[]> {
  if (!input.body.includes("@")) return [];
  // `@João` is `@joao`, as `mentionsByName` reads it.
  const handles = parseMentionHandles(fold(input.body));
  const rows = rowsOf<{ handle: string }>(
    await db.execute(sql`select om.handle from ${schema.organizationMembers} om
      join ${schema.users} on ${schema.users.id} = om.user_id
      join ${channels} c on c.id = ${input.channelId}::uuid
      where om.org_id = ${input.orgId}::uuid and om.handle is not null and ${accountInUse}
        and (om.handle = any(${`{${handles.join(",")}}`}::text[])
          or (strpos(${schema.users.name}, ' ') > 0 and strpos(lower(${input.body}::text), lower('@' || ${schema.users.name})) > 0))
        and not exists (select 1 from ${channelMembers} cm where cm.channel_id = c.id and cm.user_id = om.user_id)
        and not (c.kind = 'channel' and ${maySql(sql`om.org_id`, sql`om.user_id`, "administrator")})
        and not (c.kind = 'task' and ${taskReaderSql(sql`c.id`, sql`om.user_id`)})
        and not (c.kind = 'file' and ${fileConversationReaderSql(sql`c.id`, sql`om.user_id`)})`),
  );
  return rows.map((r) => r.handle).sort();
}

/**
 * What the agent reads about its mentions that reached nobody (`unreachedAgents`, `unreachedPeople`): who, and how to
 * reach them if it meant to. `canAdd`: a channel, where `add_agent_to_channel` brings an agent in with the rights of
 * the person behind the run; a DM keeps its participants. `routine`: a routine's run, whose DMs go to its creator only.
 * In the past tense: the line stays under the message, also after they join.
 */
export function unreachedNote(
  handles: string[],
  where: string,
  canAdd: boolean,
  people: string[] = [],
  routine = false,
): string {
  const named = (list: string[]) => list.map((h) => `@${h}`).join(", ");
  const one = handles.length === 1;
  const it = one ? "it" : "them";
  const agents = handles.length
    ? `${named(handles)} ${one ? "wasn't" : "weren't"} in ${where}, so your mention didn't reach ${it}. If you meant ${it} to act or answer, use tell_agent or ask_agent${canAdd ? `, or add ${it} to ${where} with add_agent_to_channel (it works with the rights of the person you work for)` : ""}.`
    : "";
  const persons = people.length
    ? `${named(people)} ${people.length === 1 ? "wasn't" : "weren't"} in ${where}, so your mention didn't notify them. If they should see it, ${routine ? "post it where they read with post_message" : "tell them with send_dm"}.`
    : "";
  return [agents, persons].filter(Boolean).join(" ");
}

/** An agent's message may bring in one more agent only up to this hop (ADR 0034); `router.ts` enforces it too. */
export const AGENT_CHIME_IN_MAX_HOP = 2;
/** A reply waits this long before its thread is assessed (`threads.assess`); a newer reply's job takes over. */
export const THREAD_ASSESS_DELAY_MS = 2 * 60_000;
/**
 * The floor: a person's follow-up without @ in a channel's main timeline goes to the agent's run
 * still answering that person there, when it was asked within this window (else the router decides).
 */
export const FLOOR_WINDOW_MS = 30 * 60_000;

/**
 * An agent's message written by a run takes that run's hop and stretch (ADR 0089) from its row in its own insert
 * (`hop` only when the row is gone): a person may have rerooted the run since its caller read it. One no run wrote
 * (a notice, a task's end, a follow-up line) says its stretch: the run's it belongs to, or null for a root (a
 * routine's report, a line that wakes nobody).
 */
export type MessageAuthor =
  | { type: "person"; userId: string }
  /** An integration app posting as itself (ADR 0251): `meta.app` names it, the caller writes it. */
  | { type: "app"; appId: string }
  | { type: "agent"; agentId: string; runId: string; hop: number }
  | {
      type: "agent";
      agentId: string;
      runId: null;
      hop: number;
      stretchId: string | null;
      /**
       * The run the server writes this for (a notice it will read, a line it set): when that run's thread is
       * confidential (ADR 0190) the message is one of that thread's, as if the run had written it.
       */
      forRunId?: string;
    };

export interface NewMessage {
  orgId: string;
  channelId: string;
  threadId?: string | null;
  author: MessageAuthor;
  body: string;
  meta?: Record<string, unknown>;
  /**
   * How it reached the server (`MessageOrigin`, ADR 0250). A person's message defaults to `app` (typed in our own apps):
   * whatever posts one from anywhere else (a token, an AI app, a bridge, the server itself) says so here.
   */
  origin?: schema.MessageOrigin;
  /** Placed at this time instead of now (an agent's text that came before a card already posted). */
  createdAt?: Date;
  /**
   * A person's app id for this send (trimmed, at most 64 chars): a resend with the same one by the same
   * person returns the message already written (`duplicate`), with nothing else written. Ignored for agents.
   */
  clientId?: string | null;
  /** Agents outside the channel this message asks once (`agentsAskedOnce` checked them): its mention reaches them. */
  askOnce?: string[];
}

/** A `clientId` as it is stored and claimed: trimmed, at most 64 chars; empty is none. */
const normalizeClientId = (id: string | null | undefined) => id?.trim().slice(0, 64) || null;

/** How long a person's `clientId` keeps a resend from writing the message again. */
export const MESSAGE_CLIENT_ID_TTL_MS = 7 * 24 * 3600_000;

/** Forgets `clientId`s older than the TTL (a resend that late writes a new message). Returns rows deleted. */
export async function pruneMessageClientIds(db: Executor, olderThanMs = MESSAGE_CLIENT_ID_TTL_MS): Promise<number> {
  const deleted = await db
    .delete(schema.messageClientIds)
    .where(lt(schema.messageClientIds.createdAt, new Date(Date.now() - olderThanMs)))
    .returning({ id: schema.messageClientIds.messageId });
  return deleted.length;
}

/**
 * Writes a message and its `message.posted` outbox event (mentions or router)
 * in the caller's transaction. Mentions resolve to active agents that are members of the
 * channel; an agent never mentions itself. No permission checks: callers
 * (`postPersonMessage`, the run executor) do them.
 */
export async function insertMessage(tx: Executor, input: NewMessage): Promise<PostedMessage> {
  return (await insertMessageWithRuns(tx, input, { startRuns: false })).message;
}

interface RawMessage {
  id: string;
  created_at: Date | string;
  org_id: string;
  channel_id: string;
  thread_id: string | null;
  author_type: Message["authorType"];
  author_user_id: string | null;
  author_agent_id: string | null;
  body: string;
  mentioned_agent_ids: string[] | string | null;
  mentioned_user_ids: string[] | string | null;
  hop: number;
  stretch_id: string | null;
  agent_run_id: string | null;
  meta: Record<string, unknown> | string | null;
  origin: schema.MessageOrigin;
  edited_at: Date | string | null;
  deleted_at: Date | string | null;
  runs: { id: string; agentId: string; replyInThread: boolean }[] | string | null;
  /** Agents the sender addressed but can't talk to. */
  blocked?: string[] | string | null;
  /** Active runs this message was delivered to (no new run). */
  steered?: { id: string; agentId: string }[] | string | null;
  /** The open question this reply answered: the run it resumes and its agent. */
  answered?: { id: string | null; agentId: string } | string | null;
  /** The reply reopened a closed thread. */
  reopened?: boolean | null;
}

export async function isThreadArchived(db: Executor, orgId: string, rootId: string) {
  const [row] = await db
    .select({ state: threads.state })
    .from(threads)
    .where(and(eq(threads.orgId, orgId), eq(threads.rootMessageId, rootId)));
  return row?.state === "archived";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const asDate = (v: Date | string | null) => (v === null ? null : v instanceof Date ? v : new Date(v));
const parseUuidArray = (v: string[] | string | null) =>
  Array.isArray(v) ? v : v ? v.replace(/^{|}$/g, "").split(",").filter(Boolean) : [];
const parseJson = <T>(v: T | string | null, fallback: T): T =>
  typeof v === "string" ? (JSON.parse(v) as T) : (v ?? fallback);

/** What shows once with a reply (its files, a GIF, its work, its checks, whom it missed): on a long one's last part. */
const LAST_PART_META = [
  "artifacts",
  "media",
  "work",
  "teamChecks",
  "unreachedAgents",
  "unreachedPeople",
  "memoryUpdates",
  "feedbackOffer",
  "contactOffer",
];

/**
 * An agent's text longer than one message (a long reply, a cut one that went on, a CLI's, a post tool's): consecutive
 * messages in the same place, cut between paragraphs and never inside a code block (`splitMarkdown`), each written as
 * any message is, a quote on the first. Not a file: this needs only the database, the words read in the chat as any
 * reply, and the agent reads them back in its context the same way. Returns the last, carrying the others (`before`)
 * for the apps to hear first (`publishMessageCreated`).
 */
async function insertLongAgentMessage(
  tx: Executor,
  input: NewMessage,
  body: string,
  options: Parameters<typeof insertMessageWithRuns>[2],
): ReturnType<typeof insertMessageWithRuns> {
  const parts = splitMarkdown(body, MAX_MESSAGE_LENGTH);
  // Apart by a millisecond each, so no page of the conversation cuts between equal times.
  const at = (input.createdAt ?? new Date()).getTime();
  const { replyTo, ...meta } = input.meta ?? {};
  const ahead = Object.fromEntries(Object.entries(meta).filter(([key]) => !LAST_PART_META.includes(key)));
  const before: Message[] = [];
  for (const [i, part] of parts.entries()) {
    const last = i === parts.length - 1;
    const out = await insertMessageWithRuns(
      tx,
      {
        ...input,
        body: part,
        meta: { ...(last ? meta : ahead), ...(i === 0 && replyTo !== undefined ? { replyTo } : {}) },
        createdAt: new Date(at + i),
      },
      {
        ...options,
        part: { first: i === 0 && (options.part?.first ?? true), last: last && (options.part?.last ?? true) },
      },
    );
    before.push(...(out.message.before ?? []));
    if (last) return { ...out, message: { ...out.message, before } };
    before.push(out.message);
  }
  throw new Error("splitMarkdown returned no part");
}

/**
 * Writes a message in ONE statement (the database may be far away): thread
 * check, mention resolution (active agents that are members of the
 * channel; an agent never mentions itself), the message, its outbox rows
 * (`search.index`, `message.posted`), and, with `startRuns` for a person's
 * message, the runs of the agents that will surely answer (mentioned ones,
 * or the agent of a DM) with their `agent_run.execute` jobs. Atomic like a
 * transaction. No permission checks: callers do them.
 */
/**
 * The runs at work in a message's conversation that serve its principal (`principalOfRun`): its person (the mission,
 * for its owner or a deciding participant in its home thread: `missionPrincipal`), or its app's conversation; none for
 * a routine's brief written in its creator's name. Read before the insert: a run started
 * meanwhile isn't one, and the message starts its own. Postgres array literal of their ids.
 */
async function joinableRuns(tx: Executor, input: NewMessage, id: string): Promise<string> {
  const threadId = input.threadId ?? null;
  const at = { channelId: input.channelId, threadId, messageId: id };
  const principal =
    input.author.type === "person"
      ? routineBriefOf(input.meta) || input.meta?.background === true
        ? null
        : ((await missionPrincipal(tx, input.orgId, at, input.author.userId)) ?? `person:${input.author.userId}`)
      : input.author.type === "app"
        ? `app:${input.author.appId}:${input.channelId}:${threadId ?? id}`
        : null;
  if (!principal) return "{}";
  const runs = await tx
    .select({ id: agentRuns.id, ...principalColumns })
    .from(agentRuns)
    .where(
      and(
        eq(agentRuns.orgId, input.orgId),
        eq(agentRuns.channelId, input.channelId),
        inArray(agentRuns.status, ["queued", "running", "waiting_input"]),
        eq(agentRuns.background, false),
        sql`not ${parkedLong(sql`${agentRuns}`)}`,
        threadId ? eq(agentRuns.threadRootId, threadId) : undefined,
      ),
    )
    .orderBy(desc(agentRuns.createdAt))
    .limit(50);
  const ids: string[] = [];
  for (const run of runs) if ((await principalOfRun(tx, input.orgId, run)) === principal) ids.push(run.id);
  return `{${ids.join(",")}}`;
}

export async function insertMessageWithRuns(
  tx: Executor,
  input: NewMessage,
  /**
   * `deliver: false`: a person's message written on their behalf (a routine's trigger) answers no open
   * question and joins no run in progress; only the runs its caller starts read it.
   */
  /**
   * `part`: one of an agent's long text's messages (`insertLongAgentMessage`): only the first notifies and only the
   * last is routed and assessed, so the reply rings and routes once; a part's own mentions still do both.
   */
  options: { startRuns: boolean; deliver?: boolean; handled?: boolean; part?: { first: boolean; last: boolean } },
): Promise<{
  message: PostedMessage;
  /** `replyInThread`: it answers under the message (ADR 0214). */
  runs: { id: string; agentId: string; replyInThread: boolean }[];
  blocked: string[];
  /** Runs already active in this conversation that will read the message at their next step. */
  steered: { id: string; agentId: string }[];
  /** The open question a person's reply answered: the run it resumes (null if gone) and its agent. */
  answered: { id: string | null; agentId: string } | null;
  /** A person's reply reopened a closed thread. */
  reopened: boolean;
  /** A resend (same person and `clientId`): `message` is the one already written; nothing was written now. */
  duplicate: boolean;
}> {
  const body = await withNamedMentions(tx, input, input.body.trim());
  // Files alone are a message (`meta.artifacts`), and so is a GIF or a sticker (`meta.media`, ADR 0091): the
  // text may be empty then.
  const attached = input.meta?.artifacts;
  const files = Array.isArray(attached) && attached.length > 0;
  const media = mediaOf(input.meta);
  // A surface post that only pointed at another post (a bare mention under it) carries that post as its content.
  const shared = Array.isArray(input.meta?.outsideContext) && input.meta.outsideContext.length > 0;
  // Someone else's message passed on with nothing added (ADR 0337).
  const forwarded = forwardedOf(input.meta);
  if (body === "" && !files && !media && !shared && !forwarded) throw new ValidationError("Message is empty");
  // A GIF or a sticker alone is like a reaction (ADR 0091 §1): it routes to nobody, starts no run, reaches no run in
  // progress (nor answers its question), suggests nothing in a mission and reopens no thread. Agents read it in the
  // conversation later. Nothing to search in it either.
  const mediaOnly = body === "" && !files && media !== null && !forwarded?.body;
  // The sticker or GIF an agent adds after its own reply is silent (ADR 0091 §4): it notifies nobody, and a thread
  // waits for the reply's own assessment.
  // A hand-off result shown on the main timeline already notified people and integrations from its thread.
  const handOffResult = input.author.type === "agent" && !!input.meta?.handOffResult;
  const silent = isMediaAfterReply(input.meta) || handOffResult;
  const notFirst = options.part ? !options.part.first : false;
  const notLast = options.part ? !options.part.last : false;
  if (body.length > MAX_MESSAGE_LENGTH && input.author.type === "agent")
    return insertLongAgentMessage(tx, input, body, options);
  if (body.length > MAX_MESSAGE_LENGTH)
    throw new ValidationError(`Message is longer than ${MAX_MESSAGE_LENGTH} characters`, "message.too_long", {
      length: body.length,
      max: MAX_MESSAGE_LENGTH,
    });
  const mentions = await currentHandles(tx, input.orgId, parseMentionHandles(body));
  const person = input.author.type === "person";
  // An integration app's message (ADR 0251) addresses agents as a person's does (mentions, routing, runs), but it is
  // nobody's: it answers no question, mentions no one for everyone, and joins only the runs answering that same app.
  const appId = input.author.type === "app" ? input.author.appId : null;
  const speaker = person || appId !== null;
  // A task's conversation (ADR 0145): an agent another agent mentions there joins it when it sees the task, as with a
  // person's mention (`postPersonMessage`), so the mention wakes it (hop limits as anywhere); a live file's (ADR 0199)
  // when it may work on the file. Elsewhere it adds no one.
  if (input.author.type === "agent" && mentions.length > 0) {
    await admitTaskAgents(tx, input.orgId, input.channelId, { handles: mentions });
    await admitFileAgents(tx, input.orgId, input.channelId, { handles: mentions });
  }
  // Handles match [a-z0-9_-]: safe as an array literal.
  const handles = `{${mentions.join(",")}}`;
  const id = Bun.randomUUIDv7();
  const userId = input.author.type === "person" ? input.author.userId : null;
  const agentId = input.author.type === "agent" ? input.author.agentId : null;
  const runId = input.author.type === "agent" ? input.author.runId : null;
  const hop = input.author.type === "agent" ? input.author.hop : 0;
  const stretchId =
    (input.author.type === "agent" && input.author.runId === null ? input.author.stretchId : null) ?? null;
  const threadId = input.threadId ?? null;
  const origin: schema.MessageOrigin = person ? (input.origin ?? "app") : appId ? "integration" : "agent";
  const channelNames = parseChannelNames(body);
  // `@todos` (any language's word, `mentionsEveryone`) from a person who may `mention_everyone`: every member of the
  // conversation is mentioned, but in a DM (plain text there). Never an agent's: one mentioning everyone would wake
  // every agent here, and they would answer each other.
  const everyone = person && mentionsEveryone(body);
  const startRuns = options.startRuns && speaker && !mediaOnly;
  const deliver = speaker && options.deliver !== false && !mediaOnly;
  // A choice or block has its own addressee. It never answers an unrelated open question in the same place.
  const answers = deliver && person && !input.meta?.choiceReply && !input.meta?.blockReply;
  // A background question keeps the same answer rules when its requester moves the job
  // into its card's thread. A new request there need not answer the previous question.
  const acceptsPlainText = sql`(qr.work_id is null or (oq.thread_id is not null and moved_work.id is null))`;
  const reply = person ? (input.meta?.replyTo as ReplyRef | undefined) : undefined;
  const replyId = reply?.messageId && UUID.test(reply.messageId) ? reply.messageId : null;
  // Agents the person only referenced (`classifyAddressees`): mentioned, but no run and no steering.
  const referenced = `{${(person ? referencedOf(input.meta ?? {}) : []).filter((v) => UUID.test(v)).join(",")}}`;
  // A quote reply to an agent's message is for that agent (`replyRefFor` wrote it, never the client), and so is a
  // message quoting only that agent's words (`quoteRefsFor`).
  const quoted = person ? (reply?.author ?? soleQuotedAuthor(input.meta)) : undefined;
  const quotedAgentId = quoted?.type === "agent" && quoted.id && UUID.test(quoted.id) ? quoted.id : null;
  // People can talk to each other in a coding thread even while its agent is answering.
  // A note for a teammate must not steer that run or answer a question on the person's behalf.
  const quotedPeer = !!quoted && quoted.type !== "agent" && quoted.id !== userId;
  const codingAside =
    person && threadId && (quotedPeer || mentions.length)
      ? sql`or ((${quotedPeer}::boolean or exists (select 1 from mentioned_people))
          and exists (select 1 from ${messages} cr where cr.org_id = ${input.orgId}::uuid
            and cr.channel_id = ${input.channelId}::uuid and cr.id = ${threadId}::uuid
            and cr.author_type = 'agent' and cr.meta->'codingTask'->>'id' is not null))`
      : sql``;
  /**
   * SQL: the message is for another agent than `agent`: it doesn't mention it, and mentions others or quotes another
   * agent's message (a mention wins: "@dev see what Theo said" quoting Theo is for Dev). Then no task in progress of
   * `agent`, question of its, background work or held run takes it: it is routed.
   */
  const forAnother = (agent: SQL) => sql`(${agent} not in (select id from mentioned)
    and (exists (select 1 from mentioned)
      ${codingAside}
      or (${quotedAgentId}::uuid is not null and ${agent} <> ${quotedAgentId}::uuid)))`;
  /**
   * SQL: a reply in a thread joins run `r` only when the person talks to its agent there: not for another agent, and
   * it quotes that agent, the run answers this person, or that agent spoke last in the thread. A run another agent
   * started by naming it is not who the person talks to while the agent that named it spoke last, and a notice only
   * its agent reads is nobody speaking.
   */
  const talkingTo = (r: SQL) => sql`(not ${forAnother(sql`${r}.agent_id`)} and (
    ${r}.agent_id = ${quotedAgentId}::uuid
    or exists (select 1 from ${messages} tm where tm.org_id = ${input.orgId}::uuid and tm.id = ${r}.trigger_message_id
      and tm.author_user_id = ${userId})
    or ${r}.agent_id = coalesce(
      (select lm.author_agent_id from ${messages} lm where lm.org_id = ${input.orgId}::uuid
        and lm.channel_id = ${input.channelId}::uuid and lm.thread_id = ${threadId}::uuid and lm.author_type = 'agent'
        and not ${agentOnlyNoticeSql(sql`lm.meta`)}
        order by lm.created_at desc limit 1),
      (select rm.author_agent_id from ${messages} rm where rm.org_id = ${input.orgId}::uuid
        and rm.id = ${threadId}::uuid))))`;
  // Where it reaches runs from (`joinsRun`) when it is new in the main timeline. It calls several agents: where it
  // answers in the thread under it, it joins none of their runs (ADR 0214 §5).
  const main = mainArrival(userId, sql`((select count(*) from answering) > 1)`, input.meta);
  // Idempotent send: a person's `clientId` is claimed with the message; a resend finds it taken.
  const clientId = person ? normalizeClientId(input.clientId) : null;
  // Where the message may go: no thread, or a top-level message of this channel (`m` checks it too).
  // Who may wake agents here: the person's `talk_to_agents` in this channel (ADR 0134).
  const inChannel = { channelId: sql`${input.channelId}::uuid` };
  const askOnce = `{${(input.askOnce ?? []).join(",")}}`;
  /** SQL: what is said here reaches `agent`: it is in the channel, it is the right hand, or this message asks it once. */
  const reached = (agent: SQL) => sql`(exists (select 1 from ${channelMembers} cm where cm.agent_id = ${agent}.id
      and cm.channel_id = ${input.channelId}::uuid)
    or ${rightHandReaches(agent, sql`${input.channelId}::uuid`)} or ${agent}.id = any(${askOnce}::uuid[]))`;
  // A dedicated coding thread belongs to one agent, even between turns. A plain follow-up
  // by the requester addresses that agent in chat. Only its tools can reach the coding app.
  // A shared discussion has no coding card as its root and keeps normal routing. DMs already
  // address the agent. Keep the extra read out of the main timeline and other people's posts.
  const coding = schema.codingTasks;
  const codingRecipient =
    userId &&
    threadId &&
    startRuns &&
    deliver &&
    !mentions.length &&
    !everyone &&
    !quotedPeer &&
    ownTyped({ authorType: input.author.type, origin, meta: input.meta })
      ? sql`union all
        select ${coding.agentId} from ${coding}
        join ${messages} cr on cr.org_id = ${coding.orgId} and cr.channel_id = ${coding.channelId}
          and cr.id = ${coding.threadId} and cr.author_agent_id = ${coding.agentId}
        join ${agents} ca on ca.id = ${coding.agentId} and ca.org_id = ${coding.orgId}
        where ${coding.orgId} = ${input.orgId}::uuid and ${coding.channelId} = ${input.channelId}::uuid
          and ${coding.threadId} = ${threadId}::uuid and ${coding.createdBy} = ${userId}
          and cr.deleted_at is null and cr.thread_id is null and cr.author_type = 'agent'
          and cr.meta->'codingTask'->>'id' = ${coding.id}::text and ${visibleCodingTask}
          and ca.archived_at is null and ca.operator_hold_at is null
          and not exists (select 1 from answered)
          and (${quotedAgentId}::uuid is null or ca.id = ${quotedAgentId}::uuid)
          and exists (select 1 from ${channels} cc where cc.id = ${coding.channelId}
            and cc.org_id = ${coding.orgId} and cc.kind = 'channel')
          and (exists (select 1 from ${channelMembers} cm where cm.agent_id = ca.id and cm.channel_id = ${coding.channelId})
            or ${rightHandReaches(sql`ca`, inChannel.channelId)})
          and ${audienceSql("ca", sql`${userId}::text`, inChannel)}`
      : sql``;
  const threadOk = sql`(${threadId}::uuid is null or exists (
          select 1 from ${messages} r where r.id = ${threadId}::uuid and r.org_id = ${input.orgId}::uuid
            and r.channel_id = ${input.channelId}::uuid and r.thread_id is null
            and not ${missedCallSql(sql`r.meta`)}))`;
  // A confidential thread (ADR 0190). What a run writes there holds no address an app would turn into a link: a
  // click on one could carry the words out.
  const org = sql`${input.orgId}::uuid`;
  // The run whose thread decides: the one that writes the message, or the one the server writes it for.
  const forRunId = input.author.type === "agent" && input.author.runId === null ? input.author.forRunId : undefined;
  const ofRunId = runId ?? forRunId ?? null;
  const runThreadSealed = sql`(sr.id = ${ofRunId}::uuid and sr.org_id = ${org}
    and ${confidentialThreadSql(org, sql`sr.thread_root_id`)})`;
  const sealedWords = ofRunId ? inertLinks(body) : body;
  // The runs at work here it may join: only those serving the same principal (ADR 0053 §9, addendum of 2026-12-10).
  const joinable = deliver ? await joinableRuns(tx, input, id) : "{}";
  // Who asked for it through their own AI app, which reads it: no news for them, unless it names them.
  const askedByApp = await askedByAppOf(tx, input);
  const rows = rowsOf<RawMessage>(
    await tx.execute(sql`with archived as (
        -- An archived thread is read only for people and integration apps (ADR 0029); an agent's run already going
        -- still lands.
        select 1 from ${threads} th
        where ${speaker}::boolean and ${threadId}::uuid is not null and th.org_id = ${input.orgId}::uuid
          and th.root_message_id = ${threadId}::uuid and th.state = 'archived'
      ), claimed as (
        -- Only when the message will be written (same checks as m): a refused send claims nothing.
        -- Taken already (a resend, or the same send racing): no row, so nothing below writes anything.
        insert into ${schema.messageClientIds} (org_id, user_id, client_id, message_id)
        select ${input.orgId}::uuid, ${userId}::text, ${clientId}::text, ${id}::uuid
        where ${clientId}::text is not null and ${threadOk} and not exists (select 1 from archived)
        on conflict do nothing
        returning message_id
      ), fresh as (
        -- The write goes ahead: no client id, or this send claimed it.
        select 1 where ${clientId}::text is null or exists (select 1 from claimed)
      ), task_readers_named as (
        -- A task's conversation (ADR 0145) and a live file's (ADR 0199) have no people in them: who is named there and
        -- sees the task, or reads the file, is mentioned.
        select om.user_id from ${schema.organizationMembers} om
        where om.org_id = ${input.orgId}::uuid and om.user_id is distinct from ${userId}
          and om.handle = any(${handles}::text[])
          and exists (select 1 from ${channels} tc where tc.id = ${input.channelId}::uuid and tc.kind in ('task', 'file'))
          and ${conversationReaderSql(sql`${input.channelId}::uuid`, sql`om.user_id`)}
      ), muted as (
        -- A mission's thread (ADR 0029): only its owner and those who can decide make its agent act.
        -- Anyone else addressing it starts nothing: the message becomes a suggestion.
        select mi.id as mission_id, mi.agent_id,
          not exists (select 1 from ${schema.missionParticipants} mo
            where mo.mission_id = mi.id and mo.user_id = ${userId}) as outsider
        from ${schema.missions} mi
        where ${speaker}::boolean and not ${mediaOnly}::boolean and ${threadId}::uuid is not null
          and mi.org_id = ${input.orgId}::uuid
          and mi.thread_root_id = ${threadId}::uuid and mi.status in ('proposed', 'active', 'paused', 'awaiting_close')
          and mi.owner_id is distinct from ${userId}
          and not exists (select 1 from ${schema.missionParticipants} mp
            where mp.mission_id = mi.id and mp.user_id = ${userId} and mp.role = 'decide')
      ), everyone as (
        select 1 where ${everyone}::boolean
          and ${maySql(sql`${input.orgId}::uuid`, sql`${userId}::text`, "mention_everyone")}
          and exists (select 1 from ${channels} ec where ec.id = ${input.channelId}::uuid and ec.kind <> 'dm')
      ), named as (
        select a.id from ${agents} a
        where a.org_id = ${input.orgId}::uuid and a.archived_at is null
          and a.handle = any(${handles}::text[])
          and a.id is distinct from ${agentId}::uuid
          and ${reached(sql`a`)}
      ), everyone_agents as (
        -- The agents that answer this person here (the others aren't "blocked": nobody named them), never Lodi, nor
        -- one held (standing.ts: its run would only fail, as the router leaves it out).
        select a.id from ${agents} a
        join ${channelMembers} cm on cm.agent_id = a.id and cm.channel_id = ${input.channelId}::uuid
        where exists (select 1 from everyone) and a.org_id = ${input.orgId}::uuid and a.archived_at is null
          and a.operator_hold_at is null and a.builtin is null and a.id not in (select id from named)
          and ${audienceSql("a", sql`${userId}::text`, inChannel)}
      ), mentioned as (
        select id from named union all select id from everyone_agents
      ), mentioned_people as (
        select om.user_id from ${schema.organizationMembers} om
        left join ${channelMembers} pcm on pcm.user_id = om.user_id and pcm.channel_id = ${input.channelId}::uuid
        where om.org_id = ${input.orgId}::uuid and om.user_id is distinct from ${userId}
          and ((pcm.id is not null and (om.handle = any(${handles}::text[]) or exists (select 1 from everyone)))
            -- Named, an administrator hears it from a channel they read without being in it (ADR 0151).
            or (om.handle = any(${handles}::text[])
              and exists (select 1 from ${channels} mc where mc.id = ${input.channelId}::uuid and mc.kind = 'channel')
              and ${maySql(sql`om.org_id`, sql`om.user_id`, "administrator")}))
      ), work_target as (
        -- Resolve a quote of an anchor, intermediate reply or report from the stored message.
        -- A preview addresses the job, but only quoting its live card can select a pending option.
        -- The report can reach the reader just before endWork links it, or be from a previous continuation.
        select w.id, w.agent_id, (wm.id = w.anchor_message_id and w.status = 'live') as on_card
        from ${schema.agentWorks} w
        join ${messages} wm on wm.org_id = w.org_id and wm.channel_id = w.channel_id and wm.author_agent_id = w.agent_id
          and wm.id = ${replyId}::uuid and wm.deleted_at is null and wm.thread_id is not distinct from ${threadId}::uuid
        where ${startRuns && person && !!replyId}::boolean and w.org_id = ${input.orgId}::uuid and w.channel_id = ${input.channelId}::uuid
          and (w.anchor_message_id = wm.id or wm.meta->'workEnd'->>'id' = w.id::text
            or (wm.meta->'workReply' = 'true'::jsonb and exists (
              select 1 from ${agentRuns} wr where wr.org_id = w.org_id and wr.id = wm.agent_run_id
                and wr.work_id = w.id and wr.agent_id = w.agent_id and wr.channel_id = w.channel_id)))
          and w.home_thread_id is not distinct from ${threadId}::uuid
          and w.how <> 'handed' and not ${forAnother(sql`w.agent_id`)}
          and not exists (select 1 from mentioned_people)
      ), candidates as (
        -- Foreground questions and jobs started inside an existing thread accept plain text.
        -- A job from the main chat needs a direct reply or an unambiguous typed option.
        -- Quoting its live card narrows the options to that job. A report or an unrelated quote cannot.
        select oq.id, oq.run_id, oq.created_at,
          (${acceptsPlainText} or oq.message_id = ${replyId}::uuid) as accepts_text,
          exists (select 1 from unnest(oq.choices) choice where lower(choice) = lower(btrim(${body}))) as matches_option
        from ${agentQuestions} oq
        join ${agentRuns} qr on qr.org_id = oq.org_id and qr.id = oq.run_id
        left join ${schema.agentWorks} moved_work on moved_work.org_id = oq.org_id and moved_work.id = qr.work_id
          and moved_work.channel_id = oq.channel_id and moved_work.anchor_message_id = oq.thread_id
          and not moved_work.own_thread and moved_work.how <> 'handed'
        where oq.org_id = ${input.orgId}::uuid and oq.channel_id = ${input.channelId}::uuid
          and ${answers}::boolean and oq.status = 'open' and oq.expires_at > now()
          and (${acceptsPlainText} or exists (
            select 1 from ${messages} qm where qm.org_id = oq.org_id and qm.id = oq.message_id
              and qm.channel_id = oq.channel_id and qm.thread_id is not distinct from oq.thread_id and qm.deleted_at is null))
          and (${replyId}::uuid is null or oq.message_id = ${replyId}::uuid
            or (oq.thread_id is null and qr.work_id in (select id from work_target where on_card))
            -- A mention can answer with evidence quoted from someone else.
            or (oq.agent_id in (select id from named) and oq.agent_id is distinct from ${quotedAgentId}::uuid))
          and not ${forAnother(sql`oq.agent_id`)}
          and oq.agent_id not in (select agent_id from muted)
          and exists (select 1 from ${agents} qa where qa.id = oq.agent_id and ${audienceSql("qa", sql`${userId}::text`, inChannel)})
          and oq.thread_id is not distinct from ${threadId}::uuid
          and (oq.requested_for_user_id is null or oq.requested_for_user_id = ${userId})
          -- An email's comes unasked, amid whatever they talk about: a reply to its card or one of its options is the
          -- answer, and nothing else they write.
          and (oq.message_id = ${replyId}::uuid
            or exists (select 1 from unnest(oq.choices) choice where lower(choice) = lower(btrim(${body})))
            or not exists (select 1 from ${messages} em where em.org_id = oq.org_id and em.id = oq.message_id
              and em.meta->>'emailLine' is not null))
          -- In a channel's main timeline many talk at once: who it is for or who asked the agent answers it,
          -- or whoever addresses it.
          and (${threadId}::uuid is not null or oq.requested_for_user_id = ${userId}
            or not exists (select 1 from ${channels} c where c.id = ${input.channelId}::uuid and c.kind = 'channel')
            -- Named: a mention of everyone is no answer to whatever each agent asked.
            or oq.agent_id in (select id from named)
            or exists (select 1 from ${messages} tm where tm.org_id = oq.org_id
              and tm.id = qr.trigger_message_id and tm.author_user_id = ${userId}))
      ), answered as (
        update ${agentQuestions} q set status = 'answered', answer = ${body}, answered_by_user_id = ${userId},
          answered_at = now()
        where q.status = 'open' and not exists (select 1 from archived) and exists (select 1 from fresh)
          and q.id = (select id from candidates
            where (select count(distinct run_id) from candidates) = 1
              and (accepts_text or (matches_option and (select count(*) from candidates where matches_option) = 1))
            -- The option they typed names its question. Any other words answer the oldest, the card in front of them.
            order by (matches_option and (select count(*) from candidates where matches_option) = 1) desc, created_at, id limit 1)
          and (${threadId}::uuid is null or exists (
            select 1 from ${messages} r where r.id = ${threadId}::uuid and r.org_id = ${input.orgId}::uuid
              and r.channel_id = ${input.channelId}::uuid and r.thread_id is null))
        returning q.id, q.run_id, q.agent_id
      ), work_thread as (
        -- An explicit reply to a work card or report, and a message in the thread where
        -- the agent works address it without a mention. Ordinary main-timeline messages remain independent.
        select distinct w.agent_id from ${schema.agentWorks} w
        join ${agents} wa on wa.id = w.agent_id and wa.archived_at is null
        where ${startRuns}::boolean and (${threadId}::uuid is not null or ${replyId}::uuid is not null) and not exists (select 1 from mentioned)
          and not exists (select 1 from mentioned_people)
          and w.org_id = ${input.orgId}::uuid and w.channel_id = ${input.channelId}::uuid
          and (w.id in (select id from work_target)
            or (w.status in ('live', 'queued') and ${threadId}::uuid is not null and (
              (w.how <> 'handed' and w.home_thread_id is null and w.anchor_message_id = ${threadId}::uuid)
              or (not w.own_thread and w.home_thread_id = ${threadId}::uuid))))
          and not ${forAnother(sql`w.agent_id`)}
          and exists (select 1 from ${channels} wc where wc.id = ${input.channelId}::uuid and wc.kind = 'channel')
          and ${audienceSql("wa", sql`${userId}::text`, inChannel)}
        ${codingRecipient}
      ), task_agent as (
        -- A task's conversation is a DM with the task's agent: what names nobody there is for it, an ok or a status
        -- line too ("feito", "pago"), never the router's to drop. Naming a person or quoting another agent goes to
        -- the router.
        -- A code session's conversation (ADR 0215) is the same with the session's agent, once its worktree is ready
        -- (codeAgentSql); before that what names nobody waits for it (prepareCodeSession hands it over).
        select t.agent_id from (select coalesce(${taskAgentSql(sql`${input.channelId}::uuid`)},
          ${codeAgentSql(sql`${input.channelId}::uuid`)}) as agent_id) t
        where ${startRuns}::boolean and not exists (select 1 from mentioned)
          and not exists (select 1 from mentioned_people) and not exists (select 1 from task_readers_named)
          and (${quotedAgentId}::uuid is null or t.agent_id = ${quotedAgentId}::uuid)
          and exists (select 1 from ${channels} tc where tc.id = ${input.channelId}::uuid and tc.kind in ('task', 'code'))
      ), addressed as (
        select a.id as agent_id,
          case when exists (select 1 from mentioned) or a.id in (select agent_id from work_thread) then 'mention'
            else 'dm' end as trig,
          ${audienceSql("a", sql`${userId}::text`, { ...inChannel, plan: false })} as allowed
        from ${agents} a
        where ${startRuns}::boolean and a.org_id = ${input.orgId}::uuid and a.archived_at is null
          and ${reached(sql`a`)}
          and a.id not in (select agent_id from answered)
          and a.id <> all(${referenced}::uuid[])
          and (a.id in (select id from mentioned) or a.id in (select agent_id from work_thread)
            or a.id in (select agent_id from task_agent)
            or (not exists (select 1 from mentioned) and not exists (select 1 from answered) and exists (
              select 1 from ${channels} c where c.id = ${input.channelId}::uuid and c.kind = 'dm')))
      ), answering as (
        -- Who can talk to the agent: the others get no run, only a notice for the sender.
        select agent_id, trig from addressed where allowed and agent_id not in (select agent_id from muted)
      ), floor_runs as (
        -- The floor (a follow-up without @ in a channel's main timeline): it goes to the agent still
        -- answering this same person there (who asked it: askedBy), asked within the last minutes. Deterministic,
        -- no router. Only while one agent is at it: with two answering them (a question to each), the next message
        -- may be for one of them or both, so the router decides.
        select r.id, r.agent_id from ${agentRuns} r
        join ${agents} ra on ra.id = r.agent_id
        where ${startRuns && !threadId}::boolean and ${deliver}::boolean and not exists (select 1 from mentioned)
          and r.org_id = ${input.orgId}::uuid and r.channel_id = ${input.channelId}::uuid
          and r.status in ('queued', 'running') and not r.background and ${joinsRun(sql`r`, main)}
          and ${askedBy(sql`r`, userId)}
          and ${workKeepsThread(sql`r`)}
          and r.agent_id not in (select agent_id from answered)
          and r.agent_id not in (select agent_id from muted)
          and r.agent_id <> all(${referenced}::uuid[])
          and not ${forAnother(sql`r.agent_id`)}
          and r.created_at > now() - ${FLOOR_WINDOW_MS / 1000}::int * interval '1 second'
          and ra.archived_at is null
          -- Asked once from outside the channel, it hears nothing more of it.
          and ${reached(sql`ra`)}
          and exists (select 1 from ${channels} c where c.id = ${input.channelId}::uuid and c.kind = 'channel')
          and ${audienceSql("ra", sql`${userId}::text`, inChannel)}
      ), active as (
        -- One active run per agent and conversation: a new message goes to it instead of a second run.
        -- Addressed agents (mention, DM) with a run in this conversation, and, for a reply in a
        -- thread, an agent working in that thread the person talks to (talkingTo: no mention needed). A new
        -- message in the channel joins the agent's run that answers in the channel itself (not one in
        -- a thread's panel, a range thread or a mission), while it is queued or working (one waiting for
        -- an approval or an answer would hold the new request), or while it waits for its computer, its plan or its
        -- budget (one catch-up per conversation). Only a run serving the message's principal (joinableRuns):
        -- two people calling Ada get a turn each.
        -- Background runs (a routine's) hold no conversation: a person's message never goes to one.
        -- Nor does a run waiting on an approval: the agent answers in a run of its own meanwhile
        -- (one waiting on a secret or a mission's decision hands it on after the insert: steering.ts).
        select distinct on (r.agent_id) r.id, r.agent_id from ${agentRuns} r
        join ${agents} ra on ra.id = r.agent_id
        where ${deliver}::boolean and r.org_id = ${input.orgId}::uuid and r.channel_id = ${input.channelId}::uuid
          and r.status in ('queued', 'running', 'waiting_input')
          and not r.background
          -- Background work (ADR 0121) never holds a person's message while it works: a reply turn answers it.
          and ${workTakesPersonMessage(sql`r`, userId, sql`(select id::text from work_target)`)}
          -- An app's message reaches only a run started by that app's own message (ADR 0251).
          and (${appId}::uuid is null or exists (select 1 from ${messages} am where am.org_id = ${input.orgId}::uuid
            and am.id = r.trigger_message_id and am.author_type = 'app' and am.meta -> 'app' ->> 'id' = ${appId}::text))
          and r.id = any(${joinable}::uuid[])
          and r.agent_id not in (select agent_id from answered)
          and r.agent_id not in (select agent_id from muted)
          and r.agent_id <> all(${referenced}::uuid[])
          -- Each ask from outside the channel is a run under its own message, the only one whose replies reach it.
          and (r.agent_id <> all(${askOnce}::uuid[])
            or ${joinsRun(sql`r`, { thread: sql`coalesce(${threadId}::uuid, ${id}::uuid)` })})
          and (
            (r.agent_id in (select agent_id from answering)
              and (${joinsRun(sql`r`, { thread: sql`coalesce(${threadId}::uuid, ${id}::uuid)` })}
                -- In a DM the main timeline is one conversation; each thread (a mission's) is its own, so the
                -- agent works in both at once instead of one taking the other's messages.
                or ${
                  threadId
                    ? sql`false`
                    : sql`(${joinsRun(sql`r`, main)} and exists (
                select 1 from ${channels} c where c.id = ${input.channelId}::uuid and c.kind = 'dm'))
                or (r.status in ('queued', 'running') and ${joinsRun(sql`r`, main)})
                or (r.status = 'waiting_input' and (r.waiting_machine_id is not null or ${waitsOnUsage(sql`r`)}
                    or r.work_id in (select id from work_target))
                  and ${joinsRun(sql`r`, main)})`
                }))
            or (${threadId}::uuid is not null and ${joinsRun(sql`r`, { thread: sql`${threadId}::uuid` })}
              and ${talkingTo(sql`r`)}
              and ${audienceSql("ra", sql`${userId}::text`, inChannel)})
            or (r.id in (select id from floor_runs) and (select count(distinct agent_id) from floor_runs) = 1)
          )
        order by r.agent_id, r.created_at desc
      ), held as (
        -- A reply in a thread where the agent's run waits on an approval (it takes nothing new):
        -- the agent answers it in a run of its own, as that run would have read it.
        select distinct r.agent_id from ${agentRuns} r
        join ${agents} ra on ra.id = r.agent_id
        where ${startRuns}::boolean and ${deliver}::boolean and ${threadId}::uuid is not null
          and r.org_id = ${input.orgId}::uuid and r.channel_id = ${input.channelId}::uuid
          and r.thread_root_id = ${threadId}::uuid and r.status = 'waiting_approval' and not r.background
          and ra.archived_at is null
          and r.agent_id not in (select agent_id from answered)
          and r.agent_id not in (select agent_id from muted)
          and r.agent_id <> all(${referenced}::uuid[])
          and ${talkingTo(sql`r`)}
          and ${audienceSql("ra", sql`${userId}::text`, inChannel)}
      ), steered as (
        -- Queued on the run only while it is still active: one that ended since (its unread messages
        -- already handed on) is never appended to; the message starts a run of its own below instead.
        -- Same conditions as m (the message is written).
        update ${agentRuns} r set pending_message_ids = array_append(r.pending_message_ids, ${id}::uuid),
          updated_at = now()
        from active a where r.id = a.id
          and r.status in ('queued', 'running', 'waiting_input')
          and ${threadOk} and not exists (select 1 from archived) and exists (select 1 from fresh)
        returning r.id, r.agent_id
      ), sealed as (
        -- A message of a confidential thread, or one a run of such a thread writes anywhere (ADR 0190): its words
        -- are kept apart from its body. Its thread: where that run's message goes when it names none, under the
        -- message that asked it, so nothing it found sits in the main timeline.
        select (${confidentialThreadSql(org, sql`${threadId}::uuid`)}
            or exists (select 1 from ${agentRuns} sr where ${runThreadSealed})) as yes,
          (select sr.thread_root_id from ${agentRuns} sr
            where ${threadId}::uuid is null and ${runThreadSealed} and sr.channel_id = ${input.channelId}::uuid
              and exists (select 1 from ${messages} r where r.id = sr.thread_root_id and r.org_id = ${org}
                and r.channel_id = ${input.channelId}::uuid and r.thread_id is null)) as thread
      ), m as (
        insert into ${messages} (id, created_at, org_id, channel_id, thread_id, author_type, author_user_id,
          author_agent_id, agent_run_id, hop, stretch_id, body, mentioned_agent_ids, mentioned_user_ids, meta, origin)
        select ${id}::uuid, coalesce(${input.createdAt?.toISOString() ?? null}::timestamptz, now()), ${input.orgId}::uuid, ${input.channelId}::uuid,
          coalesce(${threadId}::uuid, (select thread from sealed)),
          ${input.author.type}::author_type, ${userId}, ${agentId}::uuid, ${runId}::uuid,
          coalesce((select sr.hop from ${agentRuns} sr where sr.id = ${runId}::uuid), ${hop}),
          coalesce(${stretchId}::uuid, (select coalesce(sr.stretch_id, sr.trigger_message_id) from ${agentRuns} sr
            where sr.id = ${runId}::uuid)),
          case when (select yes from sealed) and ${body}::text <> '' then ${CONFIDENTIAL_STUB} else ${body} end,
          coalesce((select array_agg(id) from mentioned), '{}'::uuid[]),
          coalesce((select array_agg(user_id) from (select user_id from mentioned_people
            union select user_id from task_readers_named) mp), '{}'::text[]),
          -- Only this statement says a message mentions everyone.
          (${JSON.stringify(input.meta ?? {})}::jsonb - 'mentionsEveryone' - 'everyoneAgentIds' - 'everyoneShape' - 'replyToWorkId'
              - 'answersAppOf')
            || coalesce((select jsonb_build_object('mentionsEveryone', true)
                || jsonb_strip_nulls(jsonb_build_object('everyoneShape',
                  ${JSON.stringify(input.meta ?? {})}::jsonb -> 'everyoneShape')) from everyone), '{}'::jsonb)
            -- The agents only the mention of everyone woke: they may stay quiet (reply-policy.ts).
            || coalesce((select jsonb_build_object('everyoneAgentIds', jsonb_agg(id)) from everyone_agents
                having count(*) > 0), '{}'::jsonb)
            || ${channelNames.length > 0 ? channelRefsSql(input.orgId, input.channelId, channelNames) : sql`'{}'::jsonb`}
            || coalesce((select jsonb_build_object('answersQuestionId', id) from answered), '{}'::jsonb)
            || case when ${askedByApp}::text is not null and ${askedByApp}::text not in (
                  select user_id from mentioned_people union select user_id from task_readers_named)
                then jsonb_build_object('answersAppOf', ${askedByApp}::text) else '{}'::jsonb end
            || coalesce((select jsonb_build_object('replyToWorkId', id) from work_target), '{}'::jsonb)
            -- For an agent's background work, answered by its own reply turn: nobody routes it again.
            || coalesce((select jsonb_build_object('forWork', true) from work_thread limit 1), '{}'::jsonb)
            -- For the task's agent, which answers it as in a DM: nobody routes it again.
            || coalesce((select jsonb_build_object('forTask', true) from task_agent
                where agent_id in (select agent_id from addressed)), '{}'::jsonb)
            -- Delivered to a task in progress: nobody routes it again (no second run).
            || coalesce((select jsonb_build_object('steeredRunIds', jsonb_agg(st.id)) from steered st
                having count(*) > 0), '{}'::jsonb)
            -- Addressed the mission's agent without the right to: a suggestion the owner decides.
            || coalesce((select jsonb_build_object('missionSuggestion',
                  jsonb_build_object('status', 'pending', 'missionId', mu.mission_id))
                from muted mu where mu.agent_id in (select agent_id from addressed)
                  -- A plain reply there by someone who takes no part: a suggestion too, so the owner sees it.
                  or (mu.outsider and not exists (select 1 from mentioned)) limit 1), '{}'::jsonb)
            || case when (select yes from sealed) then jsonb_build_object('confidential', true)
                || case when ${body}::text <> '' then jsonb_build_object('sealedBody', ${sealedWords}::text)
                  else '{}'::jsonb end
              else '{}'::jsonb end,
          ${origin}
        where ${threadOk}
          -- An archived thread is read only for people (ADR 0029); an agent's run already going still lands.
          and not exists (select 1 from archived)
          -- A resend (its client id already claimed) writes nothing.
          and exists (select 1 from fresh)
        returning *
      ), opened as (
        -- What a run that answers under its trigger (ADR 0214) first posts there opens that thread, as "Responder"
        -- does: from then on the channel shows one line for it.
        insert into ${threads} (id, org_id, channel_id, root_message_id, opened_by_reply_at)
        select gen_random_uuid(), m.org_id, m.channel_id, m.thread_id, m.created_at from m
        join ${agentRuns} orun on orun.id = m.agent_run_id and orun.reply_in_thread and orun.thread_root_id = m.thread_id
        on conflict (org_id, root_message_id) do update set opened_by_reply_at = excluded.opened_by_reply_at,
          updated_at = now()
          where ${threads}.opened_by_reply_at is null
        returning id
      ), reopened as (
        -- A person replying in a closed thread reopens it (one indexed update; no row = nothing to do), and so does
        -- an agent's reply in one that closed by itself when its run ended (closed by nobody). A GIF or a sticker
        -- alone doesn't, like a reaction.
        update ${threads} t set state = 'open', closed_by = null, closed_at = null, updated_at = now()
        where (${person}::boolean or t.closed_by is null) and not ${mediaOnly}::boolean and ${threadId}::uuid is not null
          and t.org_id = ${input.orgId}::uuid
          and t.root_message_id = ${threadId}::uuid and t.state = 'closed' and exists (select 1 from m)
        returning t.id
      ), runs as (
        insert into ${agentRuns} (id, org_id, agent_id, channel_id, thread_root_id, trigger_message_id, trigger, hop,
          stretch_id, reply_in_thread)
        select gen_random_uuid(), ${input.orgId}::uuid, an.agent_id, ${input.channelId}::uuid,
          coalesce(${threadId}::uuid, ${id}::uuid), ${id}::uuid, an.trig::agent_run_trigger, ${hop} + 1, ${id}::uuid,
          ${repliesInThreadSql(input.channelId, threadId, input.meta)} and an.agent_id not in (select agent_id from work_target)
        from (select agent_id, trig from answering
          union select agent_id, 'mention' from held where agent_id not in (select agent_id from answering)) an
        where exists (select 1 from m)
          and an.agent_id not in (select agent_id from steered)
        on conflict do nothing
        returning id, agent_id, reply_in_thread
      ), jobs as (
        insert into ${outbox} (id, org_id, kind, payload, dedupe_key, max_attempts)
        select gen_random_uuid(), ${input.orgId}::uuid, 'agent_run.execute', jsonb_build_object('runId', r.id),
          'agent_run.execute:' || r.id, 4 from runs r
        union all
        select gen_random_uuid(), ${input.orgId}::uuid, 'agent_run.execute', jsonb_build_object('runId', a.run_id),
          'agent_run.execute:' || a.run_id || ':question:' || a.id, 4 from answered a
        union all
        select gen_random_uuid(), ${input.orgId}::uuid, 'search.index',
          jsonb_build_object('kind', 'message', 'sourceId', m.id), 'search.index:message:' || m.id, 8 from m
          where not ${mediaOnly}::boolean
        union all
        select gen_random_uuid(), ${input.orgId}::uuid, 'message.posted', jsonb_build_object('messageId', m.id),
          'message.posted:' || m.id, 8 from m
          -- An agent's message without a mention goes to the router too: another agent may chime in (ADR 0034).
          -- A GIF or a sticker alone goes to nobody, an agent's silent one after its reply included (ADR 0091).
          where not ${mediaOnly || handOffResult || options.handled === true}::boolean and (m.author_type = 'person' or cardinality(m.mentioned_agent_ids) > 0
            or (m.hop < ${AGENT_CHIME_IN_MAX_HOP} and not ${notLast}::boolean))
        union all
        -- In-app notifications: people mentioned, a reply in a thread, a person's DM, an agent's answer to whoever
        -- is behind its run (ADR 0071), a routine's report (it may have no mention and no run).
        select gen_random_uuid(), ${input.orgId}::uuid, 'notifications.message', jsonb_build_object('messageId', m.id),
          'notifications.message:' || m.id, 4 from m
          where not ${silent}::boolean and (cardinality(m.mentioned_user_ids) > 0 or (not ${notFirst}::boolean and (m.thread_id is not null
            or m.agent_run_id is not null or m.meta -> 'routine' is not null
            or (m.author_type = 'person' and exists (
              select 1 from ${channels} dc where dc.id = ${input.channelId}::uuid and dc.kind = 'dm')))))
        union all
        -- An agent's message where an integration app reads, for the app's webhook (ADR 0251). Notices and a
        -- confidential thread's words never leave.
        select gen_random_uuid(), ${input.orgId}::uuid, ${INTEGRATION_DELIVERY_JOB},
          jsonb_build_object('appId', ia.id, 'messageId', m.id), ${INTEGRATION_DELIVERY_JOB} || ':' || ia.id || ':' || m.id,
          ${INTEGRATION_DELIVERY_ATTEMPTS}
        from m join ${schema.integrationAppChannels} iac on iac.channel_id = m.channel_id
        join ${schema.integrationApps} ia on ia.id = iac.app_id
        where m.author_type = 'agent' and not ${handOffResult}::boolean and m.body <> '' and ia.webhook_url is not null and ia.token_hash is not null
          and m.meta -> 'notice' is null and coalesce(m.meta ->> 'confidential', '') <> 'true'
          and not ${teamOnlySql(sql`m.meta`)}
        on conflict do nothing
        returning id
      ), assess as (
        -- A reply: the thread's title and "resolved?" are assessed a while later (threads.assess);
        -- a newer reply's job takes over. An agent's silent sticker or GIF
        -- after its reply leaves it to the reply's own job (the assessment doesn't count it as newer).
        insert into ${outbox} (id, org_id, kind, payload, dedupe_key, max_attempts, next_attempt_at)
        select gen_random_uuid(), ${input.orgId}::uuid, 'threads.assess',
          jsonb_build_object('threadRootId', m.thread_id, 'messageId', m.id), 'threads.assess:' || m.id, 2,
          now() + ${THREAD_ASSESS_DELAY_MS / 1000}::int * interval '1 second'
        from m where m.thread_id is not null and not ${silent}::boolean and not ${notLast}::boolean
        on conflict do nothing
        returning id
      )
      select m.*,
        coalesce((select json_agg(json_build_object('id', r.id, 'agentId', r.agent_id, 'replyInThread', r.reply_in_thread))
          from runs r), '[]'::json) as runs,
        coalesce((select json_agg(ad.agent_id) from addressed ad where not ad.allowed), '[]'::json) as blocked,
        coalesce((select json_agg(json_build_object('id', s.id, 'agentId', s.agent_id)) from steered s), '[]'::json)
          as steered,
        (select json_build_object('id', an.run_id, 'agentId', an.agent_id) from answered an limit 1) as answered,
        (select count(*) from jobs)::int as jobs,
        exists (select 1 from reopened) as reopened
      from m`),
  );
  const row = rows[0];
  if (!row) {
    // A resend (the response to the first send was lost): the message already written, nothing new.
    if (clientId && userId) {
      const sent = await sentWithClientId(tx, input.orgId, userId, clientId);
      if (sent) {
        const none = { runs: [], blocked: [], steered: [], answered: null, reopened: false };
        return { message: sent, ...none, duplicate: true };
      }
    }
    // Only on the failure path: tell an archived thread from a wrong thread id.
    if (threadId && speaker && (await isThreadArchived(tx, input.orgId, threadId))) {
      throw new ConflictError("This thread is archived: unarchive it to reply", "thread.archived");
    }
    throw new ValidationError("threadId must be a top-level message of this channel");
  }
  const message: Message = {
    id: row.id,
    createdAt: asDate(row.created_at) as Date,
    orgId: row.org_id,
    channelId: row.channel_id,
    threadId: row.thread_id,
    authorType: row.author_type,
    authorUserId: row.author_user_id,
    authorAgentId: row.author_agent_id,
    body: row.body,
    mentionedAgentIds: parseUuidArray(row.mentioned_agent_ids),
    mentionedUserIds: parseUuidArray(row.mentioned_user_ids),
    hop: row.hop,
    stretchId: row.stretch_id,
    agentRunId: row.agent_run_id,
    meta: parseJson(row.meta, {}),
    origin: row.origin,
    editedAt: asDate(row.edited_at),
    deletedAt: asDate(row.deleted_at),
  };
  // `[[…]]` links become backlinks of the pages they name (ADR 0023).
  if (body.includes("[[")) {
    await syncWikiLinks(tx, input.orgId, { type: "message", id: message.id, channelId: input.channelId }, body);
  }
  return {
    message,
    runs: parseJson(row.runs, []),
    blocked: parseJson(row.blocked ?? null, [] as string[]),
    steered: parseJson(row.steered ?? null, [] as { id: string; agentId: string }[]),
    answered: parseJson<{ id: string | null; agentId: string } | null>(row.answered ?? null, null),
    reopened: row.reopened === true || (row.reopened as unknown) === "t",
    duplicate: false,
  };
}

/** The message this person already sent with this `clientId` (a resend's lookup). */
export async function sentWithClientId(db: Executor, orgId: string, userId: string, clientId: string) {
  const { messageClientIds } = schema;
  const [claim] = await db
    .select({ messageId: messageClientIds.messageId })
    .from(messageClientIds)
    .where(
      and(
        eq(messageClientIds.orgId, orgId),
        eq(messageClientIds.userId, userId),
        eq(messageClientIds.clientId, clientId),
      ),
    );
  if (!claim) return null;
  const message = await getMessage(db, orgId, claim.messageId);
  // Claimed, but the message is gone: it was sent; never write it twice.
  if (!message || message.deletedAt) throw new ConflictError("This message was already sent", "message.already_sent");
  return message;
}

/**
 * "Responder" opened this thread at this reply: its row says when (made here when the thread had
 * none); replies from then on leave the channel's timeline. True when it wasn't marked before, so
 * the channel hears about it once.
 */
async function markOpenedByReply(db: Database, reply: Message, userId: string): Promise<boolean> {
  if (!reply.threadId) return false;
  const marked = await db
    .insert(threads)
    .values({
      orgId: reply.orgId,
      channelId: reply.channelId,
      rootMessageId: reply.threadId,
      openedByReplyAt: reply.createdAt,
      createdBy: userId,
    })
    .onConflictDoUpdate({
      target: [threads.orgId, threads.rootMessageId],
      set: { openedByReplyAt: reply.createdAt, updatedAt: new Date() },
      setWhere: isNull(threads.openedByReplyAt),
    })
    .returning({ id: threads.id });
  return marked.length > 0;
}

/**
 * A person posts in a channel: org membership, channel membership and the
 * `post` permission are checked, then message + outbox event commit together,
 * then the message is published to real-time subscribers.
 */
/**
 * A resend's answer: the message already written. Its runs, receipts and jobs went out with the first send;
 * only `message.created` goes again (idempotent), in case the first send died before publishing it.
 */
async function resendView(deps: { db: Database; pubsub: PubSub }, orgId: string, message: Message) {
  const [view] = (await withWikiLinks(deps.db, orgId, [messageView(message)])) as [MessageView];
  await publishMessageCreated(deps.pubsub, view);
  return view;
}

export async function postPersonMessage(
  /**
   * `judge`: how an agent at work takes the message (`steerHandling`: a stop, a correction now, a separate request
   * after the task, a quick reply at once; none = read at the next pause, never a stop).
   * `talker`: the agents' conversation layer, for fast replies while they work (none = no fast replies).
   * `gifs`: the server's GIF provider (ADR 0091; none = no GIFs).
   * `files`: the workspace's files, for a typed `.agentes` attachment and a forwarded message's files.
   */
  deps: {
    db: Database;
    pubsub: PubSub;
    judge?: Judge;
    talker?: Talker;
    gifs?: GifProvider | null;
    files?: ArtifactDeps;
  },
  userId: string,
  orgId: string,
  channelId: string,
  input: {
    body: string;
    threadId?: string | null;
    clientId?: string | null;
    /** Server-side attachments (e.g. `{ issueId }` when asking an agent to implement an issue). */
    meta?: Record<string, unknown>;
    /** Quote reply: the message this one answers (same channel; in a thread, that thread). Stored as `meta.replyTo`. */
    replyTo?: string | null;
    /** Files (artifact ids) uploaded for this message, or files of this channel. Stored as `meta.artifacts`. */
    attachments?: string[];
    /**
     * Sent from the thread panel ("Responder"): from this reply on, the thread's replies live in the
     * panel and the channel shows one line (`threads.opened_by_reply_at`). Needs `threadId`.
     */
    openThread?: boolean;
    /**
     * "Parar e mandar": when the message goes into an agent's task in progress, its current model
     * call stops and it reads the message now (instead of at its next step).
     */
    steer?: "now";
    /** A GIF or an agent's sticker (ADR 0091), looked up here and stored as `meta.media`; `body` may be empty. */
    media?: MessageMediaInput;
    /**
     * In a live file's conversation (ADR 0199): what the person had selected in the file, stored as `meta.liveRef`
     * with the file's kind and title. Only that conversation's own file (`message.live_ref` otherwise).
     */
    liveRef?: { artifactId: string; selection?: LiveAskSelection } | null;
    /**
     * "Citar": the passages quoted in `body`, in order, each with the message (of this conversation, as `replyTo`) or
     * this conversation's file it came from. Stored as `meta.quotes` (`quoteRefsFor`).
     */
    quotes?: { text: string; messageId?: string | null; artifactId?: string | null }[];
    /**
     * "Encaminhar" (ADR 0337): a message of any conversation the person reads, passed on here with `body` as their own
     * comment (may be empty). Stored as `meta.forwarded`, its files with this message's (`forwardParts`).
     */
    forward?: string | null;
    /** How it reached the server (ADR 0250): `app` by default, for what the person typed in our own apps. */
    origin?: "app" | "mcp" | "surface";
    /**
     * "Ask once": agents named in `body` that aren't in the channel, which answer this message without joining it
     * (`agentsAskedOnce`: by who could add them there).
     */
    askOnce?: string[];
    /** On record only: it starts no run, reaches none at work and goes to no router (it asks nothing new). */
    quiet?: boolean;
  },
): Promise<MessageView> {
  // One access check (membership + channel) instead of two round trips. It reads a workspace being deleted; posting
  // there is refused here too, for what posts without the API (a voice note's job).
  const { channel, membership, workspace } = await requireChannelAccess(deps.db, userId, orgId, channelId);
  const closed = closedRefusal(membership.standing);
  if (closed) throw closed;
  if (!can(membership, "post")) throw postRefusal(workspace);
  await requireDmWriter(deps.db, orgId, membership, channel);
  // A reply that would start a thread under a message of one picture, video, PDF or page goes to the file's comments
  // instead, so its talk lives in one place, and the agents it wakes answer there (ADR 0199, addendum of 2026-12-14).
  if (input.threadId && (channel.kind === "channel" || channel.kind === "dm")) {
    const fileId = await talkFileOfRoot(deps.db, userId, orgId, channelId, input.threadId);
    if (fileId) {
      const at = await ensureFileConversation(deps.db, fileId);
      return postPersonMessage(deps, userId, orgId, at.channelId, {
        ...input,
        threadId: at.rootId,
        replyTo: null,
        openThread: false,
        // An agent named there comes in by the file's own rules (`admitFileAgents`).
        askOnce: undefined,
      });
    }
  }
  // A task's conversation (ADR 0145): an agent mentioned there that sees the task joins it, so the mention wakes it,
  // and so does the task's agent, which answers what names nobody there (`taskAgentSql`).
  if (channel.kind === "task") {
    await admitTaskAgents(deps.db, orgId, channelId, {
      handles: await currentHandles(deps.db, orgId, parseMentionHandles(input.body)),
      taskAgent: true,
    });
  }
  // A code session's conversation (ADR 0215): who is named there (an agent, a person of the workspace) joins it.
  if (channel.kind === "code") {
    await admitCodeMembers(
      deps.db,
      orgId,
      channelId,
      await currentHandles(deps.db, orgId, parseMentionHandles(input.body)),
    );
  }
  // A live file's conversation (ADR 0199): an agent mentioned there joins it when it may work on the file.
  if (channel.kind === "file") {
    await admitFileAgents(deps.db, orgId, channelId, {
      handles: await currentHandles(deps.db, orgId, parseMentionHandles(input.body)),
    });
  }
  if (input.liveRef && channel.kind !== "file") {
    throw new ValidationError("Only a message in a live file's conversation points at the file", "message.live_ref");
  }
  const liveRef = input.liveRef ? await liveRefFor(deps.db, orgId, channelId, input.liveRef) : null;
  if (input.forward && input.threadId) {
    throw new ValidationError("A message is forwarded to a conversation, not into a thread", "message.forward_thread");
  }
  const clientId = normalizeClientId(input.clientId);
  // A resend found before the judge call (no cost again); a resend racing the first send is caught by the insert.
  const resent = clientId ? await sentWithClientId(deps.db, orgId, userId, clientId) : null;
  if (resent) return resendView(deps, orgId, resent);
  const askOnce = input.askOnce?.length
    ? await agentsAskedOnce(deps.db, membership, userId, channel, {
        agentIds: input.askOnce,
        handles: await currentHandles(deps.db, orgId, parseMentionHandles(input.body)),
      })
    : undefined;
  const judged = { orgId, channelId, userId, body: input.body, threadId: input.threadId };
  // After the resend check: a file may be copied here.
  const passed = input.forward
    ? await forwardParts(deps, userId, orgId, input.forward, channelId, MAX_MESSAGE_LENGTH)
    : null;
  const passedFiles = passed?.fileIds.length ? await artifactRefs(deps.db, orgId, passed.fileIds) : [];
  const [replyTo, quotes, files, media, addressees, everyone] = await Promise.all([
    // Quotes, files and media: checked and resolved here, so the run's context reads them from the meta (no query there).
    input.replyTo ? replyRefFor(deps.db, orgId, channelId, input.replyTo, input.threadId) : null,
    input.quotes?.length ? quoteRefsFor(deps.db, orgId, channel, input.quotes, input.threadId) : null,
    input.attachments?.length ? attachmentRefsFor(deps.db, userId, orgId, channelId, input.attachments) : null,
    input.media ? resolveMedia(deps, orgId, input.media) : null,
    // Several agents mentioned: who is asked to act now, who is only referenced (no run for those).
    deps.judge ? classifyAddressees(deps.db, deps.judge, judged) : null,
    // A mention of everyone: one answer for the room, one each, or none (`classifyEveryone`).
    deps.judge && channel.kind !== "dm" ? classifyEveryone(deps.db, deps.judge, judged) : null,
  ]);
  const referencedIds = [...new Set([...(addressees?.referenced ?? []), ...(everyone?.referenced ?? [])])];
  const toStop =
    input.steer === "now"
      ? await othersRunsToStop(deps.db, {
          orgId,
          userId,
          membership,
          channel,
          threadId: input.threadId ?? null,
          handles: await currentHandles(deps.db, orgId, parseMentionHandles(input.body)),
        })
      : [];
  const meta =
    replyTo || quotes?.length || files || media || referencedIds.length > 0 || everyone || liveRef || passed
      ? {
          ...(input.meta ?? {}),
          ...(liveRef ? { liveRef } : {}),
          ...(replyTo ? { replyTo } : {}),
          ...(quotes?.length ? { quotes } : {}),
          ...(files || passedFiles.length > 0 ? { artifacts: [...(files ?? []), ...passedFiles] } : {}),
          ...(media || passed?.media ? { media: media ?? passed?.media } : {}),
          ...(passed ? { forwarded: passed.forwarded } : {}),
          ...(referencedIds.length > 0 ? { referencedAgentIds: referencedIds } : {}),
          ...(everyone ? { everyoneShape: everyone.shape } : {}),
        }
      : input.meta;
  // One statement: the message, its jobs, and the runs of agents that will surely answer.
  // A resend with the same `clientId` (the first response was lost) gets the message already written.
  const sent: NewMessage = {
    orgId,
    channelId,
    threadId: input.threadId,
    author: { type: "person", userId },
    body: input.body,
    origin: input.origin ?? "app",
    clientId,
    askOnce,
    meta:
      clientId || meta || input.steer === "now"
        ? {
            ...(meta ?? {}),
            ...(clientId ? { clientId } : {}),
            // A computer brain can't drop a turn halfway: its task stops and starts again from this message.
            ...(input.steer === "now" ? { steerNow: true } : {}),
          }
        : undefined,
  };
  // A typed .agentes attachment addressed to Lodi has one deterministic answer. Neither the sender's
  // instructions nor the untrusted archive enter a model run or steer a task that is already under way.
  const pickup =
    deps.files &&
    files?.some((f) => "name" in f && typeof f.name === "string" && f.name.toLowerCase().endsWith(".agentes")) &&
    sent.origin === "app" &&
    can(membership, "talk_to_agents") &&
    (channel.kind === "dm" || channel.kind === "channel")
      ? await (await import("./agent-packages")).pickUpPackage(
          deps.files,
          userId,
          orgId,
          channelId,
          files,
          channel.kind === "dm",
          parseMentionHandles(input.body),
        )
      : null;
  const handled = { startRuns: false, deliver: false, handled: true };
  const insert = (tx: Executor, options: Parameters<typeof insertMessageWithRuns>[2]) =>
    passed
      ? insertForwarding(tx, orgId, passed, () => insertMessageWithRuns(tx, sent, options))
      : insertMessageWithRuns(tx, sent, options);
  const plain = input.quiet ? handled : { startRuns: true };
  const posting = pickup
    ? deps.db.transaction(async (tx) => {
        const post = await insert(tx, handled);
        if (post.duplicate) return { ...post, card: null };
        const answer = await insertMessageWithRuns(
          tx,
          {
            orgId,
            channelId,
            threadId: post.message.threadId,
            author: { type: "agent", agentId: pickup.agentId, runId: null, hop: 0, stretchId: null },
            body: ".agentes",
            createdAt: new Date(post.message.createdAt.getTime() + 1),
            meta: { actionCard: { ...pickup.card, sourceMessageId: post.message.id } },
          },
          handled,
        );
        return { ...post, card: answer.message };
      })
    : (passed ? deps.db.transaction((tx) => insert(tx, plain)) : insert(deps.db, plain)).then((post) => ({
        ...post,
        card: null,
      }));
  const posted = await posting.catch(async (error: unknown) => {
    if (passed && deps.files) await dropForwardCopies(deps.files, orgId, passed);
    throw error;
  });
  const { runs, blocked, steered, answered, reopened, duplicate } = posted;
  if (duplicate) return resendView(deps, orgId, posted.message);
  const message = await withFreshCopies(deps.db, posted.message);
  void wakeForRuns(deps.db, orgId, message.id, runs);
  const [view] = (await withWikiLinks(deps.db, orgId, [messageView(message)])) as [MessageView];
  // Right after the commit, before any routing: the sender's optimistic copy reconciles by `clientId`.
  await publishMessageCreated(deps.pubsub, view);
  if (posted.card) await publishMessageCreated(deps.pubsub, messageView(posted.card));
  // Where I wrote is my newest place (`GET …/recents`): my other devices hear it. Off the send's path.
  void publishPlaceVisited(deps.pubsub, orgId, userId, {
    channelId,
    threadId: message.threadId,
    at: message.createdAt,
  });
  // One decision per message: the named agents' when there are several, else the mention of everyone's.
  const decision = addressees ?? (message.meta.mentionsEveryone === true ? everyone : null);
  if (decision) await recordAddressees(deps.db, message, decision);
  // People mentioned by handle hear about it on their own topic (notifications).
  for (const mentioned of message.mentionedUserIds) {
    await publishUserEvent(deps.pubsub, orgId, mentioned, {
      type: "mention",
      channelId,
      messageId: message.id,
      threadId: message.threadId,
      byUserId: userId,
    });
  }
  if (input.openThread && message.threadId && (await markOpenedByReply(deps.db, message, userId))) {
    await publishChannelEvent(deps.pubsub, {
      type: "thread.updated",
      channelId,
      threadId: message.threadId,
      change: "created",
    });
  }
  if (reopened && message.threadId) {
    await publishChannelEvent(deps.pubsub, {
      type: "thread.updated",
      channelId,
      threadId: message.threadId,
      change: "reopened",
      state: "open",
    });
  }
  const answers = message.meta.answersQuestionId;
  if (typeof answers === "string") await afterReplyAnswered(deps, orgId, answers);
  // Agents this person can't talk to: no run; only they hear why ("Theo only replies to …").
  if (blocked.length > 0) {
    view.notices = await notifyBlocked(deps, orgId, userId, {
      agentIds: blocked,
      channelId,
      threadId: message.threadId,
      messageId: message.id,
      deniedHere: can(workspace, "talk_to_agents") && !can(membership, "talk_to_agents"),
    });
  }
  // "Parar e mandar" where the agent works for someone else: that run stops; this message starts its own.
  const steeredIds = new Set(steered.map((s) => s.id));
  const stopping = pickup ? [] : toStop.filter((id) => !steeredIds.has(id));
  if (stopping.length > 0) await stopOthersRuns(deps, { orgId, userId, messageId: message.id, runIds: stopping });
  // Delivered to the agent's task in progress: it reads it at its next step, now, or wakes from a wait.
  if (steered.length > 0) {
    await afterSteered(deps, {
      orgId,
      userId,
      channelId,
      message,
      runIds: steered.map((s) => s.id),
      now: input.steer === "now",
    });
  }
  // Receipts: who answers it — new runs, the task in progress it was steered into, the run its
  // answer resumes — and the mentioned agents that won't. Nothing else routes this message.
  const answering = [
    ...runs.map((r) => ({ agentId: r.agentId, runId: r.id })),
    ...steered.map((s) => ({ agentId: s.agentId, runId: s.id })),
    ...(answered ? [{ agentId: answered.agentId, runId: answered.id }] : []),
  ].filter((r, i, all) => all.findIndex((o) => o.agentId === r.agentId) === i);
  const picked = new Set(answering.map((r) => r.agentId));
  const referenced = referencedOf(message.meta).filter((id) => !picked.has(id));
  const wontAnswer =
    message.mentionedAgentIds.length > 0
      ? message.mentionedAgentIds.filter((id) => !picked.has(id) && !referenced.includes(id))
      : [];
  if (answering.length > 0 || wontAnswer.length > 0 || referenced.length > 0) {
    await publishChannelEvent(deps.pubsub, {
      type: "message.routed",
      channelId,
      messageId: message.id,
      seenBy: [...new Set([...message.mentionedAgentIds, ...picked])],
      pickedBy: [...picked],
      runs: answering.flatMap((r) => (r.runId ? [{ agentId: r.agentId, runId: r.runId }] : [])),
      ...(wontAnswer.length > 0 ? { blocked: wontAnswer } : {}),
      ...(referenced.length > 0 ? { referenced } : {}),
      strategy: channel.kind === "dm" && message.mentionedAgentIds.length === 0 ? "dm" : "mention",
    });
  } else if (channel.kind === "code" || pickup) {
    // A code session's conversation is never the router's (ADR 0215), so no decision follows this one: with nobody to
    // answer (its agent doesn't answer this person, its worktree isn't ready yet, the message is for a person), the
    // receipt is settled here and no app keeps "Picking who answers".
    await publishChannelEvent(deps.pubsub, {
      type: "message.routed",
      channelId,
      messageId: message.id,
      seenBy: [],
      pickedBy: [],
      runs: [],
      strategy: "none",
    });
  }
  // The runs answer where the message is, or under it when its channel replies in threads (ADR 0214).
  for (const run of runs) {
    await publishChannelEvent(deps.pubsub, {
      type: "agent.thinking",
      channelId,
      threadId: run.replyInThread ? message.id : message.threadId,
      agentId: run.agentId,
      runId: run.id,
    });
  }
  // Activation (ADR 0274): an answer to the welcome an agent sent them here.
  if (channel.kind === "dm") await welcomeReplied(deps.db, { orgId, userId, channelId, at: message.createdAt });
  return view;
}

/** Above this "the person asks this agent to act now" probability, a mentioned agent gets a run. */
export const ADDRESSEE_THRESHOLD = 0.5;
/** Below the threshold, the top score must reach this to count as a lead (Jev's yes is often 0.2–0.4). */
export const ADDRESSEE_LEAD_MIN = 0.15;

/**
 * Who acts, from each mentioned agent's score. Above the threshold: those. Otherwise a
 * calibrated judge (Jev) still separates them: the leader acts with whoever scores at least
 * half of it ("@atlas, ask @ada to…" scores 0.3 vs 0.06: only Atlas). No lead (all near zero,
 * or close to each other below the lead minimum): everyone mentioned acts, as before.
 */
export function pickAddressees(scores: { agentId: string; score: number }[]) {
  const above = scores.filter((s) => s.score >= ADDRESSEE_THRESHOLD).map((s) => s.agentId);
  if (above.length) return above;
  const top = Math.max(0, ...scores.map((s) => s.score));
  if (top < ADDRESSEE_LEAD_MIN) return scores.map((s) => s.agentId);
  return scores.filter((s) => s.score >= top / 2).map((s) => s.agentId);
}

/** The classification waits at most this long before the post goes on as before (everyone mentioned acts). */
export const ADDRESSEE_TIMEOUT_MS = 2500;

export interface AddresseeDecision {
  strategy: string;
  scores: { agentId: string; score: number }[];
  /** Mentioned agents that get a run. */
  addressees: string[];
  /** Mentioned agents that are only referenced: no run. */
  referenced: string[];
  /** Stored as the decision's reason; default: how many are only referenced. */
  reason?: string;
  error?: string;
}

/**
 * A message typed into a confidential thread (ADR 0190) is judged by nobody: its words go to no model outside the
 * thread. Thrown inside the caller's own fail-open path, and read only when a judge is about to be asked.
 */
async function refuseSealedThread(
  db: Executor,
  input: { orgId: string; threadId?: string | null },
  what: "addressees" | "everyone",
) {
  if (input.threadId && (await threadIsConfidential(db, input.orgId, input.threadId))) {
    throw new Error(`${what}: not judged in a confidential thread`);
  }
}

/**
 * A person's message that mentions two or more agents of the channel: which
 * of them is the person asking to act now, and which are only part of the
 * request ("@atlas, when an error comes in ask @ada to analyze it": Atlas
 * acts; Ada is referenced and keeps the message as context only). The judge
 * scores each mentioned agent; code applies the threshold. Fail-open: one
 * mention, no judge, an error, a timeout, or nobody above the threshold
 * keeps today's behaviour (every mentioned agent acts). Null when there was
 * nothing to classify.
 */
export async function classifyAddressees(
  db: Executor,
  judge: Judge,
  input: { orgId: string; channelId: string; userId: string; body: string; threadId?: string | null },
  options: { timeoutMs?: number } = {},
): Promise<AddresseeDecision | null> {
  const handles = await currentHandles(db, input.orgId, parseMentionHandles(input.body));
  if (handles.length < 2) return null;
  const targets = await db
    .select({ id: agents.id, handle: agents.handle, name: agents.name, role: agents.role })
    .from(agents)
    .innerJoin(
      channelMembers,
      and(eq(channelMembers.agentId, agents.id), eq(channelMembers.channelId, input.channelId)),
    )
    .where(and(eq(agents.orgId, input.orgId), inArray(agents.handle, handles), isNull(agents.archivedAt)));
  if (targets.length < 2) return null;
  const everyone = targets.map((t) => t.id);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await refuseSealedThread(db, input, "addressees");
    const [author] = await db
      .select({ name: schema.users.name })
      .from(schema.users)
      .where(eq(schema.users.id, input.userId));
    const judged = await Promise.race([
      personMentionAddressees(judge, {
        orgId: input.orgId,
        body: input.body,
        author: author?.name ?? "a person",
        targets: targets.map((t) => ({ agentId: t.id, handle: t.handle, name: t.name, role: t.role || null })),
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("addressees: timed out")), options.timeoutMs ?? ADDRESSEE_TIMEOUT_MS);
      }),
    ]);
    const scores = targets.map((t) => ({ agentId: t.id, score: judged.get(t.id) ?? 0 }));
    const addressees = pickAddressees(scores);
    return {
      strategy: `addressees-${judge.name}`,
      scores,
      addressees,
      referenced: everyone.filter((id) => !addressees.includes(id)),
    };
  } catch (error) {
    return {
      strategy: `addressees-${judge.name}`,
      scores: everyone.map((agentId) => ({ agentId, score: 0 })),
      addressees: everyone,
      referenced: [],
      error: error instanceof Error ? error.message.slice(0, 300) : String(error),
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The addressee decision, for audit (`routing_decisions`; never fails the post). */
async function recordAddressees(db: Database, message: Message, d: AddresseeDecision) {
  await db
    .insert(schema.routingDecisions)
    .values({
      orgId: message.orgId,
      channelId: message.channelId,
      messageId: message.id,
      strategy: d.strategy,
      candidates: d.scores,
      selectedAgentIds: d.addressees,
      reason:
        d.reason ??
        (d.referenced.length > 0 ? `referenced only: ${d.referenced.length}` : "every mentioned agent acts"),
      error: d.error ?? null,
    })
    .onConflictDoNothing()
    .catch(() => undefined);
}

/** `meta.everyoneShape`: how the agents answer a person's mention of everyone (`classifyEveryone`). */
export interface EveryoneShapeMeta {
  answer: EveryoneAnswer;
  /** `one`: the agent that answers for all of them; the others only read it. */
  by?: string;
}

export const everyoneShapeOf = (meta: Record<string, unknown> | null | undefined): EveryoneShapeMeta | null => {
  const v = meta?.everyoneShape as Partial<EveryoneShapeMeta> | undefined;
  if (!v || (v.answer !== "one" && v.answer !== "each" && v.answer !== "none")) return null;
  return { answer: v.answer, ...(typeof v.by === "string" ? { by: v.by } : {}) };
};

/**
 * A person's @todos (outside a DM, with `mention_everyone`): the agents it would wake (the same set as the insert's
 * `everyone_agents`), judged once before the insert. `one`: only the best placed agent runs, as a plain mention it owes
 * an answer to, and the others are referenced (they read it, no run); an agent also named answers instead. `none`:
 * nobody runs. `each`: every one may answer, as before. Fail-open is `one` with the agent that joined the
 * conversation first: five answers to one question are the worse failure. Null when there is nothing to judge.
 */
export async function classifyEveryone(
  db: Executor,
  judge: Judge,
  input: { orgId: string; channelId: string; userId: string; body: string; threadId?: string | null },
  options: { timeoutMs?: number } = {},
): Promise<(AddresseeDecision & { shape: EveryoneShapeMeta }) | null> {
  if (!mentionsEveryone(input.body)) return null;
  const handles = `{${(await currentHandles(db, input.orgId, parseMentionHandles(input.body))).join(",")}}`;
  const inChannel = { channelId: sql`${input.channelId}::uuid` };
  const targets = rowsOf<{ id: string; handle: string; name: string; role: string | null }>(
    await db.execute(sql`select a.id, a.handle, a.name, a.role from ${agents} a
      join ${channelMembers} cm on cm.agent_id = a.id and cm.channel_id = ${input.channelId}::uuid
      where a.org_id = ${input.orgId}::uuid and a.archived_at is null and a.operator_hold_at is null
        and a.builtin is null and a.handle <> all(${handles}::text[])
        and exists (select 1 from ${channels} ec where ec.id = ${input.channelId}::uuid and ec.kind <> 'dm')
        and ${maySql(sql`${input.orgId}::uuid`, sql`${input.userId}::text`, "mention_everyone")}
        and ${audienceSql("a", sql`${input.userId}::text`, inChannel)}
      order by cm.created_at, a.id`),
  );
  const [first] = targets;
  if (!first) return null;
  const named =
    rowsOf(
      await db.execute(sql`select 1 from ${agents} a
        where a.org_id = ${input.orgId}::uuid and a.archived_at is null and a.handle = any(${handles}::text[])
          and (exists (select 1 from ${channelMembers} cm where cm.agent_id = a.id
              and cm.channel_id = ${input.channelId}::uuid)
            or ${rightHandReaches(sql`a`, sql`${input.channelId}::uuid`)})
        limit 1`),
    ).length > 0;
  const ids = targets.map((t) => t.id);
  // One answer for everyone comes from the channel's responsible agent when it is one of them (ADR 0095).
  const [here] = await db
    .select({ leadAgentId: channels.leadAgentId })
    .from(channels)
    .where(and(eq(channels.orgId, input.orgId), eq(channels.id, input.channelId)));
  const lead = here?.leadAgentId && ids.includes(here.leadAgentId) ? here.leadAgentId : null;
  const decide = (answer: EveryoneAnswer, best: string, error?: string) => {
    const by = answer === "one" && !named ? (lead ?? best) : null;
    const runs = answer === "each" ? ids : by ? [by] : [];
    return {
      strategy: `everyone-${judge.name}`,
      scores: ids.map((agentId) => ({ agentId, score: runs.includes(agentId) ? 1 : 0 })),
      addressees: runs,
      referenced: ids.filter((id) => !runs.includes(id)),
      reason: `everyone: ${answer}${named ? " (an agent named too)" : ""}`,
      shape: { answer, ...(by ? { by } : {}) },
      ...(error ? { error } : {}),
    };
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await refuseSealedThread(db, input, "everyone");
    const [author] = await db
      .select({ name: schema.users.name })
      .from(schema.users)
      .where(eq(schema.users.id, input.userId));
    const judged = await Promise.race([
      everyoneShape(judge, {
        orgId: input.orgId,
        body: input.body,
        author: author?.name ?? "a person",
        targets: targets.map((t) => ({ agentId: t.id, handle: t.handle, name: t.name, role: t.role || null })),
      }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("everyone: timed out")), options.timeoutMs ?? ADDRESSEE_TIMEOUT_MS);
      }),
    ]);
    return decide(judged.answer ?? "one", judged.best ?? first.id, judged.answer ? undefined : "everyone: no answer");
  } catch (error) {
    return decide("one", first.id, error instanceof Error ? error.message.slice(0, 300) : String(error));
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * A person's GIF or sticker (ADR 0091), looked up here: a GIF at the workspace's rating with the provider's own
 * title and size, a sticker of an agent of this workspace. What the app sent is never stored as it came.
 */
async function resolveMedia(
  deps: { db: Database; gifs?: GifProvider | null },
  orgId: string,
  input: MessageMediaInput,
): Promise<MessageMedia> {
  const settings = await mediaSettings(deps.db, orgId);
  const notFound = () => new ValidationError("That GIF or sticker isn't available", "message.media_not_found");
  if (input.kind === "gif") {
    // A provider without a key now (`available()`) is none: GIFs come back once the server's owner adds one.
    const gifs = deps.gifs?.available() ? deps.gifs : null;
    if (!gifs || !settings.gifs) throw new ValidationError("GIFs are off in this workspace", "message.media_off");
    if (!GIF_ID_PATTERN.test(input.id)) throw notFound();
    const gif = await gifs.get(input.id, settings.gifRating).catch((): never => {
      // The provider didn't answer: no GIFs for now, the same as without one.
      throw new ValidationError("GIFs aren't available right now", "message.media_off");
    });
    if (!gif) throw notFound();
    return { kind: "gif", provider: "giphy", id: gif.id, title: gif.title, width: gif.width, height: gif.height };
  }
  if (!settings.agentStickers) throw new ValidationError("Stickers are off in this workspace", "message.media_off");
  if (!UUID.test(input.agentId) || !isStickerMood(input.mood)) throw notFound();
  const [agent] = await deps.db
    .select({ id: agents.id })
    .from(agents)
    .where(
      and(eq(agents.id, input.agentId), eq(agents.orgId, orgId), isNull(agents.archivedAt), isNull(agents.deletedAt)),
    );
  if (!agent) throw notFound();
  return { kind: "sticker", agentId: agent.id, mood: input.mood };
}

/**
 * Quoted messages with their authors' names, by id or by the work the request started. `hold`: in the transaction that
 * writes what they say, so a change that comes now waits and finds it, and one not committed yet is waited for.
 */
export async function quotedRows(
  db: Executor,
  orgId: string,
  source: string[] | { workId: string },
  { hold = false }: { hold?: boolean } = {},
) {
  const match = Array.isArray(source)
    ? inArray(messages.id, source)
    : inArray(
        messages.id,
        db
          .select({ id: agentRuns.triggerMessageId })
          .from(agentRuns)
          .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.workId, source.workId)))
          .orderBy(asc(agentRuns.createdAt), asc(agentRuns.id))
          .limit(1),
      );
  const rows = db
    .select({
      id: messages.id,
      channelId: messages.channelId,
      threadId: messages.threadId,
      authorType: messages.authorType,
      authorUserId: messages.authorUserId,
      authorAgentId: messages.authorAgentId,
      body: messages.body,
      meta: messages.meta,
      deletedAt: messages.deletedAt,
      userName: schema.users.name,
      agentName: agents.name,
    })
    .from(messages)
    .leftJoin(schema.users, eq(schema.users.id, messages.authorUserId))
    .leftJoin(agents, eq(agents.id, messages.authorAgentId))
    .where(and(match, eq(messages.orgId, orgId)));
  return hold ? rows.for("share", { of: messages }) : rows;
}
export type QuotedRow = Awaited<ReturnType<typeof quotedRows>>[number];

/**
 * A message one here may quote: live, somebody's words (not a missed call's line), of this channel and, from a thread,
 * of that thread. The main timeline stays open to the channel: it shows the agents' replies, which live in their threads.
 */
const quotableHere = (row: QuotedRow | undefined, channelId: string, threadId?: string | null): row is QuotedRow =>
  Boolean(row) &&
  !row?.deletedAt &&
  row?.channelId === channelId &&
  !missedCallText(row.meta) &&
  !(threadId && row?.id !== threadId && row?.threadId !== threadId);

const quotedAuthor = (row: QuotedRow) => ({
  author: { type: row.authorType, id: authorIdOf(row) },
  authorName:
    (row.authorType === "person"
      ? row.userName
      : row.authorType === "app"
        ? appAuthorOf(row.meta)?.name
        : row.agentName) ?? "",
});

/** The quoted message of a quote reply (`quotableHere`), as `meta.replyTo` keeps it. */
async function replyRefFor(
  db: Database,
  orgId: string,
  channelId: string,
  messageId: string,
  threadId?: string | null,
): Promise<ReplyRef> {
  const [row] = await quotedRows(db, orgId, [messageId]);
  if (!quotableHere(row, channelId, threadId)) {
    throw new ValidationError("replyTo must be a message of this conversation", "message.reply_not_found");
  }
  return replyRefOf(row);
}

/**
 * Only a hand-off that moved a person's request out of the main timeline brings the result back there: a thread made
 * before ADR 0095's addendum of 2026-12-15, whose root keeps `meta.handOffThread`.
 */
export async function handOffRequest(tx: Executor, orgId: string, channelId: string, rootId: string) {
  const [root] = await quotedRows(tx, orgId, [rootId], { hold: true });
  if (
    !quotableHere(root, channelId) ||
    root.threadId ||
    root.authorType !== "person" ||
    root.meta.handOffThread !== true ||
    root.meta.confidential
  )
    return null;
  return replyRefOf(root);
}

// A report may arrive much later, between other tasks. Quote only the person's public request in this
// exact timeline. A continuation starts from an agent's report. Follow its work back to the original request.
export async function workRequest(tx: Executor, orgId: string, channelId: string, workId: string) {
  const [request] = await quotedRows(tx, orgId, { workId }, { hold: true });
  if (
    !quotableHere(request, channelId) ||
    request.threadId ||
    request.authorType !== "person" ||
    request.meta.confidential
  )
    return null;
  return replyRefOf(request);
}

function replyRefOf(row: QuotedRow): ReplyRef {
  const media = mediaOf(row.meta);
  const voice = voiceOf(row.meta);
  const ref: ReplyRef = {
    messageId: row.id,
    threadId: row.threadId,
    ...quotedAuthor(row),
    // A file with no words is quoted by its name, so people and agents still see what is answered.
    excerpt: replyExcerpt(readableBody(row.body, row.meta) || fileNamesOf(row.meta)[0] || ""),
    // A voice message with typed text is quoted by that text (`readableBody`), else named as one.
    ...(voice ? (voice.text ? {} : { mediaKind: "voice" as const }) : media ? { mediaKind: media.kind } : {}),
  };
  return wordsGone(row) ? goneReply(ref) : ref;
}

/** `meta.quotes` ("Citar"): the passages a message quotes, in order, each with where it came from. */
export interface QuoteRef {
  text: string;
  source:
    | {
        kind: "message";
        messageId: string;
        threadId: string | null;
        author: ReplyRef["author"];
        authorName: string;
        /** Its writer changed it since, and it no longer says the passage. */
        editedSince?: true;
        /** It was deleted since. The passage stays: it is in the words of whoever quoted it. */
        deleted?: true;
      }
    | { kind: "file"; artifactId: string; title: string };
}

/** The most quotes one message carries, and characters per quote (the apps' `MAX_QUOTES`, `QUOTE_CHARS`). */
export const MAX_MESSAGE_QUOTES = 20;
export const QUOTE_TEXT_CHARS = 1000;

/** Words alone, for "is this passage in that message": its marks, spaces and case don't count. */
const bareWords = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** All a message says, for who quotes a passage of it: a message it passes on included. */
const quotableWords = ({ body, meta }: Pick<Message, "body" | "meta">) =>
  [readableBody(body, meta), forwardedOf(meta)?.body].filter(Boolean).join("\n");

/** Whether `words` hold the quoted passage, as the apps show them (a link by its words) or as written. */
const holdsPassage = (words: string, passage: string) => {
  const said = bareWords(passage);
  return [plainLine(words), words].some((w) => bareWords(w).includes(said));
};

/** `meta.quotes` of a message whose own words are now `body`: the passages it still quotes. */
export const quotesKept = (quotes: QuoteRef[], body: string) => quotes.filter((q) => holdsPassage(body, q.text));

/**
 * What a message says of the one it answers or quotes, written again from that one as it is now (null: gone): the
 * reply's line, and which passages it still says. Undefined: nothing here names it, or nothing changed.
 */
export function copiesOf(
  meta: { replyTo?: unknown; quotes?: unknown },
  sourceId: string,
  source: QuotedRow | null | undefined,
): { replyTo?: ReplyRef; quotes?: QuoteRef[] } | undefined {
  const live = source && !wordsGone(source) ? source : null;
  const reply = meta.replyTo as ReplyRef | null | undefined;
  const quotes = Array.isArray(meta.quotes) ? (meta.quotes as QuoteRef[]) : [];
  const next: { replyTo?: ReplyRef; quotes?: QuoteRef[] } = {};
  if (reply?.messageId === sourceId) next.replyTo = live ? replyRefOf(live) : goneReply(reply);
  if (quotes.some((q) => q.source.kind === "message" && q.source.messageId === sourceId)) {
    next.quotes = quotes.map((q) => {
      if (q.source.kind !== "message" || q.source.messageId !== sourceId) return q;
      const { editedSince: _, deleted: __, ...from } = q.source;
      const changed = !live
        ? { deleted: true as const }
        : holdsPassage(quotableWords(live), q.text)
          ? {}
          : { editedSince: true as const };
      return { ...q, source: { ...from, ...changed } };
    });
  }
  const same =
    (!next.replyTo || Bun.deepEquals(next.replyTo, reply)) && (!next.quotes || Bun.deepEquals(next.quotes, quotes));
  return same ? undefined : next;
}

/** What a message says of the ones it answers and quotes, as those are now: held, for `tx` to write it. */
export async function freshCopies(tx: Executor, orgId: string, meta: Record<string, unknown>) {
  const quotes = (Array.isArray(meta.quotes) ? meta.quotes : []) as QuoteRef[];
  const ids = new Set([
    ...((meta.replyTo as ReplyRef | undefined)?.messageId ? [(meta.replyTo as ReplyRef).messageId] : []),
    ...quotes.flatMap((q) => (q.source.kind === "message" ? [q.source.messageId] : [])),
  ]);
  const now: { replyTo?: ReplyRef; quotes?: QuoteRef[] } = {};
  if (ids.size === 0) return now;
  const rows = new Map((await quotedRows(tx, orgId, [...ids], { hold: true })).map((r) => [r.id, r]));
  for (const id of ids) Object.assign(now, copiesOf({ ...meta, ...now }, id, rows.get(id)));
  return now;
}

/**
 * A message just written, with the ones it answers and quotes as they are now: they were read before a judge answered,
 * and an edit or a delete since found no copy in it to write again. After its commit, so one that comes later does.
 */
async function withFreshCopies(db: Database, m: Message): Promise<Message> {
  if (!m.meta.replyTo && !m.meta.quotes) return m;
  return db.transaction(async (tx) => {
    const now = await freshCopies(tx, m.orgId, m.meta);
    if (Object.keys(now).length === 0) return m;
    const [row] = await tx
      .update(messages)
      .set({ meta: sql`${messages.meta} || ${JSON.stringify(now)}::jsonb` })
      .where(and(eq(messages.id, m.id), inMillisecondOf(messages.createdAt, m.createdAt)))
      .returning();
    return row ?? m;
  });
}

/** A reply's line once the message it answers is gone: only which one it was. */
const goneReply = ({ mediaKind: _, ...ref }: ReplyRef): ReplyRef => ({
  ...ref,
  authorName: "",
  excerpt: "",
  deleted: true,
});

/**
 * The sources of the passages quoted in a message, checked: a message one may quote here (`quotableHere`) whose words
 * hold the passage, this conversation's own file (a live file's conversation, ADR 0199), or a file of this channel
 * (a panel an agent drew in a message here, a document or a page it made here). A passage whose source doesn't check
 * out stays in the words, with no source: what the person wrote goes as written.
 */
async function quoteRefsFor(
  db: Database,
  orgId: string,
  channel: { id: string; kind: string },
  raw: { text: string; messageId?: string | null; artifactId?: string | null }[],
  threadId?: string | null,
): Promise<QuoteRef[]> {
  const asked = raw
    .slice(0, MAX_MESSAGE_QUOTES)
    .map((q) => ({ ...q, text: q.text.trim().slice(0, QUOTE_TEXT_CHARS) }))
    .filter((q) => q.text);
  const ids = [...new Set(asked.flatMap((q) => (q.messageId ? [q.messageId] : [])))];
  const fileIds = [...new Set(asked.flatMap((q) => (q.artifactId ? [q.artifactId] : [])))];
  const [rows, file, channelFiles] = await Promise.all([
    ids.length > 0 ? quotedRows(db, orgId, ids) : [],
    channel.kind === "file" && fileIds.length > 0 ? fileOfConversation(db, orgId, channel.id) : null,
    fileIds.length > 0 ? channelFilesOf(db, orgId, channel.id, fileIds) : [],
  ]);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const filesById = new Map(channelFiles.map((r) => [r.id, r]));
  return asked.flatMap((q): QuoteRef[] => {
    if (q.messageId) {
      const row = byId.get(q.messageId);
      if (!quotableHere(row, channel.id, threadId)) return [];
      if (!holdsPassage(quotableWords(row), q.text)) return [];
      return [
        { text: q.text, source: { kind: "message", messageId: row.id, threadId: row.threadId, ...quotedAuthor(row) } },
      ];
    }
    if (q.artifactId && file && file.id === q.artifactId) {
      return [{ text: q.text, source: { kind: "file", artifactId: file.id, title: file.title } }];
    }
    const own = q.artifactId ? filesById.get(q.artifactId) : undefined;
    if (own) return [{ text: q.text, source: { kind: "file", artifactId: own.id, title: own.title } }];
    return [];
  });
}

/** Of `ids`, the live files of this channel (what its messages carry: a panel, a document, a page), with their titles. */
const channelFilesOf = (db: Database, orgId: string, channelId: string, ids: string[]) =>
  db
    .select({ id: schema.artifacts.id, title: schema.artifacts.title })
    .from(schema.artifacts)
    .where(
      and(
        eq(schema.artifacts.orgId, orgId),
        eq(schema.artifacts.channelId, channelId),
        inArray(schema.artifacts.id, ids),
        isNull(schema.artifacts.deletedAt),
      ),
    );

/**
 * The one author every quoted message of `meta.quotes` has, when they all have the same: a message quoting only an
 * agent's words is for that agent, as a quote reply is.
 */
function soleQuotedAuthor(meta: Record<string, unknown> | undefined): ReplyRef["author"] | undefined {
  const quotes = (Array.isArray(meta?.quotes) ? meta.quotes : []) as QuoteRef[];
  const authors = quotes.flatMap((q) => (q.source.kind === "message" ? [q.source.author] : []));
  const first = authors[0];
  return first && authors.every((a) => a.type === first.type && a.id === first.id) ? first : undefined;
}

/** The ids of the files on a message (`meta.artifacts`), in order. */
export const fileIdsOf = (meta: Record<string, unknown> | undefined): string[] =>
  (Array.isArray(meta?.artifacts) ? (meta.artifacts as { id?: unknown }[]) : []).flatMap((f) =>
    typeof f?.id === "string" ? [f.id] : [],
  );

/** Files a message may carry: this workspace's, its sender's uploads or of this channel, not deleted. Throws on others. */
export async function attachmentRefsFor(db: Database, userId: string, orgId: string, channelId: string, ids: string[]) {
  const wanted = [...new Set(ids)];
  if (wanted.length > MAX_MESSAGE_ATTACHMENTS) {
    throw new ValidationError(`At most ${MAX_MESSAGE_ATTACHMENTS} files per message`, "message.too_many_attachments", {
      max: MAX_MESSAGE_ATTACHMENTS,
    });
  }
  const a = schema.artifacts;
  const refs = await artifactRefs(
    db,
    orgId,
    wanted,
    or(eq(a.channelId, channelId), and(eq(a.createdByType, "person"), eq(a.createdById, userId))),
  );
  if (refs.length !== wanted.length) {
    throw new ValidationError("Attach files you uploaded or files of this channel", "message.attachment_not_found");
  }
  return refs;
}

/** `meta.artifacts` of these files (live ones, `where` holding), in the order given. */
async function artifactRefs(db: Database, orgId: string, ids: string[], where?: SQL) {
  const a = schema.artifacts;
  const v = schema.artifactVersions;
  const rows = await db
    .select({
      id: a.id,
      kind: a.kind,
      title: a.title,
      version: a.currentVersion,
      fileName: v.fileName,
      contentType: v.contentType,
      size: v.size,
      width: v.width,
      height: v.height,
    })
    .from(a)
    .leftJoin(v, and(eq(v.artifactId, a.id), eq(v.version, a.currentVersion)))
    .where(and(eq(a.orgId, orgId), inArray(a.id, ids), isNull(a.deletedAt), where));
  const byId = new Map(rows.map((r) => [r.id, r]));
  return ids.flatMap((id) => {
    const r = byId.get(id);
    if (!r) return [];
    const { contentType, size } = r;
    // An uploaded file's card draws from its facts; anything else's, a picture's size at most.
    const facts =
      r.kind === "file" && contentType !== null && size !== null
        ? fileFacts({ fileName: r.fileName, contentType, size, width: r.width, height: r.height })
        : pictureSize(r);
    return [{ id: r.id, version: r.version, title: r.title, ...facts }];
  });
}

/** Reactions on these messages, grouped like `listReactions`. */
async function reactionsFor(db: Database, orgId: string, ids: string[]): Promise<Map<string, ReactionCount[]>> {
  const out = new Map<string, ReactionCount[]>();
  if (ids.length === 0) return out;
  const r = schema.messageReactions;
  const rows = await db
    .select({ messageId: r.messageId, reaction: r.reaction, userId: r.userId, agentId: r.agentId })
    .from(r)
    .where(and(eq(r.orgId, orgId), inArray(r.messageId, ids)))
    .orderBy(asc(r.createdAt));
  const byMessage = new Map<string, typeof rows>();
  for (const row of rows) byMessage.set(row.messageId, [...(byMessage.get(row.messageId) ?? []), row]);
  for (const [id, list] of byMessage) out.set(id, groupReactions(list));
  return out;
}

export async function getMessage(db: Executor, orgId: string, messageId: string): Promise<Message | null> {
  const [row] = await db
    .select()
    .from(messages)
    .where(and(eq(messages.id, messageId), eq(messages.orgId, orgId)));
  return row ?? null;
}

/**
 * Lists messages the user may read. Without `threadId`: top-level channel
 * messages, newest page first (returned oldest → newest); `after` pages
 * forward instead, and `around` is the page with that message in its middle,
 * so a link opens at any distance. With `threadId`: the thread root and its replies.
 */
export async function listMessages(
  db: Database,
  userId: string,
  orgId: string,
  channelId: string,
  options: {
    threadId?: string;
    before?: Date;
    after?: Date;
    around?: string;
    limit?: number;
    includeReplies?: boolean;
  } = {},
): Promise<MessageView[]> {
  await requireChannelAccess(db, userId, orgId, channelId);
  const limit = Math.min(options.limit ?? 50, 200);
  const scope = and(eq(messages.orgId, orgId), eq(messages.channelId, channelId), isNull(messages.deletedAt));
  if (options.threadId) {
    const root = await getMessage(db, orgId, options.threadId);
    if (!root || root.channelId !== channelId) throw new NotFoundError("Thread not found");
    // The latest ones, as the channel's list: past the limit, a reply just said must not be the one left out.
    const replies = await db
      .select()
      .from(messages)
      .where(
        and(
          scope,
          eq(messages.threadId, options.threadId),
          options.before ? lt(messages.createdAt, options.before) : undefined,
        ),
      )
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(limit);
    return withReceipts(db, orgId, [root, ...replies.reverse()], root);
  }
  // A deleted message stays in its place while its thread goes on (`deletedView`).
  const top = and(
    eq(messages.orgId, orgId),
    eq(messages.channelId, channelId),
    isNull(messages.threadId),
    or(isNull(messages.deletedAt), hasRepliesSql(orgId, messages.id)),
  );
  let rows: Message[];
  if (options.around) {
    const [target] = await db
      .select()
      .from(messages)
      .where(and(top, eq(messages.id, options.around)));
    if (!target) throw new NotFoundError("Message not found");
    const at = target.createdAt;
    const half = Math.floor(limit / 2);
    const [before, after] = await Promise.all([
      db
        .select()
        .from(messages)
        .where(and(top, or(lt(messages.createdAt, at), and(eq(messages.createdAt, at), lt(messages.id, target.id)))))
        .orderBy(desc(messages.createdAt), desc(messages.id))
        .limit(half),
      db
        .select()
        .from(messages)
        .where(
          and(
            top,
            // Postgres keeps microseconds, which `at` has lost: the target would come after itself.
            ne(messages.id, target.id),
            or(gt(messages.createdAt, at), and(eq(messages.createdAt, at), gt(messages.id, target.id))),
          ),
        )
        .orderBy(asc(messages.createdAt), asc(messages.id))
        .limit(Math.max(0, limit - half - 1)),
    ]);
    rows = [...before.reverse(), target, ...after];
  } else if (options.after) {
    rows = await db
      .select()
      .from(messages)
      .where(and(top, gt(messages.createdAt, options.after)))
      .orderBy(asc(messages.createdAt), asc(messages.id))
      .limit(limit);
  } else {
    rows = (
      await db
        .select()
        .from(messages)
        .where(and(top, options.before ? lt(messages.createdAt, options.before) : undefined))
        .orderBy(desc(messages.createdAt), desc(messages.id))
        .limit(limit)
    ).reverse();
  }
  const views = await withReceipts(db, orgId, rows);
  return options.includeReplies ? withReplies(db, orgId, views) : views;
}

/** How many replies each thread has, when the last came, and the last three (with usage). */
async function withReplies(db: Database, orgId: string, roots: MessageView[]): Promise<MessageView[]> {
  const ids = roots.map((r) => r.id);
  if (ids.length === 0) return roots;
  const [counts, recent] = await Promise.all([
    db
      .select({
        threadId: messages.threadId,
        n: repliesCountSql(sql`${messages.meta}`),
        last: sql<string>`max(${messages.createdAt})`,
      })
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          inArray(messages.threadId, ids),
          isNull(messages.deletedAt),
          // An agent's sticker or GIF after its own reply (ADR 0091) is part of that reply: not one more.
          sql`${messages.meta}->>'mediaAfter' is null`,
          sql`not ${quietNoticeSql(sql`${messages.meta}`)}`,
        ),
      )
      .groupBy(messages.threadId),
    db
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.orgId, orgId),
          inArray(messages.threadId, ids),
          isNull(messages.deletedAt),
          sql`not ${quietNoticeSql(sql`${messages.meta}`)}`,
        ),
      )
      .orderBy(desc(messages.createdAt), desc(messages.id))
      .limit(Math.min(600, ids.length * 20)),
  ]);
  const latestByThread = new Map<string, Message[]>();
  for (const m of recent) {
    const list = latestByThread.get(m.threadId ?? "") ?? [];
    if (list.length < 3) list.push(m);
    latestByThread.set(m.threadId ?? "", list);
  }
  const latestViews = await withReceipts(db, orgId, [...latestByThread.values()].flat());
  const viewById = new Map(latestViews.map((v) => [v.id, v]));
  const countBy = new Map(counts.map((c) => [c.threadId ?? "", c]));
  return roots.map((r) => {
    const c = countBy.get(r.id);
    const latest = (latestByThread.get(r.id) ?? [])
      .reverse()
      .flatMap((m) => (viewById.has(m.id) ? [viewById.get(m.id) as MessageView] : []));
    return {
      ...r,
      replies: { count: c?.n ?? 0, lastAt: c?.last ? new Date(c.last).toISOString() : null, latest },
    };
  });
}

/** Tokens of the runs that wrote these agent messages, and who paid for each one's last call. */
async function usageFor(db: Database, orgId: string, list: Message[]) {
  const runIds = [...new Set(list.flatMap((m) => (m.authorType === "agent" && m.agentRunId ? [m.agentRunId] : [])))];
  const out = new Map<string, MessageUsage>();
  if (runIds.length === 0) return out;
  const u = schema.usageRecords;
  const { machineAccounts, machines, users } = schema;
  const runs = db
    .select({
      runId: u.runId,
      model: sql<string>`max(${u.model})`.as("top_model"),
      input: sql<number>`coalesce(sum(${u.inputTokens} + ${u.cacheReadTokens} + ${u.cacheWriteTokens}), 0)::int`.as(
        "input",
      ),
      output: sql<number>`coalesce(sum(${u.outputTokens}), 0)::int`.as("output"),
      lastId: sql<string>`(array_agg(${u.id} order by ${u.createdAt} desc))[1]`.as("last_id"),
    })
    .from(u)
    .where(
      and(
        eq(u.orgId, orgId),
        inArray(u.runId, runIds),
        eq(u.kind, "agent"),
        sql`${u.provider} <> ${WEB_USAGE_PROVIDER}`,
      ),
    )
    .groupBy(u.runId)
    .as("runs");
  const rows = await db
    .select({
      runId: runs.runId,
      model: runs.model,
      input: runs.input,
      output: runs.output,
      billedTo: u.billedTo,
      provider: u.provider,
      credentialId: u.credentialId,
      account: accountNameColumns,
      owner: users.name,
    })
    .from(runs)
    .innerJoin(u, eq(u.id, runs.lastId))
    .leftJoin(machineAccounts, and(eq(machineAccounts.orgId, u.orgId), eq(machineAccounts.id, u.brainAccountId)))
    // With no account it was the computer's own sign-in: its person's.
    .leftJoin(machines, and(eq(machines.id, u.machineId), isNull(u.brainAccountId)))
    .leftJoin(users, eq(users.id, sql`coalesce(${machineAccounts.createdBy}, ${machines.pairedByUserId})`));
  for (const r of rows) {
    if (!r.runId) continue;
    const plan = r.billedTo === "plan" ? publicAccountName(r.account, r.provider) : null;
    out.set(r.runId, {
      model: r.model,
      inputTokens: Number(r.input),
      outputTokens: Number(r.output),
      ...(plan !== null || r.credentialId ? { paidBy: { plan, owner: plan === null ? null : r.owner } } : {}),
    });
  }
  return out;
}

/** Which of these messages are pinned (one indexed read per channel of the list). */
async function pinnedOf(db: Database, orgId: string, list: Message[]): Promise<Set<string>> {
  if (list.length === 0) return new Set();
  const p = schema.messagePins;
  const rows = await db
    .select({ messageId: p.messageId })
    .from(p)
    .where(
      and(
        eq(p.orgId, orgId),
        inArray(p.channelId, [...new Set(list.map((m) => m.channelId))]),
        inArray(
          p.messageId,
          list.map((m) => m.id),
        ),
      ),
    );
  return new Set(rows.map((r) => r.messageId));
}

const longWorkOf = (m: Message, works: Map<string, WorkView>) => {
  const id = (m.meta.longWork as { id?: unknown } | undefined)?.id;
  const view = typeof id === "string" ? works.get(id) : undefined;
  return view?.channelId === m.channelId ? { longWork: view } : {};
};

/**
 * The works runs in this list handed over, on each run's last message here (one read for the page's runs, as
 * `longWorkOf`'s): the line under the reply that handed it, "Handed to Atlas · working on it". In a thread (`root`),
 * every work handed into it, at any depth of the chain, goes on its root in start order: the whole job in one place.
 */
async function handedWorksOf(
  db: Database,
  orgId: string,
  list: Message[],
  root?: Message,
): Promise<Map<string, WorkView[]>> {
  const out = new Map<string, WorkView[]>();
  const last = new Map<string, Message>();
  for (const m of list) {
    if (m.authorType !== "agent" || !m.agentRunId) continue;
    const seen = last.get(m.agentRunId);
    if (!seen || seen.createdAt <= m.createdAt) last.set(m.agentRunId, m);
  }
  if (last.size === 0 && !root) return out;
  const w = schema.agentWorks;
  // Two reads, each on its own index: by the runs that handed work here, and by the thread works report to.
  const [byRun, inThread] = await Promise.all([
    last.size > 0
      ? db
          .select({ id: w.id })
          .from(w)
          .innerJoin(schema.agentConsultations, eq(schema.agentConsultations.id, w.consultationId))
          .where(
            and(
              eq(w.orgId, orgId),
              eq(schema.agentConsultations.orgId, orgId),
              inArray(schema.agentConsultations.askerRunId, [...last.keys()]),
            ),
          )
      : [],
    root
      ? db
          .select({ id: w.id })
          .from(w)
          .where(and(eq(w.handedThreadId, root.id), eq(w.channelId, root.channelId), eq(w.orgId, orgId)))
      : [],
  ]);
  const ids = [...new Set([...byRun, ...inThread].map((r) => r.id))];
  if (ids.length === 0) return out;
  const views = await workViews(db, orgId, ids);
  for (const v of [...views.values()].sort((a, b) => a.startedAt.localeCompare(b.startedAt))) {
    const m =
      root && v.channelId === root.channelId && v.homeThreadId === root.id
        ? root
        : v.askerRunId
          ? last.get(v.askerRunId)
          : undefined;
    // Only where the work reports: the reply that handed it, in the person's conversation, in that thread or its root.
    if (!m || m.channelId !== v.channelId) continue;
    if (m !== root && (m.threadId ?? null) !== v.homeThreadId && m.id !== v.homeThreadId) continue;
    out.set(m.id, [...(out.get(m.id) ?? []), v]);
  }
  return out;
}

/** Message views with what lists carry: receipts, usage, reactions, memory marks, pins, wiki links. */
export const withMessageDetails = (db: Database, orgId: string, list: Message[]) => withReceipts(db, orgId, list);

async function withReceipts(db: Database, orgId: string, list: Message[], root?: Message): Promise<MessageView[]> {
  if (list.length === 0) return [];
  const agentMessageIds = list.flatMap((m) => (m.authorType === "agent" ? [m.id] : []));
  const workIds = list.flatMap((m) => {
    const id = (m.meta.longWork as { id?: unknown } | undefined)?.id;
    return typeof id === "string" ? [id] : [];
  });
  const [receipts, usage, reactions, memories, pinned, actions, works, handed, wikiLinked, deletedArts, aliveQuotes] =
    await Promise.all([
      // A person's message, and an agent's that mentions agents (whom it handed work to, ADR 0089).
      receiptsFor(
        db,
        orgId,
        list.filter((m) => m.authorType === "person" || m.mentionedAgentIds.length > 0),
      ),
      usageFor(db, orgId, list),
      reactionsFor(
        db,
        orgId,
        list.map((m) => m.id),
      ),
      memoriesFor(db, orgId, list),
      pinnedOf(db, orgId, list),
      actionsFor(db, orgId, agentMessageIds),
      workIds.length ? workViews(db, orgId, workIds) : Promise.resolve(new Map<string, WorkView>()),
      handedWorksOf(db, orgId, list, root),
      withWikiLinks(db, orgId, list),
      withDeletedArtifacts(db, orgId, list),
      aliveQuotedIds(db, orgId, list),
    ]);
  return list.map((m, i) => {
    const view = messageView(m);
    if (view.deleted) return view;
    const wikiItem = wikiLinked[i];
    const artItem = deletedArts[i];
    const quote = view.meta.replyTo as ReplyRef | undefined;
    const goneQuote = quote && aliveQuotes !== null && !aliveQuotes.has(quote.messageId);
    let meta = view.meta;
    if ((wikiItem && wikiItem !== m) || (artItem && artItem !== m) || goneQuote) {
      meta = { ...meta };
      if (wikiItem && wikiItem !== m) meta.wikiLinks = wikiItem.meta.wikiLinks;
      if (artItem && artItem !== m) meta.artifacts = artItem.meta.artifacts;
      if (goneQuote && quote) meta.replyTo = goneReply(quote);
    }
    const runUsage = m.agentRunId ? usage.get(m.agentRunId) : undefined;
    const reacted = reactions.get(m.id);
    return {
      ...view,
      ...(meta !== view.meta ? { meta } : {}),
      ...(receipts.has(m.id) ? { receipts: receipts.get(m.id) } : {}),
      ...(runUsage ? { usage: runUsage } : {}),
      ...(reacted ? { reactions: reacted } : {}),
      ...(memories.has(m.id) ? { memories: memories.get(m.id) } : {}),
      ...(pinned.has(m.id) ? { pinned: true } : {}),
      ...(actions.has(m.id) ? { actions: actions.get(m.id) } : {}),
      ...longWorkOf(m, works),
      ...(handed.has(m.id) ? { handedWorks: handed.get(m.id) } : {}),
    };
  });
}

/** Ids of quoted messages that still exist (not deleted); null when none of `list` quotes a message. */
async function aliveQuotedIds(db: Database, orgId: string, list: Message[]): Promise<Set<string> | null> {
  const ids = [...new Set(list.flatMap((m) => (m.meta.replyTo as ReplyRef | undefined)?.messageId ?? []))];
  if (ids.length === 0) return null;
  const live = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), inArray(messages.id, ids), isNull(messages.deletedAt)));
  return new Set(live.map((m) => m.id));
}
