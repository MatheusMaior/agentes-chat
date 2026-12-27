import type { PubSub } from "@agenteschat/adapters";
import { and, count, desc, eq, isNotNull, isNull, or, schema, sql } from "@agenteschat/db";
import { type ArtifactDeps, shareArtifact } from "./artifacts";
import { recordAudit } from "./audit";
import { channelNameIs, typedChannelName } from "./channels";
import { answersAgentsOnly, answersQuestion, askerSpeaksIn } from "./consultations";
import { addAgentReaction, isValidReaction, normalizeReaction } from "./context/feedback";
import { openPersonAgentDm } from "./dms";
import { publishMessageCreated } from "./events";
import { cutText, firstName, looseName } from "./format";
import { talkFileOfRoot } from "./live/conversation";
import type { GifMedia } from "./media";
import type { AgentGifPoster } from "./media-tools";
import { describeMessages, messageIdOf, messageLink } from "./message-links";
import {
  insertMessage,
  isThreadArchived,
  messageView,
  unreachedAgents,
  unreachedNote,
  unreachedPeople,
} from "./messages";
import { enqueue } from "./outbox";
import { runReadOutsideById } from "./outside";
import { readThreadOf } from "./outsider";
import { actingRoutineOfCall, personBehindCall, triggerPerson } from "./requester";
import { isRightHandId } from "./right-hand";
import { isHiddenRoomKey } from "./routine-brief";
import { personCanPost } from "./routine-state";
import type { ArtifactLink } from "./run-tools";
import { replyThreadOf } from "./runs";
import { accountInUse } from "./standing";
import { surfaceOn } from "./surfaces/config";
import {
  planSurfaceRelay,
  queueSurfaceRelay,
  RELAY_PER_PAIR_DAY,
  RELAY_PER_RECIPIENT_DAY,
  RELAY_PER_REQUESTER_DAY,
  type RelayOutcome,
  type RelayPlan,
  relayLine,
  relayOutcome,
} from "./surfaces/relay";
import type { ToolContext, ToolDefinition, ToolOutput, ToolSource } from "./tools/types";
import { withWikiLinks } from "./wiki-links";
import { movableRun, moveRun } from "./works";
import { inWorkspaceWords } from "./workspace-mode";

export const POST_MESSAGE_TOOL = "post_message";
export const SEND_DM_TOOL = "send_dm";
/** DMs one run may send: enough to tell a few people, never a mailing. */
const MAX_DMS_PER_RUN = 5;
export const REACT_TOOL = "react";
const MAX_FILES = 10;

const str = (v: unknown) => (typeof v === "string" ? v : "");
const failed = (error: unknown): ToolOutput => ({
  content: `Failed: ${error instanceof Error ? error.message : String(error)}`,
  isError: true,
});

/** A run consulted for someone outside its agent's audience answers the agent that asked, nowhere else. */
const AGENTS_ONLY =
  "You were consulted by another agent for someone who doesn't talk to you directly: answer that agent with what you found (it passes it on), never them or anyone else from here.";

/**
 * Why a message the agent sends elsewhere was sent: the message that asked (`fromMessageId`, in its thread
 * `fromThreadId`), so the agent's later runs there can quote it and link to it (`originNotes` in context.ts), and the
 * person who asked (`byUserId`), whom the apps name on it ("on behalf of …") so a reader never takes it for the agent's own
 * words to them. What they said stays where they said it.
 */
export const dmOrigin = (
  ctx: Pick<ToolContext, "channelId" | "triggerMessageId" | "threadRootId">,
  byUserId: string | null,
) => ({
  fromChannelId: ctx.channelId,
  fromMessageId: ctx.triggerMessageId,
  fromThreadId: ctx.threadRootId,
  ...(byUserId ? { byUserId } : {}),
});

/** How long `send_dm` waits for the outside chat's service to take a relay: it polls about once a second. */
const RELAY_WAIT_MS = 15_000;

/** What `send_dm` tells the agent became of `outside_chat`, so it tells the person who asked the truth. */
function relayNote(name: string, relay: RelayPlan | null, outcome: RelayOutcome | null): string {
  const chat = `${name}'s ${surfaceOn()?.name ?? "outside"} chat`;
  if (!relay)
    return ` It went only to the app: only a person's own words to the workspace's assistant can send it to ${chat}.`;
  if ("refused" in relay) {
    if (relay.refused === "unlinked") return ` ${name} has no linked chat you may reach, so it is only in the app.`;
    if (relay.refused === "requester")
      return ` It went only to the app: the person who asked may not post in this workspace, so it can't go to ${chat}.`;
    const limit = {
      pair_limit: `${RELAY_PER_PAIR_DAY} a day from the same person`,
      recipient_limit: `${RELAY_PER_RECIPIENT_DAY} a day for each person`,
      requester_limit: `${RELAY_PER_REQUESTER_DAY} a day from the same person to everyone`,
    }[relay.refused];
    return ` Not sent to ${chat}: the limit there (${limit}) is reached, so it is only in the app.`;
  }
  if (outcome === "sent") return ` It also went to ${chat}, as the message or as a notice there to open it.`;
  if (outcome === "unsent") return ` ${chat} could not take it now, so it is only in the app.`;
  return ` It is on its way to ${chat}: if it can't go, it stays in the app.`;
}

/**
 * Whether the person behind the call asked for the relay in their own words (`triggerPerson`): never a token's, an AI
 * app's, a forwarded or another agent's message. After the run read a page or an email, the message that asked must
 * name the outside chat and the teammate (`to`), so a line in what it read can't be what sent it there.
 */
