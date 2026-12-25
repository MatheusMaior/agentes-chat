import { joinList } from "@agenteschat/i18n/format";
import type { TFunction } from "i18next";
import type { AppNotification } from "../api/types";
import { latestText } from "./message-body";
import type { DayGroup } from "./notifications";
import { excerpt } from "./text";

/** Only what the inbox already shows, in its priority order. A pending decision carries over at midnight.
 * Keep channels apart by id even when their labels match. The full queue stays in the list. */
export function inboxBrief(
  waiting: readonly AppNotification[],
  days: readonly [DayGroup, AppNotification[]][],
  pending: number,
  hasNextPage: boolean,
) {
  const groups = new Map<string, AppNotification[]>();
  const total = hasNextPage ? Math.max(waiting.length, pending) : waiting.length;
  const preview = waiting.slice(0, 5);
  for (const n of preview) {
    const key = n.kind === "join_request" ? "join" : (n.source.channelId ?? "other");
    const group = groups.get(key) ?? [];
    group.push(n);
    groups.set(key, group);
  }
  const today = days[0]?.[0] === "today" ? days[0][1] : [];
  // Waiting comes first on the wire. Until we see an older day or the last page, today's count is unknown.
  const complete = !hasNextPage || days.some(([day]) => day !== "today");
  return {
    pending: total,
    hasMoreWaiting: total > preview.length,
    first: waiting[0],
    groups,
    updates: today.slice(0, 3),
    updateCount: complete ? today.length : null,
  };
}

export type InboxBrief = ReturnType<typeof inboxBrief>;

export function briefCounts(t: TFunction, { pending, updateCount }: InboxBrief) {
  return [
    pending ? t("notifications.summaryWaiting", { count: pending }) : t("notifications.calmTitle"),
    updateCount ? t("notifications.brief.updates", { count: updateCount }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

/** A short category, not a claim about what the person can approve. */
export function waitingBadge(kind: AppNotification["kind"]) {
  if (kind === "agent_question") return "notifications.brief.reply";
  if (kind === "approval") return "notifications.source.approval";
  if (kind === "join_request") return "notifications.brief.access";
  return "notifications.brief.check";
}

/** Only messages use their own words as the subject. Other kinds have localized, permission-aware headlines. */
export function messageSubject(t: TFunction, n: AppNotification) {
  if (n.kind !== "mention" && n.kind !== "dm" && n.kind !== "agent_reply") return null;
  const text = latestText(t, n.latest);
  return text ? excerpt(text, 120) : null;
}

/** The question itself can be in the title or in the message. Never substitute an approval's raw tool title. */
export function briefQuestion(n: AppNotification, locale: string) {
  if (n.kind !== "agent_question") return null;
  const { title, text, suggestions } = n.latest;
  const question = title || text;
  if (!question) return null;
  const detail = title && text && text !== title ? text : suggestions && joinList(locale, suggestions, "disjunction");
  return { title: excerpt(question, 140), detail: detail ? excerpt(detail, 140) : "" };
}
