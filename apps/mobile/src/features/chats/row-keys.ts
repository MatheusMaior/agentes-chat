import type { IconName } from "../../ui/icons.data";
import type { RowAction } from "../channel-sectors/menus";
import type { ConversationRow } from "./logic";

/** What a conversation's swipe offers: a few of its long press's actions, the ones done most. */
export type RowKey = "mute" | "unmute" | "favorite" | "unfavorite" | "read" | "unread";

/**
 * Each key: the long press's action it does, said whole as that menu says it, the one word its plate has under it and
 * its drawing. A favorite's star is filled, and the same word stands for putting it there and taking it off.
 */
export const ROW_KEYS = {
  mute: { does: "mute", label: "mobile.chats.swipe.mute", word: "mobile.chats.swipe.mute", icon: "mute" },
  unmute: { does: "mute", label: "mobile.chats.swipe.unmute", word: "mobile.chats.swipe.unmute", icon: "sound" },
  favorite: { does: "pin", label: "sidebarFavorites.add", word: "mobile.chats.swipe.favorite", icon: "star" },
  unfavorite: { does: "pin", label: "sidebarFavorites.remove", word: "mobile.chats.swipe.favorite", icon: "star" },
  read: { does: "read", label: "contextMenu.markRead", word: "mobile.chats.swipe.read", icon: "read" },
  unread: { does: "read", label: "contextMenu.markUnread", word: "mobile.chats.swipe.unread", icon: "unread" },
} as const satisfies Record<RowKey, { does: RowAction["key"]; label: string; word: string; icon: IconName }>;

/**
 * A row's keys from the row to the edge: a channel's silence, the favorite, and at the edge read or unread, the one a
 * full swipe does. A row with nothing to mark (I wrote the last line, a muted channel read) has no full swipe: a pull
 * across it never does something else than on the row above. Android's swipe is one action, the favorite on every row.
 * None on a conversation that can't be a favorite: a thread, a mission, an agent nobody wrote to yet.
 */
export function rowKeys(
  row: Pick<ConversationRow, "kind"> & { muted?: boolean | undefined },
  favorite: boolean | null,
  mark: "read" | "unread" | null,
  android: boolean,
): RowKey[] {
  if (favorite === null) return [];
  const star = favorite ? "unfavorite" : "favorite";
  if (android) return [star];
  return [...(row.kind === "channel" ? ([row.muted ? "unmute" : "mute"] as const) : []), star, ...(mark ? [mark] : [])];
}
