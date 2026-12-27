import { randomBytes } from "node:crypto";
import { z } from "zod";
import { listAgents } from "../agents";
import { keepBlock } from "../artifacts";
import { answerChoices, replyToBlock, votePoll } from "../blocks";
import { deleteChannel } from "../channel-deletion";
import { duplicateChannel } from "../channel-duplicate";
import { listChannelOverrides, setChannelOverride } from "../channel-permissions";
import { placeChannel } from "../channel-sectors";
import {
  addChannelMember,
  archiveChannel,
  createChannel,
  joinChannel,
  listChannels,
  removeChannelMember,
  requireChannelAccess,
  setChannelAgentAutoReply,
  unarchiveChannel,
} from "../channels";
import { stubOf } from "../confidential";
import { addReaction, correctAgentMessage, removeReaction } from "../context/feedback";
import { memoryJudging } from "../context/summaries";
import { sha256 } from "../crypto";
import { dmReads, markChannelRead, markChannelUnread, openDm, setChannelMuted } from "../dms";
import { ConflictError, ValidationError } from "../errors";
import { channelMembersDetail, updateChannel } from "../management";
import { appWordsMeta } from "../message-origin";
import { listMembers, requirePermission } from "../organizations";
import { CHANNEL_KEYS } from "../permissions";
import { listPins, pinMessage, unpinMessage } from "../pins";
import { listRoles } from "../roles";
import {
  archiveThread,
  closeThread,
  createThreadFromRange,
  deleteThread,
  markThreadRead,
  moveContextIntoThread,
  reopenThread,
  returnContextToChannel,
  setThreadFollow,
  type ThreadDeps,
  type ThreadInfo,
  unarchiveThread,
  updateThread,
} from "../threads";
import { appFileLink } from "./file-links";
import { MESSAGE_FILES, postFromApp, requireSendsFiles } from "./files";
import type { AppPrincipal } from "./grants";
import { type AppsToolDeps, cleanUntrusted, linkTo, matches, page, type RegisterTool } from "./tools";
import { AGENT_REF, appWrites, CURSOR, ID, int, KEY, LIMIT, list, named, needFields, text } from "./writes";

/**
 * Channels, their members, direct conversations and threads on `/mcp` (ADR 0119 addendum of 2026-12-08), through the
 * calls `routes/app/{chat,channels,dms,threads,knowledge,artifacts}.ts` make: who manages a channel (`managesChannel`),
 * who may place an agent in it and who may post there is decided as in the app.
 */

export const APP_CHANNEL_TOOLS = {
  read_channel: "read",
  list_people: "read",
  create_channel: "manage",
  update_channel: "manage",
  channel_members: "manage",
  chat_actions: "write",
  send_message: "write",
  upload_file: "write",
} as const;

const PEOPLE = list(text(64, 1), 50).describe("User ids (from list_people)");
const AGENTS = list(AGENT_REF, 50);

const CHAT_ACTIONS = [
  "join",
  "leave",
  "mark_read",
  "mark_unread",
  "mute",
  "unmute",
  "pin",
  "unpin",
  "react",
  "unreact",
  "correct",
  "thread_create",
  "thread_rename",
  "thread_undo",
  "thread_follow",
  "thread_unfollow",
  "thread_read",
  "thread_move",
  "thread_return",
  "thread_close",
  "thread_reopen",
  "thread_archive",
  "thread_unarchive",
  "vote",
  "answer",
  "keep_block",
  "reply_block",
] as const;

/** Thread acts that take the thread alone, as `routes/app/threads.ts` maps them. */
const THREAD_STATE = {
  thread_move: moveContextIntoThread,
  thread_return: returnContextToChannel,
  thread_close: closeThread,
  thread_reopen: reopenThread,
  thread_archive: archiveThread,
  thread_unarchive: unarchiveThread,
} as const;

/** Acts that make something new: a repeat without the same key would make it twice. */
const KEYED_ACTS = new Set<string>(["correct", "thread_create", "answer", "reply_block"]);

