import type { Channel, ChannelMember } from "@agenteschat/client";
import { GROUP_FACE_LIMIT, type GroupFaceMembers, groupFaceOf } from "@agenteschat/client/lib/group-conversations";
import type { Expression } from "@agenteschat/ui/agent/engine";

/**
 * The conversation's header on the phone: who it is with on top (a DM's agent, its own body; a channel's members), its
 * name and its line in a pill under it. Its decisions as values, so they are tested without the screen.
 */

/**
 * Use the list's picture immediately and keep its order when the roster arrives (join times can tie).
 * A changed roster or an older server can supply the missing faces. Only the title counts the reader.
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

/** The faces an agent makes, one per tap, when its body in its DM's header is tapped. */
export const TAP_FACES: readonly Expression[] = ["happy", "wink", "heart", "surprised"];

/** The face for a body's `tap`th tap (from 0): round and round the list. */
export function tapFace(tap: number): Expression {
  const n = TAP_FACES.length;
  return TAP_FACES[((Math.trunc(tap) % n) + n) % n] ?? "happy";
}

/** How long a tapped agent holds its face, looking at you, before it rests again. */
export const TAP_HOLD_MS = 1300;

/** iOS's bar row under the status bar: its buttons and its title (who the conversation is with) stand in it. */
export const BAR_ROW = 44;

/** One square, centred on iOS's bar or before the menu in Android's 48-point row. */
export const FRONT_TILE = 40;
export const ANDROID_TILE = 32;

/**
 * The DM's agent stands this far below the bar's row (its box overflows the row), so its feet meet the name's pill.
 */
export const BODY_BELOW_ROW = 4;

/**
 * The pill with the name under who it is with: as tall as a bar's small control, and `below` from the conversation's
 * first line.
 */
export const NAME_PILL = { height: 32, below: 8 } as const;

/** Room for the blur to fade under the name, including the clear end of the gradient. */
export const TOP_EDGE_REACH = 44;

/** The list's first row starts this far below the floating header. */
export const LIST_TOP_GAP = 8;

/** A thread's two lines fill the navigation bar. Hide scrolling text through the whole bar, then fade
 * across the gap before the first message. DMs and channels keep their longer blur under the portraits. */
export function headerFade(header: number, statusBar: number, thread: boolean) {
  if (!header) return { band: 0, hold: 0 };
  const band = header + (thread ? LIST_TOP_GAP : TOP_EDGE_REACH);
  return { band, hold: (thread ? header : statusBar) / band };
}

/** The name sits in front of the bottom three points of the portrait, clear of the count at its top. */
export const MEMBER_NAME_TOP = (BAR_ROW + FRONT_TILE) / 2 - 3;

/** Measure from the safe area so the portraits and glass meet even when the navigation bar changes height. */
export const nameTopOf = (statusBar: number, members = false) =>
  statusBar + (members ? MEMBER_NAME_TOP : BAR_ROW + BODY_BELOW_ROW);

/** How much more room than the bar's the conversation keeps on top, so it starts under the name's pill. */
export const nameDropOf = (statusBar: number, barHeight: number, members = false) =>
  Math.max(0, nameTopOf(statusBar, members) + NAME_PILL.height + NAME_PILL.below - barHeight);

/** Keep the straight part of the glass over the picture, clear of Back and More on short screens. */
export function memberNameWidth(available: number) {
  const maxWidth = Math.max(0, available);
  return { minWidth: Math.min(maxWidth, FRONT_TILE + NAME_PILL.height), maxWidth };
}
