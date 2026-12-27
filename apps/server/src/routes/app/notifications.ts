import { SCREEN_KINDS } from "@agenteschat/adapters";
import {
  agentCallsOn,
  askAdmins,
  askToTalk,
  decideTalkAsk,
  listNotifications,
  markAllNotificationsDone,
  markAllNotificationsRead,
  markNotificationDone,
  markNotificationRead,
  NOTICE_CATEGORIES,
  NOTIFICATION_FILTERS,
  NOTIFICATION_KINDS,
  type NoticePrefsView,
  noticePrefsView,
  notificationCounts,
  setNoticePref,
  snoozeNotification,
  talkAsksIn,
} from "@agenteschat/engine";
import { createRoute, z } from "@hono/zod-openapi";
import { ApprovalOrigin } from "./approvals";
import { type AppDeps, body, createAppRouter, errors, json, OrgParams, requireSession, security } from "./context";

const tags = ["Notifications"];

const Actor = z.object({ type: z.enum(["user", "agent"]), id: z.string() });

/** Where a notification is from and what it opens. */
export const NotificationSource = z.object({
  channelId: z.string().optional(),
  threadId: z.string().optional(),
  messageId: z.string().optional(),
  dmId: z.string().optional(),
  issueId: z.string().optional(),
  issueNumber: z.number().int().optional(),
  topicId: z.string().optional(),
  approvalId: z.string().optional(),
  questionId: z.string().optional(),
  missionId: z.string().optional(),
  routineId: z.string().optional(),
  machineId: z.string().optional(),
  handoffId: z.string().optional(),
  proposalId: z
    .string()
    .optional()
    .openapi({ description: "`change_request`: the proposal to decide (`POST …/proposals/{id}/accept`)." }),
  action: z.string().optional().openapi({
    description:
      "`change_request` of a right hand's card (`messageId`, `GET …/action-cards/{messageId}`): its action. `team_proposal`, `connect_app` and `install_skill` are answered on the card in the conversation; `label` is the app or the skill, `latest.agents` how many agents.",
  }),
  screen: z.enum(SCREEN_KINDS).optional(),
  agentId: z
    .string()
    .optional()
    .openapi({ description: "`org_standing` to `agent_hold`: the agent held (its name in `label`)." }),
  userId: z
    .string()
    .optional()
    .openapi({ description: "`agent_unreached`: the routine's creator, whom the agent's owner may let in." }),
  dashboardId: z
    .string()
    .optional()
    .openapi({ description: "`widget_alert`, `widget_failed`, `dashboard_proposal`: the board (ADR 0135)." }),
  widgetId: z.string().optional().openapi({ description: "`widget_alert`, `widget_failed`: the widget." }),
  artifactId: z.string().optional().openapi({
    description: "A message in a live file's conversation (ADR 0199): the file, opened with it at `messageId`.",
  }),
  codeSessionId: z.string().optional().openapi({
    description: "A message in a code session's conversation (ADR 0215): the session, opened on the Code page.",
  }),
  accountId: z
    .string()
    .optional()
    .openapi({ description: "`plan_lent`: the plan's account (`POST …/ai-accounts/{id}/take-back`)." }),
  requestId: z.string().optional().openapi({
    description: "`device.access_request`, `device.join_request`: the request; `talk_request`: the talk ask to decide.",
  }),
  mailThreadId: z.string().optional().openapi({
    description: "`mail_unanswered` of one conversation: which, in the email of the agent `agentId`.",
  }),
  label: z.string().optional(),
});

