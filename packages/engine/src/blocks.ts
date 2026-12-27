import type { PubSub } from "@agenteschat/adapters";
import { and, count, type Database, eq, gt, inArray, isNotNull, isNull, lt, schema, sql } from "@agenteschat/db";
import type { BlockSpec } from "@agenteschat/ui/blocks/spec";
import { getAgent } from "./agents";
import { type ApprovalView, listApprovals } from "./approvals";
import {
  type ArtifactContent,
  type ArtifactDeps,
  type ArtifactDetailView,
  artifactContent,
  type ChoiceQuestion,
  createConversationArtifact,
  getArtifact,
  getArtifactsBatch,
  updateArtifact,
} from "./artifacts";
import { audienceError, canTalkTo, speakerOf } from "./audience";
import { type RunAuthority, runAuthorityById, UUID } from "./authority";
import { type BlockStateView, getBlockState } from "./block-state";
import { requireChannelAccess } from "./channels";
import { getChannelCached } from "./context";
import { publishDelivery } from "./delivery";
import { inAgentOnlyDm, isAgentOnlyDm } from "./dms";
import { ConflictError, ForbiddenError, NotFoundError, ValidationError } from "./errors";
import { publishChannelEvent } from "./events";
import { cutText } from "./format";
import type { Judge } from "./judge";
import { MAX_MESSAGE_LENGTH, type MessageView, postPersonMessage } from "./messages";
import type { Notice } from "./notices";
import { can } from "./organizations";
import { enqueue } from "./outbox";
import { runReadOutsideById } from "./outside";
import { deliverNoticeToRun } from "./run-resume";
import { replyThreadOf } from "./runs";
import type { Talker } from "./talker";
import { confidentialRefusal } from "./tools/confidential-lock";
import { listsEveryTool } from "./tools/directory";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";

const {
  agentRuns,
  agents,
  artifacts,
  artifactVersions,
  channelMembers,
  channels,
  choiceAnswers,
  messages,
  pollVotes,
  polls,
  routineRuns,
  users,
} = schema;

/**
 * What lives in a conversation and not in the Drive (ADR 0113). A file is for keeping; a block is for using now: a
 * small interactive thing in the agent's reply, and what the person picks comes back to the agent. A poll is the
 * same for several people, drawn by the apps themselves: a vote is an act of the person's, so no page may cast one.
 */

export const SHOW_BLOCK_TOOL = "show_block";
export const START_POLL_TOOL = "start_poll";
export const ASK_CHOICES_TOOL = "ask_choices";
export const POLL_CLOSE_JOB = "poll.close";

const DEFAULT_POLL_HOURS = 24;
const MAX_POLL_HOURS = 7 * 24;
/** What a block can send back: the person reads it before it goes. */
export const BLOCK_REPLY_CHARS = 2000;

/**
 * The manual an agent writes blocks from: the parts and the formula language of `@agenteschat/ui/blocks/spec` and
 * `expr`, which the apps draw with their own components. The agent's own page (`html`, over the kit in
 * `packages/client/src/lib/block-kit.ts`) is the way out for what no part shows, and runs only when a person asks.
 */
