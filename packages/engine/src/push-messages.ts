/**
 * Push notification text (ADR 0035). The one documented exception to "server
 * strings in English": the phone shows it as is, so it is written in the
 * device's language (pt-BR or en, from the locale the app registered).
 *
 * Short and friendly. Never internal names (the router's or the judge's
 * model, vendors, tools): only the agent's or the person's own name and what
 * they wrote. A high-risk approval only says to open the app: it is never
 * approved from the notification.
 */

import { serverText } from "@agenteschat/i18n";
import { type AppLocale, appLocale } from "@agenteschat/i18n/locale";
import { pushStrings } from "./push/messages";

export type PushLocale = AppLocale;
export { pushStrings };

export const PUSH_TITLE_MAX = 80;
export const PUSH_BODY_MAX = 180;

/** The first language of the app among these tags (`pt_PT` → pt-BR, `ja-JP` → ja), else English. */
export function pushLocale(...tags: (string | null | undefined)[]): PushLocale {
  return appLocale(tags, true) ?? "en";
}

export interface PushTextInput {
  /** Notification kind. */
  kind: string;
  /** In "Esperando você". */
  waiting: boolean;
  /** Who did it: the agent's or the person's name. */
  actorName?: string | null;
  actorType?: "user" | "agent" | null;
  /** Channel, thread, topic, mission or routine name. */
  label?: string | null;
  /** Title of the thing (approval, mission, routine, topic). */
  title?: string | null;
  /** `join_request` from a member's suggestion (ADR 0090): who suggested. */
  suggestedBy?: string | null;
  /** Snippet of what was said. */
  text?: string | null;
  /** `dm`: the person an agent's message was sent for (`latest.onBehalfOf`), leading its body. */
  onBehalfOf?: string | null;
  /** No words of its own (`pushStandIn`): a reply cut before it wrote any (`cut`), work moved on its own (`moved`). */
  standIn?: "cut" | "moved" | null;
  /** A body the server wrote, in English: the snippet on an English device, where `text` is null. */
  serverText?: string | null;
  /** A GIF or a sticker with no words (ADR 0091), or a voice message (ADR 0100): the push says so in place of the snippet. */
  media?: "gif" | "sticker" | "voice" | null;
  /** An approval's title in a device's language, as the apps' cards word it (`approvalTitleIn`). */
  titleIn?: ((locale: PushLocale) => string) | null;
  /** An approval of a production, irreversible or external action. */
  highRisk?: boolean;
  /** The routine that asked for an approval while nobody watched (ADR 0053 §8): the push says so. */
  routine?: string | null;
  /** `browser_handoff`: the agent's screen it is on, when not its browser. */
  screen?: string | null;
  /** `browser_handoff` still unanswered an hour later: the title says the agent still needs them. */
  reminder?: boolean;
  /** One reminder for all the person left unread: how many things still wait, this one included (`latest.still`). */
  still?: number | null;
  /** `usage_limit`: what happened (`latest.statusTo`) and the share of the limit used. */
  status?: string | null;
  percent?: number | null;
  /**
   * `widget_failed`: its coded reason (ADR 0135 §6); `agent_reported` sends the agent's words in `text`.
   * `routine_stalled`: `waiting_ai` when the agent's AI can't run on its computer.
   */
  reason?: string | null;
  /** The workspace is personal (ADR 0159): the words for one person and their agents, where a team's would differ. */
  personal?: boolean;
  /**
   * `routine_stalled`: how many of the person's routines wait for this computer now, this one included;
   * `routine_waiting_plan`: how many wait on the plan.
   */
  routines?: number | null;
  /** `routine_waiting_plan`: the plan's reset came and went, so the push doesn't promise it. */
  overdue?: boolean;
  /** `routine_stalled`: the computer's name in a device's language (`machineNameIn`), over the one in `text`. */
  computerIn?: ((locale: PushLocale) => string) | null;
}

const clip = (s: string, max: number) => {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
};

/**
 * Title and body of one push, in the device's language. A reminder of everything left unread says how many things
 * wait, over the line of the one it opens.
 */
export function renderPush(locale: PushLocale, input: PushTextInput): { title: string; body: string } {
  const one = renderOne(locale, input);
  if (!input.still || input.still < 1) return one;
  return { title: clip(pushStrings(locale).teamWatchStill(input.still), PUSH_TITLE_MAX), body: one.title };
}