async function relayAsked(
  ctx: ToolContext,
  requester: string,
  readOutside: boolean,
  to: { name: string; handle: string | null; email: string },
): Promise<boolean> {
  const surface = surfaceOn();
  const asked = surface ? await triggerPerson(ctx) : null;
  if (!surface || asked?.id !== requester) return false;
  return !readOutside || (textNames(asked.body, [surface.name]) && textNames(asked.body, personNames(to)));
}

/** `send_dm` as the right hand reads it while the server bridges an outside chat: it may reach the teammate there. */
const withOutsideChat = (tool: ToolDefinition, surface: string): ToolDefinition => ({
  ...tool,
  inputSchema: {
    ...tool.inputSchema,
    properties: {
      ...(tool.inputSchema.properties as Record<string, unknown>),
      outside_chat: {
        type: "boolean",
        description: `true only when the person asked in so many words to reach them on ${surface} ("send it to her ${surface}"): it also goes to their linked ${surface} chat, under a line in their language saying who asked, so write only what to say. Never from habit or a guess. The result says where it went: tell the person exactly that.`,
      },
    },
  },
});

/** Posting where the run already is: a reply. */
const SAME_CONVERSATION = "That is this conversation: just reply.";
/** `move_here` refused where a channel replies in threads (ADR 0214): the run's own, or the one it would move to. */
const threadsOnlyText = (own: boolean, channel: string) =>
  `${own ? "Agents reply in threads here: this work stays in the thread under the message that asked you" : `Agents reply in threads in #${channel}: no work moves to its top level`}. Post without \`move_here\`.`;

/**
 * A run answering another agent, asked to post where that agent speaks (`askerSpeaksIn`): the agent that asked
 * delivers its work there, so a post of its own would repeat it, and at the channel's top level even when the
 * person asked in a thread. The agents' conversation already says so ("Don't also answer where … asked").
 */
const askerSpeaksThere = (channel: string) =>
  `#${channel} is where the agent that asked you answers, with what you give it: put what you made in your answer (each file's artifact id) and post nothing there yourself.`;

/** `post_message`'s and `send_dm`'s GIF, listed only when the agent may send one (`AgentGifPoster.offered`). */
const GIF_PROPERTY = {
  type: "string",
  maxLength: 100,
  description: 'What the GIF shows, in English, 1 to 6 words (e.g. "good night moon cat").',
} as const;
const GIF_HELP =
  ' When someone (or the routine you run) asks for a GIF there, add one with `gif`: what it shows as a short search in English (e.g. "good night moon"), whatever language the conversation is in. It goes in the same message, with the text or alone. Never post a link to a GIF site instead.';

/**
 * The GIF `post_message` or `send_dm` posts for `search` in `channelId`, or what to tell the model when none goes: for a person's
 * request or a routine whose creator is still there (`routine`: its creator asked for its posts, ADR 0091 addendum
 * 2026-11-09), never for a run nobody asked for, with GIFs on for the agent, found the way `send_gif` finds one.
 * Looked up before anything is posted or copied, so a failed search leaves nothing behind.
 */
async function gifToPost(
  poster: AgentGifPoster | undefined,
  ctx: ToolContext,
  input: { search: unknown; requester: string | null; routine: boolean; channelId: string },
): Promise<{ gif: GifMedia } | { error: string }> {
  if (!input.requester && !input.routine) {
    return { error: "Only a person's request or a routine sends a GIF: send the text alone." };
  }
  const found = poster
    ? await poster.find(ctx, input.search, `${ctx.runId}:${input.channelId}`, {
        channelId: input.channelId,
        threadId: null,
      })
    : { none: "off" as const };
  if ("gif" in found) return found;
  switch (found.none) {
    case "off":
      return { error: "GIFs are off here: send the text alone, without `gif`." };
    case "empty":
      return { error: 'Say what the GIF shows in a few English words, e.g. "good night".' };
    case "down":
      return { error: "GIF search isn't answering right now: try again, or send it without `gif`." };
    case "not_found":
      return { error: `No GIF found for "${found.query}". Try other words in English, or send it without \`gif\`.` };
  }
}

/** For matching what someone typed against names: lower case, no accents, no leading @. */
export const plainName = (v: string) =>
  v
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim()
    .replace(/^@/, "");

/** Whether `text` names one of `names` as whole words, whatever the case, accents or punctuation around them. */
export function textNames(text: string, names: (string | null)[]): boolean {
  const spaced = (v: string) =>
    ` ${plainName(v)
      .replace(/[^\p{L}\p{N}_]+/gu, " ")
      .trim()} `;
  const words = spaced(text);
  return names.some((n) => n && spaced(n).trim() !== "" && words.includes(spaced(n)));
}

/** What a person is named by in a message: full name, first name, @handle, email. */
export const personNames = (p: { name: string; handle: string | null; email?: string }) => [
  p.name,
  p.name.split(/\s+/)[0] ?? "",
  p.handle,
  p.email ?? null,
];

/**
 * Who in the organization `who` names: their @handle, email, full name, or a first name. A first name nobody has as
 * written also finds its other spellings (`looseName`: "Deborah" finds "Débora"), then the first names it starts
 * (4 letters or more). Several: the agent asks which one. A blocked account or one waiting for its deletion is nobody, as for
 * `getMembership`; `includeBlocked` is for acting on their membership (removing them, changing their role).
 */