export const BLOCK_MANUAL = `A live block is a small interactive thing inside your reply: something the person uses now (a simulator, a filterable view, options to see side by side, a short form). Reports and documents are files, not blocks; a question with plain choices is ask_choices.

Describe it in spec, as JSON. The app draws it with its own parts, in its look and in both themes: you write no HTML, CSS or colors. There is no network: put the data in the block. Everyone in the conversation sees what is typed in a block, so never ask for passwords, keys or card numbers in one: use request_secret. Every word on it is in the person's language.

spec: {data, state, compute, parts, send}, all but parts optional.
- data: fixed values the formulas read (prices, lists of records).
- state: starting values that no input holds (a step, a pick).
- compute: name: formula, in order; each reads the values above it. What the block shows follows from these.
- parts: what it shows, top to bottom. Any part takes "when": a formula, to show it only then.

Inputs (each has a name; its value is the same for everyone, and you read it):
- {"type":"slider","name","label","min","max","step","value","format","unit"}
- {"type":"choice","name","label","options":["A","B"],"value"} buttons, one pick; "value":null starts with none, as a quiz needs
- {"type":"field","name","label","input":"text|number|date|textarea","placeholder"}
- {"type":"switch","name","label","value":false}
Showing:
- {"type":"heading|text|note","text"} and {"type":"list","items":[...]}; {name} or {name:format} in the text fills in a value
- {"type":"stat","label","value","format","unit","sub","tone"} a big number; {"type":"stats","items":[stats]} a row of them; tone is a formula giving "up" or "down"
- {"type":"result","label","value","format","unit"} the answer the block gives, large and centered
- {"type":"progress","label","value","max","format"}
- {"type":"chart","chart":"bar|line|pie","label","items":[{"label","value"}],"unit"}, or "data": a formula giving [{label, value}]
- {"type":"table","columns":[{"label","key","format"}],"rows"}: the records, or a formula giving them
Layout: {"type":"row","parts"} side by side; {"type":"card","label","sub","parts"}, and with "name" and "value" a card is a choice (a click sets name to value); {"type":"more","label","parts"} details that open; {"type":"actions","buttons":[{"label","set":{"name":"formula"}} or {"label","draw":{"name","options":[...]}}]}.
format: brl (1200 is R$ 1.200), mil (12 is R$ 12 mil: the value is in thousands), pct, int. A chart takes unit ("R$", "%", "h").

A value, a "set" and a "when" are formulas, written as text: + - * / % ^, == != < > <= >=, && || !, a ? b : c, 'text', [lists], {label: 'A', value: x}, row.field, list[0]. Functions: min max abs round(x, digits) floor ceil sqrt clamp(x, lo, hi) sum avg count len map filter find sort reverse slice first last range join includes lower upper text number fmt(x, 'brl') if. List functions take a step: sum(items, x => x.price * x.qty), map(range(12), m => {label: 'M' + (m + 1), value: saldo * (1 + taxa / 100) ^ m}), filter(lojas, l => cidade == 'Todas' || l.cidade == cidade).

A random pick (a draw, a wheel, dice, a shuffle) is a button with draw: the server picks once among the options, the same for everyone, and a result showing that name rolls into it. Never make anything random yourself.

To get an answer, add send: {"label":"Usar este preço","text":"Usar {preco:brl}.","needs":["a"],"hint":"Why it waits"}. The app shows the text and the button outside the block and the person decides; it reaches you as their message. needs lists values that must be filled or true. Add it only when your next step depends on the answer: you read what people set even without it.

When a number comes from your own formula, show how in a "more" part and call it an estimate. If the block is refused, the error says where (parts[2].value: ...): fix that and call again.

Example:
{"data":{"custo":40},"compute":{"margem":"(preco - custo) / preco * 100"},"parts":[{"type":"slider","name":"preco","label":"Preço","min":50,"max":200,"step":10,"value":100,"format":"brl"},{"type":"stat","label":"Margem","value":"margem","format":"pct"}],"send":{"label":"Usar este preço","text":"Usar {preco:brl}."}}

A draw:
{"parts":[{"type":"result","label":"Sorteado","value":"nome"},{"type":"actions","align":"center","buttons":[{"label":"Sortear","draw":{"name":"nome","options":["Ana","Bia"]}}]}]}

Only when no part can show it (a game, a free drawing, an animation), send html instead of spec: short HTML with an inline script and canvas, no <html> or <body>, no network, colors only from the CSS variables --ink, --muted, --raised, --line and --s1 to --s6. agentes.set(name, value), agentes.on(s => ...) and agentes.draw(name, options) share its state like the parts do. It shows as a card that runs only when a person presses it, so a spec is always better when the parts reach.`;

const str = (v: unknown) => (typeof v === "string" ? v : "");
const failed = (error: unknown): ToolOutput => ({
  content: `Failed: ${error instanceof Error ? error.message : String(error)}`,
  isError: true,
});
/** Whether an artifact was shown in the thread the run answers in (same conversation, under the same root). */
async function shownInRunThread(db: Database, ctx: ToolContext, artifactId: string) {
  const [a] = await db
    .select({ channelId: artifacts.channelId, threadId: artifacts.threadId })
    .from(artifacts)
    .where(and(eq(artifacts.id, artifactId), eq(artifacts.orgId, ctx.orgId)));
  return a?.channelId === ctx.channelId && a.threadId === ctx.threadRootId;
}

const actorOf = (ctx: ToolContext) => ({
  type: "agent" as const,
  agentId: ctx.agentId,
  channelId: ctx.channelId,
  threadId: replyThreadOf(ctx),
  runId: ctx.runId,
});

export interface PollVote {
  userId: string;
  option: number;
}

/** A poll as the apps draw it; its question and options are the artifact's content (`poll.updated`). */
export interface PollView {
  id: string;
  closesAt: string;
  closedAt: string | null;
  /** How many people can answer: the conversation's members, or more when others voted. */
  people: number;
  votes: PollVote[];
}

async function memberCount(db: Database, channelId: string) {
  const [row] = await db
    .select({ n: count() })
    .from(channelMembers)
    .where(and(eq(channelMembers.channelId, channelId), isNotNull(channelMembers.userId)));
  return row?.n ?? 0;
}

async function loadPollView(db: Database, orgId: string, artifactId: string, channelId: string): Promise<PollView> {
  const [poll] = await db
    .select()
    .from(polls)
    .where(and(eq(polls.artifactId, artifactId), eq(polls.orgId, orgId)));
  if (!poll) throw new NotFoundError("Poll not found");
  const votes = await db
    .select({ userId: pollVotes.userId, option: pollVotes.option })
    .from(pollVotes)
    .where(eq(pollVotes.artifactId, artifactId));
  const voters = new Set(votes.map((v) => v.userId)).size;
  return {
    id: artifactId,
    closesAt: poll.closesAt.toISOString(),
    closedAt: poll.closedAt?.toISOString() ?? null,
    people: Math.max(voters, await memberCount(db, channelId)),
    votes,
  };
}

/** A poll, for someone who can see its conversation. */
export async function getPoll(deps: ArtifactDeps, userId: string, orgId: string, artifactId: string) {
  const a = await getArtifact(deps, { type: "person", userId }, orgId, artifactId);
  if (a.kind !== "poll" || !a.channelId) throw new NotFoundError("Poll not found");
  return loadPollView(deps.db, orgId, artifactId, a.channelId);
}