function renderOne(locale: PushLocale, input: PushTextInput): { title: string; body: string } {
  const s = pushStrings(locale);
  const actor = input.actorName?.trim() || (input.actorType === "agent" ? s.anAgent : s.someone);
  // A GIF or a sticker alone (ADR 0091) says what it was where its words would go.
  const sent = input.media ? { gif: s.sentGif, sticker: s.sentSticker, voice: s.sentVoice }[input.media] : "";
  const stood = input.standIn ? { cut: s.cutBody, moved: s.movedBody }[input.standIn] : "";
  const text = input.text?.trim() || sent || stood || (locale === "en" ? input.serverText?.trim() : "") || "";
  const what = input.title?.trim() || input.label?.trim() || "";
  const out = (title: string, body: string) => ({
    title: clip(title, PUSH_TITLE_MAX),
    body: clip(body, PUSH_BODY_MAX),
  });
  switch (input.kind) {
    case "approval": {
      // Asked by a routine while nobody watched: its name leads, so the person knows where it comes from.
      const routine = input.routine?.trim();
      const from = (body: string) => (routine ? `${s.approvalFromRoutine(routine)}: ${body}` : body);
      // Its stored title is the tool's, in English: without the apps' words for it, only an English device reads it.
      const asked = input.titleIn?.(locale).trim() || (locale === "en" ? what : "");
      // High risk and no title to show: the warning alone.
      if (input.highRisk)
        return out(s.approvalTitle(actor), from(asked ? s.approvalHighRisk(clip(asked, 120)) : s.approvalHighRiskBody));
      return out(s.approvalTitle(actor), from(asked || s.approvalBody));
    }
    case "agent_question":
      return out(s.questionTitle(actor), text || s.questionBody);
    case "mention":
      return out(s.mentionTitle(actor), text || s.openBody);
    case "dm": {
      const body = text || s.openBody;
      const by = input.onBehalfOf?.trim();
      return out(actor, by ? `${s.onBehalfOf(by)}: ${body}` : body);
    }
    case "call_incoming":
      // Why, when an agent calls.
      return out(s.callIncomingTitle(actor), text || s.callIncomingBody);
    case "call_missed":
      return out(s.callMissedTitle(actor), text || s.callMissedBody);
    case "agent_reply":
      // What it answered, from its first words: the person asked and closed the tab.
      return out(s.replyTitle(actor), text || s.openBody);
    case "mission_stopped":
      // Only its name: the reason it stopped may carry technical details.
      return out(s.missionStoppedTitle, what || s.openBody);
    case "routine_failed":
      return out(s.routineFailedTitle, what || s.routineFailedBody);
    case "run_failed":
      return out(s.runFailedTitle(actor), s.routineFailedBody);
    case "routine_paused":
      // Its name only: the app says why, in the person's words.
      return out(s.routinePausedTitle, what || s.routinePausedBody);
    case "right_hand_paused":
      // The right hand's name (what the workspace calls it).
      return out(s.rightHandPausedTitle(actor), s.rightHandPausedBody);
    case "agent_unreached":
      return out(
        s.agentUnreachedTitle(actor),
        what || (input.personal ? s.agentUnreachedBodyPersonal : s.agentUnreachedBody),
      );
    case "routine_stalled": {
      // The computer's name (what the person calls it), else the routine's.
      const computer = input.computerIn?.(locale).trim() || text;
      // The computer is there: the agent's AI can't run on it, in the words Rotinas uses.
      if (input.reason === "waiting_ai")
        return out(
          serverText(locale, "routines.outcome.waitingAi"),
          [input.routines && input.routines > 1 ? "" : what, computer].filter(Boolean).join(" · ") || s.openBody,
        );
      if (input.routines && input.routines > 1)
        return out(s.routinesStalledTitle(input.routines), computer ? s.routinesStalledBody(computer) : s.openBody);
      return out(s.routineStalledTitle, computer ? s.routineStalledBody(computer) : what || s.openBody);
    }
    case "routine_waiting_plan":
      if (input.routines && input.routines > 1) return out(s.routinesWaitingPlanTitle(input.routines), s.openBody);
      if (input.overdue) return out(s.routineWaitingPlanTitle, what || s.openBody);
      // The routine's name, then when it runs (the push has no time zone to say the hour in).
      return out(s.routineWaitingPlanTitle, [what, s.routineWaitingPlanBody].filter(Boolean).join(" · "));
    case "plan_reset_unknown":
      // `title`: the plan's name; `label`: the agent's.
      return out(
        s.planResetUnknownTitle(input.title?.trim() || "AI"),
        s.planResetUnknownBody(input.label?.trim() || actor),
      );
    case "machine_connected":
      // Its name and who connected it: if nobody here expected it, it can be removed at once.
      return out(
        input.personal ? s.machineConnectedTitlePersonal : s.machineConnectedTitle,
        [what, input.actorName?.trim()].filter(Boolean).join(" · ") || s.openBody,
      );
    case "computer_ready":
      return out(input.personal ? s.computerReadyTitlePersonal : s.computerReadyTitle, s.computerReadyBody);
    case "agents_no_internet": {
      // `title`: the computer cut off; `reason`: why (`agentsReach`'s cause).
      const c = what || s.someone;
      const body =
        input.reason === "lent_offline"
          ? s.noInternetLentOffline(c)
          : input.reason === "lent_stalled"
            ? s.noInternetLentStalled(c)
            : s.noInternetOwn(c);
      return out(s.noInternetTitle, body);
    }
    case "computer_disk_full":
      return out(s.diskFullTitle(what || s.someone), s.diskFullBody);
    case "browser_handoff":
      // What the agent asked for, in its words ("Entrar no Stripe com a conta de teste"). A desktop doesn't
      // open on the phone: its body says where it does.
      if (input.screen === "desktop")
        return out(
          (input.reminder ? s.desktopHandoffReminderTitle : s.desktopHandoffTitle)(actor),
          text || s.desktopHandoffBody,
        );
      return out(
        (input.reminder ? s.browserHandoffReminderTitle : s.browserHandoffTitle)(actor),
        text || s.browserHandoffBody,
      );
    case "secret_request":
      // What it is for, in the agent's words: the value is typed in the app, sealed there, never here.
      return out(s.secretTitle(actor), text || what || s.secretBody);
    case "widget_alert":
      // What the agent saw, in its words; never in the chat (ADR 0135 §6).
      return out(s.widgetAlertTitle(actor, what), text || s.openBody);
    case "widget_failed": {
      // The agent's own words when it said why, else its coded reason in words.
      const reason = input.reason ?? "";
      const why = (input.personal ? s.widgetFailedReasonsPersonal[reason] : undefined) || s.widgetFailedReasons[reason];
      return out(s.widgetFailedTitle(what), text || why || s.widgetFailedBody);
    }
    case "proposal_waiting":
      return out(s.proposalWaitingTitle(actor), s.dashboardProposalBody(""));
    case "dashboard_proposal":
      // Only the board's name: publishing happens in the app, never from the notification.
      return out(s.dashboardProposalTitle(actor), s.dashboardProposalBody(what));
    case "join_request": {
      // The name the person typed, never their note: approving happens in the app, never from the notification.
      const who = input.title?.trim() || s.someone;
      const by = input.suggestedBy?.trim();
      // A personal workspace's name ("Personal") reads as no place: theirs is "your workspace".
      if (input.personal)
        return out(by ? s.joinSuggestionTitlePersonal(by, who) : s.joinRequestTitlePersonal(who), s.joinRequestBody);
      if (by) return out(s.joinSuggestionTitle(by, who, input.label?.trim() || ""), s.joinRequestBody);
      return out(s.joinRequestTitle(who, input.label?.trim() || ""), s.joinRequestBody);
    }
    case "device.join_request":
      // The computer's name as it said it; letting it in happens in the app, never from the notification.
      return out(
        s.deviceJoinRequestTitle(input.label?.trim() || s.someone, input.title?.trim() || ""),
        s.deviceJoinRequestBody,
      );
    // The agent's name, whom it works for (`title`) and the device's name (`label`); what it does in `text`.
    case "device.in_use":
      return out(
        s.deviceInUseTitle(actor, input.title?.trim() ?? "", input.label?.trim() ?? ""),
        text || s.deviceInUseBody,
      );
    case "device.access_request":
      return out(s.deviceAccessTitle(actor, input.title?.trim() ?? "", input.label?.trim() ?? ""), s.deviceAccessBody);
    case "device.tool_request":
      return out(s.deviceToolTitle(actor, input.label?.trim() ?? ""), s.deviceToolBody);
    case "device.cli_request":
      return out(s.deviceCliTitle(actor, input.label?.trim() ?? ""), s.deviceCliBody);
    case "device.folder_request":
      // The folder (`title`) and the computer (`label`): it is allowed there, never from the notification.
      return out(s.deviceFolderTitle(actor, input.title?.trim() ?? "", input.label?.trim() ?? ""), s.deviceFolderBody);
    // The person (`actor`) and the agent's name (`label`): decided in the app, where the message is in view.
    case "talk_request":
      return out(s.talkRequestTitle(actor, input.label?.trim() || s.anAgent), s.talkRequestBody);
    case "admin_ask":
      return out(
        s.adminAskTitle(
          actor,
          input.reason ?? "",
          (input.reason === "webhook" ? input.title : input.label)?.trim() ?? "",
        ),
        s.openBody,
      );
    case "device.waiting":
      return out(s.deviceWaitingTitle(input.title?.trim() || actor, input.label?.trim() ?? ""), s.deviceWaitingBody);
    case "usage_limit":
      // Percentages only for the person; who decides reads the person's name (ADR 0141).
      switch (input.status) {
        case "warning":
          return out(s.usageWarningTitle(Math.round(input.percent ?? 80)), s.usageMineBody);
        case "reached_notify":
          return out(s.usageReachedMineTitle, s.usageMineBody);
        case "reached":
          return out(s.usageReachedTitle(actor), s.openBody);
        case "request":
          return out(s.usageRequestTitle(actor), s.usageRequestBody);
        case "raised":
          return out(s.usageRaisedTitle(actor), s.usageRaisedBody);
        default:
          return out(s.usageRefusedTitle(actor), s.openBody);
      }
    case "team_watch":
      // The right hand's name, then its whole sentence: what is wrong and the one way out, in the person's language.
      // A computer's own sign-in is told with no right hand too: then nobody's name heads it.
      return out(input.actorName?.trim() ? actor : s.waitingTitle, text || s.openBody);
    case "budget_paused":
      // The agent's name, then its pause line in the person's language.
      return out(actor, text || s.openBody);
    default:
      return out(input.waiting ? s.waitingTitle : actor, text || what || s.openBody);
  }
}