export async function findMember(
  ctx: Pick<ToolContext, "db" | "orgId">,
  who: string,
  options: { includeBlocked?: boolean } = {},
) {
  const people = await ctx.db
    .select({
      userId: schema.organizationMembers.userId,
      handle: schema.organizationMembers.handle,
      name: schema.users.name,
      email: schema.users.email,
    })
    .from(schema.organizationMembers)
    .innerJoin(schema.users, eq(schema.users.id, schema.organizationMembers.userId))
    .where(and(eq(schema.organizationMembers.orgId, ctx.orgId), options.includeBlocked ? undefined : accountInUse));
  const q = plainName(who);
  if (!q) return [];
  const exact = people.filter(
    (p) => (p.handle && plainName(p.handle) === q) || plainName(p.email) === q || plainName(p.name) === q,
  );
  if (exact.length > 0) return exact;
  const loose = looseName(q);
  if (q.includes(" ")) return people.filter((p) => looseName(p.name) === loose);
  const first = (p: { name: string }) => plainName(firstName(p.name));
  const named = people.filter((p) => first(p) === q);
  if (named.length > 0) return named;
  // An agent's name finds nobody by another spelling or a start: "Lodi" (an agent) never DMs "Lodiana".
  const agents = await ctx.db
    .select({ name: schema.agents.name, handle: schema.agents.handle })
    .from(schema.agents)
    .where(eq(schema.agents.orgId, ctx.orgId));
  if (agents.some((a) => plainName(a.handle) === q || plainName(firstName(a.name)) === q)) return [];
  const sounds = people.filter((p) => looseName(firstName(p.name)) === loose);
  if (sounds.length > 0 || q.length < 4) return sounds;
  return people.filter((p) => first(p).startsWith(q));
}

/** Refuses a run that already sent as many DMs as one may: its calls count, each by what it left written or itself. */
export async function dmsSpent(ctx: Pick<ToolContext, "db" | "orgId" | "runId">) {
  const { calls, messages } = schema;
  const [sent] = await ctx.db
    .select({ n: count() })
    .from(messages)
    .where(and(eq(messages.orgId, ctx.orgId), eq(messages.agentRunId, ctx.runId), sql`${messages.meta} ? 'agentDm'`));
  const [rung] = await ctx.db
    .select({ n: count() })
    .from(calls)
    .where(
      and(
        eq(calls.orgId, ctx.orgId),
        isNotNull(calls.agentRing),
        sql`${calls.agentRing}->>'runId' = ${ctx.runId}`,
        or(eq(calls.state, "live"), sql`${calls.agentRing} ? 'saidAt'`),
      ),
    );
  if ((sent?.n ?? 0) + (rung?.n ?? 0) < MAX_DMS_PER_RUN) return null;
  return { content: `You already sent ${MAX_DMS_PER_RUN} DMs in this turn, calls included.`, isError: true };
}

/** The one person `who` names, or what the agent is told: nobody is called that, or several are. */
export async function oneMember(ctx: Pick<ToolContext, "db" | "orgId">, who: string) {
  const matches = await findMember(ctx, who);
  const [to] = matches;
  if (!to) return { refused: { content: `No one called "${who}" in this organization.`, isError: true } };
  if (matches.length === 1) return { to };
  const names = matches.map((m) => (m.handle ? `${m.name} (@${m.handle})` : m.name)).join(", ");
  return { refused: { content: `Several people match: ${names}. Ask which one.`, isError: true } };
}

/** What `send_dm` does, as the model reads it. */
const SEND_DM_DESCRIPTION =
  'Send a direct message to a person in the organization, e.g. "avisa a Ana na DM". `person` is their name, @handle or email. It goes in your DM with them (they get a notification); say in the text who asked and why, in their language, unless they asked in a DM: then only what they told you to say. Attach files (a video, a PDF, an image, a document) with `artifact_ids`: from list_artifacts, files you made, or files attached in this conversation; a file from another DM goes as a copy. Never send only a file\'s name when the person should get the file. Only when someone asked you. If several people match, ask which one. Then reply here saying you sent it.';
/** `send_dm` as a personal workspace's agents read it (ADR 0159): the people here are the person and their family. */
const SEND_DM_PERSONAL = {
  [SEND_DM_TOOL]: SEND_DM_DESCRIPTION.replace(
    "Send a direct message to a person in the organization,",
    "Send a direct message to a person in this workspace (the person, or someone in their family),",
  ),
};

/**
 * `post_message`: "manda no #geral" from a DM. Posts a new message (with
 * files) in another channel, on behalf of the person who asked: they must be
 * in that channel, and the agent too unless it is public. With nobody behind
 * the run, the agent posts as itself, only where it is a member. Files are brought
 * the way `share_artifact` does it (the same file when it's visible there, a
 * copy from a DM or a private channel the person is in). The post is an
 * agent message like any reply (same run and hop, so mentions follow the hop
 * limit). `reply_to` posts in the thread of a message of that channel. Audited. With `gif` (listed when the agent may send GIFs, called for a person or a routine), the same
 * message carries a GIF, drawn under its text by the apps (ADR 0091 addenda 2026-11-05 and 2026-11-09).
 */
