import type { Channel, ChannelMember } from "@agenteschat/client";
import { GROUP_FACE_LIMIT, type GroupFaceMembers, groupFaceOf } from "@agenteschat/client/lib/group-conversations";

/**
 * The conversation's header on the phone, one row: the way back, who it is with (a face, or a channel's members in one
 * tile) beside its name, and "…". Its decisions as values, so they are tested without the screen.
 */

/**
 * Use the list's picture immediately and keep its order when the roster arrives (join times can tie).
 * A changed roster or an older server can supply the missing faces. The reader is never in it.
 */
export function channelPortrait(
  channel: Pick<Channel, "isMember" | "personIds" | "personCount" | "agentIds" | "agentCount">,
  roster: readonly ChannelMember[] | undefined,
  me: string | null,
): GroupFaceMembers | null {
  if (!channel.isMember) return null;
  const listed = groupFaceOf(channel);
  if (!roster || !me) return listed;
  const agentIds: string[] = [];
  const personIds: string[] = [];
  for (const member of roster) {
    if (member.type === "agent") agentIds.push(member.id);
    else if (member.id !== me) personIds.push(member.id);
  }
  const count = agentIds.length + personIds.length;
  if (
    listed &&
    agentIds.length === channel.agentCount &&
    personIds.length === channel.personCount &&
    complete(listed.agentIds, agentIds) &&
    complete(listed.personIds, personIds)
  )
    return listed;
  return { agentIds, personIds, count };
}

function complete(listed: string[], current: string[]) {
  return listed.length >= Math.min(GROUP_FACE_LIMIT, current.length) && listed.every((id) => current.includes(id));
}