/** A person's choices, replacing their last ones. Empty takes their vote back. The last one in closes the poll. */
export async function votePoll(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  options: number[],
): Promise<PollView> {
  const a = await getArtifact(deps, { type: "person", userId }, orgId, artifactId);
  if (a.kind !== "poll" || a.content.kind !== "poll" || !a.channelId) throw new NotFoundError("Poll not found");
  const { membership } = await requireChannelAccess(deps.db, userId, orgId, a.channelId);
  if (!can(membership, "post")) throw new ForbiddenError();
  const { options: labels, multiple } = a.content;
  const chosen = [...new Set(options)];
  if (chosen.some((o) => !Number.isInteger(o) || o < 0 || o >= labels.length)) {
    throw new ValidationError("no such option");
  }
  if (!multiple && chosen.length > 1) throw new ValidationError("this poll takes one option");
  await deps.db.transaction(async (tx) => {
    const [poll] = await tx
      .select()
      .from(polls)
      .where(and(eq(polls.artifactId, artifactId), eq(polls.orgId, orgId), isNull(polls.closedAt)))
      .for("update");
    if (!poll || poll.closesAt.getTime() <= Date.now()) {
      throw new ValidationError("This poll has closed", "poll.closed");
    }
    await tx.delete(pollVotes).where(and(eq(pollVotes.artifactId, artifactId), eq(pollVotes.userId, userId)));
    if (chosen.length > 0) {
      await tx.insert(pollVotes).values(chosen.map((option) => ({ orgId, artifactId, userId, option })));
    }
  });
  const poll = await loadPollView(deps.db, orgId, artifactId, a.channelId);
  await publishChannelEvent(deps.pubsub, { type: "poll.updated", channelId: a.channelId, poll });
  if (new Set(poll.votes.map((v) => v.userId)).size >= poll.people) {
    return (await closePoll(deps, orgId, artifactId)) ?? poll;
  }
  return poll;
}

/** How a closed poll came out, as the agent reads it. */
async function resultText(
  db: Database,
  content: { question: string; options: string[] },
  poll: PollView,
): Promise<string> {
  const ids = [...new Set(poll.votes.map((v) => v.userId))];
  const people = ids.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids))
    : [];
  const nameOf = (id: string) => people.find((p) => p.id === id)?.name ?? "someone";
  const lines = content.options.map((label, i) => {
    const who = poll.votes.filter((v) => v.option === i).map((v) => nameOf(v.userId));
    return `- ${label}: ${who.length}${who.length ? ` (${who.join(", ")})` : ""}`;
  });
  return `"${content.question}"\n${lines.join("\n")}\n${ids.length} of ${poll.people} people answered.`;
}

/**
 * Closes a poll once: its time came (`POLL_CLOSE_JOB`) or the last person voted. The agent that started it hears the
 * result. Returns null when it had already closed or is gone.
 */
export async function closePoll(deps: ArtifactDeps, orgId: string, artifactId: string): Promise<PollView | null> {
  const [closed] = await deps.db
    .update(polls)
    .set({ closedAt: new Date() })
    .where(and(eq(polls.artifactId, artifactId), eq(polls.orgId, orgId), isNull(polls.closedAt)))
    .returning();
  if (!closed) return null;
  // Not read as the agent: it may be out of the channel by now, and the poll closes all the same.
  const a = await artifactContent(deps, orgId, artifactId);
  if (a?.content.kind !== "poll" || !a.channelId) return null;
  const poll = await loadPollView(deps.db, orgId, artifactId, a.channelId);
  await publishChannelEvent(deps.pubsub, { type: "poll.updated", channelId: a.channelId, poll });
  const [run] = await deps.db
    .select()
    .from(agentRuns)
    .where(and(eq(agentRuns.orgId, orgId), eq(agentRuns.id, closed.runId)));
  if (!run) return poll;
  const notice: Notice = {
    kind: "poll_result",
    from: "Your poll",
    text: await resultText(deps.db, a.content, poll),
    refs: { artifactId, runId: run.id },
  };
  const delivered = await deps.db.transaction((tx) => deliverNoticeToRun(tx, run, notice));
  await publishDelivery(deps.pubsub, delivered).catch(() => {});
  return poll;
}

type ReplyDeps = ArtifactDeps & { pubsub: PubSub; judge?: Judge; talker?: Talker };

/**
 * What a person sent back from a block: their own message to the agent that made it, in the block's place. The apps
 * show this exact text beside the button, outside the block: the block proposes, the person sends.
 */
export async function replyToBlock(
  deps: ReplyDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: { text: string; clientId?: string | null } & AnsweredFrom,
): Promise<MessageView> {
  const a = await getArtifact(deps, { type: "person", userId }, orgId, artifactId);
  if (a.kind !== "block" || !a.channelId) throw new NotFoundError("Block not found");
  const text = input.text.trim();
  if (!text) throw new ValidationError("Nothing to send");
  if (text.length > BLOCK_REPLY_CHARS) throw new ValidationError("That is too long to send");
  const meta = { blockReply: { id: a.id, title: a.title }, ...input.meta };
  return replyAsPerson(deps, userId, orgId, a, text, { meta, clientId: input.clientId, origin: input.origin });
}

/**
 * Where a card was answered from, when not in our apps: `meta.via`, and with it whose words that makes the answer
 * (`appWordsMeta`).
 */
interface AnsweredFrom {
  origin?: "mcp";
  meta?: Record<string, unknown>;
}

