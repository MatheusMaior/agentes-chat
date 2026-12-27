import type { AiStatus, AppNotification, NotificationKind, NotificationSource, RecentPlace } from "@agenteschat/client";
import { APP_PAGES } from "@agenteschat/client/lib/app-pages";
import { openTarget, ROUTINE_TROUBLE, targetPath } from "@agenteschat/client/lib/notifications";
import { STILL_HERE_KIND } from "../calls/logic";
import { deviceHref, deviceNoticeOf } from "../devices/logic";
import { isSafeId } from "../shared/logic";

/**
 * Where things open in the app (Expo Router paths). Deep links
 * (`agenteschat://chat/<id>`, `approval/<id>`, `mission/<id>`, `routines/<id>`, `activity`, `threads`,
 * `join-requests`), push payloads (ADR 0035 §4) and inbox items all end up here.
 */

export const IMPROVEMENTS_HREF = APP_PAGES.proposals.phone;

export type AppHref =
  | `/chat/${string}`
  | `/chat/${string}?thread=${string}`
  | `/chat/${string}?m=${string}`
  | `/chat/${string}?thread=${string}&m=${string}`
  | `/chat/${string}?end=1`
  | `/chat/${string}?thread=${string}&end=1`
  | `/approval/${string}`
  | `/question/${string}`
  | `/mission/${string}`
  | `/chat/${string}?handoff=${string}`
  | `/chat/${string}?thread=${string}&handoff=${string}`
  | `/agent/${string}`
  | `/agent-model/${string}`
  | `/agent-email/${string}`
  | `/agent-email-thread/${string}?thread=${string}`
  | `/computer/${string}`
  | `/handoff/${string}`
  | `/issues/${number}`
  | `/issues/${number}?m=${string}`
  | `/file/${string}`
  | `/file/${string}?m=${string}`
  | `/coding/${string}`
  | `/session/${string}`
  | `/routines/${string}`
  | `/settings/computers/${string}`
  | `/settings/devices/${string}`
  | `/settings/skills/${string}`
  | `/memory/${string}`
  | `/consultation/${string}?channel=${string}`
  | "/routines"
  | "/issues"
  | "/connectors"
  | `/connectors/tools?id=${string}`
  | "/me/members"
  | "/me/approvals"
  | "/me/account"
  | "/settings/right-hand"
  | "/settings/storage"
  | "/settings/email"
  | "/settings/computers"
  | "/settings/devices"
  | "/settings/skills"
  | "/activity"
  | "/conversations/threads"
  | "/join-requests"
  | "/computer-setup"
  | "/connect-ai?ready=1"
  | "/usage"
  | "/usage?view=people"
  | typeof IMPROVEMENTS_HREF
  | "/dashboards"
  | "/ai-accounts"
  | `/board/${string}`
  | `/widget/${string}`
  | `/call/${string}`
  | `/call-recap/${string}`;

/**
 * A live file, opened on its own screen (the file screen sends it on to its kind's); with `messageId`, its
 * conversation pushed over it at that message (ADR 0199).
 */
export const fileHref = (fileId: string, messageId?: string | null): AppHref =>
  isSafeId(messageId) ? `/file/${fileId}?m=${messageId}` : `/file/${fileId}`;

/** `messageId`: open at that message (`m=`: paged in, scrolled to and lit for a moment). */
export const chatHref = (channelId: string, threadId?: string | null, messageId?: string | null): AppHref => {
  const params = [
    threadId && threadId !== channelId ? `thread=${threadId}` : null,
    messageId ? `m=${messageId}` : null,
  ].filter(Boolean);
  return params.length ? `/chat/${channelId}?${params.join("&")}` : `/chat/${channelId}`;
};

/**
 * A conversation opened at its latest message (`end=1`), whatever "Abrir em" says and whatever is unread above it:
 * where a tapped push lands. A push goes out only for the first message of a group (`notify`), so its message falls
 * behind as more come, and a push left in the system's list is older still.
 */
export const chatEndHref = (channelId: string, threadId?: string | null): AppHref =>
  threadId && threadId !== channelId ? `/chat/${channelId}?thread=${threadId}&end=1` : `/chat/${channelId}?end=1`;

/** Where a place I was opens (`GET …/recents`): a task, a file or a code session on its screen, else its conversation. */
export function recentHref(p: RecentPlace): AppHref {
  if (p.kind === "task" && p.issueNumber != null) return `/issues/${p.issueNumber}`;
  if (p.kind === "file" && p.artifactId) return fileHref(p.artifactId);
  if (p.kind === "code" && p.codeSessionId) return `/coding/${p.codeSessionId}`;
  return chatHref(p.channelId, p.threadId);
}

