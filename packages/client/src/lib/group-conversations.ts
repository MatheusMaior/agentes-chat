import type { Channel } from "../api/types";

/**
 * A personal workspace's group conversations (ADR 0159, amendment of 2026-11-26), as the apps tell them from a server
 * of any age: a server that lists each channel's agents (`agentIds`) shows a group by its agents and takes its name as
 * written; an older one doesn't, and its groups stay channels with a # and a lower-case name.
 */

/** A conversation's face: its first agents, then its first people other than me, and how many in all. */
export interface GroupFaceMembers {
  agentIds: string[];
  personIds: string[];
  count: number;
}

/** The four places in one picture. The server can send four ids of each kind and a larger total. */
export const GROUP_FACE_LIMIT = 4;

/** Only the members without a place in the picture count towards the badge. */
export function groupOverflow(agents: number, people: number, total: number) {
  const available = agents + people;
  if (!available) return 0;
  return Math.max(total, available) - Math.min(GROUP_FACE_LIMIT, available);
}

/** The order in both the picture and the list behind its count. The reader is already absent from personIds. */
export function groupPortrait(agentIds: readonly string[], personIds: readonly string[] = [], count = 0) {
  const shown = [
    ...agentIds.slice(0, GROUP_FACE_LIMIT).map((id) => ({ type: "agent" as const, id })),
    ...personIds
      .slice(0, Math.max(0, GROUP_FACE_LIMIT - agentIds.length))
      .map((id) => ({ type: "person" as const, id })),
  ];
  const more = groupOverflow(agentIds.length, personIds.length, count);
  return { shown, more, badge: more ? (more > 99 ? "99+" : `+${more}`) : null };
}

/**
 * Who a channel shows as its face (ADR 0159, amendments of 2026-11-26 and 2026-11-29): its first agents, then its
 * first people other than me, and how many in all; null from an older server, which doesn't list its agents. A server
 * that lists the agents but not the people (between the two amendments) shows the agents alone.
 */
export function groupFaceOf(
  channel: Pick<Channel, "agentIds" | "agentCount" | "personIds" | "personCount">,
): GroupFaceMembers | null {
  if (!channel.agentIds) return null;
  const personIds = channel.personIds ?? [];
  const agents = Math.max(channel.agentCount ?? 0, channel.agentIds.length);
  const people = Math.max(channel.personCount ?? 0, personIds.length);
  return { agentIds: channel.agentIds, personIds, count: agents + people };
}

/** Whether the server keeps a group conversation's name as written: one that lists the channels' agents does. */
export const takesGroupNames = (channels: readonly Pick<Channel, "agentIds">[] | undefined) =>
  Boolean(channels?.some((c) => c.agentIds !== undefined));