/** The person's own message to the agent that made `a`, where `a` is: in a channel it names the agent. */
async function replyAsPerson(
  deps: ReplyDeps,
  userId: string,
  orgId: string,
  a: { id: string; channelId: string | null; threadId: string | null; createdBy: { type: string; id: string } },
  text: string,
  message: Omit<Parameters<typeof postPersonMessage>[4], "body" | "threadId">,
): Promise<MessageView> {
  if (!a.channelId) throw new NotFoundError("Not in a conversation");
  const byAgent = a.createdBy.type === "agent" && UUID.test(a.createdBy.id);
  const [where] = await deps.db
    .select({ kind: channels.kind, handle: agents.handle })
    .from(channels)
    .leftJoin(agents, byAgent ? and(eq(agents.orgId, orgId), eq(agents.id, a.createdBy.id)) : sql`false`)
    .where(and(eq(channels.id, a.channelId), eq(channels.orgId, orgId)));
  // Other agents may be in the channel: the answer goes to the one that asked.
  const body = where?.handle && where.kind !== "dm" ? `@${where.handle} ${text}` : text;
  let threadId = a.threadId;
  // Older work created a separate updates thread, then attached its cards to a report in the main timeline.
  // Repair that specific mismatch at click time only when the original, visible report carries this exact card.
  // A card sent in a real thread (or shared somewhere else) keeps its original audience.
  if (threadId && byAgent) {
    const w = schema.agentWorks;
    const [report] = await deps.db
      .select({ id: messages.id })
      .from(w)
      .innerJoin(messages, and(eq(messages.orgId, w.orgId), eq(messages.id, w.resultMessageId)))
      .where(
        and(
          eq(w.orgId, orgId),
          eq(w.channelId, a.channelId),
          eq(w.agentId, a.createdBy.id),
          eq(w.anchorMessageId, threadId),
          eq(w.ownThread, true),
          isNull(w.homeThreadId),
          eq(messages.channelId, a.channelId),
          eq(messages.authorAgentId, w.agentId),
          isNull(messages.threadId),
          isNull(messages.deletedAt),
          sql`not (${messages.meta} ? 'confidential') and ${messages.meta}->'workEnd'->>'id' = ${w.id}::text
          and ${messages.meta}->'artifacts' @> ${JSON.stringify([{ id: a.id }])}::jsonb`,
        ),
      );
    if (report) threadId = null;
  }
  return postPersonMessage(deps, userId, orgId, a.channelId, { ...message, body, threadId });
}

/**
 * A choice card's answer as the apps draw it (`choices.updated`); its questions are the artifact's content. A pick past
 * a question's last option is "Outra resposta": what was written is in `others`, at that question's place.
 */
export interface ChoicesView {
  id: string;
  answer: {
    userId: string;
    picks: number[];
    messageId: string | null;
    at: string;
    others?: (string | null)[];
  } | null;
}

/**
 * A claim whose message was never posted (the process died between the two steps) stops holding the card after this:
 * the card opens again. Posting can wait on the judge, so it is far longer than a post takes.
 */
const UNPOSTED_CLAIM_MS = 5 * 60_000;
const unposted = (artifactId: string) =>
  and(
    eq(choiceAnswers.artifactId, artifactId),
    isNull(choiceAnswers.messageId),
    lt(choiceAnswers.createdAt, new Date(Date.now() - UNPOSTED_CLAIM_MS)),
  );

/** The written answers a reply carries (`meta.choiceReply.others`), the person's message being where they live. */
async function writtenAnswers(db: Database, orgId: string, messageId: string) {
  const [row] = await db
    .select({ meta: messages.meta })
    .from(messages)
    .where(and(eq(messages.orgId, orgId), eq(messages.id, messageId)))
    .limit(1);
  const others = (row?.meta.choiceReply as { others?: unknown } | undefined)?.others;
  return Array.isArray(others) && others.every((o) => o === null || typeof o === "string")
    ? (others as (string | null)[])
    : undefined;
}

async function loadChoicesView(db: Database, orgId: string, artifactId: string): Promise<ChoicesView> {
  const [row] = await db
    .select()
    .from(choiceAnswers)
    .where(and(eq(choiceAnswers.artifactId, artifactId), eq(choiceAnswers.orgId, orgId)));
  const lost = row && !row.messageId && row.createdAt.getTime() < Date.now() - UNPOSTED_CLAIM_MS;
  if (!row || lost) return { id: artifactId, answer: null };
  const others = row.messageId ? await writtenAnswers(db, orgId, row.messageId) : undefined;
  return {
    id: artifactId,
    answer: {
      userId: row.userId,
      picks: row.picks,
      messageId: row.messageId,
      at: row.createdAt.toISOString(),
      ...(others ? { others } : {}),
    },
  };
}

/** A choice card and its answer, for someone who can see its conversation. */
export async function getChoices(deps: ArtifactDeps, userId: string, orgId: string, artifactId: string) {
  const a = await getArtifact(deps, { type: "person", userId }, orgId, artifactId);
  if (a.kind !== "choices") throw new NotFoundError("Choice card not found");
  return loadChoicesView(deps.db, orgId, artifactId);
}

/**
 * What the agent reads as the person's reply: each question with its pick, or what they wrote instead, one per line.
 * The question is always there: the agent's own history shows its reply text, not the card it sent.
 */
export function choiceReplyText(
  questions: ChoiceQuestion[],
  picks: number[],
  others: readonly (string | null | undefined)[] = [],
): string {
  return choiceReplyAnswers(questions, picks, others)
    .map((a) => `${a.question} ${a.answer}`)
    .join("\n");
}

