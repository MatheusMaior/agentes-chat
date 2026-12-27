import {
  activeRunsIn,
  addChannelMember,
  answerNow,
  ConflictError,
  callsAvailable,
  cancelFollowUp,
  channelCard,
  consultationConversation,
  consultationsIn,
  createChannel,
  DELETED_MESSAGE_DAYS,
  deleteMessage,
  editMessage,
  handedConversation,
  idRef,
  joinChannel,
  linkCodingSessions,
  listChannelMembers,
  listChannels,
  listMessages,
  listWorkingRuns,
  MAX_MESSAGE_LENGTH,
  MAX_MESSAGE_QUOTES,
  MEDIA_REFUSALS,
  type MessageView,
  messageCard,
  messageCards,
  messageVersionsOf,
  openConsultationsIn,
  pendingReturns,
  postPersonMessage,
  QUOTE_TEXT_CHARS,
  requireChannelAccess,
  restoreMessage,
  STICKER_MOODS,
  summarizeForReader,
  ValidationError,
  withPersonFacts,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { apiError, errorResponse } from "../../http/errors";
import { Approval } from "./approvals";
import { ArtifactDetail, BlockState, Choices, Poll } from "./artifacts";
import { codingServices } from "./coding";
import {
  type AppDeps,
  aiStatusDeps,
  body,
  createAppRouter,
  errors,
  iso,
  json,
  noContent,
  OrgParams,
  requireSession,
  security,
} from "./context";
import { Channel, LiveSelection, Message, PendingReturn } from "./schemas";

const tags = ["Chat"];
const ChannelParams = OrgParams.extend({ channelId: z.uuid() });

/** A question an agent asked another from a conversation, or work it handed one (`consultationsIn`). */
const Consultation = z.object({
  id: z.uuid(),
  kind: z
    .enum(["question", "note"])
    .openapi({ description: "`question`: `ask_agent`. `note`: work or news handed off with `tell_agent`." }),
  runId: z.uuid().openapi({ description: "The asking run: its reply (`agentRunId`) shows the list." }),
  agentId: z.uuid(),
  consultedAgentId: z.uuid(),
  consultedRunId: z
    .uuid()
    .nullable()
    .openapi({ description: "The consulted agent's run: the cards it posts here carry it (`agentRunId`)." }),
  status: z.enum(["open", "answered", "expired", "failed"]),
  waiting: z
    .enum(["approval", "input", "computer", "agents", "outage", "plan", "budget", "queued"])
    .nullable()
    .openapi({
      description:
        "Open, and the consulted agent waits: on a person (`approval`; `input`: an answer or a secret), for its computer to come back online (`computer`), for its AI provider to come back (`outage`: it retries by itself), for its plan's limit or its budget to renew (`plan`, `budget`), for a worker to take its run or for its own long work to end (`queued`), or, its part done, on agents it handed some to (`agents`).",
    }),
  waitingSince: z
    .string()
    .nullable()
    .openapi({ description: "Since when it waits (`waiting`), for the row's clock; null while it works." }),
  question: z.string(),
  answer: z.string().nullable().openapi({ description: "The answer once answered; why it couldn't once failed." }),
  closeReason: z
    .enum([
      "delivered",
      "no_reply",
      "run_failed",
      "stopped",
      "chain_stopped",
      "never_started",
      "waited_computer",
      "waited_plan",
      "waited_ai",
      "waited_work",
    ])
    .nullable()
    .openapi({
      description:
        "How it closed: `delivered` (a heads-up: a note that needed no answer), `no_reply` (its run ended without replying), `run_failed` (see `failure`), `stopped` (a person stopped its run; see `failure`), `chain_stopped` (stopped with the work that asked), `never_started`, or `waited_*` (its run never got going: its computer, its plan or budget, its AI, its own long work). Null while open and on older rows.",
    }),
  failure: z
    .object({ errorCode: z.string(), errorParams: z.record(z.string(), z.string()).optional() })
    .nullable()
    .openapi({ description: "`run_failed` or `stopped`: the run's error, as a failed run's `errorCode`." }),
  progress: z.object({ posts: z.number().int(), latest: z.string(), at: z.string() }).nullable().openapi({
    description:
      "Open: what the consulted agent posted in the agents' DM so far (how many messages, the start of the latest, when). Null when nothing yet.",
  }),
  thoughtWith: z
    .object({ personId: z.string().nullable(), plan: z.string().nullable(), planOwnerId: z.string().nullable() })
    .nullable()
    .openapi({
      description:
        "The team's right hand asked, opened alone: whom its run was for (`personId`, null: nobody behind it) and whose AI it took (`plan`, the plan's name, and `planOwnerId`, whose account; `plan` null: an API key). Null otherwise.",
    }),
  createdAt: z.string(),
  answeredAt: z.string().nullable(),
  expiresAt: z.string(),
});

/** Channels and messages. Real-time updates arrive over the WebSocket (`/api/ws`). */
export function chatRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const coding = codingServices(deps);
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels",
      tags,
      security,
      summary:
        "Public channels, the private ones you belong to and those limited to a role you hold, with your unread count and the last message",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ channels: z.array(Channel) })), ...errors },
    }),
    async (c) => {
      const rows = await listChannels(db, c.get("user").id, c.req.valid("param").orgId);
      return c.json(
        {
          channels: rows.map((r) => ({
            id: r.id,
            name: r.name,
            topic: r.topic,
            visibility: r.visibility,
            audienceRoleIds: r.audienceRoleIds,
            isMember: r.isMember,
            seenAsAdmin: r.seenAsAdmin,
            createdByUserId: r.createdByUserId,
            createdAt: r.createdAt.toISOString(),
            groupId: r.groupId,
            position: r.position,
            replyInThreads: r.replyInThreads,
            voice: r.voice,
            leadAgentId: r.leadAgentId,
            unreadCount: r.unreadCount,
            mentionCount: r.mentionCount,
            lastReadAt: iso(r.lastReadAt),
            muted: r.muted,
            can: r.can,
            agentIds: r.agentIds,
            agentCount: r.agentCount,
            personIds: r.personIds,
            personCount: r.personCount,
            lastMessage: r.lastMessage ? { ...r.lastMessage, createdAt: r.lastMessage.createdAt.toISOString() } : null,
          })),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/active-runs",
      tags,
      security,
      summary: "Agents working now in the conversations you are in (any member)",
      description:
        "Agent runs queued, running or waiting (approval or an answer) in the channels and DMs you are a member of, newest first (at most 100), and work agents handed each other from there (listed where it was handed off, with `forAgentId`). Never another person's DM or a private channel you're not in. No cost.",
      request: { params: OrgParams },
      responses: {
        200: json(
          z.object({
            runs: z.array(
              z
                .object({
                  runId: z.uuid(),
                  agentId: z.uuid(),
                  channelId: z.uuid(),
                  channelKind: z.enum(["channel", "dm"]),
                  channelName: z.string().nullable().openapi({ description: "Null for a DM." }),
                  threadId: z.uuid().nullable().openapi({ description: "Null: the main timeline (DMs are flat)." }),
                  status: z.enum(["queued", "running", "waiting_approval", "waiting_input"]),
                  startedAt: z.string().nullable(),
                  createdAt: z.string(),
                  label: z
                    .string()
                    .nullable()
                    .openapi({ description: "What it works on: the thread's title, else its first message (≤ 80)." }),
                  pendingMessageIds: z.array(z.uuid()).openapi({
                    description: "Messages sent to it while it works that it hasn't read yet.",
                  }),
                  background: z.boolean().openapi({
                    description: "A routine's work in the background: people's messages never go to it.",
                  }),
                  work: z
                    .object({
                      id: z.uuid(),
                      title: z.string(),
                      plan: z.object({ done: z.number().int(), total: z.number().int() }).nullable(),
                      since: z.string(),
                    })
                    .nullable()
                    .openapi({ description: "Long work in the background (ADR 0121): its title, plan and start." }),
                  forAgentId: z.uuid().nullable().openapi({
                    description:
                      "Work another agent handed it: that agent. It is listed where it was handed off (`channelId`, `threadId`), never in the two agents' DM.",
                  }),
                  anchorMessageId: z
                    .uuid()
                    .nullable()
                    .openapi({ description: "The reply that handed it off, once posted." }),
                })
                .openapi("WorkingRun"),
            ),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const runs = await listWorkingRuns(db, c.get("user").id, c.req.valid("param").orgId);
      return c.json({ runs }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels",
      tags,
      security,
      summary: "Create a channel (you join it)",
      request: {
        params: OrgParams,
        body: body(
          z.object({
            name: z.string().min(1).max(80),
            topic: z.string().max(500).optional(),
            visibility: z.enum(["public", "private"]).optional(),
            audienceRoleIds: z.array(z.uuid()).max(100).optional().openapi({
              description:
                "Private only: people holding one of these roles (departments) also see it and may join (ADR 0125); empty: invite only.",
            }),
            groupId: z.uuid().nullable().optional().openapi({ description: "Put it in this sector (`agent-groups`)." }),
            voice: z.boolean().optional().openapi({
              description:
                "A voice channel (ADR 0298): its page is a call. Refused (409 `call.unavailable`) without calls.",
            }),
            members: z
              .array(z.union([z.object({ userId: z.string() }), z.object({ agentId: z.uuid() })]))
              .max(200)
              .optional()
              .openapi({
                description:
                  "Who joins it right after you, with the same checks as adding each one. Its agents answer in threads (ADR 0214) only when another person is among them, and never in a personal workspace.",
              }),
          }),
        ),
      },
      responses: { 201: json(Channel, "Created"), ...errors },
    }),
    async (c) => {
      if (c.req.valid("json").voice) {
        const calls = deps.extras?.calls;
        if (!calls || !(await callsAvailable(calls, c.req.valid("param").orgId))) {
          throw new ConflictError("Calls can't be started in this workspace now", "call.unavailable");
        }
      }
      const r = await createChannel(db, c.get("user").id, c.req.valid("param").orgId, c.req.valid("json"), {
        pubsub: adapters.pubsub,
      });
      return c.json(
        {
          id: r.id,
          name: r.name,
          topic: r.topic,
          visibility: r.visibility,
          audienceRoleIds: r.audienceRoleIds,
          isMember: true,
          createdByUserId: r.createdByUserId,
          createdAt: r.createdAt.toISOString(),
          groupId: r.groupId,
          position: r.position,
          replyInThreads: r.replyInThreads,
          voice: r.voice,
          leadAgentId: r.leadAgentId,
        },
        201,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels/{channelId}/join",
      tags,
      security,
      summary: "Join a public channel",
      request: { params: ChannelParams },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      await joinChannel(db, c.get("user").id, orgId, channelId, { pubsub: adapters.pubsub });
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels/{channelId}/card",
      tags,
      security,
      summary: "A #channel link's card: name, topic, counts, whether I'm in it (404 for a channel I can't see)",
      request: { params: ChannelParams },
      responses: {
        200: json(
          z.object({
            id: z.uuid(),
            name: z.string(),
            topic: z.string(),
            visibility: z.enum(["public", "private"]),
            audienceRoleIds: z.array(z.uuid()),
            isMember: z.boolean(),
            archived: z.boolean(),
            people: z.number().int(),
            agents: z.number().int(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      return c.json(await channelCard(db, c.get("user").id, orgId, channelId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/messages/{messageId}/card",
      tags,
      security,
      summary: "A message link's pill: where the message is and who wrote it, never its text",
      description:
        "404 for a message the viewer can't see: a private channel they can't see, a DM they aren't in, a file they can't read, a task they can't see, a deleted message. `name` is the channel's, for a DM who else is in it, for a file's or a task's conversation its title. `threadId`: the thread a reply is in, else null; a file's or a task's message always has one.",
      request: { params: OrgParams.extend({ messageId: z.uuid() }) },
      responses: {
        200: json(
          z.object({
            id: z.uuid(),
            channelId: z.uuid(),
            threadId: z.uuid().nullable(),
            kind: z.enum(["channel", "dm", "file", "task"]),
            name: z.string(),
            author: z.string(),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      return c.json(await messageCard(db, c.get("user").id, orgId, messageId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/refs/{id}",
      tags,
      security,
      summary: "What an internal id written in a text names, as its pill shows it",
      description:
        "A file, a task, or a message (a run's id: its reply; a background work's: its card, else where it started), only when the viewer may see it. 404 for anything else: the text shows the id as written.",
      request: { params: OrgParams.extend({ id: z.string().max(64) }) },
      responses: {
        200: json(
          z.discriminatedUnion("kind", [
            z.object({
              kind: z.literal("file"),
              id: z.uuid(),
              title: z.string(),
              artifactKind: z.string(),
              fileName: z.string().nullable(),
              contentType: z.string().nullable(),
            }),
            z.object({ kind: z.literal("task"), id: z.uuid(), number: z.number().int(), title: z.string() }),
            z.object({
              kind: z.literal("message"),
              message: z.object({
                id: z.uuid(),
                channelId: z.uuid(),
                threadId: z.uuid().nullable(),
                kind: z.enum(["channel", "dm", "file", "task"]),
                name: z.string(),
                author: z.string(),
              }),
            }),
          ]),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, id } = c.req.valid("param");
      return c.json(await idRef(db, c.get("user").id, orgId, id), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels/{channelId}/members",
      tags,
      security,
      summary: "People and agents in a channel",
      request: { params: ChannelParams },
      responses: {
        200: json(z.object({ members: z.array(z.object({ type: z.enum(["person", "agent"]), id: z.string() })) })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      return c.json({ members: await listChannelMembers(db, c.get("user").id, orgId, channelId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels/{channelId}/members",
      tags,
      security,
      summary: "Add a person or an agent to a channel (creator or admin; an agent also needs an admin or its owner)",
      request: {
        params: ChannelParams,
        body: body(
          z.union([
            z.object({ userId: z.string() }),
            z.object({
              agentId: z.uuid(),
              autoReply: z
                .boolean()
                .optional()
                .openapi({ description: "Answers here without a mention (router). Default true." }),
            }),
          ]),
        ),
      },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      await addChannelMember(db, c.get("user").id, orgId, channelId, c.req.valid("json"), { pubsub: adapters.pubsub });
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels/{channelId}/active-runs",
      tags,
      security,
      summary: "Agent runs still in progress here (call on load and reconnect to drop stale live rows)",
      request: { params: ChannelParams },
      responses: {
        200: json(
          z.object({
            runs: z.array(
              z.object({
                runId: z.uuid(),
                agentId: z.uuid(),
                channelId: z.uuid(),
                status: z.enum(["queued", "running", "waiting_approval", "waiting_input"]),
                threadId: z.uuid().nullable(),
                triggerMessageId: z.uuid(),
                startedAt: z.string().nullable(),
                heartbeatAt: z.string().nullable().openapi({ description: "Last sign of life of its worker." }),
                createdAt: z.string(),
                workingMs: z.number().int().openapi({
                  description:
                    "How long the work it is doing now has taken, in milliseconds, as this server counts it: since it last went back to work (after waiting for a person, an approval or its computer) or last posted, else since it was created. For the conversation's \"thinking for …\": count on from it with the app's own clock, never from `startedAt`, which stays at the run's first start.",
                }),
                pendingMessageIds: z.array(z.uuid()).openapi({
                  description:
                    "Messages sent while it works that it hasn't read yet. A message whose `meta.steeredRunIds` names a run that is not here, or is here without it in this list, was read (or handed on: `agent.run.redispatched`).",
                }),
                background: z.boolean().openapi({
                  description:
                    "Work in the background (a routine's, or long work, ADR 0121): not the conversation's working row.",
                }),
                replyInThread: z.boolean().openapi({
                  description:
                    "Asked in the main timeline, it answers in the thread under that message, as its channel said when it was asked (ADR 0214). `threadId` stays its conversation's root either way.",
                }),
              }),
            ),
            consults: z
              .array(
                z.object({
                  runId: z
                    .uuid()
                    .openapi({ description: "The asking run (it may have ended: the answer wakes the agent)." }),
                  agentId: z.uuid(),
                  consultedAgentId: z.uuid(),
                  channelId: z.uuid(),
                  threadId: z.uuid().nullable(),
                  since: z.string(),
                  kind: z
                    .enum(["question", "note"])
                    .openapi({ description: "A question (`ask_agent`) or work handed off (`tell_agent`)." }),
                }),
              )
              .openapi({
                description:
                  "Questions agents asked from here (`ask_agent`) and work they handed off (`tell_agent`) still open: the working line says it until `agent.consulted`.",
              }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      await requireChannelAccess(db, c.get("user").id, orgId, channelId);
      const [runs, consults] = await Promise.all([
        activeRunsIn(db, orgId, channelId),
        openConsultationsIn(db, orgId, channelId),
      ]);
      return c.json(
        {
          runs: runs.map((r) => ({
            ...r,
            status: r.status as "queued" | "running" | "waiting_approval" | "waiting_input",
          })),
          consults: consults.map((q) => ({ ...q, since: q.since.toISOString() })),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels/{channelId}/consultations",
      tags,
      security,
      summary:
        "Questions agents asked other agents from here, and work they handed them, latest first (drawn inside the reply that asked)",
      request: { params: ChannelParams },
      responses: {
        200: json(
          z.object({
            consultations: z.array(Consultation),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      await requireChannelAccess(db, c.get("user").id, orgId, channelId);
      const list = await consultationsIn(db, orgId, channelId);
      return c.json(
        {
          consultations: list.map((q) => ({
            ...q,
            progress: q.progress ? { ...q.progress, at: q.progress.at.toISOString() } : null,
            waitingSince: q.waitingSince?.toISOString() ?? null,
            createdAt: q.createdAt.toISOString(),
            answeredAt: q.answeredAt?.toISOString() ?? null,
            expiresAt: q.expiresAt.toISOString(),
          })),
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels/{channelId}/consultations/{consultationId}",
      tags,
      security,
      summary: "One question asked from here, opened: what the two agents said for it (read only)",
      description:
        "The question as it went into the agents' DM, the consulted agent's messages there and the cards it posted here (approvals, questions, secret requests), oldest first. Only this question's part of their DM; `whole=1` adds the other questions between the two agents asked from here (`others` counts them). Also from the DM of the agent it was asked of, where it left its trace, for a person who reads where it was asked. 404 otherwise.",
      request: {
        params: ChannelParams.extend({ consultationId: z.uuid() }),
        query: z.object({ whole: z.literal("1").optional() }),
      },
      responses: {
        200: json(z.object({ consultation: Consultation, messages: z.array(Message), others: z.number().int() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, channelId, consultationId } = c.req.valid("param");
      const userId = c.get("user").id;
      await requireChannelAccess(db, userId, orgId, channelId);
      // Asked from here, or handed to the agent of this DM for the person who reads it (its trace here).
      const found =
        (await consultationConversation(db, orgId, channelId, consultationId, {
          whole: c.req.valid("query").whole === "1",
        })) ?? (await handedConversation(db, orgId, channelId, consultationId, userId));
      if (!found) return apiError(c, 404, "not_found", "Question not found");
      const q = found.consultation;
      return c.json(
        {
          consultation: {
            ...q,
            progress: q.progress ? { ...q.progress, at: q.progress.at.toISOString() } : null,
            waitingSince: q.waitingSince?.toISOString() ?? null,
            createdAt: q.createdAt.toISOString(),
            answeredAt: q.answeredAt?.toISOString() ?? null,
            expiresAt: q.expiresAt.toISOString(),
          },
          messages: found.messages,
          others: found.others,
        },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels/{channelId}/messages",
      tags,
      security,
      summary: "Messages of a channel or of one thread",
      request: {
        params: ChannelParams,
        query: z.object({
          threadId: z.uuid().optional(),
          before: z.iso.datetime().optional().openapi({ description: "Page backwards from this time." }),
          after: z.iso
            .datetime()
            .optional()
            .openapi({ description: "Page forwards from this time: the oldest `limit` after it." }),
          around: z.uuid().optional().openapi({
            description:
              "The page with this top-level message in its middle (404 when it is deleted or not in this channel).",
          }),
          limit: z.coerce.number().int().min(1).max(200).optional(),
          include: z.string().optional().openapi({
            description:
              "`replies`: add reply count, last activity and the latest replies per thread. `cards`: add `cards`, what the messages' live blocks, votes and question cards show, so they draw whole at once.",
          }),
        }),
      },
      responses: {
        200: json(
          z.object({
            messages: z.array(Message),
            cards: z
              .object({
                artifacts: z.array(ArtifactDetail),
                polls: z.array(Poll),
                choices: z.array(Choices),
                blocks: z.array(BlockState),
                approvals: z.array(Approval).optional().openapi({
                  description:
                    "The approvals these messages' cards ask for (`meta.approvalId`), each as `GET …/approvals/{approvalId}` answers it. Absent from an older server.",
                }),
              })
              .optional()
              .openapi({
                description:
                  "With `include=cards`: each card on these messages at the version it shows, with its state, the details of the files they attach (in `artifacts`, as `GET …/artifacts/{artifactId}` answers them, the newest 40) and the approvals their cards ask for (cards the reader can't see are left out).",
              }),
          }),
        ),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const q = c.req.valid("query");
      const userId = c.get("user").id;
      const include = q.include?.split(",") ?? [];
      const messages = await listMessages(db, userId, orgId, channelId, {
        threadId: q.threadId,
        before: q.before ? new Date(q.before) : undefined,
        after: q.after ? new Date(q.after) : undefined,
        around: q.around,
        limit: q.limit,
        includeReplies: include.includes("replies"),
      });
      const artifacts = deps.extras?.artifacts;
      if (!include.includes("cards") || !artifacts) return c.json({ messages }, 200);
      const cards = await messageCards(artifacts, userId, orgId, messages);
      return c.json(
        { messages, cards: { ...cards, artifacts: await withPersonFacts(db, userId, orgId, cards.artifacts) } },
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels/{channelId}/messages",
      tags,
      security,
      summary: "Post a message",
      description:
        "@mentioning an agent that is a member of the channel starts an agent run; its reply streams over the WebSocket.",
      request: {
        params: ChannelParams,
        body: body(
          z.object({
            // Only a bound on what is parsed: the limit people are told is the engine's (`message.too_long`).
            body: z
              .string()
              .max(MAX_MESSAGE_LENGTH * 10)
              .openapi({
                description: `Markdown, up to ${MAX_MESSAGE_LENGTH} characters (400 \`message.too_long\` with \`params.length\` and \`params.max\`). May be empty only when \`attachments\` has files or \`media\` or \`forward\` is set.`,
              }),
            threadId: z.uuid().nullable().optional(),
            replyTo: z.uuid().nullable().optional().openapi({
              description:
                "Quote reply: a message of this channel and, from a thread, of that thread. Stored as `meta.replyTo` ({ messageId, threadId, author, authorName, excerpt, mediaKind?, deleted? }), `deleted` once the original is gone; `mediaKind` (`gif` or `sticker`) when the quoted message has one (ADR 0091), so a quote of a GIF or sticker with no text still says what it was.",
            }),
            media: z
              .discriminatedUnion("kind", [
                z.object({ kind: z.literal("gif"), id: z.string().max(64) }),
                z.object({ kind: z.literal("sticker"), agentId: z.uuid(), mood: z.enum(STICKER_MOODS) }),
              ])
              .optional()
              .openapi({
                description:
                  "A GIF (its `id` from `GET …/gifs`) or an agent's sticker (ADR 0091); `body` may be empty then. Looked up on the server and stored as `meta.media`: a GIF as { kind, provider, id, title, width, height } at the workspace's rating, a sticker as { kind, agentId, mood } of an agent of this workspace. 422 `message.media_off` (GIFs or stickers off here, or no GIF provider), 422 `message.media_not_found`.",
              }),
            attachments: z.array(z.uuid()).max(10).optional().openapi({
              description:
                "Files (artifact ids) you uploaded or files of this channel. Stored as `meta.artifacts` ({ id, version, title }).",
            }),
            openThread: z.boolean().optional().openapi({
              description:
                'Sent from the thread panel ("Responder"), with `threadId`: the thread gets `openedByReplyAt`, so from this reply on the channel shows one line instead of its replies.',
            }),
            askOnce: z.array(z.uuid()).max(10).optional().openapi({
              description:
                "Agents `body` mentions that aren't in this channel, to answer this one message without joining it: each reads the message and its thread, nothing else of the channel. Only from who could add that agent here (403 otherwise). One already in the channel, or that `body` doesn't mention, is ignored, and so is any on a reply under a message of one file, which goes to that file's comments.",
            }),
            steer: z.literal("now").optional().openapi({
              description:
                "Sent while an agent works here (it goes into its task): stop its current model call and read this message now. Without it, the agent reads it at its next step.",
            }),
            liveRef: z
              .object({ artifactId: z.uuid(), selection: LiveSelection.optional() })
              .nullable()
              .optional()
              .openapi({
                description:
                  "In a live file's conversation (ADR 0199): what you had selected in the file. Stored as `meta.liveRef` ({ artifactId, kind, title, selection? }) and shown as the message's `liveRef`. Only that conversation's own file (400 `message.live_ref`).",
              }),
            quotes: z
              .array(
                z.object({
                  text: z.string().max(QUOTE_TEXT_CHARS * 2),
                  messageId: z.uuid().optional(),
                  artifactId: z.uuid().optional(),
                }),
              )
              .max(MAX_MESSAGE_QUOTES)
              .optional()
              .openapi({
                description: `"Citar": the passages quoted in \`body\` as Markdown quote lines, in order, each with its source: \`messageId\` (a message of this channel and, from a thread, of that thread, as \`replyTo\`) or \`artifactId\` (this conversation's own file, ADR 0199, or a file of this channel: a panel, a document or a page a message here carries). Stored as \`meta.quotes\` ({ text, source: { kind: "message", messageId, threadId, author, authorName } | { kind: "file", artifactId, title } }), up to ${MAX_MESSAGE_QUOTES}, ${QUOTE_TEXT_CHARS} characters each; a passage its message doesn't hold, or a source that can't be quoted here, is left out (its words stay in \`body\`). A message quoting only one agent's words is for that agent, as a quote reply is.`,
              }),
            forward: z.uuid().optional().openapi({
              description:
                "Forward a message (ADR 0337): any message you can read, passed on to this conversation with `body` as your own comment, which may be empty. Not with `threadId` (400 `message.forward_thread`). Stored as `meta.forwarded` ({ messageId, author, authorName, body, createdAt, outside?, voice? }), the message as it is now; its GIF or sticker becomes `meta.media` and its files join `meta.artifacts`, copied here when people here couldn't open them (a copy is at most 256 MB). 404 `message.forward_not_found`, 403 `message.forward_confidential`, 400 `message.forward_nothing` (a line the server wrote, or nothing left to pass on).",
            }),
            codingRefs: z
              .array(
                z.object({
                  handle: z.string().regex(/^[a-z0-9-]{2,32}$/),
                  connectionId: z.uuid(),
                  sessionId: z.string().min(1).max(512),
                }),
              )
              .max(5)
              .optional()
              .openapi({
                description:
                  "Coding sessions of yours `body` names as `#handle` (from `GET …/coding-sessions`). Each becomes readable by this conversation and is stored as `meta.codingRefs` (handle → its `title` and the `id` for `GET …/coding-tasks/{id}`). One that can't be shown stays plain words.",
              }),
            clientId: z
              .string()
              .max(64)
              .optional()
              .openapi({ description: "Your id for the optimistic copy; echoed back on the message and its event." }),
            untyped: z.boolean().optional().openapi({
              description:
                "The person sent `body` with a button: an app or an agent worded it (a ready answer, a request the button makes), even in part. Stored as `meta.untyped`. The agents answer it as any message, and it never counts as the person's own words where only those can let something go out without asking (ADR 0338).",
            }),
          }),
        ),
      },
      responses: {
        201: json(Message, "Created"),
        422: errorResponse("A GIF or sticker that can't be sent (`message.media_off`, `message.media_not_found`)"),
        429: errorResponse("Too many messages"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const user = c.get("user");
      const limit = await adapters.rateLimiter.consume(`post:${user.id}`, { limit: 30, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      const started = performance.now();
      const { codingRefs, untyped, ...input } = c.req.valid("json");
      let message: MessageView;
      try {
        const shown = codingRefs?.length
          ? await linkCodingSessions(coding, user.id, orgId, channelId, input.body, codingRefs)
          : {};
        message = await postPersonMessage(
          {
            db,
            pubsub: adapters.pubsub,
            judge: deps.extras?.context?.judge,
            talker: deps.extras?.talker,
            gifs: adapters.gifs,
            files: deps.extras?.artifacts,
          },
          user.id,
          orgId,
          channelId,
          {
            ...input,
            origin: "app",
            meta: { ...(Object.keys(shown).length > 0 && { codingRefs: shown }), ...(untyped && { untyped }) },
          },
        );
      } catch (error) {
        // A GIF or sticker that can't go (ADR 0091): the request was fine, what it names can't be sent.
        if (error instanceof ValidationError && MEDIA_REFUSALS.includes(error.code)) {
          return apiError(c, 422, error.code, error.message);
        }
        throw error;
      }
      // Wake the workers now (router, runs, indexing) instead of waiting for the poll.
      deps.wakeWorkers?.();
      // post → `message.created` published (the commit and the event happen inside postPersonMessage).
      c.header("server-timing", `created;dur=${(performance.now() - started).toFixed(1)}`);
      return c.json(message, 201);
    },
  );

  const MessageParams = OrgParams.extend({ messageId: z.uuid() });
  const changes = { db, pubsub: adapters.pubsub, artifacts: deps.extras?.artifacts };
  /** Changing a message counts against the same limit as posting one. */
  const postingAllowed = async (userId: string) =>
    (await adapters.rateLimiter.consume(`post:${userId}`, { limit: 30, windowMs: 10_000 })).allowed;

  app.openapi(
    createRoute({
      method: "patch",
      path: "/organizations/{orgId}/messages/{messageId}",
      tags,
      security,
      summary: "Edit a message you wrote",
      description:
        "Its words alone: files, the quote and the thread stay. What it said before is kept (`GET …/versions`) and `editedAt` is set. It asks no agent and notifies nobody; a person it no longer mentions loses that notification. Members see `message.created` with `changed`. 409 `message.not_editable`: a voice message, a GIF or files with no words, an answer given on a card, a line the server wrote, or a confidential thread.",
      request: {
        params: MessageParams,
        body: body(
          z.object({
            body: z
              .string()
              .max(MAX_MESSAGE_LENGTH * 10)
              .openapi({ description: `Markdown, up to ${MAX_MESSAGE_LENGTH} characters (400 \`message.too_long\`).` }),
          }),
        ),
      },
      responses: { 200: json(Message), 429: errorResponse("Too many changes"), ...errors },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await postingAllowed(user.id))) return apiError(c, 429, "rate_limited", "Slow down");
      const message = await editMessage(changes, user.id, orgId, messageId, c.req.valid("json"));
      deps.wakeWorkers?.();
      return c.json(message, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "delete",
      path: "/organizations/{orgId}/messages/{messageId}",
      tags,
      security,
      summary: "Delete a message",
      description: `One you wrote or, in a channel, anyone's for whoever has \`administrator\`. Its words, its pin and the files made for it alone go from everywhere at once, and replies and quotes say it is gone. With replies under it, it keeps its place with no words (\`deleted\`). Members see \`message.deleted\`. For ${DELETED_MESSAGE_DAYS} days \`POST …/restore\` brings it back; then its words are erased. Deleted already: 204. 409 \`message.not_deletable\`: a line that stands for a thread, a task, a file, a mission or a code session. 409 \`message.waiting\`: an agent's or an app's with something on it not settled yet (an approval, a question, work under way).`,
      request: { params: MessageParams },
      responses: { 204: noContent[204], 429: errorResponse("Too many changes"), ...errors },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await postingAllowed(user.id))) return apiError(c, 429, "rate_limited", "Slow down");
      await deleteMessage(changes, user.id, orgId, messageId);
      deps.wakeWorkers?.();
      return c.body(null, 204);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/messages/{messageId}/restore",
      tags,
      security,
      summary: "Bring back a message you deleted (Undo)",
      description:
        "As it was, with its files and what was remembered from it. Members see `message.created` with `changed`. 404 `message.erased` once its words were erased, or when its thread became confidential meanwhile.",
      request: { params: MessageParams },
      responses: { 200: json(Message), 429: errorResponse("Too many changes"), ...errors },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      const user = c.get("user");
      if (!(await postingAllowed(user.id))) return apiError(c, 429, "rate_limited", "Slow down");
      const message = await restoreMessage(changes, user.id, orgId, messageId);
      deps.wakeWorkers?.();
      return c.json(message, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/messages/{messageId}/versions",
      tags,
      security,
      summary: "What a message said before each edit",
      description:
        "For whoever reads the conversation: its words now first, then each earlier version, newest first, with when it came to say that. Anything that looks like a key or a password is masked in the earlier ones. 404 for a deleted message and in a confidential thread.",
      request: { params: MessageParams },
      responses: {
        200: json(z.object({ versions: z.array(z.object({ body: z.string(), at: z.string() })) })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      return c.json({ versions: await messageVersionsOf(db, c.get("user").id, orgId, messageId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/channels/{channelId}/summary",
      tags,
      security,
      summary: "Sum up a conversation for you alone",
      description:
        "The conversation's latest messages, or one thread's with `threadId`, summed up in your language on the workspace's summary model. Nothing is posted, and nobody in the conversation is told. Confidential messages (ADR 0190) are left out. `agentId`: the agent to show it from (the channel's lead, else the first one here you may talk to). 409 `summary.no_model` when no API key here can write it (its `params.agentId` is that agent, so the app can offer to ask them instead); 409 `summary.nothing` when there is nothing to sum up; 402 `person_limit` past your monthly AI limit.",
      request: {
        params: ChannelParams,
        body: body(z.object({ threadId: z.uuid().nullable().optional() })),
      },
      responses: {
        200: json(z.object({ text: z.string().openapi({ description: "Markdown." }), agentId: z.uuid().nullable() })),
        402: errorResponse("Past your monthly AI limit (`person_limit`)"),
        429: errorResponse("Too many requests"),
        503: errorResponse("The AI didn't answer (`provider_error`)"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const userId = c.get("user").id;
      const limit = await adapters.rateLimiter.consume(`summary:${userId}`, { limit: 5, windowMs: 60_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      const context = deps.extras?.context;
      if (!context) return apiError(c, 409, "summary.no_model", "Summaries are not available on this server");
      return c.json(await summarizeForReader(context, userId, orgId, channelId, c.req.valid("json").threadId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/messages/{messageId}/answer-now",
      tags,
      security,
      summary: "Once an AI is connected, the agent answers what it couldn't (Responder agora)",
      description:
        "The id is a no-AI card (`meta.noAi`: its agent's failed run in that conversation starts again on the person's message) or the person's message (its failed runs start again on that same message, \"Tentar de novo\" with no second copy, else a `no_ai` decision is routed again; long work goes on with its own Continuar). Who asked, the agent's owner or an admin. 409 `ai.still_missing` while there's still no AI; 409 `run.not_restartable` when that run had already done something (a tool, a reply, an approval), so starting over would repeat it; 403 `audience.only` or `audience.nobody` when the agent no longer answers who asked (an agent moved onto a plan answers only its owner until they turn on \"Atende outras pessoas\"). Pressed again, it returns the runs that answer it. On a long-work pause card (`usage_paused`, ADR 0118) it is Continuar agora: where the agent's long work never uses paid extra usage (someone else's plan lent to it, or the team's right hand) the run goes on up to the plan's own allowance, and 409 `run.continue_extra_off` once that window is used up (`run.continue_extra_used_up` when the plan has no extra usage left).",
      request: { params: OrgParams.extend({ messageId: z.uuid() }) },
      responses: {
        200: json(z.object({ runs: z.array(z.object({ agentId: z.uuid(), runId: z.uuid() })) })),
        429: errorResponse("Too many requests"),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      const user = c.get("user");
      // It sends the message again, in effect: the same limit as posting.
      const limit = await adapters.rateLimiter.consume(`post:${user.id}`, { limit: 30, windowMs: 10_000 });
      if (!limit.allowed) return apiError(c, 429, "rate_limited", "Slow down");
      const result = await answerNow(
        { ...aiStatusDeps(deps), db, pubsub: adapters.pubsub, router: deps.extras?.router ?? null },
        user.id,
        orgId,
        messageId,
      );
      deps.wakeWorkers?.();
      return c.json(result, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels/{channelId}/follow-ups",
      tags,
      security,
      summary: "Returns agents set here, still to come: the bar above the composer holds them",
      description:
        "An agent's `follow_up` brings it back to this conversation at a time (ADR 0037): a line nobody sees in the timeline, listed here while its wake is queued, the soonest first, with who may cancel it. A thread's are those with its `threadId`; the main timeline's have none. Live: a `message.created` of a `follow_up` notice here changes the list (set, canceled, come).",
      request: { params: ChannelParams },
      responses: { 200: json(z.object({ followUps: z.array(PendingReturn) })), ...errors },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      const userId = c.get("user").id;
      await requireChannelAccess(db, userId, orgId, channelId);
      const followUps = await pendingReturns(db, userId, orgId, { channelId });
      return c.json({ followUps }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/messages/{messageId}/cancel-follow-up",
      tags,
      security,
      summary: "Cancel a return an agent set (its follow-up)",
      description:
        "The id is the return's line (`meta.notice.kind` `follow_up`, `GET …/channels/{channelId}/follow-ups`). The person it is for, the agent's owner or an admin, reading the conversation; anyone else gets 403 `follow_up.not_yours`. The line changes in place (`message.created` with the same id) and the agent's status moves (`agent.status`); at its time the agent isn't woken. 409 `follow_up.not_pending` once it came or was canceled.",
      request: { params: OrgParams.extend({ messageId: z.uuid() }) },
      responses: { 204: noContent[204], ...errors },
    }),
    async (c) => {
      const { orgId, messageId } = c.req.valid("param");
      await cancelFollowUp({ db, pubsub: adapters.pubsub }, c.get("user").id, orgId, messageId);
      return c.body(null, 204);
    },
  );

  return app;
}