export function createChatToolSource(deps: {
  pubsub?: PubSub;
  artifacts: ArtifactDeps;
  /** `post_message`'s and `send_dm`'s GIF (`createAgentGifPoster`); absent: they have no `gif`. */
  gif?: AgentGifPoster;
  /** How long `send_dm` waits to tell what became of a relay to a teammate's outside chat (`relayOutcome`). */
  relayWaitMs?: number;
}): ToolSource {
  const tools: ToolDefinition[] = [
    {
      name: POST_MESSAGE_TOOL,
      description:
        'Post a new message in another channel, e.g. "manda no #geral". `channel`: its name. `move_here`: asked to continue in a channel or out of a thread (its own channel too): your replies and background work go on at its top level, and a line here links there. Files: `artifact_ids`; one from a DM goes as a copy. Only channels the person who asked is in (when nobody asked, yours). Then say where you posted. From a thread, its own channel posts at its top level. `reply_to` (message id/link): its thread.',
      scope: "",
      inputSchema: {
        type: "object",
        properties: {
          channel: { type: "string", minLength: 1, maxLength: 100 },
          text: { type: "string" },
          move_here: { type: "boolean" },
          reply_to: { type: "string" },
          artifact_ids: {
            type: "array",
            items: { type: "string", minLength: 36, maxLength: 36 },
            maxItems: MAX_FILES,
          },
        },
        required: ["channel"],
        additionalProperties: false,
      },
      describe: (input) => ({
        title: `Post in #${str(input.channel).replace(/^#/, "")}`,
        detail: str(input.text) || undefined,
      }),
      async execute(input, ctx) {
        try {
          if (await answersAgentsOnly(ctx.db, ctx.orgId, ctx.runId)) return { content: AGENTS_ONLY, isError: true };
          const requester = await personBehindCall(ctx);
          // A routine posts where its creator can post, as itself: never with their files.
          const routine = requester ? null : await actingRoutineOfCall(ctx);
          const creator = routine?.creatorUserId ?? null;
          const name = typedChannelName(str(input.channel));
          const { channels, channelMembers } = schema;
          const [found] = await ctx.db
            .select({
              id: channels.id,
              name: channels.name,
              visibility: channels.visibility,
              dmKey: channels.dmKey,
              replyInThreads: channels.replyInThreads,
            })
            .from(channels)
            .where(
              and(
                eq(channels.orgId, ctx.orgId),
                channelNameIs(name),
                eq(channels.kind, "channel"),
                isNull(channels.archivedAt),
              ),
            );
          // A routine's room is never a place to post in (nor named to anyone).
          const channel = found && !isHiddenRoomKey(found.dmKey) ? found : undefined;
          const members = channel
            ? await ctx.db
                .select({ userId: channelMembers.userId, agentId: channelMembers.agentId })
                .from(channelMembers)
                .where(eq(channelMembers.channelId, channel.id))
            : [];
          // Not in it = not found: never reveal private channels. Nobody behind the run: the agent's own channels.
          // Whoever is behind it must be able to send there (ADR 0134): the agent never posts for someone who can't.
          const poster = creator ?? requester;
          if (
            !channel ||
            !(poster
              ? await personCanPost(ctx.db, ctx.orgId, poster, channel.id)
              : members.some((m) => m.agentId === ctx.agentId))
          ) {
            const who = creator
              ? "this routine's creator can post"
              : requester
                ? "the person who asked can post"
                : "you are";
            return { content: `No channel #${name} that ${who} in.`, isError: true };
          }
          const here = channel.id === ctx.channelId;
          if (!here && (await askerSpeaksIn(ctx.db, ctx.orgId, ctx.runId, channel.id))) {
            return { content: askerSpeaksThere(channel.name), isError: true };
          }
          const ownThread = replyThreadOf(ctx);
          const inThread = ownThread !== null;
          let threadId: string | null = null;
          if (str(input.reply_to).trim()) {
            if (input.move_here === true)
              return { content: "Give `reply_to` or `move_here`, not both.", isError: true };
            const id = messageIdOf(str(input.reply_to), ctx.orgId);
            const [target] = id ? await describeMessages(ctx.db, ctx.orgId, [id], { roots: true }) : [];
            if (target?.channelId !== channel.id) {
              return { content: `\`reply_to\`: no such message in #${channel.name}.`, isError: true };
            }
            threadId = target.threadId ?? target.id;
            if (await isThreadArchived(ctx.db, ctx.orgId, threadId)) {
              return { content: "That thread is archived: nothing more is posted there.", isError: true };
            }
            if (poster && (await talkFileOfRoot(ctx.db, poster, ctx.orgId, channel.id, threadId))) {
              return {
                content: "That message is a file: its talk is in the file's comments, not a thread.",
                isError: true,
              };
            }
          }
          // Where its reply goes, its conversation's top level or its own thread: the post is that reply, and nothing
          // moves.
          const asReply = here && threadId === ownThread;
          const moving = input.move_here === true && !asReply;
          const [run] = await ctx.db.select().from(schema.agentRuns).where(eq(schema.agentRuns.id, ctx.runId));
          // A channel that replies in threads keeps a run there (ADR 0214): it never moves to a main timeline. A run
          // under its own first message (ADR 0261) was asked in a main timeline: it moves like one.
          const underOwnLine = async () =>
            (
              await ctx.db
                .select({ id: schema.messages.id })
                .from(schema.messages)
                .where(
                  and(
                    eq(schema.messages.orgId, ctx.orgId),
                    eq(schema.messages.id, ctx.threadRootId),
                    sql`${schema.messages.meta} ? 'turnThread'`,
                  ),
                )
            ).length > 0;
          const keptHere = Boolean(run?.replyInThread) && !(moving && (await underOwnLine()));
          const threadsOnly = keptHere || channel.replyInThreads;
          if (moving && threadsOnly) return { content: threadsOnlyText(keptHere, channel.name), isError: true };
          // From a thread of the same channel, a post there is a new message at its top level: what was asked.
          const movable = (moving || (here && inThread)) && !threadsOnly && !!run && (await movableRun(ctx.db, run));
          if (moving && !movable) {
            return { content: "This work stays where it is: post without `move_here`.", isError: true };
          }
          // The right hand is in no channel and answers in any (`rightHandReaches`): it posts where the person may.
          if (
            channel.visibility !== "public" &&
            !members.some((m) => m.agentId === ctx.agentId) &&
            !(await isRightHandId(ctx.db, ctx.orgId, ctx.agentId))
          ) {
            return {
              content: `You are not in #${channel.name} (private). Ask someone to add you to it, then try again.`,
              isError: true,
            };
          }
          const text = str(input.text).trim();
          const ids = [...new Set((Array.isArray(input.artifact_ids) ? input.artifact_ids : []).map(String))];
          const gifAsked = str(input.gif).trim() !== "";
          if (!text && ids.length === 0 && !gifAsked) {
            return { content: "Give a text, files or a GIF to post.", isError: true };
          }
          let gif: GifMedia | null = null;
          if (gifAsked) {
            const found = await gifToPost(deps.gif, ctx, {
              search: input.gif,
              requester,
              routine: routine !== null,
              channelId: channel.id,
            });
            if ("error" in found) return { content: found.error, isError: true };
            gif = found.gif;
          }

          const actor = {
            type: "agent" as const,
            agentId: ctx.agentId,
            channelId: channel.id,
            threadId: null,
            runId: ctx.runId,
          };
          const files: ArtifactLink[] = [];
          for (const id of ids) {
            // A routine's own files live in its room, which only its run reads.
            const shared = await shareArtifact(deps.artifacts, actor, ctx.orgId, id, {
              requesterUserId: requester,
              // Only a routine's own run takes files from its room; a run it woke takes none from its conversation.
              alsoFrom: routine && ctx.background ? ctx.channelId : null,
            });
            files.push({ id: shared.artifact.id, version: shared.artifact.version, title: shared.artifact.title });
          }
          // A mention reaches only that channel's members: the result names the agents and people it missed.
          const unreached = await unreachedAgents(ctx.db, {
            orgId: ctx.orgId,
            channelId: channel.id,
            authorAgentId: ctx.agentId,
            body: text,
          });
          const missed = await unreachedPeople(ctx.db, { orgId: ctx.orgId, channelId: channel.id, body: text });
          const message = await insertMessage(ctx.db, {
            orgId: ctx.orgId,
            channelId: channel.id,
            threadId,
            author: { type: "agent", agentId: ctx.agentId, runId: ctx.runId, hop: run?.hop ?? 0 },
            body: text,
            meta: {
              ...(files.length > 0 ? { artifacts: files } : {}),
              // Kept as `send_gif` keeps it: no URL, and its title never reaches the model (ADR 0091 §6).
              ...(gif ? { media: gif } : {}),
              ...(asReply ? {} : { postedFrom: dmOrigin(ctx, requester) }),
              ...(unreached.length > 0 ? { unreachedAgents: unreached } : {}),
              ...(missed.length > 0 ? { unreachedPeople: missed } : {}),
              ...((await runReadOutsideById(ctx.db, ctx.orgId, ctx.runId)) ? { readOutside: true } : {}),
            },
          });
          if (asReply) {
            if (deps.pubsub) {
              const [view] = await withWikiLinks(ctx.db, ctx.orgId, [messageView(message)]);
              if (view) await publishMessageCreated(deps.pubsub, view, { goesOn: true });
            }
            const note = unreachedNote(unreached, `#${channel.name}`, true, missed, routine !== null);
            return {
              content: `Posted here as your reply. End your turn without repeating it.${note ? ` ${note}` : ""}`,
              data: { message: { id: message.id, channelId: channel.id }, repliedHere: text },
            };
          }
          await recordAudit(ctx.db, {
            orgId: ctx.orgId,
            actor: { type: "agent", id: ctx.agentId },
            action: "message.posted_elsewhere",
            target: { type: "message", id: message.id },
            details: {
              fromChannelId: ctx.channelId,
              toChannelId: channel.id,
              requesterUserId: requester,
              artifactIds: files.map((f) => f.id),
              ...(gif ? { gifId: gif.id } : {}),
              ...(routine ? { routineId: routine.routineId, creatorUserId: creator } : {}),
            },
          });
          if (deps.pubsub) {
            const [view] = await withWikiLinks(ctx.db, ctx.orgId, [messageView(message)]);
            if (view) await publishMessageCreated(deps.pubsub, view);
          }
          if (moving && run) await moveRun({ db: ctx.db, pubsub: deps.pubsub }, run, message);
          const note = unreachedNote(unreached, `#${channel.name}`, true, missed, routine !== null);
          const next = moving
            ? `Your replies land there from now on, at its top level, your background work's updates and report too; the people where you were see a line linking to it. Go on with the work.`
            : "Tell the person it's there.";
          return {
            content: `Posted in ${threadId ? "that thread of " : ""}#${channel.name}${gif ? " with a GIF" : ""}${files.length > 0 ? ` with ${files.length} file(s)` : ""}: ${messageLink(ctx.orgId, message)}. ${next}${note ? ` ${note}` : ""}`,
            data: { message: { id: message.id, channelId: channel.id } },
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
    {
      name: SEND_DM_TOOL,
      description: SEND_DM_DESCRIPTION,
      scope: "",
      inputSchema: {
        type: "object",
        properties: {
          person: { type: "string", minLength: 1, maxLength: 200 },
          text: { type: "string" },
          artifact_ids: {
            type: "array",
            items: { type: "string", minLength: 36, maxLength: 36 },
            maxItems: MAX_FILES,
          },
        },
        required: ["person"],
        additionalProperties: false,
      },
      describe: (input) => ({
        title: `Message ${str(input.person).replace(/^@/, "")}`,
        detail: str(input.text) || undefined,
      }),
      async execute(input, ctx) {
        try {
          if (await answersAgentsOnly(ctx.db, ctx.orgId, ctx.runId)) return { content: AGENTS_ONLY, isError: true };
          const requester = await personBehindCall(ctx);
          // A routine writes in its creator's DM with the agent, and no one else's.
          const routine = requester ? null : await actingRoutineOfCall(ctx);
          const creator = routine?.creatorUserId ?? null;
          if (!requester && !creator) return { content: "Only a person's request can send a DM.", isError: true };
          const text = str(input.text).trim();
          const ids = [...new Set((Array.isArray(input.artifact_ids) ? input.artifact_ids : []).map(String))];
          const gifAsked = str(input.gif).trim() !== "";
          if (!text && ids.length === 0 && !gifAsked) {
            return { content: "Give a text, files or a GIF to send.", isError: true };
          }
          const { to, refused } = await oneMember(ctx, str(input.person));
          if (refused) return refused;
          if (creator && to.userId !== creator) {
            return {
              content:
                "A routine's background work sends a DM only to the person who set it up. Put what others should hear in hand_off.",
              isError: true,
            };
          }
          const spent = await dmsSpent(ctx);
          if (spent) return spent;
          const dm = await openPersonAgentDm(ctx.db, ctx.orgId, to.userId, ctx.agentId);
          if (dm.id === ctx.channelId) return { content: SAME_CONVERSATION, isError: true };
          // Found before any file is copied or anything is sent, as post_message finds its GIF.
          let gif: GifMedia | null = null;
          if (gifAsked) {
            const found = await gifToPost(deps.gif, ctx, {
              search: input.gif,
              requester,
              routine: routine !== null,
              channelId: dm.id,
            });
            if ("error" in found) return { content: found.error, isError: true };
            gif = found.gif;
          }
          // Files are brought as post_message brings them: the same file when the DM can see it, a copy from
          // another DM or a private channel the person who asked is in. A routine has no requester, so it sends
          // only files from its own room, never ones from its creator's conversations.
          const actor = {
            type: "agent" as const,
            agentId: ctx.agentId,
            channelId: dm.id,
            threadId: null,
            runId: ctx.runId,
          };
          const files: ArtifactLink[] = [];
          for (const id of ids) {
            const shared = await shareArtifact(deps.artifacts, actor, ctx.orgId, id, {
              requesterUserId: requester,
              alsoFrom: routine && ctx.background ? ctx.channelId : null,
            });
            files.push({ id: shared.artifact.id, version: shared.artifact.version, title: shared.artifact.title });
          }
          const [run] = await ctx.db
            .select({ hop: schema.agentRuns.hop })
            .from(schema.agentRuns)
            .where(eq(schema.agentRuns.id, ctx.runId));
          const unreached = await unreachedAgents(ctx.db, {
            orgId: ctx.orgId,
            channelId: dm.id,
            authorAgentId: ctx.agentId,
            body: text,
          });
          const missed = await unreachedPeople(ctx.db, { orgId: ctx.orgId, channelId: dm.id, body: text });
          const readOutside = await runReadOutsideById(ctx.db, ctx.orgId, ctx.runId);
          // Asked to reach them on the outside chat (ADR 0187 §13): only the right hand, only in the person's own words
          // (`relayAsked`), so a page, an email, a forwarded message or another agent can't send it there.
          const relay: RelayPlan | null =
            input.outside_chat === true &&
            requester &&
            (await relayAsked(ctx, requester, readOutside, to)) &&
            (await isRightHandId(ctx.db, ctx.orgId, ctx.agentId))
              ? await planSurfaceRelay(ctx.db, { orgId: ctx.orgId, requesterId: requester, recipientId: to.userId })
              : null;
          const [asker] =
            relay && requester
              ? await ctx.db
                  .select({ name: schema.users.name })
                  .from(schema.users)
                  .where(eq(schema.users.id, requester))
              : [];
          const message = await insertMessage(ctx.db, {
            orgId: ctx.orgId,
            channelId: dm.id,
            threadId: null,
            author: { type: "agent", agentId: ctx.agentId, runId: ctx.runId, hop: run?.hop ?? 0 },
            body: relay && asker ? `${relayLine(relay.locale, asker.name)}${text ? `\n\n${text}` : ""}` : text,
            // Started by the agent on someone's behalf: the person is notified (an agent's reply isn't).
            meta: {
              ...(files.length > 0 ? { artifacts: files } : {}),
              // Kept as `send_gif` keeps it: no URL, and its title never reaches the model (ADR 0091 §6).
              ...(gif ? { media: gif } : {}),
              // Sent to the person who asked: nobody else to name.
              agentDm: dmOrigin(ctx, requester === to.userId ? null : requester),
              ...(unreached.length > 0 ? { unreachedAgents: unreached } : {}),
              ...(missed.length > 0 ? { unreachedPeople: missed } : {}),
              ...(readOutside ? { readOutside: true } : {}),
              // On every send asked for the outside chat, so one refused stays in the app even while the teammate's DM
              // is on the surface (`queueSurfaceDelivery`). The name only on one that may go: the service's notice
              // names who the message's own line names, as it was sent.
              ...(input.outside_chat === true
                ? {
                    surfaceRelay: {
                      byUserId: requester,
                      ...(relay && "linkId" in relay && asker ? { name: asker.name } : {}),
                    },
                  }
                : {}),
            },
          });
          const queued =
            relay && "linkId" in relay && requester
              ? await queueSurfaceRelay(ctx.db, {
                  orgId: ctx.orgId,
                  linkId: relay.linkId,
                  requesterId: requester,
                  recipientId: to.userId,
                  message,
                })
              : null;
          const deliveryId = queued && "deliveryId" in queued ? queued.deliveryId : null;
          const relayed: RelayPlan | null =
            queued && "refused" in queued && relay ? { refused: queued.refused, locale: relay.locale } : relay;
          await enqueue(ctx.db, {
            orgId: ctx.orgId,
            kind: "notifications.message",
            payload: { messageId: message.id },
            dedupeKey: `notifications.message:${message.id}`,
            maxAttempts: 4,
          });
          await recordAudit(ctx.db, {
            orgId: ctx.orgId,
            actor: { type: "agent", id: ctx.agentId },
            action: "message.sent_dm",
            target: { type: "message", id: message.id },
            details: {
              toUserId: to.userId,
              ...(relayed ? { outsideChat: "linkId" in relayed ? "queued" : relayed.refused } : {}),
              fromChannelId: ctx.channelId,
              requesterUserId: requester,
              artifactIds: files.map((f) => f.id),
              ...(gif ? { gifId: gif.id } : {}),
              ...(routine ? { routineId: routine.routineId, creatorUserId: creator } : {}),
            },
          });
          if (deps.pubsub) {
            const [view] = await withWikiLinks(ctx.db, ctx.orgId, [messageView(message)]);
            if (view) await publishMessageCreated(deps.pubsub, view);
          }
          const note = unreachedNote(unreached, `your DM with ${to.name}`, false, missed, routine !== null);
          const outside =
            input.outside_chat === true
              ? relayNote(
                  to.name,
                  relayed,
                  deliveryId ? await relayOutcome(ctx.db, deliveryId, deps.relayWaitMs ?? RELAY_WAIT_MS) : null,
                )
              : "";
          return {
            content: `Sent to ${to.name} in your DM with them${gif ? " with a GIF" : ""}${files.length > 0 ? ` with ${files.length} file(s)` : ""}: ${messageLink(ctx.orgId, message)}.${outside} Tell the person who asked.${note ? ` ${note}` : ""}`,
            data: { message: { id: message.id, channelId: dm.id } },
          };
        } catch (error) {
          return failed(error);
        }
      },
    },
  ];
  // The same tools with `gif` where the agent may send one (for a person or a routine); the call checks again.
  const withGif = (tool: ToolDefinition): ToolDefinition =>
    tool.name === POST_MESSAGE_TOOL || tool.name === SEND_DM_TOOL
      ? {
          ...tool,
          description: `${tool.description}${GIF_HELP}`,
          inputSchema: {
            ...tool.inputSchema,
            properties: { ...(tool.inputSchema.properties as Record<string, unknown>), gif: GIF_PROPERTY },
          },
        }
      : tool;
  const toolsWithGif = tools.map(withGif);
  const personalWithGif = { [SEND_DM_TOOL]: `${SEND_DM_PERSONAL[SEND_DM_TOOL]}${GIF_HELP}` };
  return {
    name: "chat",
    tools: async (ctx) => {
      const gif = ctx.runId && deps.gif ? await deps.gif.offered(ctx) : false;
      const surface = surfaceOn();
      const all = gif ? toolsWithGif : tools;
      const listed = (await answersQuestion(ctx)) ? all.filter((tool) => tool.name !== POST_MESSAGE_TOOL) : all;
      // The right hand alone may reach a teammate's linked outside chat (ADR 0187 §13), and only while there is one.
      const own =
        surface && (await isRightHandId(ctx.db, ctx.orgId, ctx.agentId))
          ? listed.map((tool) => (tool.name === SEND_DM_TOOL ? withOutsideChat(tool, surface.name) : tool))
          : listed;
      // A personal workspace (ADR 0159): the people here are the person and maybe their family.
      return inWorkspaceWords(ctx.db, ctx.orgId, own, gif ? personalWithGif : SEND_DM_PERSONAL);
    },
  };
}

/** How many of the conversation's latest messages `to` looks through for its author's. */
const REACT_LOOKBACK = 50;

/**
 * The run's conversation, newest first, with who wrote each message as the agent sees them: its thread when the run
 * is in one (`threadRootId` is the root) or answers under its trigger (ADR 0214), else the channel's main timeline.
 * `id`: that one message only.
 */
async function conversationMessages(ctx: ToolContext, id?: string) {
  const m = schema.messages;
  const inThread = (await readThreadOf(ctx.db, ctx)) !== null;
  return ctx.db
    .select({
      id: m.id,
      body: m.body,
      meta: m.meta,
      authorAgentId: m.authorAgentId,
      authorUserId: m.authorUserId,
      userName: schema.users.name,
      userHandle: schema.organizationMembers.handle,
      agentName: schema.agents.name,
      agentHandle: schema.agents.handle,
    })
    .from(m)
    .leftJoin(schema.users, eq(schema.users.id, m.authorUserId))
    .leftJoin(
      schema.organizationMembers,
      and(eq(schema.organizationMembers.orgId, m.orgId), eq(schema.organizationMembers.userId, m.authorUserId)),
    )
    .leftJoin(schema.agents, eq(schema.agents.id, m.authorAgentId))
    .where(
      and(
        eq(m.orgId, ctx.orgId),
        eq(m.channelId, ctx.channelId),
        isNull(m.deletedAt),
        id
          ? eq(m.id, id)
          : inThread
            ? or(eq(m.threadId, ctx.threadRootId), eq(m.id, ctx.threadRootId))
            : isNull(m.threadId),
      ),
    )
    .orderBy(desc(m.createdAt), desc(m.id))
    .limit(id ? 1 : REACT_LOOKBACK);
}
type ConversationMessage = Awaited<ReturnType<typeof conversationMessages>>[number];

/**
 * The messages whose author `who` names, as the agent wrote it ("@caio", "Caio", "Ana", "Ana Souza"). A handle is
 * one author, a name may be several: handle matches win.
 */
function writtenBy(messages: ConversationMessage[], who: string) {
  const q = plainName(who);
  const is = (n: string | null) => Boolean(n) && plainName(n as string) === q;
  const byHandle = messages.filter((m) => is(m.agentHandle ?? m.userHandle));
  if (byHandle.length) return byHandle;
  return messages.filter((m) =>
    m.agentHandle ? is(m.agentName) : is(m.userName) || is((m.userName ?? "").trim().split(/\s+/)[0] ?? ""),
  );
}

/** "Caio (@caio)", "Bia Lima": a message's author as the tool's results name them. */
function authorOf(m: ConversationMessage) {
  const handle = m.agentHandle ?? m.userHandle;
  const name = (m.agentHandle ? m.agentName : m.userName) ?? "someone";
  return handle ? `${name} (@${handle})` : name;
}

/** 'Caio (@caio): "Fechei o relatório de…"', for the tool's result. */
function quoteOf(m: ConversationMessage) {
  const text = m.body.replace(/\s+/g, " ").trim();
  return `${authorOf(m)}: "${text.length > 80 ? `${cutText(text, 80)}…` : text || "(no text)"}"`;
}

/**
 * The built-in `react` tool: no scope needed (every agent may react, like
 * `ask_user`). Adds a reaction by the agent to the message that started the
 * run, another author's latest message here (`to`) or one by id, instead of
 * replying to a plain "thanks" / "ok" or when asked to react to someone's
 * message. The executor ends such a run without posting text
 * (`data.reacted`). Never feedback: only people's 👍/👎 teach agents.
 */
export function createReactToolSource(deps: { pubsub?: PubSub }): ToolSource {
  const tool: ToolDefinition = {
    name: REACT_TOOL,
    description:
      'React with one emoji instead of replying, when a message only acknowledges or thanks ("valeu", "perfeito"), or when asked to react. Reacts to the message you answer; for another one, `to` its author ("@caio", "Ana"), plus `quote` (a few of its words) if not their latest. Then end with no text. Never react and also reply.',
    scope: "",
    inputSchema: {
      type: "object",
      properties: {
        emoji: { type: "string", minLength: 1, maxLength: 16 },
        to: { type: "string", maxLength: 100 },
        quote: { type: "string", maxLength: 200 },
        message_id: { type: "string", minLength: 36, maxLength: 36 },
      },
      required: ["emoji"],
      additionalProperties: false,
    },
    describe: (input) => ({ title: `React with ${str(input.emoji)}${str(input.to) ? ` to ${str(input.to)}` : ""}` }),
    async execute(input, ctx) {
      try {
        const reaction = normalizeReaction(str(input.emoji));
        if (!isValidReaction(reaction)) return { content: "Give exactly one emoji, e.g. 🙌.", isError: true };
        const to = str(input.to).trim();
        const quote = plainName(str(input.quote)).replace(/\s+/g, " ");
        const byId = str(input.message_id);
        let target: ConversationMessage | undefined;
        if ((to || quote) && !byId) {
          const recent = (await conversationMessages(ctx)).filter(
            (m) => m.authorAgentId !== ctx.agentId && !m.meta.notice,
          );
          const quoted = quote ? recent.filter((m) => plainName(m.body).replace(/\s+/g, " ").includes(quote)) : recent;
          if (quote && !quoted.length)
            return {
              content: `No message here has "${str(input.quote).trim()}": nothing was reacted to. Quote a few words exactly as the message has them.`,
              isError: true,
            };
          const theirs = to ? writtenBy(quoted, to) : quoted.slice(0, 1);
          const authors = new Map(theirs.map((m) => [m.authorAgentId ?? m.authorUserId, m]));
          if (authors.size > 1)
            return {
              content: `${to} names more than one author here: ${[...authors.values()].map(authorOf).join(", ")}. Nothing was reacted to: give the @handle.`,
              isError: true,
            };
          target = theirs[0];
          if (!target)
            return {
              content: `No message from ${to}${quote ? " with those words" : ""} in this conversation: nothing was reacted to. Give their @handle or name as the conversation shows it, or message_id.`,
              isError: true,
            };
        } else {
          [target] = await conversationMessages(ctx, byId || ctx.triggerMessageId);
          if (!target) return { content: "No such message in this conversation.", isError: true };
        }
        await addAgentReaction(
          ctx.db,
          { orgId: ctx.orgId, agentId: ctx.agentId, messageId: target.id, reaction },
          deps.pubsub,
        );
        const which = target.id === ctx.triggerMessageId ? "the message you are answering, " : "";
        return {
          content: `Reacted ${str(input.emoji).trim()} to ${which}${quoteOf(target)}. End your turn now without any text.`,
          data: { reacted: { messageId: target.id, reaction } },
        };
      } catch (error) {
        return failed(error);
      }
    },
  };
  return { name: "reactions", tools: async () => [tool] };
}