/**
 * Two agents' conversation for a question asked in a conversation, read only. `group`: the questions of a row of
 * several asked agents, so the screen reaches each one's exchange.
 */
export const consultationHref = (consultationId: string, channelId: string, group?: readonly string[]): AppHref =>
  group && group.length > 1
    ? `/consultation/${consultationId}?channel=${channelId}&group=${group.join(",")}`
    : `/consultation/${consultationId}?channel=${channelId}`;

/** A routine's screen, or Rotinas when the id isn't one. */
export const routineHref = (routineId: unknown): AppHref =>
  isSafeId(routineId) ? `/routines/${routineId}` : "/routines";

/** A dashboard (ADR 0135), "home" for My Home, or the Dashboards list when the id isn't one. */
export const boardHref = (dashboardId: unknown): AppHref =>
  isSafeId(dashboardId) ? `/board/${dashboardId}` : "/dashboards";

/** A widget's screen, else its dashboard, else the Dashboards list. */
export const widgetHref = (widgetId: unknown, dashboardId?: unknown): AppHref =>
  isSafeId(widgetId) ? `/widget/${widgetId}` : boardHref(dashboardId);

/**
 * An agent's request for help in its browser opens in its conversation, with its card in control:
 * `/chat/<id>[?thread=<id>]&handoff=<id>`. Without the conversation (a bare deep link), `/handoff/<id>`
 * finds it first.
 */
export function handoffHref(handoffId: string, channelId?: unknown, threadId?: unknown): AppHref {
  if (!isSafeId(channelId)) return `/handoff/${handoffId}`;
  return isSafeId(threadId) && threadId !== channelId
    ? `/chat/${channelId}?thread=${threadId}&handoff=${handoffId}`
    : `/chat/${channelId}?handoff=${handoffId}`;
}

/** What a push carries for the deep link (the server's `PUSH_PLACE_KEYS`, packages/engine/src/push.ts). */
export interface PushPayload {
  orgId?: unknown;
  kind?: unknown;
  notificationId?: unknown;
  channelId?: unknown;
  threadId?: unknown;
  messageId?: unknown;
  dmId?: unknown;
  approvalId?: unknown;
  missionId?: unknown;
  handoffId?: unknown;
  routineId?: unknown;
  agentId?: unknown;
  machineId?: unknown;
  phoneId?: unknown;
  requestId?: unknown;
  topicId?: unknown;
  issueNumber?: unknown;
  dashboardId?: unknown;
  widgetId?: unknown;
  artifactId?: unknown;
  /** A call that rings or was missed (ADR 0297). */
  callId?: unknown;
}

const PUSH_IDS = [
  "channelId",
  "threadId",
  "messageId",
  "dmId",
  "approvalId",
  "missionId",
  "handoffId",
  "routineId",
  "agentId",
  "machineId",
  "topicId",
  "dashboardId",
  "widgetId",
  // A message in a live file's conversation (ADR 0199): the file.
  "artifactId",
  // A device's notifications (`device.*`): the phone, and the join or access request.
  "phoneId",
  "requestId",
] as const;

/** A push as the notification it names, from the ids it carried (checked), so it opens where its inbox row opens. */
export function pushAsNotification(p: PushPayload): Pick<AppNotification, "kind" | "source" | "actors" | "latest"> {
  const source: NotificationSource = {};
  for (const key of PUSH_IDS) {
    const v = p[key];
    // `phoneId` and `requestId` aren't in the shared type yet: device notifications carry them.
    if (isSafeId(v)) (source as Record<string, string>)[key] = v;
  }
  const issue = Number(p.issueNumber);
  if (Number.isSafeInteger(issue) && issue > 0) source.issueNumber = issue;
  return { kind: (typeof p.kind === "string" ? p.kind : "") as NotificationKind, source, actors: [], latest: {} };
}

/**
 * Where "your workspace's computer is ready" opens (its push, its row in Atividade): Connect an AI, saying the
 * computer is ready, while no agent has an AI yet (what comes next is connecting one); else the computer's wait,
 * which says it's ready. `ai` unknown: the computer's.
 */
export const computerReadyHref = (ai: Pick<AiStatus, "any" | "agents"> | undefined): AppHref =>
  ai !== undefined && !ai.any && ai.agents.length > 0 ? "/connect-ai?ready=1" : "/computer-setup";

