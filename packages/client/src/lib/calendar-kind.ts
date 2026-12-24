import { eventMeeting } from "@agenteschat/ui/meeting-link";
import type { CalendarProposal } from "../api/types";
import type { CalItem } from "./calendar";

/** What an item of the calendar is, by the icon it shows. */
export type CalKind = "call" | "meet" | "teams" | "event" | "reminder" | "task";

/** A call wins over a link in the event's place: Join opens the call. */
export function itemKind(it: Pick<CalItem, "kind" | "call" | "location">): CalKind {
  if (it.kind === "reminder") return "reminder";
  if (it.kind === "deadline") return "task";
  return it.call ? "call" : (eventMeeting(it.location)?.platform ?? "event");
}

/** The same for an agent's proposal, which never holds its meeting's link. */
export const proposalKind = (p: Pick<CalendarProposal, "callChannelId" | "meeting">): CalKind =>
  p.callChannelId ? "call" : (p.meeting ?? "event");