export function registerChannelTools(deps: AppsToolDeps, p: AppPrincipal, tool: RegisterTool) {
  const w = appWrites(deps, p);
  const opts = { pubsub: deps.pubsub };
  const threads: ThreadDeps = { db: deps.db, pubsub: deps.pubsub };
  const person = p.personName;
  const fenced = (text: string | null | undefined, max: number) =>
    text ? { untrusted_text: cleanUntrusted(text, max).text } : null;
  /** The app's own message id for a key: the same key posts once (`send_to_agent`'s scheme). */
  const clientIdOf = (key: string | undefined) =>
    `app:${sha256(`${p.grantId}:${key ?? randomBytes(12).toString("hex")}`).slice(0, 40)}`;
  /** As `send_to_agent`'s: the person's request, written by their AI (ADR 0250 addendum of 2026-12-13). */
  const sentHere = {
    origin: "mcp" as const,
    meta: {
      via: { kind: "app", grantId: p.grantId, name: p.app.name, brand: p.app.brand, host: p.app.host },
      ...appWordsMeta(p.scopes),
    },
  };
  const artifacts = () => {
    if (!deps.artifacts) throw new ValidationError("This server keeps no blocks.");
    return deps.artifacts;
  };
  const replies = () => ({ ...artifacts(), pubsub: deps.pubsub, judge: deps.judge, talker: deps.talker });

  const agentIds = async (refs: string[] | undefined) => {
    if (!refs?.length) return [];
    const all = await listAgents(deps.db, p.userId, p.orgId);
    return refs.map((ref) => {
      const handle = ref.replace(/^@/, "").toLowerCase();
      const agent = all.find((a) => a.id === ref || a.handle.toLowerCase() === handle);
      if (!agent) throw new ValidationError(`No agent "${ref}" in this workspace. list_agents lists them.`);
      return agent.id;
    });
  };

  const channelOut = (c: { id: string; name: string; topic: string; visibility: string }) => ({
    id: c.id,
    name: c.name,
    topic: fenced(c.topic, 250),
    visibility: c.visibility,
    url: linkTo(deps, p.orgId, c.id),
  });
  const threadOut = (t: ThreadInfo) => ({
    id: t.id,
    channel_id: t.channelId,
    title: t.title ? cleanUntrusted(t.title, 200).text : null,
    state: t.state,
    url: linkTo(deps, p.orgId, t.channelId, t.id),
  });

  tool(
    "read_channel",
    {
      scope: "read",
      title: "Channel details",
      description:
        "members (with whether each agent answers without a mention), pins, exceptions (permission exceptions per role or person) or seen_by (where the others of a direct conversation stopped reading).",
      input: z.object({ channel_id: ID, what: z.enum(["members", "pins", "exceptions", "seen_by"]) }).strict(),
      readOnly: true,
      destructive: false,
      idempotent: true,
      openWorld: false,
    },
    async (args) => {
      const id = args.channel_id;
      switch (args.what) {
        case "members": {
          await requireChannelAccess(deps.db, p.userId, p.orgId, id);
          const rows = await channelMembersDetail(deps.db, p.orgId, id);
          return {
            members: rows.map((m) =>
              m.agentId
                ? { kind: "agent", id: m.agentId, name: m.agentName, handle: m.agentHandle, auto_reply: m.autoReply }
                : { kind: "person", id: m.userId, name: m.userName },
            ),
          };
        }
        case "pins":
          return {
            pins: (await listPins(deps.db, p.userId, p.orgId, id)).map((pin) => ({
              message_id: pin.messageId,
              thread_id: pin.threadId,
              pinned_at: pin.pinnedAt,
              untrusted_text: cleanUntrusted(stubOf(pin.message).body, 2_000).text,
            })),
          };
        case "exceptions": {
          const r = await listChannelOverrides(deps.db, p.userId, p.orgId, id);
          return { keys: [...r.keys], exceptions: r.overrides };
        }
        case "seen_by":
          return { reads: await dmReads(deps.db, p.userId, p.orgId, id) };
      }
    },
  );

  tool(
    "list_people",
    {
      scope: "read",
      title: "List people",
      description: `The workspace's people (id, name, handle, workspace role, role names) and its roles with their ids, as ${person} sees them.`,
      input: z.object({ query: text(64).optional(), limit: LIMIT, cursor: CURSOR }).strict(),
      readOnly: true,
      destructive: false,
      idempotent: true,
      openWorld: false,
    },
    async (args) => {
      await requirePermission(deps.db, p.userId, p.orgId, "read");
      const [members, { roles }] = await Promise.all([
        listMembers(deps.db, p.orgId),
        listRoles(deps.db, p.userId, p.orgId),
      ]);
      const names = new Map(roles.map((r) => [r.id, r.name]));
      const all = members.filter((m) => matches(args.query, m.name, m.handle));
      const { slice, next_cursor } = page(all, args.cursor, args.limit, `people:${args.query ?? ""}`);
      return {
        people: slice.map((m) => ({
          id: m.userId,
          name: m.name,
          handle: m.handle,
          role: m.role,
          roles: m.roleIds.flatMap((id) => names.get(id) ?? []),
        })),
        roles: roles.map((r) => ({ id: r.id, name: r.name, kind: r.kind })),
        next_cursor,
      };
    },
  );

  tool(
    "create_channel",
    {
      scope: "manage",
      title: "Create a channel",
      description: `Creates a channel with ${person}, people and agents in it (lead_agent: the one responsible). Names: lower-case letters, digits, - or _. A private one with audience_role_ids is open to who holds those roles. One with the same name comes back as existing: true.`,
      input: z
        .object({
          name: named(80),
          topic: text(500).optional(),
          private: z.boolean().optional(),
          audience_role_ids: list(ID, 100).optional(),
          group_id: ID.optional().describe("Its sector"),
          people: PEOPLE.optional(),
          agents: AGENTS.optional(),
          reply_in_threads: z.boolean().optional(),
          lead_agent: text(64).optional(),
          idempotency_key: KEY,
        })
        .strict(),
      readOnly: false,
      destructive: false,
      idempotent: true,
      openWorld: false,
    },
    async (args) => {
      const name = args.name.toLowerCase().replace(/^#/, "").replace(/\s+/g, "-");
      const channels = await listChannels(deps.db, p.userId, p.orgId);
      const keyed = await w.madeWith(args.idempotency_key, "channel");
      const same = channels.find((c) => c.id === keyed) ?? channels.find((c) => c.name === name);
      if (same) return { ...channelOut(same), existing: true };
      await w.allow();
      const lead = args.lead_agent ? (await agentIds([args.lead_agent]))[0] : undefined;
      const members = [
        ...(args.people ?? []).map((userId) => ({ userId })),
        ...[...new Set([...(await agentIds(args.agents)), ...(lead ? [lead] : [])])].map((agentId) => ({ agentId })),
      ];
      let channel = await createChannel(
        deps.db,
        p.userId,
        p.orgId,
        {
          name,
          topic: args.topic,
          visibility: args.private ? "private" : "public",
          ...(args.audience_role_ids ? { audienceRoleIds: args.audience_role_ids } : {}),
          ...(args.group_id ? { groupId: args.group_id } : {}),
          ...(members.length > 0 ? { members } : {}),
        },
        opts,
      ).catch((error) => {
        if (error instanceof ConflictError)
          throw new ValidationError(`A channel named ${name} exists that ${person} can't see. Pick another name.`);
        throw error;
      });
      if (lead || args.reply_in_threads !== undefined)
        channel = await updateChannel(
          deps.db,
          p.userId,
          p.orgId,
          channel.id,
          {
            ...(lead ? { leadAgentId: lead } : {}),
            ...(args.reply_in_threads !== undefined ? { replyInThreads: args.reply_in_threads } : {}),
          },
          opts,
        );
      await w.made("channel", channel.id, channel.name, args.idempotency_key);
      return { ...channelOut(channel), existing: false };
    },
  );

  tool(
    "update_channel",
    {
      scope: "manage",
      title: "Change a channel",
      description:
        "edit: name, topic, private (to false: confirm true), audience_role_ids, reply_in_threads, lead_agent (empty: none). set_exception: role_id or user_id, allow, deny (both empty removes it). place: group_id (none: no sector). duplicate (no messages): idempotency_key. delete: confirm_name.",
      input: z
        .object({
          channel_id: ID,
          action: z.enum(["edit", "set_exception", "place", "duplicate", "archive", "unarchive", "delete"]),
          name: text(80).optional(),
          topic: text(500).optional(),
          private: z.boolean().optional(),
          audience_role_ids: list(ID, 100).optional(),
          reply_in_threads: z.boolean().optional(),
          lead_agent: text(64).optional(),
          role_id: text(64).optional(),
          user_id: text(64).optional(),
          allow: list(z.enum(CHANNEL_KEYS), CHANNEL_KEYS.length).optional(),
          deny: list(z.enum(CHANNEL_KEYS), CHANNEL_KEYS.length).optional(),
          group_id: ID.optional(),
          confirm_name: text(81).optional(),
          confirm: z.boolean().optional(),
          idempotency_key: KEY,
        })
        .strict(),
      readOnly: false,
      destructive: true,
      idempotent: false,
      openWorld: false,
    },
    async (args) => {
      const id = args.channel_id;
      const target = { type: "channel", id };
      if (args.action === "duplicate") needFields(args.action, { idempotency_key: args.idempotency_key });
      if (args.action === "delete" && !args.confirm_name)
        throw new ValidationError(
          "Deleting a channel takes now its messages, threads, files and pins, what agents kept from it and the routines that post in it. Send confirm_name with the channel's name to delete it. Archiving keeps the conversation.",
        );
      return w.once(
        `channel.${args.action}`,
        args.idempotency_key,
        async () => {
          await w.allow();
          switch (args.action) {
            case "edit": {
              // As the app asks before it: a private channel made public opens all its past messages to everyone.
              if (args.private === false && !args.confirm) {
                const now = (await listChannels(deps.db, p.userId, p.orgId)).find((c) => c.id === id);
                if (now?.visibility === "private")
                  throw new ValidationError(
                    "Everyone in the workspace will be able to join it and read all its messages, past ones included. Send confirm true to make it public.",
                  );
              }
              const input = {
                ...(args.name !== undefined ? { name: args.name } : {}),
                ...(args.topic !== undefined ? { topic: args.topic } : {}),
                ...(args.private !== undefined
                  ? { visibility: args.private ? ("private" as const) : ("public" as const) }
                  : {}),
                ...(args.audience_role_ids ? { audienceRoleIds: args.audience_role_ids } : {}),
                ...(args.reply_in_threads !== undefined ? { replyInThreads: args.reply_in_threads } : {}),
                ...(args.lead_agent !== undefined
                  ? { leadAgentId: args.lead_agent ? ((await agentIds([args.lead_agent]))[0] ?? null) : null }
                  : {}),
              };
              const changed = Object.keys(input);
              if (changed.length === 0) throw new ValidationError("edit needs at least one field to change.");
              const c = await updateChannel(deps.db, p.userId, p.orgId, id, input, opts);
              return { target, changed, result: { ...channelOut(c), reply_in_threads: c.replyInThreads } };
            }
            case "set_exception": {
              if (!args.role_id === !args.user_id) throw new ValidationError("set_exception needs role_id or user_id.");
              const row = await setChannelOverride(
                deps.db,
                p.userId,
                p.orgId,
                id,
                {
                  target: args.role_id
                    ? { type: "role", id: args.role_id }
                    : { type: "person", id: args.user_id as string },
                  allow: args.allow ?? [],
                  deny: args.deny ?? [],
                },
                opts,
              );
              return { target, changed: ["exceptions"], result: { exception: row } };
            }
            case "place":
              await placeChannel(deps.db, p.userId, p.orgId, id, { groupId: args.group_id ?? null }, opts);
              return { target, changed: ["sector"], result: { id, group_id: args.group_id ?? null } };
            case "duplicate": {
              const { channel, left } = await duplicateChannel(
                deps.db,
                p.userId,
                p.orgId,
                id,
                { name: args.name },
                opts,
              );
              return {
                target: { type: "channel", id: channel.id },
                created: { kind: "channel", id: channel.id, name: channel.name },
                result: { ...channelOut(channel), copied_from: id, left_out: left },
              };
            }
            case "archive":
              await archiveChannel(deps.db, p.userId, p.orgId, id, opts);
              return { target, changed: ["archived"], result: { id, archived: true } };
            case "unarchive":
              await unarchiveChannel(deps.db, p.userId, p.orgId, id, opts);
              return { target, changed: ["archived"], result: { id, archived: false } };
            case "delete":
              await deleteChannel(
                { db: deps.db, pubsub: deps.pubsub, hub: deps.hub ?? null, mail: deps.routines?.mail },
                p.userId,
                p.orgId,
                id,
                args.confirm_name as string,
              );
              return { target, result: { id, deleted: true } };
          }
        },
        args,
      );
    },
  );

  tool(
    "channel_members",
    {
      scope: "manage",
      title: "Channel members",
      description:
        "add or remove (confirm true) people and agents; auto_reply_on or auto_reply_off for agents: whether each answers there without a mention.",
      input: z
        .object({
          channel_id: ID,
          action: z.enum(["add", "remove", "auto_reply_on", "auto_reply_off"]),
          people: PEOPLE.optional(),
          agents: AGENTS.optional(),
          confirm: z.boolean().optional(),
        })
        .strict(),
      readOnly: false,
      destructive: true,
      idempotent: true,
      openWorld: false,
    },
    async (args) => {
      const id = args.channel_id;
      const people = args.people ?? [];
      const agents = await agentIds(args.agents);
      if (people.length + agents.length === 0) throw new ValidationError(`${args.action} needs people or agents.`);
      if (args.action === "remove" && !args.confirm)
        throw new ValidationError(
          "Who is removed stops seeing the channel and getting its messages, and can be added back later. Send confirm true to remove them.",
        );
      return w.once(
        `channel_members.${args.action}`,
        undefined,
        async () => {
          await w.allow();
          for (const userId of args.action === "add" || args.action === "remove" ? people : []) {
            if (args.action === "add") await addChannelMember(deps.db, p.userId, p.orgId, id, { userId }, opts);
            else await removeChannelMember(deps.db, p.userId, p.orgId, id, { userId }, opts);
          }
          for (const agentId of agents) {
            if (args.action === "add") await addChannelMember(deps.db, p.userId, p.orgId, id, { agentId }, opts);
            else if (args.action === "remove")
              await removeChannelMember(deps.db, p.userId, p.orgId, id, { agentId }, opts);
            else
              await setChannelAgentAutoReply(
                deps.db,
                p.userId,
                p.orgId,
                id,
                agentId,
                args.action === "auto_reply_on",
                opts,
              );
          }
          return {
            target: { type: "channel", id },
            changed: ["members"],
            result: { channel_id: id, action: args.action, people, agents },
          };
        },
        args,
      );
    },
  );

  tool(
    "chat_actions",
    {
      scope: "write",
      title: "Act in a conversation",
      description: `${person}'s own acts. channel_id: join, leave (confirm true), mark_read, mark_unread, mute, unmute, pin and unpin (message_id). message_id: react, unreact (emoji), correct (text, a lesson for its agent). thread_create: channel_id, from_message_id, to_message_id, text (title). Other thread_ actions: thread_id; rename takes text. block_id: vote, answer (option_ids, one per question), keep_block, reply_block (text). correct, thread_create, answer, reply_block need idempotency_key.`,
      input: z
        .object({
          action: z.enum(CHAT_ACTIONS),
          channel_id: ID.optional(),
          message_id: ID.optional(),
          thread_id: ID.optional(),
          from_message_id: ID.optional(),
          to_message_id: ID.optional(),
          block_id: ID.optional(),
          emoji: text(32).optional(),
          text: text(4_000).optional(),
          option_ids: z.array(int(0, Number.MAX_SAFE_INTEGER)).max(20).optional(),
          confirm: z.boolean().optional(),
          idempotency_key: KEY,
        })
        .strict(),
      readOnly: false,
      destructive: false,
      idempotent: false,
      openWorld: false,
    },
    async (args) => {
      const a = args.action;
      const field = (key: "channel_id" | "message_id" | "thread_id" | "block_id" | "emoji" | "text") => {
        needFields(a, { [key]: args[key] });
        return args[key] as string;
      };
      if (KEYED_ACTS.has(a)) needFields(a, { idempotency_key: args.idempotency_key });
      if (a === "leave" && !args.confirm)
        throw new ValidationError(
          "Leaving a private channel takes someone in it to add this person back. Send confirm true to leave.",
        );
      return w.once(
        `chat.${a}`,
        args.idempotency_key,
        async () => {
          await w.allowSend();
          const on = (type: string, id: string, result: Record<string, unknown> = {}) => ({
            target: { type, id },
            result: { action: a, ...result },
          });
          if (a in THREAD_STATE) {
            const t = await THREAD_STATE[a as keyof typeof THREAD_STATE](
              threads,
              p.userId,
              p.orgId,
              field("thread_id"),
            );
            return on("thread", t.id, threadOut(t));
          }
          switch (a) {
            case "join":
              await joinChannel(deps.db, p.userId, p.orgId, field("channel_id"), opts);
              return on("channel", field("channel_id"));
            case "leave":
              await removeChannelMember(deps.db, p.userId, p.orgId, field("channel_id"), { userId: p.userId }, opts);
              return on("channel", field("channel_id"));
            case "mark_read":
              await markChannelRead(deps.db, p.userId, p.orgId, field("channel_id"), new Date(), deps.pubsub);
              return on("channel", field("channel_id"));
            case "mark_unread":
              await markChannelUnread(deps.db, p.userId, p.orgId, field("channel_id"), deps.pubsub);
              return on("channel", field("channel_id"));
            case "mute":
            case "unmute":
              await setChannelMuted(deps.db, p.userId, p.orgId, field("channel_id"), a === "mute", deps.pubsub);
              return on("channel", field("channel_id"));
            case "pin":
              await pinMessage(threads, p.userId, p.orgId, field("channel_id"), field("message_id"));
              return on("message", field("message_id"));
            case "unpin":
              await unpinMessage(threads, p.userId, p.orgId, field("channel_id"), field("message_id"));
              return on("message", field("message_id"));
            case "react":
            case "unreact": {
              const run = a === "react" ? addReaction : removeReaction;
              const reactions = await run(deps.db, p.userId, p.orgId, field("message_id"), field("emoji"), deps.pubsub);
              if (a === "react") deps.wakeWorkers?.();
              return on("message", field("message_id"), { reactions });
            }
            case "correct": {
              const out = await correctAgentMessage(
                { db: deps.db, pubsub: deps.pubsub, memory: deps.context ? memoryJudging(deps.context) : undefined },
                p.userId,
                p.orgId,
                field("message_id"),
                field("text"),
              );
              return on("message", field("message_id"), { lesson_id: out.item.id });
            }
            case "thread_create": {
              needFields(a, {
                channel_id: args.channel_id,
                from_message_id: args.from_message_id,
                to_message_id: args.to_message_id,
              });
              const t = await createThreadFromRange(threads, p.userId, {
                orgId: p.orgId,
                channelId: args.channel_id as string,
                firstMessageId: args.from_message_id as string,
                lastMessageId: args.to_message_id as string,
                title: args.text ?? null,
              });
              return on("thread", t.id, threadOut(t));
            }
            case "thread_rename":
              return on(
                "thread",
                field("thread_id"),
                threadOut(await updateThread(threads, p.userId, p.orgId, field("thread_id"), { title: field("text") })),
              );
            case "thread_undo":
              await deleteThread(threads, p.userId, p.orgId, field("thread_id"));
              return on("thread", field("thread_id"));
            case "thread_follow":
            case "thread_unfollow":
              await setThreadFollow(threads, p.userId, p.orgId, field("thread_id"), a === "thread_follow");
              return on("thread", field("thread_id"));
            case "thread_read":
              await markThreadRead(threads, p.userId, p.orgId, field("thread_id"));
              return on("thread", field("thread_id"));
            case "vote": {
              const poll = await votePoll(artifacts(), p.userId, p.orgId, field("block_id"), args.option_ids ?? []);
              return on("artifact", field("block_id"), { poll });
            }
            case "answer": {
              needFields(a, { option_ids: args.option_ids });
              const out = await answerChoices(replies(), p.userId, p.orgId, field("block_id"), {
                picks: args.option_ids as number[],
                clientId: clientIdOf(args.idempotency_key),
                ...sentHere,
              });
              deps.wakeWorkers?.();
              return on("artifact", field("block_id"), { message_id: out.message.id });
            }
            case "keep_block":
              await keepBlock(artifacts(), p.userId, p.orgId, field("block_id"));
              return on("artifact", field("block_id"), { kept: true });
            case "reply_block": {
              const message = await replyToBlock(replies(), p.userId, p.orgId, field("block_id"), {
                text: field("text"),
                clientId: clientIdOf(args.idempotency_key),
                ...sentHere,
              });
              deps.wakeWorkers?.();
              return on("artifact", field("block_id"), { message_id: message.id });
            }
          }
          throw new ValidationError(`Unknown action ${a}.`);
        },
        args,
      );
    },
  );

  tool(
    "send_message",
    {
      scope: "write",
      title: "Send a message",
      description: `Posts a message as ${person}, marked as sent through this app: in channel_id, or in the direct conversation with person (a user id from list_people), in thread_id when given. An agent mentioned in it may answer; send_to_agent waits for an agent's reply.`,
      input: z
        .object({
          text: text(8_000, 1),
          channel_id: ID.optional(),
          person: text(64, 1).optional(),
          thread_id: ID.optional(),
          files: MESSAGE_FILES,
          idempotency_key: text(64, 1).describe("The same key sends once"),
        })
        .strict(),
      readOnly: false,
      destructive: true,
      idempotent: true,
      openWorld: true,
    },
    async (args) => {
      if (!args.channel_id === !args.person) throw new ValidationError("Give one of channel_id or person.");
      return w.once(
        "message.send",
        args.idempotency_key,
        async () => {
          await w.allowSend();
          const channelId =
            args.channel_id ?? (await openDm(deps.db, p.userId, p.orgId, { userId: args.person as string }, opts)).id;
          const message = await postFromApp(deps, p, channelId, {
            body: args.text,
            threadId: args.thread_id ?? null,
            clientId: clientIdOf(args.idempotency_key),
            files: args.files,
          });
          deps.wakeWorkers?.();
          return {
            target: { type: "message", id: message.id },
            action: "apps.message_sent",
            result: {
              message_id: message.id,
              channel_id: channelId,
              url: linkTo(deps, p.orgId, channelId, message.id),
            },
          };
        },
        args,
      );
    },
  );

  tool(
    "upload_file",
    {
      scope: "write",
      title: "Upload a file from a computer",
      description:
        "Returns a command that uploads a file (up to 95 MB) from the computer it runs on into the conversation with channel_id, person or agent, and its file_id for send_message or send_to_agent.",
      input: z
        .object({
          name: text(200, 1).describe("With its extension"),
          channel_id: ID.optional(),
          person: text(64, 1).optional(),
          agent: text(64, 1).optional(),
          thread_id: ID.optional(),
        })
        .strict(),
      readOnly: false,
      destructive: false,
      idempotent: false,
      openWorld: false,
    },
    async (args) => {
      if ([args.channel_id, args.person, args.agent].filter(Boolean).length !== 1)
        throw new ValidationError("Give one of channel_id, person or agent.");
      requireSendsFiles(p);
      const to = args.agent ? { agentId: (await w.agentByRef(args.agent)).id } : { userId: args.person as string };
      return appFileLink(deps, p, {
        name: args.name,
        channelId: args.channel_id ?? (await openDm(deps.db, p.userId, p.orgId, to, opts)).id,
        threadId: args.thread_id ?? null,
      });
    },
  );
}