const Notification = z
  .object({
    id: z.uuid(),
    kind: z.enum(NOTIFICATION_KINDS),
    waiting: z.boolean(),
    actors: z.array(Actor),
    count: z.number().int(),
    source: NotificationSource,
    latest: z.object({
      text: z.string().optional(),
      title: z.string().optional(),
      emojis: z.array(z.string()).optional(),
      quote: z.string().optional(),
      statusFrom: z.string().optional(),
      statusTo: z.string().optional(),
      billingHold: z.string().optional().openapi({
        description:
          "`org_standing`: the billing hold put on (`payment`, `unpaid`, `ended`), said in the person's words.",
      }),
      steps: z
        .object({ done: z.number().int(), total: z.number().int(), failedAt: z.number().int().optional() })
        .optional(),
      suggestions: z.array(z.string()).optional(),
      context: z.string().optional().openapi({
        description: "`agent_question`: the message its run posted just before asking (markdown), what it refers to.",
      }),
      expiresAt: z.string().optional(),
      round: z.number().int().optional(),
      rounds: z.number().int().optional(),
      reason: z.string().optional().openapi({
        description:
          "`routine_paused`: why it paused; `routine_failed`: its run's code; `routine_stalled`: `waiting_ai` when the agent's AI can't run on its computer (all coded).",
      }),
      detail: z.string().optional().openapi({
        description:
          "`widget_failed` with `missing_credential`: why its agent has no AI (`no_key`, `not_signed_in`, `plan_not_shared`…, coded).",
      }),
      origin: ApprovalOrigin.optional().openapi({
        description: "`approval`: asked while nobody watched, by a routine or by unattended work.",
      }),
      names: z
        .array(z.string())
        .optional()
        .openapi({ description: "`join_request`: the first two people who asked, in the order they asked." }),
      diskUse: z.number().optional().openapi({ description: "`computer_disk_full`: the share of the disk in use." }),
      diskFreeGb: z.number().optional().openapi({ description: "`computer_disk_full`: the GB left on it." }),
      storage: z.boolean().optional().openapi({
        description: "`computer_disk_full`: the workspace's own Cloud computer, whose disk Settings › Storage shows.",
      }),
      since: z
        .string()
        .optional()
        .openapi({ description: "`computer_down`, `computer_back`: when the outage began (ISO)." }),
      runs: z
        .number()
        .int()
        .optional()
        .openapi({ description: "`computer_down`, `computer_back`: the runs that waited for the computer." }),
      agents: z
        .number()
        .int()
        .optional()
        .openapi({ description: "`change_request` of a team's card: how many agents it proposes." }),
      calls: z.number().int().optional().openapi({
        description: "`computer_down`, `computer_back`: the webhook calls its agents' routines took meanwhile.",
      }),
      failures: z
        .array(
          z.object({
            key: z.string(),
            agentId: z.string(),
            channelId: z.string(),
            threadId: z.string().optional(),
            messageId: z.string(),
            label: z.string().optional(),
          }),
        )
        .optional()
        .openapi({ description: "`run_failed`: every run the row stands for, failed for one cause close together." }),
      plan: z.string().optional().openapi({
        description:
          "`run_failed` on a computer brain: the plan's name its cause names; `plan_lent`, `plan_model_dropped`, `plan_near_limit`, `routine_waiting_plan`: the plan's.",
      }),
      resetsAt: z.string().optional().openapi({
        description:
          "`routine_waiting_plan`, `plan_near_limit`: when the plan's limit resets (ISO), when the plan said.",
      }),
      provider: z
        .string()
        .optional()
        .openapi({ description: "`plan_near_limit`: its coding plan's id, else its CLI's (`zai`, `claude_code`)." }),
      window: z.string().optional().openapi({
        description:
          "`plan_near_limit`: the limit almost full (`seven_day`, `seven_day_opus`, `seven_day_sonnet`, `monthly`).",
      }),
      percent: z.number().optional().openapi({
        description: "`usage_limit`: the share of the person's limit used; `plan_near_limit`: of the plan's.",
      }),
      routineIds: z
        .array(z.string())
        .optional()
        .openapi({ description: "`routine_waiting_plan`: the routines that wait, which `count` counts." }),
      nowModel: z.string().optional().openapi({
        description: "`plan_model_dropped`: the model the agent's turns run now (`title`: the one that left).",
      }),
      holdKind: z
        .string()
        .optional()
        .openapi({ description: "`org_standing` to `agent_hold`: `network` or `operator`, never the hold's reason." }),
      cloud: z.boolean().optional().openapi({
        description:
          "`org_standing` on agentes.chat Cloud: the apps read `text` as the restriction, with how to contest it.",
      }),
      still: z.number().optional().openapi({
        description:
          "A reminder of what the person left unread in the waiting inbox: how many things still wait, this one included.",
      }),
    }),
    readAt: z.string().nullable(),
    doneAt: z.string().nullable(),
    snoozedUntil: z.string().nullable(),
    createdAt: z.string(),
    updatedAt: z.string(),
  })
  .openapi("Notification");