/** Each question with its pick or what was written: the reply's lines, kept apart for the app to draw (`meta.choiceReply.answers`). */
function choiceReplyAnswers(
  questions: ChoiceQuestion[],
  picks: number[],
  others: readonly (string | null | undefined)[],
): { question: string; answer: string }[] {
  return questions.map((q, i) => ({
    question: q.question,
    answer: others[i] ?? q.options[picks[i] as number]?.label ?? "",
  }));
}

/** Refuses who the card's agent doesn't answer: their pick would spend the card with nothing coming of it. */
async function requireAnswered(db: Database, userId: string, orgId: string, a: ArtifactDetailView) {
  if (a.createdBy.type !== "agent" || !a.channelId) return;
  const agent = await getAgent(db, orgId, a.createdBy.id);
  const { membership } = await requireChannelAccess(db, userId, orgId, a.channelId);
  if (agent && !canTalkTo(agent, userId, speakerOf(membership)))
    throw await audienceError(db, agent, userId, a.channelId);
}

/**
 * The routine's message a card is on, if it is a routine's (`hand_off`'s `choices`). `quote`: its id once others came
 * after it there, for the answer to say which report it is about: each run may leave a card with the same question.
 */
async function reportOfCard(db: Database, orgId: string, artifactId: string) {
  const [report] = await db
    .select({
      id: messages.id,
      channelId: messages.channelId,
      threadId: messages.threadId,
      createdAt: messages.createdAt,
      deletedAt: messages.deletedAt,
      outside: sql<boolean>`coalesce(${messages.meta}->>'readOutside' = 'true', false)`,
    })
    .from(artifactVersions)
    .innerJoin(routineRuns, eq(routineRuns.agentRunId, artifactVersions.runId))
    .innerJoin(messages, and(eq(messages.orgId, orgId), eq(messages.id, routineRuns.messageId)))
    .where(
      and(
        eq(artifactVersions.artifactId, artifactId),
        eq(routineRuns.orgId, orgId),
        sql`${messages.meta}->'artifacts' @> ${JSON.stringify([{ id: artifactId }])}::jsonb`,
      ),
    )
    .limit(1);
  if (!report) return null;
  const [later] = report.deletedAt
    ? []
    : await db
        .select({ id: messages.id })
        .from(messages)
        .where(
          and(
            eq(messages.orgId, orgId),
            eq(messages.channelId, report.channelId),
            report.threadId ? eq(messages.threadId, report.threadId) : isNull(messages.threadId),
            isNull(messages.deletedAt),
            gt(messages.createdAt, report.createdAt),
          ),
        )
        .limit(1);
  return { quote: later ? report.id : null, outside: report.outside };
}

/** Whether the run that wrote a card had read outside: its questions may repeat what it read. */
async function cardReadOutside(db: Database, orgId: string, artifactId: string) {
  const [made] = await db
    .select({ runId: artifactVersions.runId })
    .from(artifactVersions)
    .where(and(eq(artifactVersions.orgId, orgId), eq(artifactVersions.artifactId, artifactId)))
    .limit(1);
  return made?.runId ? runReadOutsideById(db, orgId, made.runId) : false;
}

/**
 * A person picks on a choice card (ADR 0124): one option per question, or a written answer ("Outra resposta": the
 * pick past its last option, the text in `others` at its place), once, the first answer in. It goes to the agent as
 * that person's own message (`meta.choiceReply`, which keeps what was written), and the card shows the answer to
 * everyone. Only the answers are the person's words, never the questions (`ownBody`). Any answer on a routine's card
 * keeps its report's outside mark (`meta.readOutside`): it decides, but nothing in the message is their own words.
 */
export async function answerChoices(
  deps: ReplyDeps,
  userId: string,
  orgId: string,
  artifactId: string,
  input: {
    picks: number[];
    others?: (string | null)[] | null;
    clientId?: string | null;
  } & AnsweredFrom,
): Promise<{ choices: ChoicesView; message: MessageView }> {
  const a = await getArtifact(deps, { type: "person", userId }, orgId, artifactId);
  if (a.kind !== "choices" || a.content.kind !== "choices" || !a.channelId)
    throw new NotFoundError("Choice card not found");
  const { questions } = a.content;
  const picks = input.picks;
  const others = questions.map((q, i) => (picks[i] === q.options.length ? (input.others?.[i]?.trim() ?? "") : null));
  const fits = (p: number, i: number) => {
    const q = questions[i];
    if (!q || !Number.isInteger(p)) return false;
    const written = others[i];
    if (written === null || written === undefined) return Boolean(q.options[p]);
    return written.length > 0 && written.length <= MAX_MESSAGE_LENGTH;
  };
  if (picks.length !== questions.length || !picks.every(fits))
    throw new ValidationError("Pick an option or write an answer for each question");
  const wrote = others.some((o) => o !== null);
  // On a card the agent already went on with, its own recommendation picked asks for nothing to redo: no new run.
  const confirms =
    a.content.goOn === true && !wrote && questions.every((q, i) => q.options[picks[i] as number]?.recommended);
  await deps.db.delete(choiceAnswers).where(unposted(artifactId));
  const [claimed] = await deps.db
    .insert(choiceAnswers)
    .values({ artifactId, orgId, userId, picks })
    .onConflictDoNothing()
    .returning({ artifactId: choiceAnswers.artifactId });
  if (!claimed) throw new ConflictError("This card was already answered", "choices.answered");
  const post = async () => {
    await requireAnswered(deps.db, userId, orgId, a);
    const report = await reportOfCard(deps.db, orgId, artifactId);
    const outside = report ? report.outside : await cardReadOutside(deps.db, orgId, artifactId);
    return replyAsPerson(deps, userId, orgId, a, choiceReplyText(questions, picks, others), {
      meta: {
        choiceReply: {
          id: a.id,
          title: a.title,
          answers: choiceReplyAnswers(questions, picks, others),
          ...(wrote ? { others } : {}),
          ...(outside ? { outside } : {}),
        },
        ...input.meta,
        ...(report && outside ? { readOutside: true } : {}),
      },
      clientId: input.clientId,
      origin: input.origin,
      quiet: confirms,
      replyTo: report?.quote,
    });
  };
  const message = await post().catch(async (error: unknown) => {
    // Not sent: the card stays open for another try.
    await deps.db.delete(choiceAnswers).where(eq(choiceAnswers.artifactId, artifactId));
    throw error;
  });
  await deps.db.update(choiceAnswers).set({ messageId: message.id }).where(eq(choiceAnswers.artifactId, artifactId));
  const choices = await loadChoicesView(deps.db, orgId, artifactId);
  await publishChannelEvent(deps.pubsub, { type: "choices.updated", channelId: a.channelId, choices });
  return { choices, message };
}