/**
 * The screen a push opens: where its row in Atividade opens (`notificationHref`), a conversation at its latest
 * message (`chatEndHref`) rather than at the one that sent the push. A high-risk approval opens the request, and
 * someone asking to join opens the requests (neither is ever answered from the push). `ai`: the workspace's AI status,
 * for the computer being ready. Null: the app has no screen for it (`notificationWebPath`).
 */
export function hrefForPush(p: PushPayload, ai?: Pick<AiStatus, "any" | "agents">): AppHref | null {
  if (isSafeId(p.approvalId)) return `/approval/${p.approvalId}`;
  // A ringing call opens its screen, which answers or declines, and one that asks "Still here?" its own; a missed one,
  // the conversation it rang in.
  if (isSafeId(p.callId) && (p.kind === "call_incoming" || p.kind === STILL_HERE_KIND)) return `/call/${p.callId}`;
  if (p.kind === "call_missed" && isSafeId(p.channelId)) return chatEndHref(p.channelId);
  const n = pushAsNotification(p);
  const href = notificationHref(n, ai, "end");
  if (href) return href;
  if (isSafeId(p.missionId)) return `/mission/${p.missionId}`;
  return notificationWebPath(n, "x") ? null : "/activity";
}

/**
 * `agenteschat://chat/<id>?thread=<id>` (or the same path on its own) → the
 * route, checked; anything else → null.
 */