const Filter = z.enum(NOTIFICATION_FILTERS);
const Counts = z.object({
  all: z.number().int(),
  mentions: z.number().int(),
  waiting: z.number().int(),
  unread: z.number().int(),
  reactions: z.number().int(),
});
const NotificationParams = OrgParams.extend({ notificationId: z.uuid() });

const TalkAsk = z
  .object({
    id: z.uuid(),
    agentId: z.uuid(),
    channelId: z.uuid(),
    messageId: z.uuid(),
    requesterUserId: z.string(),
    status: z.enum(["pending", "once", "always", "denied"]),
    decidedByUserId: z.string().nullable(),
    sentTo: z.array(z.string()).openapi({ description: "On the requester's own asks: whom it was sent to." }),
    canDecide: z.boolean(),
    createdAt: z.string(),
  })
  .openapi("TalkAsk");

const NoticeCategory = z.enum(NOTICE_CATEGORIES).openapi({
  description:
    "`waiting` (approvals, questions, help in the browser, anything waiting on you), `waitingEmail` (the email about approvals still waiting, no device's), `replies` (an agent's answer to you), `mentions` (people's mentions and DMs), `agentMentions` (agents' mentions and DMs), `agentCalls` (no notification: whether an agent may ring you, in a call, when something is urgent; off, only when you ask), `threads`, `tasks`, `routines` (missions and routines that stopped or failed), `computers`, `reactions`.",
});
const NoticePrefs = z.object({
  categories: z.array(z.object({ id: NoticeCategory, on: z.boolean() })),
  phones: z.number().int().openapi({ description: "Your phones that get pushes (the phone app)." }),
});
/** Categories an installed phone app from before them has no words for: its settings would show their key. */
const NEWER_CATEGORIES: ReadonlySet<string> = new Set(["waitingEmail", "agentMentions"]);
const AllQuery = z.object({
  all: z.enum(["1", "2"]).optional().openapi({
    description:
      "`2`: every category, `agentCalls` where agents may call people. `1`: without `agentCalls`. Absent: without `waitingEmail` and `agentMentions` either. Older apps have no words for those.",
  }),
});

/**
 * The person's inbox: mentions, thread replies, DMs, agents' questions,
 * issues, approvals, missions, routines, reactions. Live
 * updates arrive on the WebSocket as user events (`notification.upserted`,
 * `notification.removed`, `notification.counts`).
 */