/**
 * Choices need someone to pick: a run a person is behind, where people read (ADR 0124). `behind`: who is, when the
 * caller knows.
 */
export async function someoneAnswers(ctx: ToolContext, behind?: Promise<RunAuthority | null>) {
  if (ctx.background || !ctx.runId) return false;
  const channel = await getChannelCached(ctx.db, ctx.orgId, ctx.channelId);
  if (!channel || isAgentOnlyDm(channel)) return false;
  return (await (behind ?? runAuthorityById(ctx.db, ctx.orgId, ctx.runId)))?.kind === "person";
}

/** What a choice card holds, as a model fills it (`ask_choices`, and `hand_off`'s `choices`). */
export const CHOICES_PROPERTIES = {
  title: { type: "string", minLength: 1, maxLength: 120, description: "A few words: what is being decided" },
  questions: {
    type: "array",
    minItems: 1,
    maxItems: 5,
    items: {
      type: "object",
      properties: {
        question: { type: "string", minLength: 1, maxLength: 300 },
        options: {
          type: "array",
          minItems: 2,
          maxItems: 6,
          items: {
            type: "object",
            properties: {
              label: { type: "string", minLength: 1, maxLength: 120 },
              description: { type: "string", maxLength: 200, description: "One short line, when it helps" },
              recommended: { type: "boolean", description: "Your pick, one per question at most" },
            },
            required: ["label"],
            additionalProperties: false,
          },
        },
      },
      required: ["question", "options"],
      additionalProperties: false,
    },
  },
} as const;

/**
 * `show_block` and `start_poll`: no scope, like `react` and `ask_user`, because they only speak in the agent's own
 * conversation and touch nothing outside it (ADR 0109). `tools/run-policy.ts` lists them as `HERE`.
 */