export function hrefFromUrl(url: string): AppHref | null {
  const m = /^(?:[a-z][a-z0-9+.-]*:\/\/)?\/?([a-z][a-z-]*)(?:\/([^?#/]+))?\/?(?:\?([^#]*))?/i.exec(url.trim());
  if (!m) return null;
  const [, screen = "", rawId, query = ""] = m;
  const id = rawId ? safeDecode(rawId) : undefined;
  switch (screen.toLowerCase()) {
    case "activity":
      return queryParam(query, "filter") === "proposals" ? IMPROVEMENTS_HREF : "/activity";
    case "threads":
      // Their list, pushed over the tabs in every workspace (the Drive took their tab: ADR 0035, 2026-11-29 addendum).
      return "/conversations/threads";
    case "join-requests":
      return "/join-requests";
    case "proposals":
      return IMPROVEMENTS_HREF;
    case "chat": {
      if (!isSafeId(id)) return null;
      const thread = queryParam(query, "thread");
      const handoff = queryParam(query, "handoff");
      if (isSafeId(handoff)) return handoffHref(handoff, id, thread);
      return chatHref(id, isSafeId(thread) ? thread : null);
    }
    case "approval":
      return isSafeId(id) ? `/approval/${id}` : null;
    case "mission":
      return isSafeId(id) ? `/mission/${id}` : null;
    case "agent":
      return isSafeId(id) ? `/agent/${id}` : null;
    case "handoff":
      return isSafeId(id) ? `/handoff/${id}` : null;
    case "routines":
      return id === undefined ? "/routines" : isSafeId(id) ? `/routines/${id}` : null;
    case "dashboards":
      return "/dashboards";
    case "board":
      return isSafeId(id) ? `/board/${id}` : null;
    case "drive": {
      // A live file, at a message of its conversation when named (ADR 0199).
      if (!isSafeId(id)) return null;
      return fileHref(id, queryParam(query, "m"));
    }
    case "widget":
      return isSafeId(id) ? `/widget/${id}` : null;
    default:
      return null;
  }
}

const safeDecode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return undefined;
  }
};

/** One query value (React Native's URLSearchParams lacks `get`). */
function queryParam(query: string, name: string): string | undefined {
  for (const pair of query.split("&")) {
    const [k, v = ""] = pair.split("=");
    if (k === name) return safeDecode(v.replace(/\+/g, " "));
  }
  return undefined;
}

/**
 * Where an inbox item opens in the app; null when the app has no screen for it. What a
 * routine found opens the agent's message in its conversation; a routine's trouble (failed, paused,
 * waiting for its computer), or what it found without a message, opens the routine, where its state says
 * what happened and how to fix it (as on the web). The computer being ready: `computerReadyHref` with the
 * workspace's AI status (`ai`). `at`: where a conversation opens, at the item's message or at its latest one
 * (`chatEndHref`, a push).
 */
export function notificationHref(
  n: Pick<AppNotification, "kind" | "source"> & Partial<Pick<AppNotification, "latest">>,
  ai?: Pick<AiStatus, "any" | "agents">,
  at: "message" | "end" = "message",
): AppHref | null {
  const s = n.source;
  if (n.kind === "computer_ready") return computerReadyHref(ai);
  // A routine that now runs as a script (ADR 0317) opens too, where its screen says it with "Voltar ao agente".
  if (
    ROUTINE_TROUBLE.has(n.kind) ||
    n.kind === "routine_script" ||
    (n.kind === "routine_finished" && !s.messageId && !s.threadId)
  )
    return routineHref(s.routineId);
  // Asking for one more browser profile: the agent's page, where its browsers are.
  if (
    n.kind === "agent_unreached" ||
    n.kind === "browser_profile_request" ||
    n.kind === "desktop_taken" ||
    n.kind === "audience_narrowed"
  )
    return isSafeId(s.agentId) ? `/agent/${s.agentId}` : null;
  if (n.kind === "approval") return isSafeId(s.approvalId) ? `/approval/${s.approvalId}` : null;
  // A sign-in on another device: Conta, where a new password on the web ends every other session.
  if (n.kind === "new_sign_in") return "/me/account";
  // The agent's model left its plan's list: its model, to choose another.
  if (n.kind === "plan_model_dropped") return isSafeId(s.agentId) ? `/agent-model/${s.agentId}` : null;
  // An agent paused on its budget: its page, where its budget is raised.
  if (n.kind === "budget_paused") return isSafeId(s.agentId) ? `/agent/${s.agentId}` : "/usage";
  // Someone gave an agent the person's plan: their AI accounts, where the agents on each plan are.
  // Whom a plan serves is the account's own: AI accounts too, where each account opens its usage.
  if (n.kind === "plan_lent" || n.kind === "plan_serves") return "/ai-accounts";
  // What the right hand found (ADR 0177 §1) opens where it is fixed: the AI accounts, the agent whose budget it is,
  // the computer, the connections. A database is reconnected on the web alone, and a cause this build doesn't know
  // has no screen: neither opens anything here, so the tap goes to its web page (`notificationWebPath`).
  if (n.kind === "team_watch") {
    const cause = n.latest?.reason;
    if (cause === "sign_in" || cause === "sign_in_soon" || cause === "sign_in_hold" || cause === "plan_limit")
      return "/ai-accounts";
    // The team rubbing: one agent's opens its page; a dashboard's stopped routines, the routines; a wall several agents
    // hit, the connections. Approvals several agents got have no screen of their own here: their web page.
    if (cause === "routines_orphaned") return "/routines";
    if (cause === "access_gap" || cause === "always_candidate")
      return isSafeId(s.agentId) ? `/agent/${s.agentId}` : cause === "access_gap" ? "/connectors" : null;
    if (cause === "budget_out" || cause === "budget_low") return isSafeId(s.agentId) ? `/agent/${s.agentId}` : "/usage";
    if (cause === "computer") return isSafeId(s.machineId) ? `/settings/devices/${s.machineId}` : "/settings/devices";
    return cause === "connector" || cause === "mailbox" ? "/connectors" : null;
  }
  // What an AI app created as the person: the newest agent, else the newest routine.
  if (n.kind === "app_created")
    return isSafeId(s.agentId) ? `/agent/${s.agentId}` : s.routineId ? routineHref(s.routineId) : null;
  if (n.kind === "join_request") return "/join-requests";
  if (n.kind === "proposal_waiting" || n.kind === "proposal_applied") return IMPROVEMENTS_HREF;
  // Someone who joined: Membros, where they now are (the app has no "say hi" of its own for them).
  if (n.kind === "invitation_accepted") return "/me/members";
  // Who approves for whom (ADR 0139): Configurações › Avançado › Aprovações, where it is set and declined.
  if (n.kind === "approval_cover") return "/me/approvals";
  // What the right hand does without asking: its own settings.
  if (n.kind === "right_hand_paused") return "/settings/right-hand";
  // An update of a skill from its link: the skill's page, where what waits is applied.
  if (n.kind === "skill_update") return isSafeId(s.skillId) ? `/settings/skills/${s.skillId}` : "/settings/skills";
  if (n.kind === "machine_connected")
    return isSafeId(s.machineId) ? `/settings/devices/${s.machineId}` : "/settings/devices";
  // A device's notice (someone's agent on it, asking for it, waiting for it, a computer asking to join): the device.
  const device = deviceNoticeOf(n);
  if (device) return deviceHref(device);
  // An agent held on agentes.chat Cloud: its page, where the hold shows. The workspace's own hold: the web's.
  if (n.kind === "org_standing") return isSafeId(s.agentId) ? `/agent/${s.agentId}` : null;
  // The month's Composio calls are counted in Uso.
  if (n.kind === "composio_limit") return "/usage";
  // Sending email stopped for the whole workspace, or its own domain went (ADR 0333).
  if (n.kind === "mail_paused" || n.kind === "mail_domain") return "/settings/email";
  // Email from outside that an agent left without an answer: that conversation, or its email with several.
  if (n.kind === "mail_unanswered" && isSafeId(s.agentId))
    return isSafeId(s.mailThreadId)
      ? `/agent-email-thread/${s.agentId}?thread=${s.mailThreadId}`
      : `/agent-email/${s.agentId}`;
  // Small decisions refused past the platform AI (ADR 0079): Uso, where the month's AI is (no purchase on the phone).
  if (n.kind === "platform_ai_refused") return "/usage";
  // A person's monthly limit (ADR 0141): IA e uso › Pessoas, where the people's months and one's own are.
  if (n.kind === "usage_limit") return "/usage?view=people";
  // A widget's alert or failure opens the widget; an agent asking to publish a dashboard, the dashboard (ADR 0135).
  if (n.kind === "widget_alert" || n.kind === "widget_failed") return widgetHref(s.widgetId, s.dashboardId);
  if (n.kind === "dashboard_proposal") return boardHref(s.dashboardId);
  // The workspace's own Cloud computer's disk is almost full: Armazenamento, where its disk and the way to clear it show.
  if (n.kind === "computer_disk_full" && n.latest?.storage) return "/settings/storage";
  // A computer's disk is almost full (ADR 0115): that computer, where its shared folder's size shows.
  // A computer that isn't answering, or is back (ADR 0241): that computer, where its agents can move elsewhere.
  if (
    n.kind === "computer_disk_full" ||
    n.kind === "computer_no_chrome" ||
    n.kind === "computer_down" ||
    n.kind === "computer_back" ||
    // Its agents have no internet: the computer cut off, where "use only" is (a lent one) or its state shows.
    n.kind === "agents_no_internet"
  )
    return isSafeId(s.machineId) ? `/settings/devices/${s.machineId}` : null;
  // An agent's browser handoff (ADR 0040): its conversation, with the request's card in control.
  if (n.kind === "browser_handoff" && isSafeId(s.handoffId)) {
    // Sent to someone who can't open its conversation (it names none): the agent's computer, the request there.
    if (!isSafeId(s.channelId ?? s.dmId) && isSafeId(s.agentId)) return `/computer/${s.agentId}`;
    return handoffHref(s.handoffId, s.channelId ?? s.dmId, s.threadId);
  }
  if ((n.kind === "mission_finished" || n.kind === "mission_stopped") && isSafeId(s.missionId))
    return `/mission/${s.missionId}`;
  // A message in a live file's conversation (ADR 0199): the file, which opens its conversation at that message.
  if (isSafeId(s.artifactId)) return fileHref(s.artifactId, isSafeId(s.messageId) ? s.messageId : null);
  // A reply in a task's conversation (ADR 0145): the task, which opens its conversation at that message.
  if (s.issueNumber != null && Number.isSafeInteger(s.issueNumber))
    return isSafeId(s.messageId) ? `/issues/${s.issueNumber}?m=${s.messageId}` : `/issues/${s.issueNumber}`;
  if (s.issueId) return "/issues";
  const channelId = s.channelId ?? s.dmId;
  if (isSafeId(channelId)) {
    const threadId = isSafeId(s.threadId) ? s.threadId : null;
    if (at === "end") return chatEndHref(channelId, threadId);
    return chatHref(channelId, threadId, isSafeId(s.messageId) ? s.messageId : null);
  }
  if (isSafeId(s.missionId)) return `/mission/${s.missionId}`;
  return null;
}

/** From the inbox list or summary, a pending question opens its answer screen by notification id.
 * A push and the question's own conversation link still use notificationHref. */
export function waitingHref(n: AppNotification, ai?: Pick<AiStatus, "any" | "agents">): AppHref | null {
  if (n.kind === "agent_question" && n.source.questionId && isSafeId(n.id)) return `/question/${n.id}`;
  return notificationHref(n, ai);
}

/**
 * The web page of an item the app has no screen for (the workspace's billing hold), opened in the
 * browser so a tap is never a dead end; null when there is none either.
 */
export function notificationWebPath(
  n: Pick<AppNotification, "kind" | "source" | "actors" | "latest">,
  orgId: string,
): string | null {
  const target = openTarget(n as AppNotification);
  return target ? targetPath(orgId, target) : null;
}