export function notificationRoutes(deps: AppDeps) {
  const { db, adapters } = deps;
  const app = createAppRouter(deps);
  app.use("/organizations/*", requireSession(deps.auth));
  const nd = { db, pubsub: adapters.pubsub };
  /** What this app shows: `waitingEmail` only where the server sends email, `agentCalls` where agents may call. */
  const shownPrefs = async (view: NoticePrefsView, orgId: string, all?: "1" | "2"): Promise<NoticePrefsView> => {
    const calls = all === "2" && deps.extras?.calls;
    const agentCalls = calls && (await agentCallsOn(calls, orgId));
    return {
      ...view,
      categories: view.categories.filter(({ id }) =>
        id === "agentCalls"
          ? agentCalls
          : (all || !NEWER_CATEGORIES.has(id)) && (id !== "waitingEmail" || adapters.email.delivers === true),
      ),
    };
  };

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/notifications",
      tags,
      security,
      summary: "The inbox: waiting first, then newest; counts per filter (done and snoozed left out)",
      request: {
        params: OrgParams,
        query: z.object({
          filter: Filter.optional(),
          cursor: z.string().max(400).optional(),
          limit: z.coerce.number().int().min(1).max(100).optional(),
        }),
      },
      responses: {
        200: json(z.object({ items: z.array(Notification), counts: Counts, nextCursor: z.string().nullable() })),
        ...errors,
      },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const q = c.req.valid("query");
      return c.json(await listNotifications(nd, c.get("user").id, orgId, q), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/notifications/count",
      tags,
      security,
      summary: "Unread and waiting (the sidebar badge)",
      request: { params: OrgParams },
      responses: { 200: json(z.object({ unread: z.number().int(), waiting: z.number().int() })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      return c.json(await notificationCounts(nd, c.get("user").id, orgId), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/notifications/read-all",
      tags,
      security,
      summary: "Mark everything (in a filter) read; returns the ids changed, for the undo",
      request: { params: OrgParams, body: body(z.object({ filter: Filter.optional() })) },
      responses: { 200: json(z.object({ ids: z.array(z.uuid()) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { filter } = c.req.valid("json");
      return c.json(await markAllNotificationsRead(nd, c.get("user").id, orgId, filter), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/notifications/done-all",
      tags,
      security,
      summary: "Done for everything (in a filter) but what waits on you; returns the ids changed, for the undo",
      description:
        "Each leaves the inbox as with `POST …/{notificationId}/done` (undo it there with `done: false`). Approvals and questions waiting on you stay until answered; `waiting` and `done` change nothing.",
      request: { params: OrgParams, body: body(z.object({ filter: Filter.optional() })) },
      responses: { 200: json(z.object({ ids: z.array(z.uuid()) })), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { filter } = c.req.valid("json");
      return c.json(await markAllNotificationsDone(nd, c.get("user").id, orgId, filter), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/notifications/{notificationId}/read",
      tags,
      security,
      summary: "Mark one read or unread",
      request: { params: NotificationParams, body: body(z.object({ read: z.boolean() })) },
      responses: { 200: json(Notification), ...errors },
    }),
    async (c) => {
      const { orgId, notificationId } = c.req.valid("param");
      const { read } = c.req.valid("json");
      return c.json(await markNotificationRead(nd, c.get("user").id, orgId, notificationId, read), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/notifications/{notificationId}/done",
      tags,
      security,
      summary: "Done (out of the inbox), or undo it",
      request: { params: NotificationParams, body: body(z.object({ done: z.boolean() })) },
      responses: { 200: json(Notification), ...errors },
    }),
    async (c) => {
      const { orgId, notificationId } = c.req.valid("param");
      const { done } = c.req.valid("json");
      return c.json(await markNotificationDone(nd, c.get("user").id, orgId, notificationId, done), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/notifications/{notificationId}/snooze",
      tags,
      security,
      summary: "Hide it until a time (it comes back on top); `until: null` undoes it",
      request: {
        params: NotificationParams,
        body: body(z.object({ until: z.iso.datetime({ offset: true }).nullable() })),
      },
      responses: { 200: json(Notification), ...errors },
    }),
    async (c) => {
      const { orgId, notificationId } = c.req.valid("param");
      const { until } = c.req.valid("json");
      return c.json(
        await snoozeNotification(nd, c.get("user").id, orgId, notificationId, until === null ? null : new Date(until)),
        200,
      );
    },
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/notification-prefs",
      tags,
      security,
      summary: "What reaches my devices as a notification in this workspace",
      description:
        "Per category, on or off (ADR 0071 §8): pushes to the phone app and browsers, and the desktop app's banners. The inbox keeps everything either way.",
      request: { params: OrgParams, query: AllQuery },
      responses: { 200: json(NoticePrefs), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const view = await noticePrefsView(db, orgId, c.get("user").id);
      return c.json(await shownPrefs(view, orgId, c.req.valid("query").all), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "put",
      path: "/organizations/{orgId}/notification-prefs",
      tags,
      security,
      summary: "Turn one category of notifications on or off for me in this workspace",
      request: {
        params: OrgParams,
        query: AllQuery,
        body: body(z.object({ category: NoticeCategory, on: z.boolean() })),
      },
      responses: { 200: json(NoticePrefs), ...errors },
    }),
    async (c) => {
      const { orgId } = c.req.valid("param");
      const { category, on } = c.req.valid("json");
      const { all } = c.req.valid("query");
      const userId = c.get("user").id;
      // An app that shows one switch for both means both: it has no other to quiet the agents'.
      if (!all && category === "mentions") await setNoticePref(db, orgId, userId, "agentMentions", on);
      return c.json(await shownPrefs(await setNoticePref(db, orgId, userId, category, on), orgId, all), 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/admin-asks",
      tags,
      security,
      summary: '"Pedir a um admin": an inbox row for whoever may do it, which does it or opens where it is done',
      description:
        "`channel_agent` (`channelId`, `agentId`): who manages channels, an Adicionar on the row, done once the agent is added. `create_agents`: who gives roles. `webhook` (`provider`): who sets up connectors. `voice`: the server's owner, to choose what turns voice into text (Settings › Voice). `connector` (`messageId`): who manages connectors, to connect what an agent's Connect card names; done once it is connected. Refused: `admin_ask.self` (409) to someone who may do it.",
      request: {
        params: OrgParams,
        body: body(
          z.discriminatedUnion("what", [
            z.object({ what: z.literal("channel_agent"), channelId: z.uuid(), agentId: z.uuid() }),
            z.object({ what: z.literal("create_agents") }),
            z.object({ what: z.literal("webhook"), provider: z.enum(["github", "sentry"]) }),
            z.object({ what: z.literal("voice") }),
            z.object({ what: z.literal("connector"), messageId: z.uuid() }),
          ]),
        ),
      },
      responses: { 200: json(z.object({ sent: z.number().int() })), ...errors },
    }),
    async (c) => c.json(await askAdmins(nd, c.get("user").id, c.req.valid("param").orgId, c.req.valid("json")), 200),
  );

  app.openapi(
    createRoute({
      method: "get",
      path: "/organizations/{orgId}/channels/{channelId}/talk-asks",
      tags,
      security,
      summary: '"Pedir para falar" in a conversation: my own asks, and the waiting ones I may decide',
      request: { params: OrgParams.extend({ channelId: z.uuid() }) },
      responses: { 200: json(z.object({ asks: z.array(TalkAsk) })), ...errors },
    }),
    async (c) => {
      const { orgId, channelId } = c.req.valid("param");
      return c.json({ asks: await talkAsksIn(nd, c.get("user").id, orgId, channelId) }, 200);
    },
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/talk-asks",
      tags,
      security,
      summary: '"Pedir para falar": ask who looks after an agent my message named, which doesn\'t answer me, to let it',
      description:
        "Sent to the agent's owner (else who manages it) as a waiting inbox row. Refused: `talk_ask.not_yours` (403), `talk_ask.talks`, `talk_ask.not_here`, `talk_ask.not_audience` (their roles or this channel), `audience.plan_owner_only`, `talk_ask.nobody` (409). Asking again returns the same ask.",
      request: { params: OrgParams, body: body(z.object({ messageId: z.uuid(), agentId: z.uuid() })) },
      responses: { 200: json(TalkAsk), ...errors },
    }),
    async (c) => c.json(await askToTalk(nd, c.get("user").id, c.req.valid("param").orgId, c.req.valid("json")), 200),
  );

  app.openapi(
    createRoute({
      method: "post",
      path: "/organizations/{orgId}/talk-asks/{askId}/decide",
      tags,
      security,
      summary: "Decide a talk ask: answer this once, always (after adding them to who talks to it), or not now",
      description:
        "Who owns or manages the agent. `once` and `always` start the agent's run on the message. Refused: `talk_ask.not_decider` (403), `talk_ask.decided`, `talk_ask.not_added`, `talk_ask.not_here`, `talk_ask.kept_out` (the requester's roles or this channel), `audience.plan_owner_only` (409).",
      request: {
        params: OrgParams.extend({ askId: z.uuid() }),
        body: body(z.object({ decision: z.enum(["once", "always", "denied"]) })),
      },
      responses: { 200: json(TalkAsk), ...errors },
    }),
    async (c) => {
      const { orgId, askId } = c.req.valid("param");
      return c.json(await decideTalkAsk(nd, c.get("user").id, orgId, askId, c.req.valid("json").decision), 200);
    },
  );

  return app;
}