export function createBlockToolSource(deps: ArtifactDeps): ToolSource {
  const showBlock: ToolDefinition = {
    name: SHOW_BLOCK_TOOL,
    // The manual comes on first use (a call without html), not in every request (token-trim B2).
    description:
      "Show a live block in your reply: a small interactive thing the person uses now (a what-if simulator, options to see side by side, a filterable view, a short form); what they pick comes back to you. Use it on your own whenever using something beats reading about it; nobody needs to ask for one, and it needs no approval: the app draws it from your description and it can't reach anything. Reports and documents are files; a question with plain choices is ask_choices. Call it first with only `title` to get the manual (the parts and formulas a block is described with), then with `spec`. To change a block you showed, send its block_id.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string", minLength: 1, maxLength: 200, description: "What it is, in the person's language" },
        subtitle: { type: "string", maxLength: 120, description: "A short line: where the data comes from and when" },
        spec: { type: "object", description: "The block: data, state, compute, parts and send (see the manual)" },
        html: {
          type: "string",
          description: "Only when no part can show it: your own page, which runs only when a person presses it",
        },
        block_id: { type: "string", minLength: 36, maxLength: 36, description: "A block of yours to replace" },
      },
      required: ["title"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Show ${str(input.title)}` }),
    async execute(input, ctx) {
      const spec = input.spec;
      const html = str(input.html);
      const hasSpec = spec !== undefined && spec !== null;
      if (!hasSpec && !html.trim()) return { content: BLOCK_MANUAL };
      try {
        const actor = actorOf(ctx);
        const title = str(input.title);
        const subtitle = str(input.subtitle).trim() || undefined;
        const blockId = str(input.block_id);
        // In a confidential thread (ADR 0190) only a block of that thread is replaced: one shown anywhere else is
        // read, indexed and kept outside it.
        if (blockId && ctx.confidential && !(await shownInRunThread(deps.db, ctx, blockId))) {
          return confidentialRefusal();
        }
        // A spec when there is one: a page runs only on a click, so the parts win when the agent sent both.
        const content: Extract<ArtifactContent, { kind: "block" }> = hasSpec
          ? { kind: "block", spec: spec as BlockSpec, subtitle }
          : { kind: "block", html, subtitle };
        const a = blockId
          ? await updateArtifact(deps, actor, ctx.orgId, blockId, { content, note: "updated", title })
          : await createConversationArtifact(deps, actor, ctx.orgId, { title, content });
        return {
          content: `Showing "${a.title}" in your reply as block ${a.id}. Write a line or two around it, and don't repeat what it shows.`,
          data: { artifact: { id: a.id, version: a.version, title: a.title } },
        };
      } catch (error) {
        return failed(error);
      }
    },
  };

  const startPoll: ToolDefinition = {
    name: START_POLL_TOOL,
    description:
      "Start a vote among the people in this conversation: they mark options, everyone sees the votes come in, and the result reaches you when it closes (at closes_in_hours, or as soon as everyone has voted). Use it when a group has to decide; for one person's choice use ask_user or a block.",
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", minLength: 1, maxLength: 200 },
        options: { type: "array", items: { type: "string", minLength: 1, maxLength: 120 }, minItems: 2, maxItems: 8 },
        multiple: { type: "boolean", description: "Each person may mark more than one" },
        closes_in_hours: {
          type: "number",
          minimum: 1,
          maximum: MAX_POLL_HOURS,
          description: `Default ${DEFAULT_POLL_HOURS}`,
        },
      },
      required: ["question", "options"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Start a vote: ${cutText(str(input.question), 60)}` }),
    async execute(input, ctx) {
      try {
        const hours = typeof input.closes_in_hours === "number" ? input.closes_in_hours : DEFAULT_POLL_HOURS;
        const closesAt = new Date(Date.now() + Math.min(MAX_POLL_HOURS, Math.max(1, hours)) * 3600_000);
        const question = str(input.question);
        const a = await createConversationArtifact(deps, actorOf(ctx), ctx.orgId, {
          title: question,
          content: {
            kind: "poll",
            question,
            options: (input.options as string[]) ?? [],
            multiple: input.multiple === true,
          },
        });
        await deps.db.transaction(async (tx) => {
          await tx.insert(polls).values({ artifactId: a.id, orgId: ctx.orgId, runId: ctx.runId, closesAt });
          await enqueue(tx, {
            orgId: ctx.orgId,
            kind: POLL_CLOSE_JOB,
            payload: { artifactId: a.id },
            dedupeKey: `${POLL_CLOSE_JOB}:${a.id}`,
            runAt: closesAt,
          });
        });
        return {
          content: `The vote is in your reply. It closes on ${closesAt.toISOString()} or when everyone has voted, and you'll hear the result then. Say in a line what you're asking and end your turn.`,
          data: { artifact: { id: a.id, version: a.version, title: a.title, waitsForVotes: true } },
        };
      } catch (error) {
        return failed(error);
      }
    },
  };

  const askChoices: ToolDefinition = {
    name: ASK_CHOICES_TOOL,
    description:
      'Ask the person to pick between a few clear options, as a one-click card (options numbered 1, 2, 3…), instead of writing "you have two options: 1… 2…" in your reply. Use it for a short decision between options you can name: which way to go, which fix, now or later. Several related decisions can go in one card (questions, up to 5), each taking a written answer too: never add an "Other" option. Never for an open question, a secret (request_secret) or an approval of a sensitive action (that action asks by itself). To approve a plan, text or file you made: post it whole first or send the file; the card never stands in for it. Their pick or written answer reaches you as their next message. To stop mid-work for an answer, use ask_user instead. After calling, write at most one short line around it and end your turn (go_on: go on instead): don\'t repeat the options in your text.',
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        ...CHOICES_PROPERTIES,
        go_on: {
          type: "boolean",
          description: "Build the recommended now; another pick redoes it",
        },
      },
      required: ["title", "questions"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `Ask: ${cutText(str(input.title), 60)}` }),
    async execute(input, ctx) {
      try {
        const a = await createConversationArtifact(deps, actorOf(ctx), ctx.orgId, {
          title: str(input.title).trim(),
          content: {
            kind: "choices",
            questions: (input.questions as ChoiceQuestion[]) ?? [],
            ...(input.go_on === true ? { goOn: true } : {}),
          },
        });
        const goOn = a.content.kind === "choices" && a.content.goOn;
        return {
          content: goOn
            ? "The card is in your reply, your recommendation marked as what you went with. Go on with it now, in this turn, and say in one line that another pick redoes it. A different pick reaches you as their next message: redo the work from there."
            : // What it wrote before this call is narration, never in the message: with work done, a reply about the card
              // alone leaves the person not knowing of it.
              "The card is in your reply. Their pick reaches you as their next message: write that reply now and end your turn. They haven't seen anything you wrote before this card. If you did something for them in this turn, the reply tells all of it, as it would without the card, then at most one line about the card. If you did nothing yet, one short line is enough.",
          data: {
            artifact: { id: a.id, version: a.version, title: a.title, ...(goOn ? {} : { waitsForChoice: true }) },
          },
        };
      } catch (error) {
        return failed(error);
      }
    },
  };

  // A run that lists every tool has it whoever is behind the run, and is told why it can't use it when nobody can pick.
  const choices: ToolDefinition = {
    ...askChoices,
    async execute(input, ctx) {
      if (!(await someoneAnswers(ctx))) {
        return {
          content:
            "Nobody can pick on a card in this run (a routine's work, or a conversation between agents): decide within your permissions and say what you chose, or write the options in your answer.",
          isError: true,
        };
      }
      return askChoices.execute(input, ctx);
    },
  };

  return {
    name: "blocks",
    tools: async (ctx, run) =>
      listsEveryTool(ctx)
        ? [showBlock, startPoll, choices]
        : // A block or a poll in a conversation between agents would show to nobody.
          ctx.runId && (await inAgentOnlyDm(ctx))
          ? []
          : [showBlock, startPoll, ...((await someoneAnswers(ctx, run?.authority)) ? [askChoices] : [])],
  };
}

/** What the apps draw as a card in the conversation rather than a file's tile: its height depends on what it holds. */
const CARD_KINDS = ["block", "poll", "choices"] as const;
/** The most cards one page brings: a page of messages carries a few. */
const MAX_PAGE_CARDS = 40;
/** The most attached files (pictures, PDFs…) one page brings the details of, the newest first. */
const MAX_PAGE_FILES = 40;
/** The most approval cards one page brings, the newest first. */
const MAX_PAGE_APPROVALS = 40;

export interface MessageCards {
  artifacts: ArtifactDetailView[];
  polls: PollView[];
  choices: ChoicesView[];
  blocks: BlockStateView[];
  /** The approvals the messages' cards ask for (`meta.approvalId`), as `getApproval` gives each. */
  approvals: ApprovalView[];
}

/**
 * What a page of messages needs to draw its cards whole on the first paint (`include=cards`, one round trip): each
 * live block, vote and question card the messages carry (`meta.artifacts`), at the version they show, with the
 * block's state, the vote's marks and the card's answer; the details of the files they attach (a picture's tile, a
 * PDF's line), the newest first; and the approvals their cards ask for (`meta.approvalId`). Each file as its own
 * read gives it, each approval as `getApproval` does: the apps keep them where those reads go, so a conversation's
 * files and approvals cost no request each. One the person can't read is left out: its card asks for it and says so,
 * as before.
 */
export async function messageCards(
  deps: ArtifactDeps,
  userId: string,
  orgId: string,
  messages: { meta?: Record<string, unknown> | null }[],
): Promise<MessageCards> {
  const shown = new Map<string, { id: string; version?: number }>();
  const approvalIds: string[] = [];
  // The newest first: past a page's bounds, the messages a conversation opens on keep theirs.
  for (const m of [...messages].reverse()) {
    const approvalId = m.meta?.approvalId;
    if (typeof approvalId === "string" && UUID.test(approvalId) && !approvalIds.includes(approvalId))
      approvalIds.push(approvalId);
    const refs = m.meta?.artifacts;
    if (!Array.isArray(refs)) continue;
    for (const r of refs as { id?: unknown; version?: unknown; deleted?: unknown }[]) {
      if (typeof r?.id !== "string" || !UUID.test(r.id) || r.deleted === true) continue;
      const version = typeof r.version === "number" ? r.version : undefined;
      shown.set(`${r.id}@${version ?? ""}`, { id: r.id, version });
    }
  }
  const out: MessageCards = { artifacts: [], polls: [], choices: [], blocks: [], approvals: [] };
  const approvalsRead =
    approvalIds.length > 0
      ? listApprovals(deps.db, userId, orgId, { ids: approvalIds.slice(0, MAX_PAGE_APPROVALS) }).catch((err) => {
          // Not for this person: each card asks for its own and says so.
          if (err instanceof NotFoundError || err instanceof ForbiddenError) return [];
          throw err;
        })
      : Promise.resolve([]);
  if (shown.size === 0) {
    out.approvals = await approvalsRead;
    return out;
  }
  const rows = await deps.db
    .select({ id: schema.artifacts.id, kind: schema.artifacts.kind })
    .from(schema.artifacts)
    .where(
      and(
        eq(schema.artifacts.orgId, orgId),
        inArray(schema.artifacts.id, [...new Set([...shown.values()].map((r) => r.id))]),
        inArray(schema.artifacts.kind, [...CARD_KINDS, "file"]),
      ),
    );
  const kinds = new Map(rows.map((r) => [r.id, r.kind]));
  const refs = [...shown.values()];
  const cards = refs.filter((r) => CARD_KINDS.includes(kinds.get(r.id) as (typeof CARD_KINDS)[number]));
  const files = refs.filter((r) => kinds.get(r.id) === "file").slice(0, MAX_PAGE_FILES);
  const batchRefs = [...cards.slice(0, MAX_PAGE_CARDS), ...files];
  const [approvalViews, loadedArtifacts] = await Promise.all([
    approvalsRead,
    getArtifactsBatch(deps, userId, orgId, batchRefs),
  ]);
  out.artifacts = loadedArtifacts;
  out.approvals = approvalViews;
  const interactive = loadedArtifacts.filter((a) => a.kind === "poll" || a.kind === "choices" || a.kind === "block");
  if (interactive.length > 0) {
    await Promise.all(
      interactive.map(async (a) => {
        try {
          if (a.kind === "poll") out.polls.push(await getPoll(deps, userId, orgId, a.id));
          else if (a.kind === "choices") out.choices.push(await getChoices(deps, userId, orgId, a.id));
          else if (a.kind === "block") out.blocks.push(await getBlockState(deps, userId, orgId, a.id, a.shownVersion));
        } catch (err) {
          if (!(err instanceof NotFoundError || err instanceof ForbiddenError)) throw err;
        }
      }),
    );
  }
  return out;
}
