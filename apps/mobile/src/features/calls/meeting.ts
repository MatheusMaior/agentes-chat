import type { CallMeetingCard } from "@agenteschat/client";
import { type AppHref, chatHref } from "../links/logic";

/**
 * A meeting card's way out. `again`: asks to join once more. `link`, `sameLink`: the person sends a link, another or
 * the same one. `setting`: copies the name of the company's setting. `recap`: opens the meeting's recap.
 */
export type MeetingAct = "cancel" | "leave" | "stopShowing" | "again" | "link" | "sameLink" | "setting" | "recap";

/** Ends that another try may turn around, and those where only another meeting helps. */
const TRY_AGAIN = new Set<CallMeetingCard["reason"]>(["not_admitted", "refused_by_platform", "lost", "page_changed"]);
const OTHER_LINK = new Set<CallMeetingCard["reason"]>(["refused_by_host", "sign_in_needed", "check_needed"]);

/** A company's own rule names the Teams admin; the other service has no such setting to change. */
const reasonOf = ({ reason, platform }: CallMeetingCard) =>
  reason === "bots_blocked" && platform !== "teams" ? "refused_by_platform" : reason;

/**
 * What a meeting's card offers, the main one first. `writes`: this person may write in the conversation. `later`: Lodi
 * was sent to a meeting from here again since, so this card asks for no link.
 */
export function meetingActs(
  card: CallMeetingCard,
  at: { meId: string | null; now: number; writes: boolean; later: boolean; recap: boolean },
): MeetingAct[] {
  const { state } = card;
  const reason = reasonOf(card);
  if (state !== "ended") {
    if (!at.writes) return [];
    if (state !== "in") return ["cancel"];
    return card.shown ? ["stopShowing", "leave"] : ["leave"];
  }
  const acts: MeetingAct[] = [];
  const mine = card.byUserId !== null && card.byUserId === at.meId;
  const sends = at.writes && !at.later;
  if (reason === "bots_blocked") acts.push("setting");
  else if (at.writes && TRY_AGAIN.has(reason)) {
    if (mine && card.againUntil && at.now < Date.parse(card.againUntil)) acts.push("again");
    else if (sends) acts.push("sameLink");
  } else if (sends && (OTHER_LINK.has(reason) || (reason === "left" && !card.joinedAt))) acts.push("link");
  if (at.recap) acts.push("recap");
  return acts;
}

/** What the card says of its state: a key under `mobile.phoneCall.meeting`. */
export function meetingWords(card: CallMeetingCard): string {
  if (card.state !== "ended") return card.state;
  if (card.reason === "left" && !card.joinedAt) return "ended.canceled";
  return `ended.${reasonOf(card) ?? "other"}`;
}

/** When the clock beside a live state began; null once it is over. */
export const meetingClockFrom = (card: CallMeetingCard): string | null =>
  card.state === "ended" ? null : card.state === "in" ? (card.joinedAt ?? card.stateAt) : card.stateAt;

/** Where Lodi already is, from a refusal's `params`: that meeting's card, or that call, in its conversation. */
export function meetingThere(params: Record<string, unknown> | undefined): AppHref | null {
  const { channelId, messageId } = params ?? {};
  return typeof channelId === "string" && typeof messageId === "string" ? chatHref(channelId, null, messageId) : null;
}
